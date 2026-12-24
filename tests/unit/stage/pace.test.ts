import { describe, expect, it } from 'vitest';

import { Pace } from '@/stage/pace';

/** Plays `seconds` of frames whose length in ms depends on the quality; returns levels visited */
function play(pace: Pace, seconds: number, cost: (quality: number) => number): number[] {
  const seen = [pace.quality];
  for (let t = 0; t < seconds; ) {
    const elapsed = cost(pace.quality) / 1000;
    if (pace.frame(elapsed)) seen.push(pace.quality);
    t += elapsed;
  }
  return seen;
}

describe('Pace', () => {
  it('stays at the best quality while frames are quick', () => {
    expect(play(new Pace(5), 20, () => 16.7)).toEqual([0]);
  });

  it('steps down only as far as needed when drawing is the cost', () => {
    expect(play(new Pace(5), 20, (q) => [60, 42, 30, 18, 10][q] ?? 10)).toEqual([0, 1, 2, 3]);
  });

  it('reaches the cheapest quality on a very slow device', () => {
    expect(play(new Pace(5), 30, (q) => [150, 110, 85, 60, 45][q] ?? 45)).toEqual([0, 1, 2, 3, 4]);
  });

  it('steps down on a device that barely draws at all', () => {
    const cost = (q: number): number => [600, 400, 240, 150, 90][q] ?? 90;
    expect(play(new Pace(5), 60, cost)).toEqual([0, 1, 2, 3, 4]);
  });

  it('returns to the best quality for good when the browser caps the frame rate', () => {
    const pace = new Pace(5);
    expect(play(pace, 30, () => 33.4)).toEqual([0, 1, 0]);
    expect(pace.quality).toBe(0);
  });

  it('forgives a short hitch and ignores long gaps', () => {
    const pace = new Pace(5);
    play(pace, 0.5, () => 90);
    play(pace, 5, () => 16.7);
    pace.frame(30);
    pace.frame(0.5);
    expect(play(pace, 5, () => 16.7)).toEqual([0]);
  });
});
