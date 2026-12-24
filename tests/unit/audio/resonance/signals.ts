/**
 * Physical test signals, synthesised directly from the damped-sinusoid formula so that they
 * share no code with the implementation under test.
 */
import { createMelFilterBank } from '@/audio/analysis/dsp-utils';
import { FFT } from '@/audio/analysis/FFT';
import type { Body, ContactNoise, Mode } from '@/types/resonance';

export type ModeSpec = readonly [freq: number, decay: number, amp: number, phase: number];

/** Park-Miller, summed to near-Gaussian with unit variance */
export function gaussian(seed: number): () => number {
  let s = (seed * 48271) % 2147483647 || 1;
  const u = () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647 - 0.5;
  };
  return () => {
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += u();
    return sum;
  };
}

export interface TapOptions {
  fs?: number;
  /** Peak signal to rms noise, dB */
  snr?: number;
  seed?: number;
  click?: number;
  /** Seconds after the first tap at which another one lands */
  nextTap?: number;
  seconds?: number;
  gain?: number;
}

export const PRE_ROLL = 0.01;

export function synthTap(modes: readonly ModeSpec[], o: TapOptions = {}): Float32Array {
  const { fs = 48000, snr = 60, seed = 1, click = 0.3, seconds = 0.4, gain = 0.3 } = o;
  const x = new Float64Array(Math.round(seconds * fs));
  const noise = gaussian(seed);
  for (const at of o.nextTap === undefined ? [0] : [0, o.nextTap]) {
    const start = Math.round((PRE_ROLL + at) * fs);
    for (let i = start; i < x.length; i++) {
      const t = (i - start) / fs;
      let v = click * Math.exp(-t / 0.0008) * noise() * 0.5;
      for (const [f, d, a, p] of modes)
        v += a * Math.exp(-t / d) * Math.sin(2 * Math.PI * f * t + p);
      x[i]! += gain * v;
    }
  }
  const peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const level = peak * 10 ** (-snr / 20);
  return Float32Array.from(x, (v) => v + level * noise());
}

export function nearest(body: Body, freq: number): Mode {
  const found = [...body.modes].sort(
    (a, b) => Math.abs(a.freq - freq) - Math.abs(b.freq - freq),
  )[0];
  if (found === undefined) throw new Error('body has no modes');
  return found;
}

export const QUIET: ContactNoise = { level: 0.1, decay: 0.002, centroid: 3000 };

export const DESK: readonly ModeSpec[] = [
  [142, 0.018, 1, 0.3],
  [231, 0.012, 0.8, 1.2],
  [388, 0.009, 0.6, 2],
  [655, 0.006, 0.45, 0.4],
];
export const MUG: readonly ModeSpec[] = [
  [1850, 0.06, 1, 0.1],
  [2210, 0.05, 0.6, 0.6],
  [4300, 0.03, 0.4, 1],
];
export const GLASS: readonly ModeSpec[] = [
  [1210, 0.35, 1, 0],
  [2890, 0.2, 0.5, 1],
  [5230, 0.09, 0.3, 2],
];

/**
 * Log-spectral distance in dB rms over 32 mel bands and the first 100 ms, after matching
 * overall level. Cells more than 40 dB below the loudest are ignored.
 */
export function spectralDistance(a: Float32Array, b: Float32Array, fs: number): number {
  const size = 1024;
  const bank = createMelFilterBank(32, size, fs);
  const fft = new FFT(size);
  const analyse = (x: Float32Array): number[] => {
    const cells: number[] = [];
    for (let s = 0; s < fs * 0.1; s += 256) {
      const frame = new Float32Array(size);
      for (let i = 0; i < size; i++) {
        frame[i] = (x[s + i] ?? 0) * (0.5 + 0.5 * Math.cos((Math.PI * i) / size));
      }
      fft.forward(frame);
      for (const w of bank) {
        let e = 0;
        for (let k = 0; k <= size / 2; k++) {
          e += w[k]! * (fft.realBuffer[k]! ** 2 + (fft.imagBuffer[k] ?? 0) ** 2);
        }
        cells.push(e);
      }
    }
    return cells;
  };
  const ca = analyse(a);
  const cb = analyse(b);
  const sum = (c: number[]) => c.reduce((p, q) => p + q, 0);
  const gain = sum(ca) / sum(cb);
  const top = Math.max(...ca);
  let total = 0;
  let count = 0;
  ca.forEach((v, i) => {
    const w = cb[i]! * gain;
    if (Math.max(v, w) < top * 1e-4) return;
    total += (10 * Math.log10((v + top * 1e-5) / (w + top * 1e-5))) ** 2;
    count++;
  });
  return Math.sqrt(total / count);
}
