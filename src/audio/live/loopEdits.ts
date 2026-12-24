import { beatToSlot, slotToBeat, SLOTS_PER_BEAT } from '@/audio/band/groove';
import { MAX_HITS, MAX_VOICES } from '@/share/codec';
import type { Loop, LoopHit } from '@/types/resonance';

function wrap(beat: number, beats: number): number {
  const r = beat % beats;
  return r < 0 ? r + beats : r;
}

/** Where a hit sounds, given how strongly the player wants the grid (0..1). */
export function playedBeat(hit: LoopHit, tightness: number, beats: number): number {
  // Shortest way round, so a hit just before the seam is not dragged across the loop
  let toGrid = hit.grid - hit.beat;
  if (toGrid > beats / 2) toGrid -= beats;
  if (toGrid < -beats / 2) toGrid += beats;
  return wrap(hit.beat + toGrid * tightness, beats);
}

/** Longest silence inside the loop, in beats, counting across the seam. */
export function longestGap(loop: Loop): number {
  const at = loop.hits.map((h) => h.beat).sort((a, b) => a - b);
  const first = at[0];
  const last = at[at.length - 1];
  if (first === undefined || last === undefined) return loop.beats;
  let gap = first + loop.beats - last;
  for (let i = 1; i < at.length; i++) {
    gap = Math.max(gap, (at[i] ?? 0) - (at[i - 1] ?? 0));
  }
  return gap;
}

export interface ExtraHit {
  readonly beat: number;
  readonly voiceId: number;
  readonly velocity: number;
}

/** The band's own swung grid, so a tightened hit lands with the band, not beside it */
function snap(beat: number, loop: Loop): number {
  const slot = beatToSlot(beat, loop.swing, loop.beats * SLOTS_PER_BEAT);
  return slotToBeat(slot, loop.swing);
}

/** Which sound a voice belongs to */
export type SoundOf = (voiceId: number) => number;
const itself: SoundOf = (voiceId) => voiceId;

export function isSameHit(
  hit: LoopHit,
  extra: ExtraHit,
  loop: Loop,
  soundOf: SoundOf = itself,
): boolean {
  const grid = snap(wrap(extra.beat, loop.beats), loop);
  return soundOf(hit.voiceId) === soundOf(extra.voiceId) && Math.abs(hit.grid - grid) < 0.01;
}

/**
 * Fold taps played over the loop into it. A repeat of an existing hit is not doubled, and what a
 * saved piece could not hold is left out here, where the player can be told, not when saving.
 */
export function mergeExtras(
  loop: Loop,
  extras: readonly ExtraHit[],
  soundOf: SoundOf = itself,
): Loop {
  const hits: LoopHit[] = [...loop.hits];
  const voices = new Set(hits.map((h) => soundOf(h.voiceId)));
  for (const extra of extras) {
    const beat = wrap(extra.beat, loop.beats);
    const grid = snap(beat, loop);
    const doubled = hits.some((h) => isSameHit(h, extra, loop, soundOf));
    const fits =
      hits.length < MAX_HITS && (voices.has(soundOf(extra.voiceId)) || voices.size < MAX_VOICES);
    if (doubled || !fits) continue;
    hits.push({ beat, grid, voiceId: extra.voiceId, velocity: extra.velocity });
    voices.add(soundOf(extra.voiceId));
  }
  return { ...loop, hits: hits.sort((a, b) => a.beat - b.beat) };
}

/** The loop as the player hears it: one voice per sound, and no sound struck twice at once */
export function toSounds(loop: Loop, soundOf: SoundOf): Loop {
  const hits: LoopHit[] = [];
  for (const hit of loop.hits) {
    const voiceId = soundOf(hit.voiceId);
    const twin = hits.findIndex((h) => h.voiceId === voiceId && Math.abs(h.grid - hit.grid) < 0.01);
    const other = hits[twin];
    if (other === undefined) hits.push({ ...hit, voiceId });
    else if (other.velocity < hit.velocity) hits[twin] = { ...hit, voiceId };
  }
  return { ...loop, hits };
}

interface Tap {
  readonly time: number;
  readonly voiceId: number;
}

/**
 * The reverse of toSounds: give every hit of a loop that was found among sounds the voice its
 * taps were mostly played with, so that the sounds can be divided differently later.
 */
export function toVoices(
  loop: Loop,
  startTime: number,
  taps: readonly Tap[],
  soundOf: SoundOf,
): Loop {
  const votes = loop.hits.map(() => new Map<number, number>());
  for (const tap of taps) {
    const beat = wrap(((tap.time - startTime) * loop.bpm) / 60, loop.beats);
    let nearest = -1;
    let nearestGap = Infinity;
    loop.hits.forEach((hit, i) => {
      if (hit.voiceId !== soundOf(tap.voiceId)) return;
      const gap = Math.abs(hit.beat - beat);
      const around = Math.min(gap, loop.beats - gap);
      if (around < nearestGap) [nearest, nearestGap] = [i, around];
    });
    const vote = votes[nearest];
    vote?.set(tap.voiceId, (vote.get(tap.voiceId) ?? 0) + 1);
  }
  const hits = loop.hits.map((hit, i) => {
    const [winner] = [...(votes[i] ?? [])].sort((a, b) => b[1] - a[1]);
    return winner === undefined ? hit : { ...hit, voiceId: winner[0] };
  });
  return { ...loop, hits };
}
