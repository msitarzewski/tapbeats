import { describe, expect, it } from 'vitest';

import { placeModes, plateModes } from '@/stage/chladni';
import { restingBody, RESTING_FIGURES } from '@/stage/resting';

describe('restingBody', () => {
  it('is always a plate whose modes land exactly on figures', () => {
    for (let i = 0; i < RESTING_FIGURES; i++) {
      const { modes } = restingBody(i);
      const placed = placeModes(modes, 'round');
      expect(placed.length).toBeGreaterThan(0);
      const [first, ...rest] = placed;
      if (first === undefined) return;
      expect(plateModes('round')).toContainEqual(
        expect.objectContaining({ m: first.m, n: first.n }),
      );
      for (const other of rest) {
        const measured = other.source.freq / first.source.freq;
        expect(other.order / first.order).toBeCloseTo(measured, 6);
      }
    }
  });
});
