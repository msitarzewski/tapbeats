import { describe, expect, it } from 'vitest';

import { FFT } from '@/audio/analysis/FFT';
import { classifyMaterial } from '@/audio/resonance/material';
import { bodyPitch } from '@/audio/resonance/pitch';
import { renderBody, renderDrum, renderPitched } from '@/audio/resonance/synth';
import type { Body, ContactNoise, VoiceRole } from '@/types/resonance';

import { DESK, GLASS, MUG, QUIET, spectralDistance } from './signals';

import type { ModeSpec } from './signals';

const FS = 48000;
const ROLES: readonly VoiceRole[] = ['low', 'mid', 'high', 'accent'];

function make(specs: readonly ModeSpec[], noise: ContactNoise = QUIET): Body {
  const modes = specs.map(([freq, decay, amp, phase]) => ({ freq, decay, amp, phase }));
  return { modes, noise, material: classifyMaterial(modes, noise) };
}

const BODIES: Record<string, Body> = {
  desk: make(DESK, { level: 0.4, decay: 0.006, centroid: 1800 }),
  mug: make(MUG),
  glass: make(GLASS),
  'noise only': make([], { level: 1, decay: 0.005, centroid: 900 }),
  empty: make([], { level: 0, decay: 0.005, centroid: 1000 }),
};

function peakOf(x: Float32Array): number {
  return x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
}

function rms(x: Float32Array, from: number, to: number): number {
  let s = 0;
  const a = Math.round(from * FS);
  const b = Math.min(x.length, Math.round(to * FS));
  for (let i = a; i < b; i++) s += x[i]! ** 2;
  return Math.sqrt(s / (b - a));
}

function spectrum(x: Float32Array): Float64Array {
  const size = 32768;
  const fft = new FFT(size);
  const frame = new Float32Array(size);
  for (let i = 0; i < size; i++) frame[i] = (x[i] ?? 0) * Math.exp(-i / 9000);
  fft.forward(frame);
  return Float64Array.from({ length: size / 2 }, (_, k) =>
    Math.hypot(fft.realBuffer[k]!, fft.imagBuffer[k] ?? 0),
  );
}

function strongestFreq(x: Float32Array): number {
  const s = spectrum(x);
  let k = 1;
  for (let i = 2; i < s.length - 1; i++) if (s[i]! > s[k]!) k = i;
  const [a, b, c] = [s[k - 1]!, s[k]!, s[k + 1]!];
  return ((k + (a - c) / (2 * (a - 2 * b + c))) * FS) / 32768;
}

function centroid(x: Float32Array): number {
  const s = spectrum(x);
  let w = 0;
  let t = 0;
  s.forEach((v, k) => {
    w += v * v * k;
    t += v * v;
  });
  return ((w / t) * FS) / 32768;
}

function expectClean(x: Float32Array): void {
  for (const v of x) if (!Number.isFinite(v)) throw new Error('non-finite sample');
  const peak = peakOf(x);
  expect(peak).toBeLessThanOrEqual(1);
  expect(Math.abs(x[0] ?? 0)).toBeLessThan(0.01);
  expect(Math.abs(x[x.length - 1] ?? 0)).toBeLessThan(0.001);
}

describe('every renderer', () => {
  for (const [name, body] of Object.entries(BODIES)) {
    it(`is clean, bounded and deterministic for ${name}`, () => {
      for (const velocity of [0, 0.2, 1, 7, NaN]) {
        for (const sampleRate of [44100, FS]) {
          const renders = () => [
            renderBody(body, { sampleRate, velocity }),
            ...ROLES.map((role) => renderDrum(body, role, { sampleRate, velocity })),
            ...[21, 60, 108].map((midi) =>
              renderPitched(body, { sampleRate, midi, velocity, seconds: 0.5, sustain: 0.5 }),
            ),
          ];
          const first = renders();
          first.forEach(expectClean);
          expect(renders()).toEqual(first);
        }
      }
    });
  }
});

describe('renderBody', () => {
  it('plays the modes where they were measured', () => {
    const x = renderBody(BODIES.glass!, { sampleRate: FS, velocity: 1 });
    expect(strongestFreq(x)).toBeCloseTo(1210, 0);
  });

  it('is darker and quieter when struck softly', () => {
    const soft = renderBody(BODIES.glass!, { sampleRate: FS, velocity: 0.2 });
    const hard = renderBody(BODIES.glass!, { sampleRate: FS, velocity: 1 });
    expect(centroid(soft)).toBeLessThan(0.9 * centroid(hard));
    expect(peakOf(soft)).toBeLessThan(0.4 * peakOf(hard));
  });
});

describe('renderPitched', () => {
  const note = (body: Body, midi: number, velocity = 0.8, sustain = 0) =>
    renderPitched(body, { sampleRate: FS, midi, velocity, seconds: 1, sustain });

  it('is in tune on every material', () => {
    for (const body of Object.values(BODIES)) {
      for (const midi of [40, 57, 69, 81]) {
        const cents = 100 * (69 + 12 * Math.log2(strongestFreq(note(body, midi)) / 440) - midi);
        expect(Math.abs(cents)).toBeLessThan(8);
      }
    }
  });

  it('keeps the order of materials: glass rings longer than a mug, a mug than a desk', () => {
    const tail = (b: Body) => rms(note(b, 69), 0.25, 0.35) / rms(note(b, 69), 0.01, 0.05);
    expect(tail(BODIES.glass!)).toBeGreaterThan(1.5 * tail(BODIES.mug!));
    expect(tail(BODIES.mug!)).toBeGreaterThan(2 * tail(BODIES.desk!));
  });

  it('turns even a heavily damped desk into a note, not a click', () => {
    // The desk itself is 60 dB down after about 120 ms
    for (const midi of [45, 57, 69]) {
      const x = note(BODIES.desk!, midi);
      expect(20 * Math.log10(rms(x, 0.15, 0.2) / rms(x, 0.01, 0.05))).toBeGreaterThan(-26);
    }
  });

  it('brightens with velocity, low notes included', () => {
    for (const midi of [45, 69]) {
      expect(centroid(note(BODIES.mug!, midi, 1))).toBeGreaterThan(
        1.1 * centroid(note(BODIES.mug!, midi, 0.25)),
      );
    }
  });

  it('holds the note when asked to sustain', () => {
    const late = (s: number) => {
      const x = note(BODIES.desk!, 60, 0.8, s);
      return rms(x, 0.5, 0.6) / rms(x, 0.01, 0.05);
    };
    expect(late(1)).toBeGreaterThan(0.3);
    expect(late(1)).toBeGreaterThan(5 * late(0));
  });

  it('renders a one-second note in under 10 ms', () => {
    for (let i = 0; i < 20; i++) note(BODIES.desk!, 60);
    const times = Array.from({ length: 15 }, (_, i) => {
      const t = performance.now();
      note(BODIES.desk!, 50 + i, 0.8, 0.5);
      return performance.now() - t;
    }).sort((a, b) => a - b);
    expect(times[7]).toBeLessThan(10);
  });
});

describe('renderDrum', () => {
  it('gives the low role weight that the object lacks', () => {
    const energyBelow = (x: Float32Array, hz: number) => {
      const s = spectrum(x);
      const k = Math.round((hz * 32768) / FS);
      return s.slice(1, k).reduce((a, v) => a + v * v, 0) / s.reduce((a, v) => a + v * v, 0);
    };
    const o = { sampleRate: FS, velocity: 1 };
    expect(energyBelow(renderBody(BODIES.mug!, o), 150)).toBeLessThan(0.01);
    expect(energyBelow(renderDrum(BODIES.mug!, 'low', o), 150)).toBeGreaterThan(0.4);
  });

  it('keeps the object recognisable in every role', () => {
    const names = ['desk', 'mug', 'glass'];
    for (const role of ROLES) {
      for (const name of names) {
        const o = { sampleRate: FS, velocity: 1, seconds: 0.3 };
        const drum = renderDrum(BODIES[name]!, role, o);
        const distances = names.map((n) => spectralDistance(renderBody(BODIES[n]!, o), drum, FS));
        expect(names[distances.indexOf(Math.min(...distances))], `${name} as ${role}`).toBe(name);
      }
    }
  });
});

describe('bodyPitch', () => {
  it('hears the fundamental of a ringing body and is sure of it', () => {
    const { midi, confidence } = bodyPitch(BODIES.glass!);
    expect(midi).toBeCloseTo(69 + 12 * Math.log2(1210 / 440), 1);
    expect(confidence).toBeGreaterThan(0.5);
  });

  it('hears a missing fundamental', () => {
    const series: ModeSpec[] = [
      [400, 0.3, 1, 0],
      [600, 0.3, 0.9, 0],
      [800, 0.3, 0.8, 0],
      [1000, 0.3, 0.7, 0],
    ];
    expect(bodyPitch(make(series)).midi).toBeCloseTo(69 + 12 * Math.log2(200 / 440), 1);
  });

  it('admits that a thud has no clear pitch', () => {
    expect(bodyPitch(BODIES.desk!).confidence).toBeLessThan(0.2);
    expect(bodyPitch(BODIES.empty!).confidence).toBe(0);
  });
});

describe('a body with nothing but rumble', () => {
  // A shared link can hold such a body, and opening it once froze the page
  it.each([20.5, 30, 39.9])('gets a pitch and a drum at %s Hz', (freq) => {
    const body: Body = {
      modes: [{ freq, decay: 0.3, amp: 1, phase: 0 }],
      noise: { level: 0.1, decay: 0.01, centroid: 800 },
      material: { kind: 'wood', confidence: 0.5, damping: 0.02 },
    };
    expect(bodyPitch(body)).toEqual({ midi: 57, confidence: 0 });
    for (const role of ['low', 'mid'] as const) {
      const drum = renderDrum(body, role, { sampleRate: 48000, velocity: 1 });
      expect(drum.every(Number.isFinite)).toBe(true);
    }
  });
});
