import { pitchClass, SAFE_STEPS, SCALE_STEPS, segmentAt } from './harmony';
import { createRandom, pick, pickWeighted } from './random';
import { fitness, lerp } from './rhythm';

import type { Groove } from './groove';
import type { Harmony } from './harmony';
import type { Cell, SlotNote } from './rhythm';

export const LEAD_LOW = 72;
export const LEAD_HIGH = 88;

/** Every cell stops early: a singer has to breathe, and the gap is where the player is heard */
const LONG_CELLS: readonly [Cell, ...Cell[]] = [
  [
    [0, 3],
    [3, 3],
    [6, 4],
  ],
  [
    [2, 2],
    [4, 2],
    [6, 6],
  ],
  [
    [0, 6],
    [6, 2],
    [8, 4],
  ],
  [
    [0, 2],
    [2, 2],
    [6, 4],
  ],
  [
    [6, 2],
    [8, 6],
  ],
  [
    [0, 3],
    [6, 6],
  ],
  [[2, 6]],
  [
    [0, 4],
    [4, 2],
    [6, 2],
    [8, 4],
  ],
  [
    [3, 3],
    [6, 2],
    [10, 4],
  ],
  [
    [0, 2],
    [3, 3],
    [6, 2],
    [10, 3],
  ],
  [
    [2, 1],
    [3, 3],
    [6, 2],
    [8, 4],
  ],
  [
    [0, 2],
    [2, 2],
    [4, 2],
    [6, 2],
    [10, 4],
  ],
];
const SHORT_CELLS: readonly [Cell, ...Cell[]] = [
  [
    [0, 2],
    [2, 4],
  ],
  [[0, 4]],
  [[2, 4]],
  [
    [0, 3],
    [3, 3],
  ],
  [
    [2, 2],
    [4, 3],
  ],
  [
    [0, 2],
    [2, 1],
    [3, 3],
  ],
  [
    [0, 2],
    [2, 2],
    [4, 3],
  ],
];

/** Shapes a voice can carry, in steps of the five-note scale, read across the phrase */
const SHAPES: readonly [readonly number[], ...(readonly number[])[]] = [
  [0, 1, 2, 1, 1], // arch
  [0, 1, 1, 2, 3], // rising question
  [3, 2, 2, 1, 0], // sigh
  [1, 1, 2, 1, 0], // hook on a repeated note
  [2, 1, 0, 1, 2], // dip and return
  [0, 3, 2, 1, 1], // leap, then fill the gap by step
];

/** What the tune is written against */
export interface Backing {
  /** The song's regular chord figure: it decides the tune's rhythm, so the rhythm never changes */
  readonly figure: readonly SlotNote[];
  /** What is actually sounding in this cycle: it decides which pitches are safe */
  readonly bass: readonly SlotNote[];
  readonly chords: readonly SlotNote[];
}

type Role = 'call' | 'answer' | 'close';

interface Phrase {
  readonly start: number;
  readonly cell: Cell;
  readonly role: Role;
}

export type LeadTake = 'theme' | 'reply' | 'lift';

function readShape(shape: readonly number[], position: number): number {
  const place = position * (shape.length - 1);
  const index = Math.floor(place);
  const here = shape[index] ?? 0;
  return here + ((shape[index + 1] ?? here) - here) * (place - index);
}

function layOutPhrases(groove: Groove, figure: readonly SlotNote[], seed: number): Phrase[] {
  const random = createRandom(seed, 'lead-rhythm');
  // Four-beat loop: either one full-bar thought, or a half-bar call with a half-bar answer
  const isShort = groove.beats === 2 || (groove.beats === 4 && random() < 0.25 + 0.5 * groove.busy);
  const unit = isShort ? 8 : 16;
  const starts = Array.from({ length: groove.slots / unit }, (_, index) => index * unit);
  const wanted = isShort ? lerp(1.4, 2.6, groove.busy) : lerp(2, 4.2, groove.busy);
  // Off the beat, step around the chords as well as the player: talking in turn, not in unison
  const struck = new Set(figure.map((note) => note.start));
  const doubled = (option: Cell): number =>
    option.filter(([onset]) => onset % 4 !== 0 && starts.some((s) => struck.has(s + onset))).length;
  const cell = pickWeighted(
    random,
    isShort ? SHORT_CELLS : LONG_CELLS,
    (option) => fitness(option, groove, starts, wanted) * Math.exp(-0.8 * doubled(option)),
  );
  const isSpacious = random() > 0.2 + 0.6 * groove.busy;

  return starts.map((start, index): Phrase => {
    const isLast = index === starts.length - 1;
    const role = index % 2 === 0 ? 'call' : isLast ? 'close' : 'answer';
    // With room to spare, the reply is only the tail of the call: an echo rather than a second tune
    const isEcho = role !== 'call' && isSpacious && cell.length > 2;
    return { start, role, cell: isEcho ? cell.slice(-2) : cell };
  });
}

interface Moment {
  readonly start: number;
  readonly end: number;
  /** The pitch the shape asks for */
  readonly target: number;
  /** 0 = first note of its phrase */
  readonly index: number;
  readonly isEnd: boolean;
  readonly role: Role;
  readonly velocity: number;
}

const FORBIDDEN = 1e6;

/**
 * Compose the tune. Rhythm and contour repeat so the ear can hold on to them; the pitches are
 * then found all at once (shortest path) so that notes on the beat, or held, belong to the
 * chord, passing notes move by step, and leaps stay singable.
 */
export function composeLead(
  groove: Groove,
  harmony: Harmony,
  band: Backing,
  seed: number,
  take: LeadTake,
): SlotNote[] {
  const backing = [...band.bass, ...band.chords];
  const random = createRandom(seed, 'lead-shape');
  const shape = pick(random, SHAPES);
  const step = 1 + Math.floor(random() * (SHAPES.length - 1));
  const otherShape = SHAPES[(SHAPES.indexOf(shape) + step) % SHAPES.length] ?? shape;
  const tonicSteps = SAFE_STEPS[harmony.scale].map((step) => pitchClass(harmony.root + step));
  const scale = SCALE_STEPS[harmony.scale].map((step) => pitchClass(harmony.root + step));

  const pitches: number[] = [];
  const ladder: number[] = [];
  for (let midi = LEAD_LOW; midi <= LEAD_HIGH; midi++) {
    if (scale.includes(pitchClass(midi))) pitches.push(midi);
    if (tonicSteps.includes(pitchClass(midi))) ladder.push(midi);
  }
  const base = Math.floor(random() * 3) + (take === 'lift' ? 2 : 0);

  const moments: Moment[] = [];
  for (const { start, cell, role } of layOutPhrases(groove, band.figure, seed)) {
    const isReply = role !== 'call' || groove.slots <= 16;
    const contour = take === 'reply' && isReply ? otherShape : shape;
    cell.forEach(([onset, length], index) => {
      const at = start + onset;
      const position = cell.length > 1 ? index / (cell.length - 1) : 0.5;
      const rung = Math.min(ladder.length - 1, base + Math.round(readShape(contour, position)));
      moments.push({
        start: at,
        // Never hang over a chord change: re-breathe with the harmony
        end: Math.min(at + length, segmentAt(harmony, at).end),
        target: ladder[rung] ?? LEAD_LOW,
        index,
        isEnd: index === cell.length - 1,
        role,
        velocity:
          0.56 +
          (at % 4 === 0 ? 0.08 : 0) +
          (index === 0 ? 0.04 : 0) -
          (role === 'call' ? 0 : 0.05),
      });
    });
  }

  const noteCost = (moment: Moment, midi: number): number => {
    const segment = segmentAt(harmony, moment.start);
    const tone = pitchClass(midi);
    const crossesBeat = Math.ceil(moment.start / 4) * 4 < moment.end;
    const isExposed = crossesBeat || moment.end - moment.start >= 3 || moment.isEnd;
    let cost = Math.abs(midi - moment.target) * 0.55;
    if (!segment.tones.includes(tone)) {
      if (isExposed) return FORBIDDEN;
      cost += tonicSteps.includes(tone) ? 0.8 : 1.6;
    }
    // A semitone above a sounding note is the one clash that always reads as a mistake
    for (const other of backing) {
      if (other.start >= moment.end || other.end <= moment.start) continue;
      const interval = (midi - other.midi) % 12;
      if (interval === 1) return FORBIDDEN;
      if (interval === 11) cost += 1;
    }
    // Calls hang in the air; the last word comes home
    if (moment.isEnd && moment.role === 'call' && tone === harmony.root) cost += 1;
    if (moment.isEnd && moment.role === 'close') {
      cost += tone === harmony.root ? 0 : tone === segment.root ? 0.4 : 1.4;
    }
    return cost;
  };

  const moveCost = (moment: Moment, previous: Moment, from: number, to: number): number => {
    const leap = Math.abs(to - from);
    let cost = leap === 0 ? 0.9 : leap <= 4 ? 0 : leap === 5 ? 0.5 : leap === 7 ? 1.1 : leap * 0.4;
    if (leap === 6 || leap > 9) cost += 5;
    // Between phrases there is a breath, so the leap matters less
    if (moment.index === 0) return cost * 0.5;
    const passing = !segmentAt(harmony, previous.start).tones.includes(pitchClass(from));
    if (passing && (leap > 4 || leap === 0)) cost += 6;
    return cost;
  };

  // Viterbi search over the whole tune
  let costs = pitches.map(() => 0);
  const trails: number[][] = [];
  moments.forEach((moment, m) => {
    const previous = moments[m - 1];
    const trail: number[] = [];
    costs = pitches.map((to) => {
      let best = previous === undefined ? 0 : Infinity;
      let bestFrom = 0;
      if (previous !== undefined) {
        pitches.forEach((from, f) => {
          const cost = (costs[f] ?? 0) + moveCost(moment, previous, from, to);
          if (cost < best) {
            best = cost;
            bestFrom = f;
          }
        });
      }
      trail.push(bestFrom);
      return best + noteCost(moment, to);
    });
    trails.push(trail);
  });

  const notes: SlotNote[] = [];
  let state = costs.indexOf(Math.min(...costs));
  for (let m = moments.length - 1; m >= 0; m--) {
    const moment = moments[m];
    const midi = pitches[state];
    if (moment === undefined || midi === undefined) continue;
    // If the harmony leaves no good note here, a rest is the musical answer
    if (noteCost(moment, midi) < FORBIDDEN) {
      notes.push({ start: moment.start, end: moment.end, midi, velocity: moment.velocity });
    }
    state = trails[m]?.[state] ?? 0;
  }
  return notes.reverse();
}
