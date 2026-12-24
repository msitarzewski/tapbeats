import { describe, expect, it } from 'vitest';

import { layoutFor, MAX_VOICES } from '@/stage/layout';

describe('layoutFor', () => {
  for (const aspect of [390 / 844, 1.6]) {
    for (let count = 1; count <= MAX_VOICES; count++) {
      it(`places ${String(count)} plates without overlap at aspect ${aspect.toFixed(2)}`, () => {
        const { spots, rx, rz } = layoutFor(count, aspect);
        expect(spots).toHaveLength(count);
        spots.forEach(([x, z], i) => {
          expect(Math.hypot(x / rx, z / rz)).toBeLessThan(1);
          for (const [x2, z2] of spots.slice(i + 1)) {
            expect(Math.hypot(x - x2, z - z2)).toBeGreaterThan(2.1);
          }
        });
      });
    }
  }

  it('clamps out-of-range counts', () => {
    expect(layoutFor(0, 1.6).spots).toHaveLength(1);
    expect(layoutFor(9, 1.6).spots).toHaveLength(MAX_VOICES);
  });
});
