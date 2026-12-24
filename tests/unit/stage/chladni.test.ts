import { describe, expect, it } from 'vitest';

import {
  bakeModes,
  besselI,
  besselJ,
  MODES_PER_PLATE,
  modeHeight,
  placeModes,
  plateModes,
  plateScale,
  plateShape,
  roundPlateRoots,
  visualDecay,
  visualRate,
} from '@/stage/chladni';
import type { Mode } from '@/types/resonance';

const mode = (freq: number, amp: number, phase = 0, decay = 0.2): Mode => ({
  freq,
  amp,
  phase,
  decay,
});

describe('bessel functions', () => {
  it('match tabulated values', () => {
    expect(besselJ(0, 2.404825557695773)).toBeCloseTo(0, 10);
    expect(besselJ(1, 1)).toBeCloseTo(0.4400505857, 9);
    expect(besselJ(3, 12)).toBeCloseTo(0.1951369395, 8);
    expect(besselI(0, 1)).toBeCloseTo(1.2660658778, 9);
    expect(besselI(2, 3)).toBeCloseTo(2.2452124409, 8);
  });
});

describe('free round plate', () => {
  it("reproduces Leissa's published frequencies (Poisson 0.33)", () => {
    const squared = (n: number, i: number) => (roundPlateRoots(n)[i] ?? NaN) ** 2;
    expect(squared(2, 0)).toBeCloseTo(5.253, 1);
    expect(squared(0, 0)).toBeCloseTo(9.084, 1);
    expect(squared(3, 0)).toBeCloseTo(12.23, 1);
    expect(squared(1, 0)).toBeCloseTo(20.52, 1);
    expect(squared(2, 1)).toBeCloseTo(35.25, 1);
  });

  it('lists the two-diameter figure first', () => {
    expect(plateModes('round')[0]).toMatchObject({ m: 2, n: 0 });
  });

  it('has as many nodal circles as its index says', () => {
    const figure = plateModes('round').find((c) => c.m === 0 && c.n === 2);
    if (figure === undefined) throw new Error('missing figure');
    const placed = { ...figure, source: mode(100, 1), weight: 1, twist: 0 };
    let crossings = 0;
    for (let r = 0.01; r < 1; r += 0.01) {
      if (modeHeight(placed, r, 0) * modeHeight(placed, r - 0.01, 0) < 0) crossings++;
    }
    expect(crossings).toBe(2);
  });
});

describe('placeModes', () => {
  it('returns nothing for a silent body', () => {
    expect(placeModes([], 'round')).toEqual([]);
    expect(placeModes([mode(200, 0)], 'square')).toEqual([]);
  });

  it('keeps the loudest four, loudest first, with weights summing to one', () => {
    const placed = placeModes(
      [mode(300, 0.2), mode(200, 1), mode(500, 0.6), mode(900, 0.4), mode(1500, 0.1)],
      'square',
    );
    expect(placed.map((p) => p.source.freq)).toEqual([200, 500, 900, 300]);
    expect(placed.reduce((sum, p) => sum + p.weight, 0)).toBeCloseTo(1, 10);
  });

  it('recovers the figures of an actual plate from its frequencies', () => {
    const real = plateModes('round');
    const chosen = [real[1], real[3], real[6]].flatMap((c) => (c === undefined ? [] : [c]));
    const placed = placeModes(
      chosen.map((c, i) => mode(c.order * 20, 1 - i * 0.2)),
      'round',
    );
    expect(placed.map((p) => [p.m, p.n])).toEqual(chosen.map((c) => [c.m, c.n]));
  });

  it('never uses one figure twice and keeps higher modes at least as intricate', () => {
    const placed = placeModes([mode(400, 1), mode(410, 0.9), mode(1200, 0.8)], 'round');
    expect(new Set(placed.map((p) => `${String(p.m)},${String(p.n)}`)).size).toBe(3);
    expect(placed[2]?.order).toBeGreaterThan(placed[0]?.order ?? Infinity);
  });

  it('gives a high-pitched body a finer figure than a low one', () => {
    const low = placeModes([mode(90, 1)], 'square')[0];
    const high = placeModes([mode(2500, 1)], 'square')[0];
    expect(high?.order).toBeGreaterThan(3 * (low?.order ?? Infinity));
  });

  it('is deterministic', () => {
    const modes = [mode(220, 1, 1), mode(530, 0.5, 2), mode(1010, 0.3, 3)];
    expect(placeModes(modes, 'round')).toEqual(placeModes(modes, 'round'));
  });
});

describe('bakeModes', () => {
  it('normalises each figure and leaves unused channels empty', () => {
    const size = 32;
    for (const shape of ['round', 'square'] as const) {
      const data = bakeModes(placeModes([mode(200, 1), mode(520, 0.5, 2.5)], shape), size);
      expect(data).toHaveLength(size * size * MODES_PER_PLATE);
      const peaks = [0, 0, 0, 0];
      data.forEach((value, i) => {
        const x = ((((i >> 2) % size) + 0.5) / size) * 2 - 1;
        const y = ((Math.floor((i >> 2) / size) + 0.5) / size) * 2 - 1;
        if (shape === 'round' && x * x + y * y > 1) return;
        peaks[i % 4] = Math.max(peaks[i % 4] ?? 0, Math.abs(value));
      });
      expect(peaks[0]).toBeCloseTo(1, 6);
      expect(peaks[1]).toBeCloseTo(1, 6);
      expect(peaks[2]).toBe(0);
    }
  });
});

describe('visual mappings', () => {
  it('preserve order', () => {
    expect(visualRate(400)).toBeGreaterThan(visualRate(200));
    expect(visualDecay(1)).toBeGreaterThan(visualDecay(0.05));
    expect(visualDecay(0.001)).toBeGreaterThan(0.1);
    expect(plateScale([mode(80, 1)])).toBeGreaterThan(plateScale([mode(2000, 1)]));
    expect(plateScale([])).toBe(1);
  });

  it('give brittle materials round plates', () => {
    expect(plateShape('glass')).toBe('round');
    expect(plateShape('wood')).toBe('square');
  });
});
