import type { Arrangement, Voice } from '@/types/resonance';

import { createRandom, pick, pickWeighted } from './random';

import type { Groove } from './groove';
import type { Random } from './random';

export type Scale = Arrangement['scale'];

/** Semitones above the key note; the first tone is the chord's root */
interface Chord {
  readonly tones: readonly [number, number, number, ...number[]];
}

/** A chord with its place in the loop. Pitch classes are absolute (0 = C). */
export interface Segment {
  /** Sixteenths from the loop start */
  readonly start: number;
  readonly end: number;
  readonly root: number;
  /** Every pitch class that belongs to the chord, root first */
  readonly tones: readonly number[];
}

export interface Harmony {
  readonly root: number;
  readonly scale: Scale;
  readonly segments: readonly [Segment, ...Segment[]];
}

export const SCALE_STEPS: Record<Scale, readonly number[]> = {
  minor: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  pentatonic: [0, 3, 5, 7, 10],
};

/** The five notes that sit well over every chord of the key: the tune lives here */
export const SAFE_STEPS: Record<Scale, readonly number[]> = {
  minor: [0, 3, 5, 7, 10],
  major: [0, 2, 4, 7, 9],
  dorian: [0, 3, 5, 7, 10],
  pentatonic: [0, 3, 5, 7, 10],
};

const chord = (...tones: Chord['tones']): Chord => ({ tones });

const MINOR = {
  i: chord(0, 3, 7, 10),
  III: chord(3, 7, 10, 2),
  iv: chord(5, 8, 0, 3),
  v: chord(7, 10, 2, 5),
  VI: chord(8, 0, 3, 7),
  VII: chord(10, 2, 5),
};
const MAJOR = {
  I: chord(0, 4, 7),
  ii: chord(2, 5, 9, 0),
  iii: chord(4, 7, 11, 2),
  IV: chord(5, 9, 0, 4),
  V: chord(7, 11, 2),
  vi: chord(9, 0, 4, 7),
};
const DORIAN = {
  i: chord(0, 3, 7, 10),
  ii: chord(2, 5, 9, 0),
  III: chord(3, 7, 10),
  IV: chord(5, 9, 0, 3),
  VII: chord(10, 2, 5),
};
// Pentatonic harmony has no semitones to lean on, so its chords are open fourths and fifths
const OPEN = {
  i: chord(0, 3, 7, 10),
  III: chord(3, 7, 10),
  iv: chord(5, 10, 0, 3),
  v: chord(7, 0, 5, 10),
  VII: chord(10, 3, 5, 0),
};

type Progressions = readonly [readonly Chord[], ...(readonly Chord[])[]];
interface Book {
  readonly one: Progressions;
  readonly two: Progressions;
  readonly four: Progressions;
}

/** Every progression starts at home, and its last chord wants to go back there when the loop turns over */
const BOOK: Record<Scale, Book> = {
  minor: {
    one: [[MINOR.i]],
    two: [
      [MINOR.i, MINOR.VI],
      [MINOR.i, MINOR.iv],
      [MINOR.i, MINOR.VII],
      [MINOR.i, MINOR.v],
    ],
    four: [
      [MINOR.i, MINOR.VI, MINOR.III, MINOR.VII],
      [MINOR.i, MINOR.iv, MINOR.VI, MINOR.v],
      [MINOR.i, MINOR.VII, MINOR.VI, MINOR.VII],
      [MINOR.i, MINOR.III, MINOR.iv, MINOR.v],
    ],
  },
  major: {
    one: [[MAJOR.I]],
    two: [
      [MAJOR.I, MAJOR.IV],
      [MAJOR.I, MAJOR.vi],
      [MAJOR.I, MAJOR.ii],
      [MAJOR.I, MAJOR.V],
    ],
    four: [
      [MAJOR.I, MAJOR.V, MAJOR.vi, MAJOR.IV],
      [MAJOR.I, MAJOR.vi, MAJOR.ii, MAJOR.V],
      [MAJOR.I, MAJOR.iii, MAJOR.IV, MAJOR.V],
      [MAJOR.I, MAJOR.IV, MAJOR.vi, MAJOR.V],
    ],
  },
  dorian: {
    one: [[DORIAN.i]],
    two: [
      [DORIAN.i, DORIAN.IV],
      [DORIAN.i, DORIAN.ii],
      [DORIAN.i, DORIAN.VII],
    ],
    four: [
      [DORIAN.i, DORIAN.IV, DORIAN.VII, DORIAN.IV],
      [DORIAN.i, DORIAN.ii, DORIAN.III, DORIAN.IV],
      [DORIAN.i, DORIAN.III, DORIAN.VII, DORIAN.IV],
    ],
  },
  pentatonic: {
    one: [[OPEN.i]],
    two: [
      [OPEN.i, OPEN.VII],
      [OPEN.i, OPEN.III],
      [OPEN.i, OPEN.iv],
    ],
    four: [
      [OPEN.i, OPEN.III, OPEN.iv, OPEN.VII],
      [OPEN.i, OPEN.VII, OPEN.iv, OPEN.v],
      [OPEN.i, OPEN.iv, OPEN.III, OPEN.v],
    ],
  },
};

export const pitchClass = (midi: number): number => ((Math.round(midi) % 12) + 12) % 12;

/** Bright, long-ringing objects suggest a brighter key; wood and card suggest an earthier one */
function chooseScale(random: Random, voices: readonly Voice[]): Scale {
  const bright = voices.filter((voice) =>
    ['metal', 'glass', 'ceramic'].includes(voice.body.material.kind),
  ).length;
  const shine = voices.length > 0 ? bright / voices.length : 0;
  const weights: Record<Scale, number> = {
    minor: 0.34 - 0.14 * shine,
    pentatonic: 0.26 - 0.06 * shine,
    dorian: 0.22,
    major: 0.18 + 0.2 * shine,
  };
  return pickWeighted(random, ['minor', 'pentatonic', 'dorian', 'major'], (s) => weights[s]);
}

/**
 * Harmonic rhythm follows the player: about one chord a bar, holding longer under a sparse
 * groove. A loop too short for a journey stays on one chord and lets the rhythm speak.
 */
function countChords(random: Random, groove: Groove): 1 | 2 | 4 {
  if (groove.beats === 2) return 1;
  if (groove.beats === 4) return random() < 0.35 + 0.35 * groove.busy ? 2 : 1;
  if (groove.beats === 8) return 2;
  return random() < 0.3 * (1 - groove.busy) ? 2 : 4;
}

export function planHarmony(
  groove: Groove,
  voices: readonly Voice[],
  seed: number,
  rootMidi: number,
): Harmony {
  const random = createRandom(seed, 'harmony');
  const root = Number.isFinite(rootMidi) ? pitchClass(rootMidi) : 0;
  const scale = chooseScale(random, voices);
  const book = BOOK[scale];
  const count = countChords(random, groove);
  const chords = pick(random, count === 1 ? book.one : count === 2 ? book.two : book.four);
  const length = groove.slots / chords.length;
  const place = ({ tones }: Chord, index: number): Segment => ({
    start: index * length,
    end: (index + 1) * length,
    root: pitchClass(root + tones[0]),
    tones: tones.map((tone) => pitchClass(root + tone)),
  });
  const [first = MINOR.i, ...rest] = chords;
  return {
    root,
    scale,
    segments: [place(first, 0), ...rest.map((c, index) => place(c, index + 1))],
  };
}

export function segmentAt(harmony: Harmony, slot: number): Segment {
  return (
    harmony.segments.find((segment) => slot >= segment.start && slot < segment.end) ??
    harmony.segments[0]
  );
}
