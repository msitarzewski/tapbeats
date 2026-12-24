import { slotToBeat, SLOTS_PER_BEAT } from '@/audio/band/groove';
import type { Body, Loop, MaterialKind, Mode, Piece, VoiceRole } from '@/types/resonance';

/**
 * Pieces for people without a microphone to hand. The bodies are modelled from textbook mode
 * ratios and typical damping, not recorded, and the interface says so.
 */

type ModeRow = readonly [freq: number, decay: number, amp: number];

function body(
  kind: MaterialKind,
  damping: number,
  rows: readonly ModeRow[],
  noise: Body['noise'],
): Body {
  const modes: Mode[] = rows.map(([freq, decay, amp]) => ({ freq, decay, amp, phase: 0 }));
  return { modes, noise, material: { kind, confidence: 1, damping } };
}

// Free bar: overtones at 2.76, 5.40 and 8.93 times the fundamental
const TABLE_PALM = body(
  'wood',
  0.05,
  [
    [98, 0.075, 1],
    [171, 0.05, 0.55],
    [270, 0.032, 0.35],
    [529, 0.016, 0.16],
  ],
  { level: 0.25, decay: 0.012, centroid: 700 },
);
const TABLE_KNUCKLE = body(
  'wood',
  0.03,
  [
    [412, 0.03, 1],
    [1137, 0.012, 0.6],
    [2225, 0.006, 0.35],
  ],
  { level: 0.35, decay: 0.006, centroid: 2600 },
);
const TABLE_NAIL = body(
  'wood',
  0.02,
  [
    [2310, 0.009, 1],
    [4120, 0.005, 0.7],
    [6480, 0.003, 0.4],
  ],
  { level: 0.6, decay: 0.004, centroid: 6200 },
);
const MUG_RIM = body(
  'ceramic',
  0.003,
  [
    [1568, 0.09, 1],
    [2090, 0.06, 0.45],
    [4390, 0.028, 0.5],
    [7210, 0.016, 0.22],
  ],
  { level: 0.18, decay: 0.004, centroid: 5200 },
);
const GLASS = body(
  'glass',
  0.0012,
  [
    [1047, 0.32, 1],
    [2430, 0.17, 0.55],
    [4470, 0.09, 0.3],
    [6980, 0.05, 0.14],
  ],
  { level: 0.1, decay: 0.003, centroid: 6800 },
);

/** `straight` is the written position; the stored grid swings it */
type HitRow = readonly [beat: number, straight: number, voiceId: number, velocity: number];

function loop(bpm: number, beats: number, swing: number, rows: readonly HitRow[]): Loop {
  return {
    bpm,
    beats,
    swing,
    hits: rows.map(([beat, straight, voiceId, velocity]) => ({
      beat,
      grid: slotToBeat(straight * SLOTS_PER_BEAT, swing),
      voiceId,
      velocity,
    })),
  };
}

function voices(rows: readonly (readonly [Body, VoiceRole])[]): Piece['voices'] {
  return rows.map(([b, role], id) => ({ id, role, body: b }));
}

export const DEMO_PIECES: readonly Piece[] = [
  {
    title: 'Kitchen table, two hands',
    voices: voices([
      [TABLE_PALM, 'low'],
      [TABLE_KNUCKLE, 'mid'],
      [TABLE_NAIL, 'high'],
    ]),
    loop: loop(92, 4, 0.56, [
      [0.0, 0, 0, 0.95],
      [0.52, 0.5, 2, 0.45],
      [1.02, 1, 1, 0.85],
      [1.53, 1.5, 2, 0.4],
      [1.77, 1.75, 0, 0.6],
      [2.03, 2, 2, 0.5],
      [2.49, 2.5, 0, 0.85],
      [3.02, 3, 1, 0.9],
      [3.52, 3.5, 2, 0.45],
      [3.78, 3.75, 2, 0.3],
    ]),
    tightness: 0.4,
    band: { parts: ['bass', 'chords'], seed: 7 },
  },
  {
    title: 'Mug, glass and table',
    voices: voices([
      [TABLE_PALM, 'low'],
      [MUG_RIM, 'mid'],
      [GLASS, 'accent'],
    ]),
    loop: loop(108, 8, 0.5, [
      [0.0, 0, 0, 0.9],
      [0.75, 0.75, 1, 0.7],
      [1.51, 1.5, 1, 0.75],
      [2.02, 2, 0, 0.7],
      [2.5, 2.5, 1, 0.6],
      [3.01, 3, 2, 0.65],
      [4.0, 4, 0, 0.9],
      [4.76, 4.75, 1, 0.7],
      [5.5, 5.5, 1, 0.75],
      [6.01, 6, 0, 0.75],
      [6.52, 6.5, 0, 0.6],
      [7.02, 7, 2, 0.8],
      [7.5, 7.5, 1, 0.5],
    ]),
    tightness: 0.5,
    band: { parts: ['bass', 'lead'], seed: 3 },
  },
];
