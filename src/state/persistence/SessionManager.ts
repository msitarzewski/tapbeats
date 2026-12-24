import { useClusterStore } from '@/state/clusterStore';
import { useQuantizationStore } from '@/state/quantizationStore';
import { useRecordingStore } from '@/state/recordingStore';
import { useSessionStore } from '@/state/sessionStore';
import { useTimelineStore } from '@/state/timelineStore';
import type { SessionListItem } from '@/types/session';

import {
  deleteAudioBlobsBySession,
  deleteSession as dbDeleteSession,
  estimateStorageUsage,
  getAudioBlobsBySession,
  getSession,
  listSessionMetadata,
  putSession,
  putSessionWithAudio,
} from './db';
import { resetWorkingStores, restoreStores, serializeSession } from './serialization';

function generateId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** True once a finished recording with at least one hit is loaded. */
export function hasSessionContent(): boolean {
  const { status, _onsets } = useRecordingStore.getState();
  return status === 'complete' && _onsets.length > 0;
}

export class SessionManager {
  private autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribers: (() => void)[] = [];
  private dirty = false;

  /** Save current state to IndexedDB */
  async saveSession(id?: string, name?: string): Promise<string> {
    const sessionStore = useSessionStore.getState();
    const isNew = id === undefined && sessionStore.currentSessionId === null;
    const sessionId = id ?? sessionStore.currentSessionId ?? generateId();
    const sessionName = name ?? sessionStore.currentSessionName;

    // Claim the ID before the first await so overlapping saves share one session.
    if (
      sessionStore.currentSessionId !== sessionId ||
      sessionStore.currentSessionName !== sessionName
    ) {
      sessionStore.setCurrentSession(sessionId, sessionName);
    }
    sessionStore.setSaveStatus('saving');

    // The user may open another session while this save is still running.
    const isStillCurrent = () => useSessionStore.getState().currentSessionId === sessionId;

    // Cleared before serializing: later changes set it again and get their own save.
    this.dirty = false;

    try {
      const { session, blobs } = serializeSession(sessionId, sessionName, 44100);

      // Preserve createdAt when updating. Read the database only if the session list
      // can't answer: an extra read would not finish while the page is closing.
      const createdAt = isNew
        ? undefined
        : (sessionStore.sessions.find((s) => s.id === sessionId)?.createdAt ??
          (await getSession(sessionId))?.metadata.createdAt);

      await putSessionWithAudio(
        createdAt === undefined
          ? session
          : { ...session, metadata: { ...session.metadata, createdAt } },
        blobs,
      );

      if (isStillCurrent()) {
        sessionStore.setSaveStatus('saved');
      }

      // Refresh session list
      await this.refreshSessionList();
      await this.refreshStorageInfo();

      return sessionId;
    } catch (e) {
      if (isStillCurrent()) {
        this.dirty = true;
        sessionStore.setSaveStatus('error');
      }
      throw e;
    }
  }

  /** Load a session from IndexedDB and restore all stores */
  async loadSession(id: string): Promise<void> {
    const session = await getSession(id);
    if (session === undefined) {
      throw new Error(`Session not found: ${id}`);
    }

    const blobs = await getAudioBlobsBySession(id);
    restoreStores(session, blobs);

    useSessionStore.getState().setCurrentSession(id, session.metadata.name);
    useSessionStore.getState().setSaveStatus('saved');
    this.dirty = false;
  }

  /**
   * Clear the way for a new recording. A finished one is saved first, because it may only have
   * been sorted so far, never opened in the timeline. Throws, changing nothing, if saving fails.
   */
  async startNewSession(): Promise<void> {
    if (hasSessionContent()) await this.saveSession();
    resetWorkingStores();
    useSessionStore.getState().setCurrentSession(null, 'Untitled Beat');
  }

  /** Delete a session and its audio blobs */
  async deleteSession(id: string): Promise<void> {
    await dbDeleteSession(id);
    await deleteAudioBlobsBySession(id);

    const sessionStore = useSessionStore.getState();
    if (sessionStore.currentSessionId === id) {
      resetWorkingStores();
      sessionStore.setCurrentSession(null, 'Untitled Beat');
      sessionStore.setSaveStatus('idle');
    }

    await this.refreshSessionList();
    await this.refreshStorageInfo();
  }

  /** Rename a session */
  async renameSession(id: string, newName: string): Promise<void> {
    const session = await getSession(id);
    if (session === undefined) {
      throw new Error(`Session not found: ${id}`);
    }

    const updated = {
      ...session,
      metadata: {
        ...session.metadata,
        name: newName,
        updatedAt: Date.now(),
      },
    };
    await putSession(updated);

    const sessionStore = useSessionStore.getState();
    if (sessionStore.currentSessionId === id) {
      sessionStore.setCurrentSessionName(newName);
    }

    await this.refreshSessionList();
  }

  /** Get the list of all sessions */
  async listSessions(): Promise<SessionListItem[]> {
    return listSessionMetadata();
  }

  /** Refresh session list in store */
  async refreshSessionList(): Promise<void> {
    const sessions = await listSessionMetadata();
    useSessionStore.getState().setSessions(sessions);
  }

  /** Refresh storage info in store */
  async refreshStorageInfo(): Promise<void> {
    const { used, quota } = await estimateStorageUsage();
    useSessionStore.getState().updateStorageInfo(used, quota);
  }

  /** Start auto-save with store subscriptions. A recording not saved yet is saved at once. */
  startAutoSave(): void {
    const markDirty = () => {
      if (!hasSessionContent()) return;
      this.dirty = true;
      this.scheduleAutoSave();
    };

    this.unsubscribers.push(useClusterStore.subscribe(markDirty));
    this.unsubscribers.push(useQuantizationStore.subscribe(markDirty));
    this.unsubscribers.push(useTimelineStore.subscribe(markDirty));
    this.unsubscribers.push(
      useSessionStore.subscribe((s, prev) => {
        const renamed = s.currentSessionName !== prev.currentSessionName;
        if (renamed && s.currentSessionId === prev.currentSessionId) markDirty();
      }),
    );

    if (useSessionStore.getState().currentSessionId === null) {
      markDirty();
      this.flush();
    }
  }

  /** Schedule a debounced auto-save */
  private scheduleAutoSave(): void {
    if (this.autoSaveTimer !== null) {
      clearTimeout(this.autoSaveTimer);
    }

    this.autoSaveTimer = setTimeout(() => {
      this.flush();
    }, 2000);
  }

  /** Save pending changes now instead of waiting for the debounce */
  flush(): void {
    this.cancelAutoSave();
    if (!this.dirty || !hasSessionContent()) return;
    // saveSession reports failures through saveStatus
    this.saveSession().catch(() => undefined);
  }

  /** Cancel pending auto-save */
  cancelAutoSave(): void {
    if (this.autoSaveTimer !== null) {
      clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
  }

  /** Save pending changes, then clean up subscriptions and timers */
  dispose(): void {
    this.flush();
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers = [];
  }
}
