import { describe, expect, it } from 'vitest';

import {
  cholesky,
  choleskySolve,
  complexEigenvalues,
  createCMatrix,
  createNoise,
  dominantEigen,
  esprit,
  hermitianEigen,
} from '@/audio/resonance/linalg';

function randomHermitian(n: number) {
  const rnd = createNoise(7);
  const a = createCMatrix(n, n);
  for (let i = 0; i < n; i++) {
    a.re[i * n + i] = rnd() * 3;
    for (let j = i + 1; j < n; j++) {
      const r = rnd();
      const m = rnd();
      a.re[i * n + j] = r;
      a.im[i * n + j] = m;
      a.re[j * n + i] = r;
      a.im[j * n + i] = -m;
    }
  }
  return a;
}

describe('linalg', () => {
  it('solves symmetric positive systems and rejects indefinite ones', () => {
    const a = Float64Array.from([4, 1, 1, 3]);
    const b = Float64Array.from([1, 2]);
    expect(cholesky(a, 2)).toBe(true);
    choleskySolve(a, 2, b);
    expect(b[0]).toBeCloseTo(1 / 11, 12);
    expect(b[1]).toBeCloseTo(7 / 11, 12);
    expect(cholesky(Float64Array.from([1, 2, 2, 1]), 2)).toBe(false);
  });

  it('diagonalises a Hermitian matrix: A·v = λ·v', () => {
    const n = 9;
    const a = randomHermitian(n);
    const { values, vectors } = hermitianEigen(a);
    for (let k = 0; k < n; k++) {
      for (let i = 0; i < n; i++) {
        let r = 0;
        let m = 0;
        for (let j = 0; j < n; j++) {
          r +=
            a.re[i * n + j]! * vectors.re[j * n + k]! - a.im[i * n + j]! * vectors.im[j * n + k]!;
          m +=
            a.re[i * n + j]! * vectors.im[j * n + k]! + a.im[i * n + j]! * vectors.re[j * n + k]!;
        }
        expect(r).toBeCloseTo(values[k]! * vectors.re[i * n + k]!, 9);
        expect(m).toBeCloseTo(values[k]! * vectors.im[i * n + k]!, 9);
      }
      if (k > 0) expect(values[k]!).toBeLessThanOrEqual(values[k - 1]!);
    }
  });

  it('finds dominant eigenvalues that match the full decomposition', () => {
    const n = 12;
    const h = randomHermitian(n);
    // Two directions far stronger than the rest, as signals are over noise
    for (const [i, s] of [
      [2, 400],
      [7, 90],
    ] as const) {
      h.re[i * n + i] = h.re[i * n + i]! + s;
    }
    const full = hermitianEigen(h).values;
    const top = dominantEigen(h, 4).values;
    expect(top[0]).toBeCloseTo(full[0]!, 6);
    expect(top[1]).toBeCloseTo(full[1]!, 6);
  });

  it('finds the eigenvalues of a companion matrix, i.e. polynomial roots', () => {
    const roots = [
      [0.9, 0.3],
      [0.9, -0.3],
      [-0.5, 0.1],
      [0.2, 0.95],
      [0.88, 0.31],
    ] as const;
    let poly: [number, number][] = [[1, 0]];
    for (const [r, i] of roots) {
      const next: [number, number][] = [
        ...poly.map((c) => [c[0], c[1]] as [number, number]),
        [0, 0],
      ];
      poly.forEach(([a, b], k) => {
        next[k + 1]![0] -= a * r - b * i;
        next[k + 1]![1] -= a * i + b * r;
      });
      poly = next;
    }
    const n = roots.length;
    const c = createCMatrix(n, n);
    for (let j = 0; j < n; j++) {
      c.re[j] = -poly[j + 1]![0];
      c.im[j] = -poly[j + 1]![1];
      if (j > 0) c.re[j * n + j - 1] = 1;
    }
    const e = complexEigenvalues(c);
    for (const [r, i] of roots) {
      let best = Infinity;
      for (let k = 0; k < n; k++) best = Math.min(best, Math.hypot(e.re[k]! - r, e.im[k]! - i));
      expect(best).toBeLessThan(1e-8);
    }
  });

  it('recovers exact poles of a noiseless damped sum', () => {
    const truth = [
      { omega: 0.4, damp: 0.02 },
      { omega: 0.5, damp: 0.05 },
      { omega: -1.2, damp: 0.1 },
    ];
    const n = 120;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    for (const p of truth) {
      for (let k = 0; k < n; k++) {
        re[k] = re[k]! + Math.exp(-p.damp * k) * Math.cos(p.omega * k + 1);
        im[k] = im[k]! + Math.exp(-p.damp * k) * Math.sin(p.omega * k + 1);
      }
    }
    const poles = esprit(re, im, 8);
    for (const p of truth) {
      const hit = poles.find((q) => Math.abs(q.omega - p.omega) < 1e-4);
      expect(hit?.damp).toBeCloseTo(p.damp, 4);
    }
  });
});
