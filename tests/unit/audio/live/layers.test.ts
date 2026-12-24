import { describe, expect, it } from 'vitest';

import { addLayer } from '@/audio/live/layers';
import type { Loop } from '@/types/resonance';

const kick: Loop = {
  bpm: 100,
  beats: 4,
  swing: 0.5,
  hits: [0, 2].map((beat) => ({ beat, grid: beat, voiceId: 0, velocity: 1 })),
};
const play = (...beats: number[]) => beats.map((beat) => ({ beat, voiceId: 1, velocity: 0.7 }));
const part = (loop: Loop, voiceId = 1) =>
  loop.hits.filter((h) => h.voiceId === voiceId).map((h) => h.grid);
/** Every human is a little early or late */
const sloppy = (beats: readonly number[]) =>
  play(...beats.map((b, i) => b + [0.05, -0.04, 0.02, -0.06, 0.03][i % 5]!));

describe('addLayer', () => {
  it('repeats what was played once, wherever the music was at the time', () => {
    const loop = addLayer(kick, sloppy([9, 11]));
    expect(loop.beats).toBe(4);
    expect(part(loop)).toEqual([1, 3]);
    expect(part(loop, 0)).toEqual([0, 2]);
  });

  it('plays one pass when several were played, and forgives a missed tap', () => {
    const loop = addLayer(kick, sloppy([5, 7, 7.5, 9, 11, 11.5, 13, 15.5, 17, 19, 19.5]));
    expect(loop.beats).toBe(4);
    expect(part(loop)).toEqual([1, 3, 3.5]);
  });

  it('leaves out a tap that was played in one pass of three', () => {
    const loop = addLayer(kick, sloppy([5, 7, 9, 10.5, 11, 13, 15, 17, 19]));
    expect(part(loop)).toEqual([1, 3]);
  });

  it('makes the loop longer for a longer phrase', () => {
    const loop = addLayer(kick, sloppy([5, 7, 9, 10.5, 11.5]));
    expect(loop.beats).toBe(8);
    expect(part(loop)).toEqual([1, 2.5, 3.5, 5, 7]);
    expect(part(loop, 0)).toEqual([0, 2, 4, 6]);
  });

  it('starts a phrase in the middle of the loop without cutting it', () => {
    const loop = addLayer({ ...kick, beats: 8 }, sloppy([14, 15, 17, 18]));
    expect(loop.beats).toBe(8);
    expect(part(loop)).toEqual([1, 2, 6, 7]);
  });

  it('fills a long loop with a bar that was played twice, but not with one played once', () => {
    const long = { ...kick, beats: 16 };
    expect(part(addLayer(long, sloppy([1, 3, 5, 7])))).toEqual([1, 3, 5, 7, 9, 11, 13, 15]);
    expect(part(addLayer(long, sloppy([12, 13, 14, 14.5])))).toEqual([12, 13, 14, 14.5]);
  });

  it('never grows past what a piece can hold', () => {
    const wild = Array.from({ length: 30 }, (_, i) => i * 1.25 + (i % 3) * 0.25);
    expect(addLayer(kick, play(...wild)).beats).toBe(16);
  });

  it('keeps a fast roll', () => {
    expect(part(addLayer(kick, sloppy([4, 4.25, 4.5, 4.75])))).toEqual([0, 0.25, 0.5, 0.75]);
  });
});
