import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';

import { PlaybackEngine } from '@/audio/playback/PlaybackEngine';
import { Icon } from '@/components/shared/Icon';
import { useRecordingStore } from '@/state/recordingStore';

import styles from './RecordButton.module.css';

export function RecordButton() {
  const navigate = useNavigate();

  const handleClick = useCallback(() => {
    // Warm up AudioContext within user gesture (required for iOS Safari)
    void PlaybackEngine.getInstance().warmUp();

    // A finished take with no hits is never saved; clear it or /record skips to review
    const { status, _onsets, reset } = useRecordingStore.getState();
    if (status === 'complete' && _onsets.length === 0) reset();

    navigate('/record');
  }, [navigate]);

  return (
    <div className={styles.wrapper}>
      <button
        className={styles.button}
        onClick={handleClick}
        aria-label="Start recording"
        type="button"
      >
        <Icon name="record" size={32} />
      </button>
    </div>
  );
}
