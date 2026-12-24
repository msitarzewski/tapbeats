import { describe, expect, it } from 'vitest';

import { mixPiece, mixToWav } from '@/audio/export/renderPiece';
import type { MixEvent } from '@/audio/export/renderPiece';

const RATE = 44100;

function tone(freq: number, seconds: number, decay: number): Float32Array {
  return Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => {
    const t = i / RATE;
    return Math.sin(2 * Math.PI * freq * t) * Math.exp(-t / decay);
  });
}
const at = (time: number, buffer: Float32Array, gain = 0.6, pan = 0): MixEvent => ({
  time,
  buffer,
  gain,
  pan,
});
const peak = (samples: Float32Array): number =>
  samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
const energy = (samples: Float32Array): number => samples.reduce((sum, v) => sum + v * v, 0);

describe('mixPiece', () => {
  it('stays under 0.98 however hard it is pushed', () => {
    const loud = Array.from({ length: 60 }, (_, i) => at(i * 0.03, tone(80 + i * 9, 0.5, 0.2), 5));
    for (const loop of [true, false]) {
      const { left, right } = mixPiece({ events: loud, sampleRate: RATE, duration: 2, loop });
      expect(peak(left)).toBeLessThanOrEqual(0.98);
      expect(peak(right)).toBeLessThanOrEqual(0.98);
      expect(peak(left)).toBeGreaterThan(0.3);
    }
  });

  it('renders a loop to its exact length with the tail wrapped round', () => {
    const late = [at(0.9, tone(220, 0.6, 0.3))];
    const loop = mixPiece({ events: late, sampleRate: RATE, duration: 1, loop: true, reverb: 0 });
    expect(loop.left.length).toBe(RATE);
    expect(energy(loop.left.subarray(0, RATE / 4))).toBeGreaterThan(1);
  });

  it('has no click at the loop seam', () => {
    // Rings straight through the loop point, several times over
    const events = [at(0.1, tone(110, 3, 1)), at(0.6, tone(165, 2, 0.8), 0.6, 0.5)];
    const { left, right } = mixPiece({ events, sampleRate: RATE, duration: 1, loop: true });
    for (const side of [left, right]) {
      const read = (i: number): number => side[(i + side.length) % side.length] ?? 0;
      // Second difference: large only where the waveform bends sharply. Compare with a stretch
      // of plain ringing just before the seam.
      const bend = (i: number): number => Math.abs(read(i + 1) - 2 * read(i) + read(i - 1));
      const range = (from: number, to: number): number =>
        Math.max(...Array.from({ length: to - from }, (_, k) => bend(from + k)));
      expect(range(-3, 4)).toBeLessThan(range(-1500, -100) * 1.5);
    }
  });

  it('rings out to silence when played once', () => {
    const { left, right } = mixPiece({
      events: [at(0, tone(200, 0.5, 0.2))],
      sampleRate: RATE,
      duration: 1,
    });
    expect(left.length).toBeGreaterThan(RATE);
    expect(left.length).toBe(right.length);
    expect(left[left.length - 1]).toBe(0);
  });

  it('pans, and adds a room only when asked', () => {
    const events = [at(0, tone(900, 0.05, 0.02), 0.5, -1)];
    const dry = mixPiece({ events, sampleRate: RATE, duration: 0.5, reverb: 0, loop: true });
    expect(peak(dry.left)).toBeGreaterThan(0.1);
    expect(peak(dry.right)).toBeLessThan(1e-6);
    expect(peak(dry.left.subarray(RATE * 0.3))).toBe(0);
    const wet = mixPiece({ events, sampleRate: RATE, duration: 0.5, reverb: 0.5, loop: true });
    expect(peak(wet.left.subarray(RATE * 0.3))).toBeGreaterThan(0);
  });

  it('copes with nothing, and with broken numbers', () => {
    expect(mixPiece({ events: [], sampleRate: RATE, duration: 0, loop: true }).left.length).toBe(0);
    const silent = mixPiece({ events: [], sampleRate: RATE, duration: 0.1, loop: true });
    expect(peak(silent.left)).toBe(0);
    const bad = Float32Array.from([NaN, Infinity, 0.5]);
    const events = [at(0, bad), at(NaN, bad), at(0, bad, NaN), at(0, bad, 1, NaN), at(-0.1, bad)];
    const { left } = mixPiece({ events, sampleRate: RATE, duration: 0.1 });
    expect(left.every((v) => Number.isFinite(v))).toBe(true);
  });

  it('goes through the existing WAV encoder', () => {
    const mix = mixPiece({ events: [], sampleRate: RATE, duration: 0.1, loop: true });
    const blob = mixToWav(mix, RATE);
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(44 + mix.left.length * 4);
  });
});
