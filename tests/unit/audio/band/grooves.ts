import { slotToBeat } from '@/audio/band/groove';
import type { Body, Loop, LoopHit, MaterialKind, Voice, VoiceRole } from '@/types/resonance';

export function testRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const mixed = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) >>> 0;
    return ((mixed ^ (mixed >>> 13)) >>> 0) / 4294967296;
  };
}

export function makeBody(freq: number, kind: MaterialKind = 'wood', modes = 12): Body {
  return {
    modes: Array.from({ length: modes }, (_, i) => ({
      freq: Math.min(18000, freq * (1 + i * 0.83 + i * i * 0.07)),
      decay: 0.4 / (1 + i * 0.6),
      amp: Math.pow(0.72, i),
      phase: ((i * 2.4) % 6.2) - 3.1,
    })),
    noise: { level: 0.2, decay: 0.006, centroid: 2400 },
    material: { kind, confidence: 0.8, damping: 0.02 },
  };
}

export function makeVoice(id: number, role: VoiceRole, freq: number, kind?: MaterialKind): Voice {
  return { id, role, body: makeBody(freq, kind) };
}

export const KIT: readonly Voice[] = [
  makeVoice(0, 'low', 98),
  makeVoice(1, 'mid', 310),
  makeVoice(2, 'high', 1900),
];

/** Rows of sixteenths: X accent, x hit, . rest. Rows are low, mid, high. */
export function drums(rows: readonly string[], bpm = 100, swing = 0.5): Loop {
  const length = rows[0]?.length ?? 16;
  const hits: LoopHit[] = rows.flatMap((row, voiceId) =>
    Array.from(row).flatMap((mark, slot) => {
      if (mark === '.') return [];
      const grid = slotToBeat(slot, swing);
      return [{ beat: grid, grid, voiceId, velocity: mark === 'X' ? 0.95 : 0.55 }];
    }),
  );
  return { bpm, beats: length / 4, swing, hits: hits.sort((a, b) => a.beat - b.beat) };
}

/** People tap everything from two careful knocks to a drum solo, not always near a downbeat */
export function randomLoop(seed: number): { loop: Loop; voices: readonly Voice[] } {
  const random = testRandom(seed);
  const beats = [2, 4, 8, 16][Math.floor(random() * 4)] ?? 4;
  const swing = random() < 0.4 ? 0.5 + random() * 0.167 : 0.5;
  const fullness = random();
  const isMessy = random() < 0.25;
  const count = 1 + Math.floor(random() * 4);
  const kinds: MaterialKind[] = ['wood', 'metal', 'glass', 'ceramic', 'cardboard', 'soft'];
  const kind = kinds[Math.floor(random() * kinds.length)];
  const roles: VoiceRole[] = ['low', 'mid', 'high', 'accent'];
  const voices = roles.slice(0, count).map((role, id) => makeVoice(id, role, 90 * 2.4 ** id, kind));
  const bar = Math.min(16, beats * 4);
  const pattern = Array.from({ length: bar }, (_, slot) =>
    voices.map((voice) => {
      if (isMessy) return random() < 0.08 + 0.3 * fullness;
      const onBeat = slot % 4 === 0;
      if (voice.role === 'low') return slot % 8 === 0 || random() < 0.3 * fullness;
      if (voice.role === 'mid') return slot % 8 === 4 || random() < 0.12 * fullness;
      if (voice.role === 'high') return slot % 2 === 0 && random() < (onBeat ? 0.9 : 1) * fullness;
      return random() < 0.06;
    }),
  );
  const hits: LoopHit[] = [];
  for (let slot = 0; slot < beats * 4; slot++) {
    voices.forEach((voice, v) => {
      // The odd slip or flourish makes one bar differ from the next
      const isPlayed = pattern[slot % bar]?.[v] === true ? random() < 0.95 : random() < 0.02;
      if (!isPlayed) return;
      const grid = slotToBeat(slot, swing);
      const beat = Math.min(beats - 0.001, Math.max(0, grid + (random() - 0.5) * 0.06));
      hits.push({ beat, grid, voiceId: voice.id, velocity: 0.3 + random() * 0.7 });
    });
  }
  return { loop: { bpm: 70 + random() * 80, beats, swing, hits }, voices };
}
