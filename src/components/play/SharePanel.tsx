import { useState } from 'react';

import { downloadPiece } from '@/audio/live/exportLive';
import type { LiveSession } from '@/audio/live/LiveSession';
import { Icon } from '@/components/shared/Icon';
import { encodePiece } from '@/share/codec';
import { pieceUrl } from '@/share/link';
import { useLiveStore } from '@/state/liveStore';
import { keepOnShelf } from '@/state/shelf';

import styles from './PlayScreen.module.css';

interface SharePanelProps {
  readonly session: LiveSession;
  readonly onClose: () => void;
}

export function SharePanel({ session, onClose }: SharePanelProps) {
  const title = useLiveStore((s) => s.title);
  const hasMuted = useLiveStore((s) => s.muted.size > 0);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const save = () => {
    const piece = session.piece();
    if (piece === null) return;
    const kept = keepOnShelf(encodePiece(piece), Date.now());
    setNote(
      kept ? 'Saved in this browser.' : 'There is no room to store it. Copy the link instead.',
    );
  };

  const copy = async () => {
    const piece = session.piece();
    if (piece === null) return;
    const url = pieceUrl(piece, window.location.origin);
    try {
      await navigator.clipboard.writeText(url);
      setNote('Link copied. The whole piece is inside it.');
    } catch {
      // Clipboard blocked: put the link in the address bar, where it can be copied by hand
      window.history.replaceState(null, '', url);
      setNote('Copying is blocked here. The link is now in the address bar.');
    }
  };

  const download = async () => {
    setBusy(true);
    setNote('Making the audio file…');
    try {
      await downloadPiece(session);
      setNote('Audio file downloaded.');
    } catch {
      setNote('The audio file could not be made. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={styles.sheet} aria-label="Save or share">
      <h2>Save or share</h2>
      <p>The link holds your rhythm and the sound of what you tapped. Nothing is uploaded.</p>
      {hasMuted && <p>Muted instruments stay in the link, but not in the audio file.</p>}
      <div className={styles.stack}>
        <input
          className={styles.title}
          value={title}
          maxLength={48}
          aria-label="Title"
          onChange={(e) => {
            session.setTitle(e.target.value);
          }}
        />
        <button type="button" className={styles.quiet} onClick={save}>
          <Icon name="save" size={18} /> Save here
        </button>
        <button type="button" className={styles.quiet} onClick={() => void copy()}>
          Copy link
        </button>
        <button
          type="button"
          className={styles.quiet}
          disabled={busy}
          onClick={() => void download()}
        >
          <Icon name="download" size={18} /> Download audio
        </button>
        <button type="button" className={styles.link} onClick={onClose}>
          Close
        </button>
      </div>
      <p role="status">{note}</p>
    </section>
  );
}
