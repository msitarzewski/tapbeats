import { describe, expect, it } from 'vitest';

import { assignFinishes, FINISH_COUNT, finishFor, pinColor } from '@/stage/finishes';
import type { MaterialKind } from '@/types/resonance';

const KINDS: MaterialKind[] = ['wood', 'metal', 'glass', 'ceramic', 'cardboard', 'soft'];

describe('finishes', () => {
  it('gives six voices six different finishes, whatever their ids', () => {
    for (const ids of [
      [0, 1, 2, 3, 4, 5],
      [1, 7, 13, 19, 25, 31],
      [3, 9, 4, 100, 5, 6],
    ]) {
      expect(new Set(assignFinishes(ids, new Map()).values()).size).toBe(FINISH_COUNT);
    }
  });

  it('keeps a finish while other voices come and go', () => {
    const first = assignFinishes([1, 7, 2], new Map());
    const second = assignFinishes([8, 7, 2], first);
    expect(second.get(7)).toBe(first.get(7));
    expect(second.get(2)).toBe(first.get(2));
    expect(new Set(second.values()).size).toBe(3);
  });

  it('has a distinct look and pin for every finish of every material', () => {
    for (const kind of KINDS) {
      const indices = Array.from({ length: FINISH_COUNT }, (_, i) => i);
      expect(new Set(indices.map((i) => finishFor(kind, i).color)).size).toBe(FINISH_COUNT);
      const pins = indices.map((i) => pinColor(kind, i));
      expect(new Set(pins.map((pin) => pin.getHexString())).size).toBe(FINISH_COUNT);
      for (const pin of pins) expect(Math.max(pin.r, pin.g, pin.b)).toBeLessThanOrEqual(1.0001);
    }
  });
});
