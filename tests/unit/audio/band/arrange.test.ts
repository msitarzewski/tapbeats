import { describe, expect, it } from 'vitest';

import { arrange, FORM_CYCLES, variation } from '@/audio/band/arrange';
import type { ArrangeInput } from '@/audio/band/arrange';
import { beatToSlot, listen, slotToBeat } from '@/audio/band/groove';
import { assess, onsetsOf, similarity } from '@/audio/band/quality';
import type { BandPart } from '@/types/resonance';

import { drums, KIT, randomLoop } from './grooves';

const PARTS: readonly BandPart[] = ['bass', 'chords', 'lead'];
const BOOM_BAP = drums(['X.....x.X.......', '....X.......X...', 'x.x.x.x.x.x.x.x.'], 92, 0.6);
const input = (over: Partial<ArrangeInput> = {}): ArrangeInput => ({
  loop: BOOM_BAP,
  voices: KIT,
  parts: PARTS,
  seed: 1,
  rootMidi: 45,
  ...over,
});
const median = (values: number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;

describe('arrange', () => {
  it('is repeatable, and does not touch its input', () => {
    const before = JSON.stringify(input());
    expect(arrange(input())).toEqual(arrange(input()));
    expect(JSON.stringify(input())).toBe(before);
  });

  it('takes its key from the object', () => {
    expect(arrange(input({ rootMidi: 62.3 })).root).toBe(2);
    expect(arrange(input({ rootMidi: -1 })).root).toBe(11);
    expect(arrange(input({ rootMidi: NaN })).root).toBe(0);
  });

  it('returns only the requested parts, without rewriting them', () => {
    for (let seed = 0; seed < 20; seed++) {
      const full = arrange(input({ seed }));
      for (const part of PARTS) {
        const solo = arrange(input({ seed, parts: [part] }));
        expect(solo.notes.length).toBeGreaterThan(0);
        expect(solo.notes).toEqual(full.notes.filter((note) => note.part === part));
      }
    }
    expect(arrange(input({ parts: [] })).notes).toEqual([]);
  });

  it('puts off-beats where the player swings them', () => {
    const swing = 0.64;
    const loop = drums(['X.....x.X.x.....', '....X.......X...', 'xxxxxxxxxxxxxxxx'], 90, swing);
    const allowed = Array.from({ length: 17 }, (_, slot) => slotToBeat(slot, swing));
    for (let seed = 0; seed < 20; seed++) {
      for (const { beat, beats } of arrange(input({ loop, seed })).notes) {
        for (const edge of [beat, beat + beats]) {
          expect(Math.min(...allowed.map((a) => Math.abs(a - edge)))).toBeLessThan(1e-9);
        }
      }
    }
  });

  it('reads the same groove from a swung or a straight grid', () => {
    for (const swing of [0.5, 0.56, 0.62, 0.667]) {
      for (let slot = 0; slot < 16; slot++) {
        expect(beatToSlot(slotToBeat(slot, swing), swing, 16)).toBe(slot);
        expect(beatToSlot(slot / 4, swing, 16)).toBe(slot);
      }
    }
    expect(beatToSlot(4, 0.6, 16)).toBe(0);
  });

  it('survives an empty loop, no voices, and hits it cannot use', () => {
    const empty = { bpm: 100, beats: 4, swing: 0.5, hits: [] };
    expect(
      assess(input({ loop: empty, voices: [] }), arrange(input({ loop: empty, voices: [] }))),
    ).toMatchObject({ failures: [] });
    const odd = { ...empty, swing: NaN, hits: [{ beat: 0, grid: NaN, voiceId: 9, velocity: 1 }] };
    expect(arrange(input({ loop: odd })).notes.length).toBeGreaterThan(0);
  });

  it('gives a sparse player more space than a busy one', () => {
    const sparse = drums(['X.......X.......', '....X.......X...']);
    const busy = drums(['X..X..X.X..X..X.', '....X..x....X.xx', 'xxxxxxxxxxxxxxxx']);
    const density = (loop: typeof sparse): number =>
      Array.from({ length: 40 }, (_, seed) => {
        const at = input({ loop, seed });
        return assess(at, arrange(at)).density;
      }).reduce((sum, value) => sum + value / 40, 0);
    expect(listen(sparse, KIT).busy).toBeLessThan(0.2);
    expect(listen(busy, KIT).busy).toBeGreaterThan(0.8);
    expect(density(busy)).toBeGreaterThan(density(sparse) * 1.3);
  });
});

describe('variation', () => {
  it('opens with the arrangement itself and comes home every eight cycles', () => {
    const song = arrange(input());
    expect(variation(song, 0).notes).toEqual(song.notes);
    expect(variation(song, FORM_CYCLES).notes).toEqual(song.notes);
    expect(variation(song, NaN).notes).toEqual(song.notes);
  });

  it('never repeats a cycle straight away, and never stops the music', () => {
    for (let seed = 0; seed < 40; seed++) {
      const song = arrange(input({ seed }));
      for (let cycle = 1; cycle < FORM_CYCLES * 2; cycle++) {
        const now = variation(song, cycle);
        expect(now.notes.length).toBeGreaterThan(0);
        expect(now.notes).not.toEqual(variation(song, cycle - 1).notes);
      }
      for (const part of PARTS) {
        const solo = arrange(input({ seed, parts: [part] }));
        for (let cycle = 0; cycle < FORM_CYCLES; cycle++) {
          expect(variation(solo, cycle).notes.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('leaves the last beat of the form to the player', () => {
    const last = variation(arrange(input()), 7);
    expect(Math.max(...last.notes.map((n) => n.beat + n.beats))).toBeLessThanOrEqual(3);
  });
});

describe('musical quality over 600 pieces and their whole eight-cycle form', () => {
  const pieces = Array.from({ length: 60 }, (_, g) => randomLoop((g + 1) * 7919)).flatMap(
    ({ loop, voices }, g) =>
      Array.from({ length: 10 }, (_, s) =>
        input({ loop, voices, seed: s * 31 + g, rootMidi: 40 + ((g * 5 + s) % 24) }),
      ),
  );
  const songs = pieces.map((piece) => ({ piece, song: arrange(piece) }));

  it('has no wrong notes, clashes, stray bass, crowding or unsingable leaps', () => {
    const failures = songs.flatMap(({ piece, song }) =>
      Array.from({ length: FORM_CYCLES }, (_, cycle) =>
        assess(piece, variation(song, cycle), cycle === 3).failures.map(
          (failure) => `seed ${String(piece.seed)} cycle ${String(cycle)} ${failure}`,
        ),
      ).flat(),
    );
    expect(failures).toEqual([]);
  });

  it('locks bass to kick, leaves room for snare and breath, and keeps its figure', () => {
    const reports = songs.map(({ piece, song }) => assess(piece, song));
    expect(median(reports.map((r) => r.bassLock))).toBeGreaterThan(0.9);
    expect(median(reports.map((r) => r.backbeatRoom))).toBeGreaterThan(0.9);
    expect(median(reports.map((r) => r.leadRest))).toBeGreaterThan(0.3);
    expect(median(reports.map((r) => r.repetition))).toBe(1);
    expect(Math.min(...reports.map((r) => r.consonance))).toBe(1);
  });

  it('gives a new idea for a new seed, yet stays one song across its cycles', () => {
    const between: number[] = [];
    const within: number[] = [];
    songs.forEach(({ song }, index) => {
      const next = songs[index + 1];
      if (next?.piece.loop === song.source.loop) between.push(similarity(song, next.song));
      for (let cycle = 1; cycle < FORM_CYCLES; cycle++) {
        within.push(similarity(song, variation(song, cycle)));
      }
      expect(onsetsOf(song.notes, 'lead').length).toBeGreaterThan(0);
    });
    expect(median(between)).toBeLessThan(0.25);
    expect(Math.max(...between)).toBeLessThan(0.95);
    expect(median(within)).toBeGreaterThan(0.5);
  });

  it('notices bad notes, so a clean report means something', () => {
    const piece = input();
    const song = arrange(piece);
    const wrong = song.notes.map((note) =>
      note.part === 'lead' ? { ...note, midi: note.midi + 1 } : note,
    );
    expect(assess(piece, { ...song, notes: wrong }).failures.length).toBeGreaterThan(0);
    const late = song.notes.map((note) =>
      note.part === 'bass' ? { ...note, beat: note.beat + 0.77 } : note,
    );
    expect(assess(piece, { ...song, notes: late }).failures.join()).toMatch(/stray bass/);
  });
});
