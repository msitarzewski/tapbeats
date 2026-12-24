import type { Loop, Voice } from '@/types/resonance';

/**
 * What the band hears when it listens to the player: a sixteenth-note map of the loop,
 * with swing taken out so parts can be written on a plain grid and swung back afterwards.
 */
export interface Groove {
  /** Loop length in beats: 2, 4, 8 or 16 */
  readonly beats: number;
  /** Loop length in sixteenths */
  readonly slots: number;
  /** Bar length in sixteenths: 16, or 8 for a two-beat loop */
  readonly bar: number;
  readonly swing: number;
  /** Loudest velocity per sixteenth, all voices */
  readonly all: readonly number[];
  /** The kick-like voice */
  readonly low: readonly number[];
  /** The snare-like accents; a plain 2 and 4 when the player leaves it to the band */
  readonly back: readonly number[];
  /** 0 = barely playing, 1 = a wall of sixteenths */
  readonly busy: number;
}

export const SLOTS_PER_BEAT = 4;

export function normaliseBeats(beats: number): number {
  if (beats >= 12) return 16;
  if (beats >= 6) return 8;
  return beats >= 3 ? 4 : 2;
}

function clampSwing(swing: number): number {
  return Number.isFinite(swing) ? Math.min(0.75, Math.max(0.5, swing)) : 0.5;
}

/** Straight sixteenth position to swung beats: the off-beat eighth lands at `swing`, sixteenths follow it */
export function slotToBeat(slot: number, swing: number): number {
  const position = slot / SLOTS_PER_BEAT;
  const beat = Math.floor(position);
  const phase = position - beat;
  const s = clampSwing(swing);
  return beat + (phase <= 0.5 ? phase * 2 * s : s + (phase - 0.5) * 2 * (1 - s));
}

/** Nearest sixteenth to a grid position, whether that grid was stored swung or straight */
export function beatToSlot(position: number, swing: number, slots: number): number {
  const beat = Math.floor(position);
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i <= SLOTS_PER_BEAT; i++) {
    const slot = beat * SLOTS_PER_BEAT + i;
    const distance = Math.min(
      Math.abs(slotToBeat(slot, swing) - position),
      Math.abs(slot / SLOTS_PER_BEAT - position),
    );
    if (distance < bestDistance - 1e-9) {
      best = slot;
      bestDistance = distance;
    }
  }
  return ((best % slots) + slots) % slots;
}

function pitchOf(voice: Voice): number {
  return voice.body.modes[0]?.freq ?? Infinity;
}

/** The voice that acts as the kick: the one cast as low, or failing that the deepest */
function findLowVoice(voices: readonly Voice[]): number | undefined {
  const cast = voices.filter((voice) => voice.role === 'low');
  let deepest: Voice | undefined;
  for (const voice of cast.length > 0 ? cast : voices) {
    if (deepest === undefined || pitchOf(voice) < pitchOf(deepest)) deepest = voice;
  }
  return deepest?.id;
}

export function listen(loop: Loop, voices: readonly Voice[]): Groove {
  const beats = normaliseBeats(loop.beats);
  const slots = beats * SLOTS_PER_BEAT;
  const bar = Math.min(16, slots);
  const swing = clampSwing(loop.swing);
  const all = new Array<number>(slots).fill(0);
  const low = new Array<number>(slots).fill(0);
  const back = new Array<number>(slots).fill(0);

  const lowVoice = findLowVoice(voices);
  const isSolo = new Set(loop.hits.map((hit) => hit.voiceId)).size < 2;
  const roles = new Map(voices.map((voice) => [voice.id, voice.role]));
  const mark = (row: number[], slot: number, velocity: number): void => {
    row[slot] = Math.max(row[slot] ?? 0, velocity);
  };

  for (const hit of loop.hits) {
    if (!Number.isFinite(hit.grid) || hit.grid < 0 || hit.grid > beats) continue;
    const slot = beatToSlot(hit.grid, swing, slots);
    const velocity = Math.min(1, Math.max(0.05, hit.velocity));
    mark(all, slot, velocity);
    if (isSolo) {
      // One sound only: hear beats 1 and 3 as its kick, 2 and 4 as its snare
      const isBackbeat = slot % 8 === 4;
      if (isBackbeat) mark(back, slot, velocity);
      else if (slot % 2 === 0) mark(low, slot, velocity);
    } else if (hit.voiceId === lowVoice) {
      mark(low, slot, velocity);
    } else if (roles.get(hit.voiceId) === 'mid' || roles.get(hit.voiceId) === 'accent') {
      mark(back, slot, velocity);
    }
  }

  // Ghost notes are texture, not backbeat
  const loudest = Math.max(...back);
  for (let i = 0; i < slots; i++) if ((back[i] ?? 0) < loudest * 0.6) back[i] = 0;
  if (loudest === 0) for (let i = 4; i < slots; i += 8) back[i] = 0.5;

  const onsets = all.filter((velocity) => velocity > 0).length;
  const busy = Math.min(1, Math.max(0, (onsets / beats - 0.75) / 2.25));
  return { beats, slots, bar, swing, all, low, back, busy };
}
