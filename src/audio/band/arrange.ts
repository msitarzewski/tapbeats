import type { Arrangement, BandNote, BandPart, Loop, Voice } from '@/types/resonance';

import { listen, slotToBeat } from './groove';
import { pitchClass, planHarmony, SCALE_STEPS, segmentAt } from './harmony';
import { composeLead } from './lead';
import { createRandom, pick, pickWeighted } from './random';
import { fitness, lerp } from './rhythm';

import type { Groove } from './groove';
import type { Harmony, Segment } from './harmony';
import type { Cell, SlotNote } from './rhythm';

export interface ArrangeInput {
  readonly loop: Loop;
  readonly voices: readonly Voice[];
  readonly parts: readonly BandPart[];
  readonly seed: number;
  /** The object's own strongest resonance; only its pitch class is used */
  readonly rootMidi: number;
}

/** An arrangement that remembers what it was written for, so the band can develop it later */
export interface BandArrangement extends Arrangement {
  readonly source: ArrangeInput;
}

/** Cycles before the band's form comes round again */
export const FORM_CYCLES = 8;

const BASS_LOW = 31;
const BASS_HIGH = 52;
const CHORD_LOW = 54;
const CHORD_HIGH = 71;

interface Score {
  readonly groove: Groove;
  readonly harmony: Harmony;
  readonly bass: readonly SlotNote[];
  readonly chords: readonly SlotNote[];
}

/** Put a pitch class in the octave around the key note, so the bass line moves by the short way */
function bassPitch(harmony: Harmony, tone: number): number {
  const tonic = BASS_LOW + pitchClass(harmony.root - BASS_LOW);
  const up = pitchClass(tone - tonic);
  const midi = up > 6 ? tonic + up - 12 : tonic + up;
  return midi < BASS_LOW - 3 ? midi + 12 : midi;
}

/**
 * Bass: play with the player's low voice and nowhere else, so kick and bass sound like one
 * instrument. Notes stop at the backbeat to leave the snare its air. Pitches are plain: root
 * first, then fifth or octave for lift, and sometimes a step into the next chord.
 */
function writeBass(groove: Groove, harmony: Harmony, seed: number): SlotNote[] {
  const random = createRandom(seed, 'bass');
  const style = pick(random, ['root', 'octave', 'fifth', 'drop']);
  const isShort = random() < 0.35 + 0.3 * groove.busy;
  const hasPickup = random() < 0.25 + 0.4 * groove.busy;
  const perBar = Math.round((lerp(1.6, 5, groove.busy) * groove.bar) / 16);

  // The strongest low hits of each bar, never two sixteenths in a row
  const onsets: number[] = [];
  for (let barStart = 0; barStart < groove.slots; barStart += groove.bar) {
    const weigh = (slot: number): number =>
      (groove.low[slot] ?? 0) + (slot % 8 === 0 ? 0.4 : slot % 2 === 0 ? 0.1 : 0);
    const candidates = Array.from({ length: groove.bar }, (_, i) => barStart + i)
      .filter((slot) => (groove.low[slot] ?? 0) > 0)
      .sort((a, b) => weigh(b) - weigh(a) || a - b);
    const chosen: number[] = [];
    for (const slot of candidates) {
      if (chosen.length >= Math.max(1, perBar)) break;
      if (chosen.every((other) => Math.abs(other - slot) > 1)) chosen.push(slot);
    }
    onsets.push(...chosen);
  }
  // A new chord needs its root even when the player leaves the downbeat empty
  for (const { start } of harmony.segments) {
    if (!onsets.some((slot) => slot >= start && slot <= start + 2)) onsets.push(start);
  }
  onsets.sort((a, b) => a - b);

  const notes: SlotNote[] = [];
  onsets.forEach((slot, index) => {
    const segment = segmentAt(harmony, slot);
    const root = bassPitch(harmony, segment.root);
    const fifth = pitchClass(segment.root + 7);
    const step = onsets.filter((other) => other >= segment.start && other < slot).length;
    let midi = root;
    if (step > 0) {
      const isOffbeat = slot % 4 !== 0;
      if (style === 'octave' && isOffbeat && root + 12 <= BASS_HIGH) midi = root + 12;
      if (style === 'fifth' && step % 2 === 1 && segment.tones.includes(fifth)) midi = root + 7;
      if (style === 'drop' && step % 2 === 1 && segment.tones.includes(fifth)) {
        midi = root - 5 >= BASS_LOW - 3 ? root - 5 : root + 7;
      }
    }
    let end = Math.min(onsets[index + 1] ?? segment.end, segment.end, slot + (isShort ? 3 : 8));
    for (let s = slot + 1; s < end; s++) if ((groove.back[s] ?? 0) > 0) end = s;
    const velocity = 0.55 + 0.3 * (groove.low[slot] ?? 0) + (step === 0 ? 0.05 : 0);
    notes.push({ start: slot, end, midi, velocity: Math.min(0.95, velocity) });
  });

  if (!hasPickup) return notes;
  const scale = SCALE_STEPS[harmony.scale].map((s) => pitchClass(harmony.root + s));
  harmony.segments.forEach((segment, index) => {
    const next = harmony.segments[(index + 1) % harmony.segments.length];
    const slot = segment.end - 2;
    if (next === undefined || next.root === segment.root || (groove.back[slot] ?? 0) > 0) return;
    if (notes.some((note) => note.start >= slot - 1 && note.start < segment.end)) return;
    const goal = bassPitch(harmony, next.root);
    const side = bassPitch(harmony, segment.root) < goal ? -1 : 1;
    const step = [side * 2, side, -side * 2, -side].find((s) => {
      const tone = pitchClass(goal + s);
      // In the key, and not a semitone under a chord note that is still ringing
      return scale.includes(tone) && !segment.tones.includes(pitchClass(tone + 1));
    });
    if (step === undefined || goal + step < BASS_LOW - 3) return;
    const held = notes.findIndex((note) => note.start < slot && note.end > slot);
    const cut = notes[held];
    if (cut !== undefined) notes[held] = { ...cut, end: slot };
    notes.push({ start: slot, end: segment.end, midi: goal + step, velocity: 0.5 });
  });
  return notes.sort((a, b) => a.start - b.start);
}

const HELD: Cell = [[0, 14]];
const BAR_CELLS: readonly [Cell, ...Cell[]] = [
  HELD,
  [
    [0, 3],
    [6, 5],
  ], // charleston
  [
    [6, 3],
    [14, 2],
  ], // answers straight after the backbeat
  [[2, 9]], // breathes in once the kick has spoken
  [
    [0, 4],
    [10, 5],
  ], // push into beat 4
  [
    [2, 2],
    [6, 2],
    [10, 2],
    [14, 2],
  ], // off-beat lift
  [
    [0, 2],
    [3, 2],
    [6, 5],
  ], // tresillo
  [
    [2, 2],
    [6, 3],
    [14, 2],
  ],
  [
    [0, 2],
    [7, 2],
    [10, 4],
  ],
];
const HALF_CELLS: readonly [Cell, ...Cell[]] = [
  [[0, 7]],
  [
    [2, 2],
    [6, 2],
  ],
  [
    [0, 3],
    [3, 4],
  ],
  [[2, 5]],
  [[6, 2]],
];

/** Close voicings of a chord inside the middle register, never a semitone apart */
function voicings(segment: Segment, size: number): number[][] {
  // The bass owns the root: chords speak the third first, then seventh and fifth
  const [root = 0, third = 0, fifth = 0, seventh] = segment.tones;
  const colours =
    seventh === undefined
      ? [[root, third, fifth].slice(size === 2 ? 1 : 0)]
      : size === 2
        ? [[third, seventh]]
        : [
            [third, fifth, seventh],
            [root, third, seventh],
            [root, third, fifth],
          ];
  const found: number[][] = [];
  for (const colour of colours) {
    for (let inversion = 0; inversion < colour.length; inversion++) {
      for (let bottom = CHORD_LOW; bottom <= CHORD_HIGH; bottom++) {
        const order = [...colour.slice(inversion), ...colour.slice(0, inversion)];
        if (pitchClass(bottom) !== order[0]) continue;
        const stack = [bottom];
        for (const tone of order.slice(1)) {
          const below = stack[stack.length - 1] ?? bottom;
          stack.push(below + (pitchClass(tone - below) || 12));
        }
        const isInRange = (stack[stack.length - 1] ?? 0) <= CHORD_HIGH;
        const isClear = stack.every((note, i) => i === 0 || note - (stack[i - 1] ?? 0) > 1);
        if (isInRange && isClear) found.push(stack);
      }
    }
  }
  return found;
}

const travel = (from: readonly number[], to: readonly number[]): number =>
  to.reduce((sum, note, i) => sum + Math.abs(note - (from[i] ?? note)), 0);

/**
 * Voice leading: choose the set of voicings whose hands move least all the way round the loop,
 * including the join from the last chord back to the first.
 */
function leadVoices(harmony: Harmony, size: number, centre: number): number[][] {
  const options = harmony.segments.map((segment) => voicings(segment, size));
  let best: number[][] = [];
  let bestCost = Infinity;
  for (const first of options[0] ?? []) {
    let paths = [{ path: [first], cost: 0 }];
    for (const choices of options.slice(1)) {
      paths = choices.map((voicing) => {
        let winner = { path: [voicing], cost: Infinity };
        for (const { path, cost } of paths) {
          const total = cost + travel(path[path.length - 1] ?? voicing, voicing);
          if (total < winner.cost) winner = { path: [...path, voicing], cost: total };
        }
        return winner;
      });
    }
    for (const { path, cost } of paths) {
      const drift = path.reduce((sum, v) => sum + Math.abs((v[1] ?? centre) - centre), 0);
      const total = cost + travel(path[path.length - 1] ?? first, first) + drift * 0.6;
      if (total < bestCost) {
        best = path;
        bestCost = total;
      }
    }
  }
  return best;
}

/**
 * Chords: one rhythmic figure, chosen because it falls in the player's gaps, repeated every bar
 * so it becomes part of the groove. Held chords let go before the bar line to breathe.
 */
function writeChords(groove: Groove, harmony: Harmony, seed: number): SlotNote[] {
  const random = createRandom(seed, 'chords');
  const size = random() < 0.15 + 0.35 * groove.busy ? 2 : 3;
  const voiced = leadVoices(harmony, size, 60 + Math.floor(random() * 5));
  const starts = Array.from({ length: groove.slots / groove.bar }, (_, i) => i * groove.bar);
  const wanted = groove.bar === 8 ? lerp(1, 1.8, groove.busy) : lerp(1, 3, groove.busy);
  const cell = pickWeighted(random, groove.bar === 8 ? HALF_CELLS : BAR_CELLS, (option) =>
    fitness(option, groove, starts, wanted),
  );

  const strikes: { start: number; end: number }[] = [];
  for (const barStart of starts) {
    for (const [onset, length] of cell) {
      const start = barStart + onset;
      strikes.push({ start, end: Math.min(start + length, segmentAt(harmony, start).end) });
    }
  }
  // Every chord must be heard, even when the figure happens to skip it
  for (const { start, end } of harmony.segments) {
    if (strikes.some((s) => s.start >= start && s.start < start + 8)) continue;
    const next = Math.min(end - 1, ...strikes.filter((s) => s.start > start).map((s) => s.start));
    strikes.push({ start, end: Math.min(next, start + 6) });
  }
  strikes.sort((a, b) => a.start - b.start);

  return strikes.flatMap(({ start, end }) => {
    const voicing = voiced[harmony.segments.indexOf(segmentAt(harmony, start))] ?? [];
    const isCovered = (groove.all[start] ?? 0) > 0;
    const velocity = (end - start > 6 ? 0.42 : 0.5) - (isCovered ? 0.05 : 0);
    // The top note carries the line, so it is touched a little harder
    return voicing.map((midi, i) => ({
      start,
      end,
      midi,
      velocity: velocity + (i === voicing.length - 1 ? 0.05 : 0),
    }));
  });
}

function compose(input: ArrangeInput): Score {
  const groove = listen(input.loop, input.voices);
  const harmony = planHarmony(groove, input.voices, input.seed, input.rootMidi);
  return {
    groove,
    harmony,
    bass: writeBass(groove, harmony, input.seed),
    chords: writeChords(groove, harmony, input.seed),
  };
}

function publish(
  { groove, harmony }: Score,
  parts: readonly BandPart[],
  tracks: Record<BandPart, readonly SlotNote[]>,
): Arrangement {
  const notes: BandNote[] = [];
  for (const part of ['bass', 'chords', 'lead'] as const) {
    if (!parts.includes(part)) continue;
    for (const { start, end, midi, velocity } of tracks[part]) {
      // Put the player's swing back
      const beat = slotToBeat(start, groove.swing);
      const beats = slotToBeat(end, groove.swing) - beat;
      notes.push({ part, beat, beats, midi, velocity: Math.min(1, Math.max(0.05, velocity)) });
    }
  }
  notes.sort((a, b) => a.beat - b.beat || a.midi - b.midi);
  return { root: harmony.root, scale: harmony.scale, notes };
}

/**
 * A band that has listened to the player. Pure and repeatable: the same loop and seed always give
 * the same music, which is what lets a link carry a whole piece. All three parts are always
 * composed together, then the ones asked for are returned, so muting one never rewrites another.
 */
export function arrange(input: ArrangeInput): BandArrangement {
  const score = compose(input);
  const { groove, harmony, bass, chords } = score;
  const lead = composeLead(groove, harmony, { figure: chords, bass, chords }, input.seed, 'theme');
  return { ...publish(score, input.parts, { bass, chords, lead }), source: input };
}

/** Two quickening bass notes over the last beat, falling back into the downbeat */
function fillBass(score: Score): SlotNote[] {
  const { groove, harmony, bass } = score;
  const start = groove.slots - 4;
  const segment = segmentAt(harmony, start);
  const root = bassPitch(harmony, segment.root);
  const lift = segment.tones.includes(pitchClass(segment.root + 7)) ? root + 7 : root + 12;
  const fifth = lift <= BASS_HIGH ? lift : lift - 12;
  // In a two-beat loop the fill is half the music, so only the first note goes before it
  const lastBar = groove.slots - groove.bar;
  const kept = bass
    .filter((note) => note.start < start - 1)
    .filter((_, index, before) => {
      const earlier = before.slice(0, index).filter((other) => other.start >= lastBar).length;
      return earlier < (groove.beats === 2 ? 1 : 4);
    })
    .map((note) => ({ ...note, end: Math.min(note.end, start) }));
  return [
    ...kept,
    { start, end: start + 2, midi: root, velocity: 0.68 },
    { start: start + 2, end: start + 4, midi: fifth, velocity: 0.76 },
  ];
}

/** Repeat the last chord in rising eighths under the end of the build */
function buildChords(score: Score): SlotNote[] {
  const { groove, harmony, chords } = score;
  const from = groove.slots - Math.min(8, groove.slots / 2);
  const segment = segmentAt(harmony, groove.slots - 1);
  const sample = chords.filter((note) => note.start >= segment.start);
  const voicing = [...new Set(sample.map((note) => note.midi))];
  const start = Math.max(from, segment.start);
  const kept = chords
    .filter((note) => note.start < start)
    .map((note) => ({ ...note, end: Math.min(note.end, start) }));
  for (let slot = start; slot < groove.slots; slot += 2) {
    const velocity = lerp(0.36, 0.64, (slot - start) / (groove.slots - start));
    for (const midi of voicing) kept.push({ start: slot, end: slot + 2, midi, velocity });
  }
  return kept;
}

const louder = (notes: readonly SlotNote[], amount: number): SlotNote[] =>
  notes.map((note) => ({ ...note, velocity: note.velocity * amount }));

/**
 * The band over time. Eight cycles make one form: state the idea, answer it, say it again, fill;
 * drop out, come back, build, turn around. The groove and harmony never change, only who is
 * talking, so it stays the same song. Cycle 0 is the arrangement itself.
 */
export function variation({ source: input }: BandArrangement, cycle: number): Arrangement {
  const form = Number.isFinite(cycle) ? Math.max(0, Math.floor(cycle)) : 0;
  const position = form % FORM_CYCLES;
  const round = Math.floor(form / FORM_CYCLES);
  const score = compose(input);
  const { groove, harmony, bass, chords } = score;
  const has = (part: BandPart): boolean => input.parts.includes(part);
  const tune = (
    take: 'theme' | 'reply' | 'lift',
    under: readonly SlotNote[] = chords,
    low: readonly SlotNote[] = bass,
  ): SlotNote[] => {
    const band = { figure: chords, bass: low, chords: under };
    const written = composeLead(groove, harmony, band, input.seed, take);
    if (take !== 'reply') return written;
    // A reply that comes out the same as the call is no reply: say it higher instead
    const theme = composeLead(groove, harmony, band, input.seed, 'theme');
    const isSame = written.every((note, index) => note.midi === theme[index]?.midi);
    return isSame ? composeLead(groove, harmony, band, input.seed, 'lift') : written;
  };
  // Never take the music away altogether: only drop a part when another carries on
  const canDrop = input.parts.length > 1;

  switch (position) {
    case 1:
      return publish(score, input.parts, { bass, chords, lead: tune('reply') });
    case 3: {
      const low = fillBass(score);
      return publish(score, input.parts, {
        bass: low,
        chords,
        lead: tune('reply', chords, low),
      });
    }
    case 4: {
      // Breakdown: the player and one or two voices. Which one leaves alternates each time round.
      const isBassOut = canDrop && has('bass') && (input.seed + round) % 2 === 0;
      const isChordsOut = canDrop && has('chords') && !isBassOut;
      const anchors = harmony.segments.map(({ start, end }) =>
        bass.find((note) => note.start >= start && note.start < end),
      );
      return publish(score, input.parts, {
        bass: isBassOut ? [] : bass.filter((n) => isChordsOut || anchors.includes(n)),
        chords: isChordsOut ? [] : louder(chords, 0.85),
        // The tune thins to its first phrase, unless it is the only one left to listen to
        lead: tune('theme').filter((note) => !canDrop || note.start < groove.slots / 2),
      });
    }
    case 5:
      return publish(score, input.parts, { bass, chords, lead: tune('reply') });
    case 6: {
      const rising = buildChords(score);
      return publish(score, input.parts, {
        bass: louder(bass, 1.06),
        chords: rising,
        lead: louder(tune('lift', rising), 1.08),
      });
    }
    case 7: {
      // Turnaround: everyone lands together, then the last beat belongs to the player
      const edge = groove.slots - 4;
      const clear = (notes: readonly SlotNote[]): SlotNote[] =>
        notes
          .filter((note) => note.start < edge)
          .map((note) => ({ ...note, end: Math.min(note.end, edge) }));
      return publish(score, input.parts, {
        bass: clear(bass),
        chords: clear(chords),
        lead: clear(tune('lift')),
      });
    }
    default:
      return publish(score, input.parts, { bass, chords, lead: tune('theme') });
  }
}

/** The chords behind an arrangement, in beats: for the checks in `quality.ts` and for display */
export function harmonyOf(
  input: ArrangeInput,
): { beat: number; root: number; tones: readonly number[] }[] {
  const { harmony } = compose(input);
  return harmony.segments.map(({ start, root, tones }) => ({ beat: start / 4, root, tones }));
}
