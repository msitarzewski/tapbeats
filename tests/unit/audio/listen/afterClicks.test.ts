import { describe, expect, it } from 'vitest';

import { findAfterClicks } from '@/audio/listen/afterClicks';
import type { ClickHit } from '@/audio/listen/afterClicks';

import { createRng } from './simulate';

type Row = readonly [seconds: number, sound: number, velocity: number];

const [POP, CLICK, BREATH, HAT] = [0, 1, 2, 3];

const toHits = (
  rows: readonly Row[],
  lumped: ReadonlyMap<number, number> = new Map(),
): ClickHit[] =>
  [...rows]
    .sort((a, b) => a[0] - b[0])
    .map(([time, voice, velocity], id) => ({
      id,
      time,
      velocity,
      voice,
      sound: lumped.get(voice) ?? voice,
    }));

const folded = (rows: readonly Row[]) => {
  const hits = toHits(rows);
  const { after } = findAfterClicks(hits);
  return hits.filter((h) => after.has(h.id)).map((h) => h.sound);
};

describe('after-clicks', () => {
  it('folds a button let go after every press', () => {
    const rng = createRng(1);
    const rows = Array.from({ length: 8 }, (_, i): Row[] => [
      [i * 0.5, CLICK, 0.8],
      [i * 0.5 + 0.075 + 0.012 * (rng.next() - 0.5) * 2, BREATH, 0.35 + 0.15 * rng.next()],
    ]).flat();
    expect(folded(rows)).toEqual(Array(8).fill(BREATH));
  });

  it('does so when both clicks sound the same, and among other sounds', () => {
    const rows = Array.from({ length: 6 }, (_, i): Row[] => [
      [i, CLICK, 0.8],
      [i + 0.08, CLICK, 0.4],
      [i + 0.5, POP, 0.9],
    ]).flat();
    expect(folded(rows)).toEqual(Array(6).fill(CLICK));
  });

  it('finds them when the press, or the release, counts as the same sound as a pop', () => {
    const rows = Array.from({ length: 6 }, (_, i): Row[] => [
      [i, CLICK, 0.8],
      [i + 0.08, BREATH, 0.4],
      [i + 0.5, POP, 0.9],
      [i + 0.75, POP, 0.7],
    ]).flat();
    for (const lumped of [CLICK, BREATH]) {
      const hits = toHits(rows, new Map([[lumped, POP]]));
      expect(findAfterClicks(hits).after.size).toBe(6);
    }
  });

  it('does not mind that some releases are too soft to hear', () => {
    const rows = Array.from({ length: 8 }, (_, i): Row[] => [
      [i, CLICK, 0.85],
      ...(i % 3 === 1 ? [] : [[i + 0.08, BREATH, 0.68] as const]),
      [i + 0.5, POP, 0.9],
    ]).flat();
    expect(folded(rows)).toHaveLength(5);
  });

  it('needs to hear it three times', () => {
    const pairs = (n: number) =>
      Array.from({ length: n }, (_, i): Row[] => [
        [i * 0.5, CLICK, 0.8],
        [i * 0.5 + 0.08, BREATH, 0.4],
      ]).flat();
    expect(folded([...pairs(2), [2, CLICK, 0.8]])).toEqual([]);
    expect(folded([...pairs(3), [2, CLICK, 0.8]])).toHaveLength(3);
  });

  it.each([140, 160, 180, 200])('leaves sixteenths at %i bpm alone', (bpm) => {
    const step = 60 / bpm / 4;
    // Kick and snare on the beats, quieter hats on every sixteenth in between
    const rows = Array.from({ length: 64 }, (_, i): Row => {
      if (i % 8 === 0) return [i * step, POP, 0.95];
      if (i % 8 === 4) return [i * step, CLICK, 0.9];
      return [i * step, HAT, i % 2 === 0 ? 0.6 : 0.4];
    });
    expect(folded(rows)).toEqual([]);
  });

  it('leaves a fast roll with accents alone', () => {
    const rows = Array.from(
      { length: 40 },
      (_, i): Row => [i * 0.09, CLICK, i % 2 === 0 ? 0.9 : 0.4],
    );
    expect(folded(rows)).toEqual([]);
  });

  it('leaves an occasional double stroke alone', () => {
    const rows = Array.from({ length: 12 }, (_, i): Row[] => [
      [i * 0.5, POP, 0.9],
      ...(i % 3 === 0 ? [[i * 0.5 + 0.09, HAT, 0.4] as const] : []),
    ]).flat();
    expect(folded(rows)).toEqual([]);
  });

  it('lets go of the idea when the second click turns up by itself', () => {
    const together = Array.from({ length: 4 }, (_, i): Row[] => [
      [i * 0.5, CLICK, 0.8],
      [i * 0.5 + 0.08, BREATH, 0.4],
    ]).flat();
    const { rules } = findAfterClicks(toHits(together));
    expect(rules.has(CLICK)).toBe(true);
    const alone = Array.from({ length: 4 }, (_, i): Row => [3.25 + i * 0.5, BREATH, 0.8]);
    // One without its click is no reason yet
    expect(findAfterClicks(toHits([[9, CLICK, 0.8]]), rules).rules.has(CLICK)).toBe(true);
    expect(findAfterClicks(toHits([...together, ...alone]), rules).rules.has(CLICK)).toBe(false);
  });
});
