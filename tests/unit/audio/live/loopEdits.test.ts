import { describe, expect, it } from 'vitest';

import { longestGap, mergeExtras, playedBeat } from '@/audio/live/loopEdits';
import type { Loop } from '@/types/resonance';

const loop: Loop = {
  bpm: 100,
  beats: 4,
  swing: 0.5,
  hits: [
    { beat: 0.02, grid: 0, voiceId: 0, velocity: 1 },
    { beat: 1.96, grid: 2, voiceId: 1, velocity: 0.8 },
  ],
};

describe('playedBeat', () => {
  it('moves from the played time to the grid', () => {
    const hit = { beat: 1.9, grid: 2, voiceId: 0, velocity: 1 };
    expect(playedBeat(hit, 0, 4)).toBeCloseTo(1.9);
    expect(playedBeat(hit, 0.5, 4)).toBeCloseTo(1.95);
    expect(playedBeat(hit, 1, 4)).toBeCloseTo(2);
  });

  it('takes the short way across the loop seam', () => {
    const early = { beat: 3.9, grid: 0, voiceId: 0, velocity: 1 };
    expect(playedBeat(early, 0.5, 4)).toBeCloseTo(3.95);
    expect(playedBeat(early, 1, 4)).toBeCloseTo(0);
  });
});

describe('longestGap', () => {
  it('counts the silence across the seam', () => {
    expect(longestGap(loop)).toBeCloseTo(2.06);
    expect(longestGap({ ...loop, hits: [] })).toBe(4);
  });
});

describe('mergeExtras', () => {
  it('wraps new hits into the loop and keeps their feel', () => {
    const merged = mergeExtras(loop, [{ beat: 9.03, voiceId: 1, velocity: 0.5 }]);
    expect(merged.hits).toHaveLength(3);
    expect(merged.hits[1]?.beat).toBeCloseTo(1.03);
    expect(merged.hits[1]?.grid).toBe(1);
  });

  it('lands on the swung grid the band plays', () => {
    const swung = mergeExtras({ ...loop, swing: 0.6 }, [{ beat: 1.57, voiceId: 1, velocity: 1 }]);
    expect(swung.hits.find((h) => h.beat === 1.57)?.grid).toBeCloseTo(1.6);
  });

  it('does not double a hit that is already there', () => {
    expect(mergeExtras(loop, [{ beat: 6.05, voiceId: 1, velocity: 1 }]).hits).toHaveLength(2);
  });
});
