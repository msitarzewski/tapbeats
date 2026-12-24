import { describe, expect, it } from 'vitest';

import { slotToBeat } from '@/audio/band/groove';
import { inferLoop } from '@/audio/groove/inferLoop';
import type { InferredLoop } from '@/audio/groove/inferLoop';

import { aimless, perform, SCORES } from './performances';

import type { Performance, Playing, Score } from './performances';

const scoreCalled = (name: string): Score => {
  const score = SCORES.find((s) => s.name === name);
  if (score === undefined) throw new Error(`no score called ${name}`);
  return score;
};
const wrap = (value: number, size: number): number => ((value % size) + size) % size;

interface Verdict {
  readonly tempo: boolean;
  readonly octave: boolean;
  readonly length: boolean;
  readonly downbeat: boolean;
  /** Distance from the player's own beat at the end of the performance */
  readonly phaseMs: number;
}

function judge(found: InferredLoop | null, { score, timeOf, lastBeat }: Performance): Verdict {
  if (found === null) {
    return { tempo: false, octave: false, length: false, downbeat: false, phaseMs: NaN };
  }
  const { loop, startTime } = found;
  const trueBpm = 60 / (timeOf(lastBeat) - timeOf(lastBeat - 1));
  const ratio = loop.bpm / trueBpm;
  const isTempo = Math.abs(ratio - 1) < 0.04;
  const beat = Math.round(lastBeat);
  const position = ((timeOf(beat) - startTime) * loop.bpm) / 60;
  const nearest = Math.round(position);
  // A repeated two-beat figure told as one four-beat bar plays back identically
  const isLength = loop.beats === score.beats || (score.beats === 2 && loop.beats === 4);
  // Half a beat out is a wrong downbeat too, not a large phase error
  const isOnBeat = Math.abs(position - nearest) < 0.2;
  return {
    tempo: isTempo,
    octave: Math.abs(ratio - 2) < 0.08 || Math.abs(ratio - 0.5) < 0.02,
    length: isTempo && isLength,
    downbeat: isTempo && isOnBeat && wrap(nearest - beat, Math.min(loop.beats, score.beats)) === 0,
    phaseMs: (Math.abs(position - nearest) * 60000) / loop.bpm,
  };
}

describe('inferLoop', () => {
  it('finds tempo, length, downbeat and phase across 54 free performances', () => {
    const endings: Playing['ending'][] = ['complete', 'cut', 'extra downbeat'];
    const rows = SCORES.flatMap((score, s) =>
      [1, 2, 4].map((passes, p) => {
        const performance = perform(score, {
          passes,
          seed: 40_000 + s * 10 + passes,
          driftShape: s % 2 === 0 ? 'ramp' : 'wave',
          // A single pass cut short has no knowable length
          ending: endings[passes === 1 ? (s % 2) * 2 : (s + p) % 3] ?? 'complete',
          testTaps: s % 5 === 0 ? 1 : 0,
          mistakes: s % 4 === 1 ? 0.05 : 0,
        });
        return { name: score.name, passes, ...judge(inferLoop(performance.hits), performance) };
      }),
    );
    const yes = (ok: boolean): string => (ok ? 'yes' : 'NO ');
    console.log(
      rows
        .map(
          (r) =>
            `${r.name.padEnd(26)} x${String(r.passes)}  tempo ${yes(r.tempo)}  octave error ${
              r.octave ? 'YES' : 'no '
            }  length ${yes(r.length)}  downbeat ${yes(r.downbeat)}  phase ${r.phaseMs.toFixed(0)} ms`,
        )
        .join('\n'),
    );
    const share = (from: typeof rows, key: 'tempo' | 'length' | 'downbeat'): number =>
      from.filter((row) => row[key]).length / from.length;
    expect(share(rows, 'tempo')).toBeGreaterThanOrEqual(0.9);
    expect(share(rows, 'length')).toBeGreaterThanOrEqual(0.85);
    expect(share(rows, 'downbeat')).toBeGreaterThanOrEqual(0.85);
    expect(rows.filter((row) => row.octave).length).toBeLessThanOrEqual(2);
    const phases = rows.filter((row) => row.downbeat).map((row) => row.phaseMs);
    phases.sort((a, b) => a - b);
    expect(phases[Math.floor(phases.length / 2)]).toBeLessThan(15);
    expect(phases[Math.floor(phases.length * 0.9)]).toBeLessThan(35);
  });

  it('has a loop ready, and in phase, whichever tap turns out to be the last', () => {
    const whole = perform(scoreCalled('rock'), { passes: 3, seed: 8 });
    for (let count = 26; count <= whole.hits.length; count++) {
      const hits = whole.hits.slice(0, count);
      const lastTime = hits[count - 1]!.time;
      let lastBeat = 0;
      while (whole.timeOf(lastBeat + 0.5) <= lastTime + 0.05) lastBeat += 0.5;
      const verdict = judge(inferLoop(hits), { ...whole, hits, lastBeat: Math.floor(lastBeat) });
      expect(verdict).toMatchObject({ tempo: true, length: true, downbeat: true });
      expect(verdict.phaseMs).toBeLessThan(40);
    }
  });

  it('gives the grid with the swing in it and keeps the human timing', () => {
    const { hits } = perform(scoreCalled('shuffle'), { passes: 3, seed: 5, drift: 0.01 });
    const found = inferLoop(hits);
    expect(found).not.toBeNull();
    const { loop } = found!;
    expect(loop.swing).toBeGreaterThan(0.62);
    expect(loop.swing).toBeLessThanOrEqual(0.667);
    const allowed = Array.from({ length: loop.beats * 4 }, (_, i) => slotToBeat(i, loop.swing));
    for (const hit of loop.hits) {
      expect(allowed).toContain(hit.grid);
      expect(hit.beat).toBeGreaterThanOrEqual(0);
      expect(hit.beat).toBeLessThan(loop.beats);
      const lean = wrap(hit.beat - hit.grid + loop.beats / 2, loop.beats) - loop.beats / 2;
      expect(Math.abs(lean)).toBeLessThan(0.12);
    }
    expect(loop.hits.some((hit) => hit.beat !== hit.grid)).toBe(true);
    expect(loop.hits.length).toBe(12);
  });

  it('reports the start of the latest pass, by the tempo at the end', () => {
    const performance = perform(scoreCalled('syncopated'), { passes: 4, seed: 21 });
    const found = inferLoop(performance.hits)!;
    expect(Math.abs(found.startTime - performance.timeOf(12))).toBeLessThan(0.05);
  });

  it('irons out wrong voices, missing taps and double taps', () => {
    const score = scoreCalled('rock');
    const { hits } = perform(score, { passes: 4, seed: 12, mistakes: 0.05 });
    const { loop } = inferLoop(hits)!;
    const heard = loop.hits.map((hit) => `${String(hit.grid)} ${String(hit.voiceId)}`).sort();
    const written = score.notes.map(([beat, voice]) => `${String(beat)} ${String(voice)}`).sort();
    expect(heard).toEqual(written);
  });

  it('keeps a two-bar phrase whose bars differ by a single hit', () => {
    const rock = scoreCalled('rock');
    const secondBar = rock.notes.map(([beat, voice]): [number, number] => [beat + 4, voice]);
    // The extra kick hides under a hi-hat, so only the sound tells the bars apart
    const score: Score = { ...rock, beats: 8, notes: [...rock.notes, ...secondBar, [5.5, 0]] };
    for (let seed = 1; seed <= 10; seed++) {
      const { loop } = inferLoop(perform(score, { passes: 2, seed }).hits)!;
      expect(loop.beats).toBe(8);
      const kicks = loop.hits.filter((hit) => hit.voiceId === 0).map((hit) => hit.grid);
      // An early downbeat is stored at the end of the loop, still with grid 0
      kicks.sort((a, b) => a - b);
      expect(kicks).toEqual([0, 2, 2.5, 4, 5.5, 6, 6.5]);
    }
  });

  it('starts afresh after a long silence', () => {
    const old = perform(scoreCalled('shuffle'), { passes: 1, seed: 3 }).hits;
    const next = perform(scoreCalled('rock'), { passes: 2, seed: 4 }).hits;
    const later = next.map((hit) => ({ ...hit, time: hit.time + 20 }));
    expect(inferLoop([...old, ...later])).toEqual(inferLoop(later));
  });

  it('stays silent about too few taps', () => {
    const { hits } = perform(scoreCalled('rock'), { passes: 1, seed: 1 });
    expect(inferLoop([])).toBeNull();
    expect(inferLoop(hits.slice(0, 3))).toBeNull();
    expect(inferLoop(Array.from({ length: 6 }, () => ({ ...hits[0]! })))).toBeNull();
    expect(inferLoop(Array.from({ length: 6 }, () => ({ ...hits[0]!, time: NaN })))).toBeNull();
  });

  it('seldom believes in a loop when there is none', () => {
    const believed = (count: number): number =>
      Array.from({ length: 60 }, (_, i) => inferLoop(aimless(i * 31 + count, count))).filter(
        (found) => (found?.confidence ?? 0) >= 0.35,
      ).length / 60;
    // Four to eight taps do line up by luck now and then, and nothing can tell those apart
    expect(believed(5)).toBeLessThan(0.25);
    expect(believed(12)).toBeLessThan(0.15);
    expect(believed(24)).toBeLessThan(0.05);
  });

  it('is pure', () => {
    const { hits } = perform(scoreCalled('boom bap'), { passes: 2, seed: 6 });
    const before = JSON.stringify(hits);
    expect(inferLoop(hits)).toEqual(inferLoop(hits));
    expect(JSON.stringify(hits)).toBe(before);
  });
});

describe('long playing', () => {
  it('still knows where the bar starts after a minute or more', () => {
    let right = 0;
    const scores = SCORES.filter((score) => score.beats === 4).slice(0, 12);
    for (const [i, score] of scores.entries()) {
      const passes = Math.ceil((70 * score.bpm) / 60 / score.beats);
      const played = perform(score, { passes, seed: 900 + i, driftShape: 'wave' });
      const found = inferLoop(played.hits);
      if (found === null) continue;
      // Distance from the reported beat 0 to the nearest true downbeat
      let nearest = Infinity;
      for (let pass = 0; pass <= passes; pass++) {
        nearest = Math.min(nearest, Math.abs(played.timeOf(pass * score.beats) - found.startTime));
      }
      if (nearest < 0.12) right++;
    }
    console.info(`long playing: downbeat right in ${String(right)} of ${String(scores.length)}`);
    expect(right).toBeGreaterThanOrEqual(scores.length - 2);
  });
});
