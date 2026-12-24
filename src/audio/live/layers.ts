import type { Loop, LoopHit } from '@/types/resonance';

import { mergeExtras } from './loopEdits';

import type { ExtraHit } from './loopEdits';

/** A tap played over the loop. `beat` counts on from the start of the music and never wraps. */
export type LayerTap = ExtraHit;

/** A bar and up: anything shorter is a figure, not a loop of its own */
const LENGTHS = [4, 8, 16] as const;
const LONGEST = 16;
/** Half a sixteenth: closer than this, two taps in different passes are the same one */
const SAME_BEATS = 0.14;
/** Even a steady player leaves one out or puts one in */
const MOSTLY = 0.2;

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/** The longest wait between two taps, in beats; 0 for one tap */
export function widestGap(taps: readonly LayerTap[]): number {
  return taps.reduce((gap, tap, i) => Math.max(gap, tap.beat - (taps[i - 1] ?? tap).beat), 0);
}

/**
 * How many taps one pass earlier or later have no counterpart, 0..1. Null when no pass was
 * played twice, so that nothing can be said.
 */
function misses(taps: readonly LayerTap[], period: number): number | null {
  const first = taps[0]?.beat ?? 0;
  const last = taps.at(-1)?.beat ?? 0;
  let missed = 0;
  let checked = 0;
  for (const { beat } of taps) {
    for (const other of [beat - period, beat + period]) {
      if (other < first - SAME_BEATS || other > last + SAME_BEATS) continue;
      checked++;
      if (!taps.some((t) => Math.abs(t.beat - other) <= SAME_BEATS)) missed++;
    }
  }
  return checked === 0 ? null : missed / checked;
}

/** The shortest length that repeats what was played, given the length of the music under it */
function lengthOf(taps: readonly LayerTap[], beats: number): number {
  const span = (taps.at(-1)?.beat ?? 0) - (taps[0]?.beat ?? 0);
  for (const length of LENGTHS) {
    const missed = misses(taps, length);
    const repeats = missed !== null && missed <= MOSTLY;
    if (length < beats) {
      // A short figure fills a longer loop only once it was clearly played twice
      if (repeats && span + widestGap(taps) >= 2 * length - 0.25) return length;
    } else if (missed === null || repeats) {
      return length;
    }
  }
  return LONGEST;
}

/** One pass made of all that were played: a tap most passes have, where it was on average */
function condense(taps: readonly LayerTap[], length: number): LayerTap[] {
  const first = taps[0]?.beat ?? 0;
  const last = taps.at(-1)?.beat ?? 0;
  const left = new Set(taps);
  const out: LayerTap[] = [];
  for (const tap of taps) {
    if (!left.has(tap)) continue;
    const alike: LayerTap[] = [];
    let passes = 0;
    for (let at = tap.beat; at <= last + SAME_BEATS; at += length) {
      passes++;
      const [same] = [...left]
        .filter((t) => Math.abs(t.beat - at) <= SAME_BEATS)
        .sort((a, b) => Math.abs(a.beat - at) - Math.abs(b.beat - at));
      if (same === undefined) continue;
      left.delete(same);
      // Follow the player, who may drift against the loop
      alike.push({ ...same, beat: same.beat - (at - tap.beat) });
    }
    // Passes before this tap in which it was not played
    passes += Math.floor((tap.beat - first + SAME_BEATS) / length);
    if (alike.length < passes / 2) continue;
    out.push({
      beat: mean(alike.map((t) => t.beat)),
      velocity: mean(alike.map((t) => t.velocity)),
      voiceId: tap.voiceId,
    });
  }
  return out;
}

/** The same music, written out until it is this long */
function lengthen(loop: Loop, beats: number): Loop {
  const times = Math.max(1, Math.round(beats / loop.beats));
  const hits = Array.from({ length: times }, (_, i) =>
    loop.hits.map(
      (h): LoopHit => ({ ...h, beat: h.beat + i * loop.beats, grid: h.grid + i * loop.beats }),
    ),
  ).flat();
  return { ...loop, beats: loop.beats * times, hits };
}

/**
 * Put one more instrument into the loop, playing what was just played over it, again and again.
 * A figure shorter than the loop fills it, and a longer one makes the loop longer.
 */
export function addLayer(base: Loop, played: readonly LayerTap[]): Loop {
  const taps = [...played].sort((a, b) => a.beat - b.beat);
  if (taps.length === 0) return base;
  const length = lengthOf(taps, base.beats);
  const loop = lengthen(base, Math.max(base.beats, length));
  const once = condense(taps, length);
  const all = Array.from({ length: loop.beats / length }, (_, i) =>
    once.map((t) => ({ ...t, beat: t.beat + i * length })),
  ).flat();
  return mergeExtras(loop, all);
}
