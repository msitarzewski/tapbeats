import { useState } from 'react';

import type { LiveSession } from '@/audio/live/LiveSession';

import styles from './PlayScreen.module.css';

const IDLE = 'Copy';

/** Development builds only: numbers about the last taps, to tune the listening with */
export function CopyMeasurements({ session }: { session: LiveSession }) {
  const [label, setLabel] = useState(IDLE);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(session.report());
      setLabel('Copied');
    } catch {
      setLabel('Failed');
    }
    setTimeout(() => {
      setLabel(IDLE);
    }, 2500);
  };

  return (
    <button
      type="button"
      className={styles.link}
      title="Copy what TapBeats heard: measurements, no audio"
      onClick={() => void copy()}
    >
      <span role="status">{label}</span>
    </button>
  );
}
