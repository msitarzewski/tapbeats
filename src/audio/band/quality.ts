import type { Arrangement, BandNote, BandPart } from '@/types/resonance';

import { harmonyOf } from './arrange';
import { listen, normaliseBeats, slotToBeat } from './groove';
import { pitchClass, SCALE_STEPS } from './harmony';

import type { ArrangeInput } from './arrange';

/** Objective checks a musician would make by ear, measured on the finished notes */
export interface QualityReport {
  /** Anything here is a wrong note, not a matter of taste */
  readonly failures: readonly string[];
  /** Share of notes sounding on a beat that belong to the chord */
  readonly consonance: number;
  /** Share of bass notes that land with the player's low voice */
  readonly bassLock: number;
  /** Share of the player's backbeats the bass keeps clear of */
  readonly backbeatRoom: number;
  /** Share of the loop in which the tune is silent */
  readonly leadRest: number;
  /** Onsets per beat (a chord counts once) */
  readonly density: number;
  /** Share of later bars whose chord rhythm matches the first */
  readonly repetition: number;
}

const RANGES: Record<BandPart, readonly [number, number]> = {
  bass: [28, 54],
  chords: [54, 71],
  lead: [72, 88],
};
const MAX_ONSETS_PER_BEAT: Record<BandPart, number> = { bass: 1.5, chords: 2, lead: 1.5 };
const EPSILON = 1e-6;

const endOf = (note: BandNote): number => note.beat + note.beats;
const soundsAt = (note: BandNote, beat: number): boolean =>
  note.beat <= beat + EPSILON && endOf(note) > beat + EPSILON;
const ratio = (part: number, whole: number, empty = 1): number =>
  whole === 0 ? empty : part / whole;

export function onsetsOf(notes: readonly BandNote[], part: BandPart): number[] {
  const beats = notes.filter((note) => note.part === part).map((note) => note.beat);
  return [...new Set(beats)].sort((a, b) => a - b);
}

/** `isFill` relaxes only the bass/kick rule, because a fill is the bass speaking for itself */
export function assess(
  input: ArrangeInput,
  { notes, root, scale }: Arrangement,
  isFill = false,
): QualityReport {
  const failures: string[] = [];
  const beats = normaliseBeats(input.loop.beats);
  const groove = listen(input.loop, input.voices);
  const chords = harmonyOf(input);
  const chordAt = (beat: number): (typeof chords)[number] | undefined =>
    chords.filter((chord) => chord.beat <= beat + EPSILON).pop();
  const inScale = SCALE_STEPS[scale].map((step) => pitchClass(root + step));
  const describe = (note: BandNote): string =>
    `${note.part} ${String(note.midi)} at ${note.beat.toFixed(2)}`;

  for (const note of notes) {
    const [low, high] = RANGES[note.part];
    if (note.midi < low || note.midi > high) failures.push(`range: ${describe(note)}`);
    if (!inScale.includes(pitchClass(note.midi))) failures.push(`scale: ${describe(note)}`);
    if (!(note.beat >= 0 && note.beats > 0 && endOf(note) <= beats + EPSILON)) {
      failures.push(`bounds: ${describe(note)}`);
    }
    if (!(note.velocity > 0 && note.velocity <= 1)) failures.push(`velocity: ${describe(note)}`);
  }

  let onBeat = 0;
  let consonant = 0;
  for (let beat = 0; beat < beats; beat++) {
    for (const note of notes.filter((n) => soundsAt(n, beat))) {
      onBeat++;
      if (chordAt(beat)?.tones.includes(pitchClass(note.midi)) === true) consonant++;
      else failures.push(`strong beat dissonance: ${describe(note)}`);
    }
  }

  notes.forEach((a, index) => {
    for (const b of notes.slice(index + 1)) {
      const overlap = Math.min(endOf(a), endOf(b)) - Math.max(a.beat, b.beat);
      if (overlap <= EPSILON) continue;
      if (a.midi === b.midi) failures.push(`unison: ${describe(a)} / ${describe(b)}`);
      const [low, high] = a.midi < b.midi ? [a, b] : [b, a];
      const isMinorNinth = (high.midi - low.midi) % 12 === 1;
      if (isMinorNinth && overlap >= 0.5)
        failures.push(`clash: ${describe(low)} / ${describe(high)}`);
    }
  });

  for (const part of ['bass', 'chords', 'lead'] as const) {
    const count = onsetsOf(notes, part).length;
    // A two-beat loop may always hold two notes, however slow its limit
    if (count > Math.max(2, MAX_ONSETS_PER_BEAT[part] * beats)) {
      failures.push(`density: ${part} has ${String(count)} onsets`);
    }
  }

  const lowBeats = groove.low.flatMap((v, slot) => (v > 0 ? [slotToBeat(slot, groove.swing)] : []));
  const isNear = (list: readonly number[], beat: number): boolean =>
    list.some((other) => Math.abs(other - beat) < 1e-3);
  const bass = notes.filter((note) => note.part === 'bass');
  const locked = bass.filter((note) => isNear(lowBeats, note.beat));
  const chordEdges = [...chords.map((chord) => chord.beat), beats];
  for (const note of bass) {
    // Off the kick, the bass may only state a new chord or lead into one
    const isAnchor = isNear(chordEdges, note.beat);
    const isPickup = chordEdges.some((edge) => edge > note.beat && edge - note.beat <= 0.5 + 1e-3);
    if (!isFill && !locked.includes(note) && !isAnchor && !isPickup) {
      failures.push(`stray bass: ${describe(note)}`);
    }
  }

  const backbeats = groove.back.flatMap((v, slot) =>
    v > 0 ? [slotToBeat(slot, groove.swing)] : [],
  );
  const clear = backbeats.filter((beat) => !bass.some((note) => soundsAt(note, beat)));

  const lead = notes.filter((note) => note.part === 'lead');
  lead.forEach((note, index) => {
    const next = lead[index + 1];
    if (next === undefined) return;
    if (next.beat < endOf(note) - EPSILON) failures.push(`lead overlaps: ${describe(note)}`);
    if (Math.abs(next.midi - note.midi) > 12) failures.push(`unsingable leap: ${describe(note)}`);
  });
  const sung = lead.reduce((sum, note) => sum + note.beats, 0);

  const bar = groove.bar / 4;
  const bars = Array.from({ length: beats / bar }, (_, index) =>
    onsetsOf(notes, 'chords')
      .filter((beat) => beat >= index * bar - EPSILON && beat < (index + 1) * bar - EPSILON)
      .map((beat) => (beat - index * bar).toFixed(2))
      .join(' '),
  );
  const onsets = (['bass', 'chords', 'lead'] as const).reduce(
    (sum, part) => sum + onsetsOf(notes, part).length,
    0,
  );

  return {
    failures,
    consonance: ratio(consonant, onBeat),
    bassLock: ratio(locked.length, bass.length),
    backbeatRoom: ratio(clear.length, backbeats.length),
    leadRest: 1 - sung / beats,
    density: onsets / beats,
    repetition: ratio(bars.slice(1).filter((b) => b === bars[0]).length, bars.length - 1),
  };
}

/** 0..1 overlap between two arrangements, measured relative to their keys */
export function similarity(a: Arrangement, b: Arrangement): number {
  const fingerprint = ({ notes, root }: Arrangement): Set<string> =>
    new Set(notes.map((n) => `${n.part} ${n.beat.toFixed(2)} ${String(n.midi - root)}`));
  const first = fingerprint(a);
  const second = fingerprint(b);
  const shared = [...first].filter((note) => second.has(note)).length;
  return ratio(shared, first.size + second.size - shared);
}
