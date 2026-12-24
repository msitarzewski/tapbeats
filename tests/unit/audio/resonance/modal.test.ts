import { describe, expect, it } from 'vitest';

import { analyzeTap, mergeBodies } from '@/audio/resonance/modal';
import { renderBody } from '@/audio/resonance/synth';
import { MAX_MODES } from '@/types/resonance';
import type { Body } from '@/types/resonance';

import {
  DESK,
  GLASS,
  MUG,
  PRE_ROLL,
  gaussian,
  nearest,
  spectralDistance,
  synthTap,
} from './signals';

import type { ModeSpec } from './signals';

const SEEDS = [1, 2, 3, 4, 5];

function expectModes(
  body: Body,
  truth: readonly ModeSpec[],
  freqTolerance: number,
  decayTolerance: number,
): void {
  for (const [f, d] of truth) {
    const m = nearest(body, f);
    expect(Math.abs(m.freq / f - 1), `freq near ${String(f)}`).toBeLessThan(freqTolerance);
    expect(Math.abs(m.decay / d - 1), `decay near ${String(f)}`).toBeLessThan(decayTolerance);
  }
}

function expectValid(body: Body): void {
  expect(body.modes.length).toBeLessThanOrEqual(MAX_MODES);
  body.modes.forEach((m, i) => {
    for (const v of [m.freq, m.decay, m.amp, m.phase]) expect(Number.isFinite(v)).toBe(true);
    expect(m.freq).toBeGreaterThan(0);
    expect(m.decay).toBeGreaterThan(0);
    expect(m.amp).toBeGreaterThan(0);
    expect(m.amp).toBeLessThanOrEqual(1);
    if (i > 0) expect(m.amp).toBeLessThanOrEqual(body.modes[i - 1]!.amp);
  });
  if (body.modes.length > 0) expect(body.modes[0]!.amp).toBeCloseTo(1, 9);
  const { level, decay, centroid } = body.noise;
  expect(level).toBeGreaterThanOrEqual(0);
  expect(level).toBeLessThanOrEqual(3);
  expect(decay).toBeGreaterThan(0);
  expect(centroid).toBeGreaterThan(0);
  expect(body.material.confidence).toBeGreaterThanOrEqual(0);
  expect(body.material.confidence).toBeLessThanOrEqual(1);
  expect(Number.isFinite(body.material.damping)).toBe(true);
}

describe('analyzeTap accuracy', () => {
  for (const fs of [44100, 48000]) {
    for (const snr of [60, 40, 30]) {
      it(`recovers desk, mug and glass at ${String(fs)} Hz, ${String(snr)} dB`, () => {
        for (const truth of [DESK, MUG, GLASS]) {
          for (const seed of SEEDS) {
            const body = analyzeTap(synthTap(truth, { fs, snr, seed }), fs, PRE_ROLL);
            expectValid(body);
            expectModes(body, truth, 0.01, 0.15);
          }
        }
      });
    }
  }

  it('still finds the main resonances at 20 dB', () => {
    for (const seed of SEEDS) {
      const desk = analyzeTap(synthTap(DESK, { snr: 20, seed }), 48000, PRE_ROLL);
      expectModes(desk, DESK.slice(0, 2), 0.015, 0.2);
      const mug = analyzeTap(synthTap(MUG, { snr: 20, seed }), 48000, PRE_ROLL);
      expectModes(mug, MUG, 0.01, 0.15);
    }
  });

  it('handles a tabletop whose modes die within 5 to 8 ms', () => {
    const thud: ModeSpec[] = [
      [95, 0.008, 1, 0.2],
      [210, 0.005, 0.7, 0.5],
    ];
    for (const seed of SEEDS) {
      const body = analyzeTap(synthTap(thud, { snr: 45, seed }), 48000, PRE_ROLL);
      expectModes(body, thud, 0.01, 0.15);
    }
  });

  it('allows for a soft fingertip that pushes for 4 ms before letting go', () => {
    // Resonators driven by a half-sine force, so there is no instant at which decay starts
    const fs = 48000;
    const x = new Float64Array(0.4 * fs);
    const push = Math.round(0.004 * fs);
    // Only the lowest two: a 4 ms half-sine has a spectral null at 375 Hz, so the desk's
    // 388 Hz mode would hardly be excited at all
    const table = DESK.slice(0, 2);
    for (const [f, d, a] of table) {
      const w = (2 * Math.PI * f) / fs;
      const r = Math.exp(-1 / (d * fs));
      let y1 = 0;
      let y2 = 0;
      for (let i = 0; i < x.length - 480; i++) {
        const force = i < push ? Math.sin((Math.PI * i) / push) : 0;
        const y = force * a * Math.sin(w) + 2 * r * Math.cos(w) * y1 - r * r * y2;
        y2 = y1;
        y1 = y;
        x[i + 480]! += y;
      }
    }
    const peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    const g = gaussian(3);
    const tap = Float32Array.from(x, (v) => (0.5 * v) / peak + 0.001 * g());
    expectModes(analyzeTap(tap, fs, PRE_ROLL), table, 0.015, 0.2);
  });

  it('separates two resonances 12 Hz apart', () => {
    const pair: ModeSpec[] = [
      [440, 0.12, 1, 0],
      [452, 0.1, 0.8, 1],
    ];
    const body = analyzeTap(synthTap(pair, { snr: 40 }), 48000, PRE_ROLL);
    expect(body.modes).toHaveLength(2);
    expectModes(body, pair, 0.002, 0.05);
  });

  it('recovers relative amplitudes and phases', () => {
    const body = analyzeTap(synthTap(MUG, { snr: 50, click: 0 }), 48000, PRE_ROLL);
    for (const [f, , a] of MUG) expect(nearest(body, f).amp).toBeCloseTo(a, 1);
    // Onset detection may be a few samples off, which shifts all phases consistently
    const lag = (i: number): number => {
      const [f, , , p] = MUG[i]!;
      const turns = (nearest(body, f).phase - p) / (2 * Math.PI);
      return (turns - Math.round(turns)) / f;
    };
    expect(Math.abs(lag(0) - lag(1))).toBeLessThan(2e-5);
  });

  it('invents almost nothing: spurious modes are rare', () => {
    let extra = 0;
    for (const truth of [DESK, MUG, GLASS]) {
      for (const seed of SEEDS) {
        const body = analyzeTap(synthTap(truth, { snr: 30, seed }), 48000, PRE_ROLL);
        extra += Math.max(0, body.modes.length - truth.length);
      }
    }
    expect(extra / 15).toBeLessThan(0.5);
  });

  it('ignores the start of the next tap', () => {
    for (const truth of [DESK, MUG, GLASS]) {
      for (const nextTap of [0.12, 0.2, 0.33]) {
        const body = analyzeTap(synthTap(truth, { snr: 45, nextTap }), 48000, PRE_ROLL);
        expectModes(body, truth, 0.01, 0.15);
        expect(body.modes.length).toBeLessThanOrEqual(truth.length + 1);
      }
    }
  });

  it('is not fooled by clipping', () => {
    const x = synthTap(MUG, { snr: 50, gain: 0.6 }).map((v) => Math.max(-0.5, Math.min(0.5, v)));
    expectModes(analyzeTap(x, 48000, PRE_ROLL), MUG, 0.01, 0.15);
  });

  it('does not report mains hum as a resonance', () => {
    const x = synthTap(MUG, { snr: 50 }).map(
      (v, i) => v + 0.02 * Math.sin((2 * Math.PI * 120 * i) / 48000 + 1),
    );
    const body = analyzeTap(x, 48000, PRE_ROLL);
    expectModes(body, MUG, 0.01, 0.15);
    expect(body.modes.some((m) => Math.abs(m.freq - 120) < 10)).toBe(false);
  });

  it('measures the contact noise that modes cannot explain', () => {
    const g = gaussian(9);
    const x = synthTap(GLASS, { snr: 70, click: 0 });
    let noise = 0;
    let modal = 0;
    for (let i = 480; i < x.length; i++) {
      const n = 0.15 * Math.exp(-(i - 480) / 48000 / 0.006) * g();
      noise += n * n;
      modal += x[i]! * x[i]!;
      x[i]! += n;
    }
    const body = analyzeTap(x, 48000, PRE_ROLL);
    const level = Math.sqrt(noise / modal);
    expect(body.noise.level).toBeGreaterThan(level * 0.75);
    expect(body.noise.level).toBeLessThan(level * 1.25);
    expect(body.noise.decay).toBeGreaterThan(0.004);
    expect(body.noise.decay).toBeLessThan(0.009);
    // White noise: power centroid at a quarter of the sample rate
    expect(body.noise.centroid).toBeGreaterThan(10000);
    expect(body.noise.centroid).toBeLessThan(14000);
  });
});

describe('taps that are more noise than tone', () => {
  const noisyTap = (ratio: number) => {
    const g = gaussian(21);
    const x = synthTap(MUG, { snr: 70, click: 0, gain: 0.1 });
    const burst = x.map((_, i) => (i < 480 ? 0 : Math.exp(-(i - 480) / 48000 / 0.02) * g()));
    const energy = (v: Float32Array) => v.reduce((s, a) => s + a * a, 0);
    const scale = ratio * Math.sqrt(energy(x.subarray(480)) / energy(burst));
    return x.map((v, i) => v + scale * burst[i]!);
  };

  it('reports a noise level above 1, and at most 3', () => {
    const body = analyzeTap(noisyTap(2), 48000, PRE_ROLL);
    expectValid(body);
    expect(body.noise.level).toBeGreaterThan(1.5);
    expect(body.noise.level).toBeLessThan(2.5);
    expect(analyzeTap(noisyTap(8), 48000, PRE_ROLL).noise.level).toBeLessThanOrEqual(3);
  });

  it('re-creates the noise in the proportion it reports', () => {
    const body = analyzeTap(noisyTap(2), 48000, PRE_ROLL);
    const o = { sampleRate: 48000, velocity: 1, seconds: 0.35 };
    const both = renderBody(body, o);
    const tone = renderBody({ ...body, noise: { ...body.noise, level: 0 } }, o);
    // Whatever is not proportional to the purely modal render is noise
    const dot = (p: Float32Array, q: Float32Array) => p.reduce((s, v, i) => s + v * q[i]!, 0);
    const share = dot(both, tone) / dot(tone, tone);
    const rest = both.map((v, i) => v - share * tone[i]!);
    const level = Math.sqrt(dot(rest, rest) / dot(tone, tone)) / share;
    expect(level / body.noise.level).toBeGreaterThan(0.85);
    expect(level / body.noise.level).toBeLessThan(1.15);
  });
});

describe('analyzeTap robustness', () => {
  const g = gaussian(5);
  const cases: Record<string, Float32Array> = {
    empty: new Float32Array(0),
    'one sample': new Float32Array([1]),
    'very short': synthTap(DESK).slice(0, 700),
    silence: new Float32Array(19200),
    DC: new Float32Array(19200).fill(0.4),
    'all NaN': new Float32Array(19200).fill(NaN),
    'some NaN and Infinity': synthTap(DESK).map((v, i) =>
      i % 997 === 0 ? NaN : i % 1501 === 0 ? Infinity : v,
    ),
    'full-scale square': new Float32Array(19200).map((_, i) => (i % 200 < 100 ? 1 : -1)),
    'steady noise': new Float32Array(19200).map(() => 0.1 * g()),
    impulse: new Float32Array(19200).map((_, i) => (i === 480 ? 1 : 0)),
    'onset at the very end': new Float32Array(19200).map((_, i) => (i > 19150 ? 0.5 : 0)),
  };
  for (const [name, x] of Object.entries(cases)) {
    it(`returns a valid body for ${name}`, () => {
      for (const preRoll of [0, PRE_ROLL, 5, NaN, -1]) expectValid(analyzeTap(x, 48000, preRoll));
      expectValid(analyzeTap(x, 0, PRE_ROLL));
    });
  }

  it('finds nothing in silence or steady noise', () => {
    expect(analyzeTap(cases.silence!, 48000, PRE_ROLL).modes).toHaveLength(0);
    expect(analyzeTap(cases.DC!, 48000, PRE_ROLL).modes).toHaveLength(0);
    expect(analyzeTap(cases['steady noise']!, 48000, PRE_ROLL).modes).toHaveLength(0);
  });
});

describe('mergeBodies', () => {
  const taps = (truth: readonly ModeSpec[], snr: number) =>
    SEEDS.map((seed) => analyzeTap(synthTap(truth, { snr, seed }), 48000, PRE_ROLL));

  it('averages out measurement error', () => {
    const merged = mergeBodies(taps(DESK, 25));
    expectValid(merged);
    expectModes(merged, DESK.slice(0, 3), 0.01, 0.12);
  });

  it('drops a mode seen in only one tap and keeps the rest', () => {
    const bodies = taps(MUG, 45);
    const odd = analyzeTap(synthTap([...MUG, [620, 0.05, 0.7, 0]], { snr: 45 }), 48000, PRE_ROLL);
    expect(odd.modes.some((m) => Math.abs(m.freq - 620) < 10)).toBe(true);
    const merged = mergeBodies([odd, ...bodies]);
    expect(merged.modes.some((m) => Math.abs(m.freq - 620) < 10)).toBe(false);
    expectModes(merged, MUG, 0.01, 0.1);
  });

  it('copes with none, one, empty and unrelated bodies', () => {
    expectValid(mergeBodies([]));
    const silent = analyzeTap(new Float32Array(9000), 48000, PRE_ROLL);
    const mug = analyzeTap(synthTap(MUG), 48000, PRE_ROLL);
    const desk = analyzeTap(synthTap(DESK), 48000, PRE_ROLL);
    expect(mergeBodies([mug])).toEqual(mug);
    expect(mergeBodies([silent, mug])).toEqual(mug);
    expectValid(mergeBodies([silent, silent]));
    expect(mergeBodies([mug, desk]).modes.length).toBeGreaterThan(0);
  });
});

describe('analysis and re-synthesis together', () => {
  it('sounds like the original, and more like it than like any other object', () => {
    const objects = [DESK, MUG, GLASS];
    const originals = objects.map((o) => synthTap(o, { snr: 50 }).subarray(480));
    const copies = objects.map((o) => {
      const body = analyzeTap(synthTap(o, { snr: 50 }), 48000, PRE_ROLL);
      return renderBody(body, { sampleRate: 48000, velocity: 1, seconds: 0.35 });
    });
    originals.forEach((a, i) => {
      const own = spectralDistance(a, copies[i]!, 48000);
      expect(own).toBeLessThan(4);
      copies.forEach((b, j) => {
        if (j !== i) expect(spectralDistance(a, b, 48000)).toBeGreaterThan(3 * own);
      });
    });
  });
});
