import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlaybackEngine } from '@/audio/playback/PlaybackEngine';
import { TimelineScreen } from '@/components/timeline/TimelineScreen';
import { useAutoSave } from '@/hooks/useAutoSave';
import { useSessionRestore } from '@/hooks/useSessionRestore';
import { useClusterStore } from '@/state/clusterStore';
import {
  clearAllData,
  getSession,
  openDatabase,
  putSession,
  resetDB,
} from '@/state/persistence/db';
import { SessionManager } from '@/state/persistence/SessionManager';
import { useQuantizationStore } from '@/state/quantizationStore';
import { useRecordingStore } from '@/state/recordingStore';
import { useSessionStore } from '@/state/sessionStore';
import { useTimelineStore } from '@/state/timelineStore';

import { createMockHit, createMockSerializedSession } from '../helpers/sessionFixtures';

import type { Root } from 'react-dom/client';

vi.mock('@/components/timeline/TimelineCanvas', () => ({ TimelineCanvas: () => null }));

const FEATURE_VECTORS = [
  [0.1, 0.2],
  [0.7, 0.8],
];

function resetStores(): void {
  useRecordingStore.getState().reset();
  useClusterStore.getState().reset();
  useQuantizationStore.getState().reset();
  useTimelineStore.getState().reset();
  useSessionStore.getState().reset();
}

function recordTwoSounds(): void {
  const hits = [createMockHit(0, 0.8), createMockHit(0.5, 0.6)];
  useRecordingStore.setState({
    status: 'complete',
    elapsedTime: 1,
    hitCount: 2,
    _onsets: hits,
    _onsetTimestamps: [0, 0.5],
  });
  useClusterStore.getState().setClustering(
    {
      assignments: [0, 1],
      centroids: [],
      featureVectors: FEATURE_VECTORS,
      normalization: { normalized: FEATURE_VECTORS, mins: [0, 0], maxes: [1, 1] },
      clusterCount: 2,
      silhouette: 0.7,
    },
    hits,
  );
  useClusterStore.setState({ instrumentAssignments: { 0: 'kick-1', 1: 'snare-1' } });
}

function AutoSaveHost(): null {
  useAutoSave();
  return null;
}

function RestoreHost(): null {
  useSessionRestore();
  return null;
}

describe('session persistence', () => {
  let manager: SessionManager;
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(PlaybackEngine.getInstance(), 'init').mockResolvedValue(undefined);
    resetDB();
    await openDatabase();
    await clearAllData();
    resetStores();
    manager = new SessionManager();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function openTimeline(): Promise<void> {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(TimelineScreen)));
      await Promise.resolve();
    });
  }

  function leaveScreen(): void {
    act(() => {
      root.unmount();
    });
    root = createRoot(container);
  }

  it('opening the timeline without a recording creates no session', async () => {
    await openTimeline();
    await new Promise((r) => setTimeout(r, 2200));

    expect(useSessionStore.getState().currentSessionId).toBeNull();
    expect(await manager.listSessions()).toHaveLength(0);
  });

  it('saves a finished recording before making way for a new one', async () => {
    recordTwoSounds();
    await manager.startNewSession();

    const saved = await manager.listSessions();
    expect(saved).toHaveLength(1);
    expect((await getSession(saved[0]?.id ?? ''))?.metadata.id).toBe(saved[0]?.id);
    expect(useRecordingStore.getState().status).toBe('idle');
    expect(useRecordingStore.getState()._onsets).toHaveLength(0);
    expect(useSessionStore.getState().currentSessionId).toBeNull();
  });

  it('keeps a finished recording open when it cannot be saved', async () => {
    recordTwoSounds();
    vi.spyOn(manager, 'saveSession').mockRejectedValue(new Error('full'));

    await expect(manager.startNewSession()).rejects.toThrow('full');
    expect(useRecordingStore.getState().status).toBe('complete');
    expect(useRecordingStore.getState()._onsets).toHaveLength(2);
  });

  it('starting afresh with nothing recorded saves nothing', async () => {
    await manager.startNewSession();
    expect(await manager.listSessions()).toHaveLength(0);
  });

  it('reopens the last session on startup', async () => {
    await putSession(createMockSerializedSession('last'));
    localStorage.setItem('tapbeats-last-session', 'last');
    act(() => {
      root.render(createElement(RestoreHost));
    });

    await vi.waitFor(() => {
      expect(useSessionStore.getState().currentSessionId).toBe('last');
    });
    expect(useRecordingStore.getState()._onsets).toHaveLength(4);
    expect(localStorage.getItem('tapbeats-last-session')).toBe('last');
  });

  it('stops restoring when the app is closed before the session list has loaded', async () => {
    localStorage.setItem('tapbeats-last-session', 'some-session');
    const load = vi.spyOn(SessionManager.prototype, 'loadSession').mockResolvedValue(undefined);
    const listed = vi.spyOn(SessionManager.prototype, 'refreshStorageInfo');
    act(() => {
      root.render(createElement(RestoreHost));
    });
    leaveScreen();
    await vi.waitFor(() => {
      expect(listed).toHaveBeenCalled();
    });
    await new Promise((r) => setTimeout(r, 50));

    expect(load).not.toHaveBeenCalled();
    localStorage.removeItem('tapbeats-last-session');
  });

  it('restoring an empty session leaves the recorder ready to record', async () => {
    await putSession({
      ...createMockSerializedSession('empty'),
      onsetTimestamps: [],
      onsetStrengths: [],
      onsetFeatures: [],
      assignments: [],
      featureVectors: [],
    });
    await manager.loadSession('empty');
    expect(useRecordingStore.getState().status).toBe('idle');
  });

  it('saves a new recording once when the screen is left before the debounce', async () => {
    recordTwoSounds();
    act(() => {
      root.render(createElement(AutoSaveHost));
    });
    leaveScreen();

    await vi.waitFor(async () => {
      const sessions = await manager.listSessions();
      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.hitCount).toBe(2);
    });
  });

  it('saves pending changes when the page is hidden', async () => {
    recordTwoSounds();
    act(() => {
      root.render(createElement(AutoSaveHost));
    });
    useQuantizationStore.setState({ bpm: 97 });
    window.dispatchEvent(new Event('pagehide'));

    await vi.waitFor(async () => {
      const sessions = await manager.listSessions();
      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.bpm).toBe(97);
    });
  });

  it('saves a renamed session', async () => {
    recordTwoSounds();
    const id = await manager.saveSession('rename', 'Before');
    act(() => {
      root.render(createElement(AutoSaveHost));
    });
    useSessionStore.getState().setCurrentSessionName('After');
    leaveScreen();

    await vi.waitFor(async () => {
      expect((await getSession(id))?.metadata.name).toBe('After');
    });
  });

  it('keeps mixer settings and edited hits across restore and opening the timeline', async () => {
    recordTwoSounds();
    await openTimeline();
    useQuantizationStore.getState().removeHit(1);
    useTimelineStore.getState().setTrackMute(1, true);
    useTimelineStore.getState().setTrackVolume(0, 0.3);
    const id = await manager.saveSession('edited', 'Edited');
    leaveScreen();

    resetStores();
    await manager.loadSession(id);
    await openTimeline();

    expect(useQuantizationStore.getState().quantizedHits).toHaveLength(1);
    expect(useQuantizationStore.getState().bpmResult).not.toBeNull();
    const [first, second] = useTimelineStore.getState().trackConfigs;
    expect(first?.volume).toBe(0.3);
    expect(second?.muted).toBe(true);
  });

  it('re-quantizes when instruments changed after the last timeline visit', async () => {
    recordTwoSounds();
    await openTimeline();
    leaveScreen();
    useClusterStore.getState().assignInstrument(0, 'kick-2');
    const id = await manager.saveSession('reassigned', 'Reassigned');

    resetStores();
    await manager.loadSession(id);
    await openTimeline();

    expect(useQuantizationStore.getState().quantizedHits[0]?.instrumentId).toBe('kick-2');
  });

  it('a save finishing late does not reattach the old session', async () => {
    recordTwoSounds();
    const saving = manager.saveSession('old', 'Old');
    useSessionStore.getState().setCurrentSession(null, 'Untitled Beat');
    await saving;

    expect(useSessionStore.getState().currentSessionId).toBeNull();
    expect(useSessionStore.getState().saveStatus).toBe('idle');
  });

  it('keeps changes made while a save is in flight', async () => {
    recordTwoSounds();
    manager.startAutoSave();
    const saving = manager.saveSession('busy', 'Busy');
    useQuantizationStore.setState({ bpm: 97 });
    await saving;
    manager.dispose();

    await vi.waitFor(async () => {
      expect((await getSession('busy'))?.bpm).toBe(97);
    });
  });

  it('deleting the open session clears its content so it cannot be re-saved', async () => {
    recordTwoSounds();
    await manager.saveSession('gone', 'Gone');
    await manager.deleteSession('gone');

    expect(useRecordingStore.getState()._onsets).toHaveLength(0);
    expect(useClusterStore.getState().clusters).toHaveLength(0);
  });
});
