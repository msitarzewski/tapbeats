import { useEffect, useState } from 'react';

import { DEMO_PIECES } from '@/audio/live/demoPieces';
import { LiveSession } from '@/audio/live/LiveSession';
import { pieceFromLocation } from '@/share/link';
import { useLiveStore } from '@/state/liveStore';
import { readDraft, shelveDraft, writeDraft } from '@/state/shelf';

const DRAFT_FIELDS = ['loop', 'voices', 'parts', 'seed', 'tightness', 'title', 'source'] as const;

/** A link in the address bar would win over the player's own changes at the next reload. */
export function forgetLink(): void {
  const { hash, pathname, search } = window.location;
  if (hash !== '') window.history.replaceState(window.history.state, '', pathname + search);
}

/** One LiveSession for as long as the Play screen is open. Opens a shared piece from the URL. */
export function useLiveSession(): LiveSession | null {
  const [session, setSession] = useState<LiveSession | null>(null);

  useEffect(() => {
    const live = new LiveSession();
    setSession(live);

    const openLink = () => {
      const piece = pieceFromLocation(window.location);
      if (piece === null) return false;
      shelveDraft(Date.now());
      live.load(piece, 'link');
      return true;
    };
    if (!openLink()) {
      const draft = readDraft();
      if (draft !== null) live.load(draft, null);
    }

    const stopSaving = useLiveStore.subscribe((now, before) => {
      const changed = DRAFT_FIELDS.some((field) => now[field] !== before[field]);
      // A piece from a link or an example is not the player's until they change it. Loading one
      // empties the stage first, so "no loop" is ignored here: only Start over discards a draft
      if (changed && now.source === null && now.loop !== null) {
        writeDraft(live.piece());
        forgetLink();
      }
    });
    window.addEventListener('hashchange', openLink);

    return () => {
      window.removeEventListener('hashchange', openLink);
      stopSaving();
      live.dispose();
      useLiveStore.getState().reset();
    };
  }, []);

  return session;
}

export function loadDemo(session: LiveSession, index: number): void {
  const piece = DEMO_PIECES[index % DEMO_PIECES.length];
  if (piece === undefined) return;
  shelveDraft(Date.now());
  session.load(piece, 'example');
}
