import { useMemo } from 'react';

import { estimateBpm } from '@/audio/analysis/estimateBpm';
import { inferLoop } from '@/audio/groove/inferLoop';
import { useRecordingStore } from '@/state/recordingStore';

/** Enough taps to know the tempo by, and few enough to weigh again after every one */
const RECENT_TAPS = 48;

/**
 * Returns the current estimated BPM based on onset timestamps,
 * rounded to the nearest integer, or null if insufficient data.
 */
export function useBpmEstimate(): number | null {
  const onsetTimestamps = useRecordingStore((s) => s._onsetTimestamps);
  return useMemo(() => {
    const hits = onsetTimestamps
      .slice(-RECENT_TAPS)
      .map((time) => ({ time, velocity: 0.7, voiceId: 0 }));
    const bpm = inferLoop(hits)?.loop.bpm ?? estimateBpm(onsetTimestamps);
    return bpm !== null ? Math.round(bpm) : null;
  }, [onsetTimestamps]);
}
