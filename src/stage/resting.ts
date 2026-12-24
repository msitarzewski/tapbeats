import type { Body } from '@/types/resonance';

import { pitchForOrder, plateModes } from './chladni';

/** Diameter/circle pairs that make handsome figures on the brass plate shown before any voice */
const FIGURES: readonly (readonly (readonly [number, number, number])[])[] = [
  [[4, 2, 1], [0, 3, 0.7]],
  [[6, 1, 1], [3, 2, 0.6]],
  [[2, 3, 1], [6, 1, 0.5]],
  [[5, 2, 1], [0, 3, 0.55]],
  [[5, 1, 1], [2, 2, 0.7]],
]; // prettier-ignore

export const RESTING_FIGURES = FIGURES.length;

/** A brass plate tuned so that placeModes finds the chosen figure */
export function restingBody(index: number): Body {
  const figure = (FIGURES[index % FIGURES.length] ?? []).flatMap(([m, n, amp]) => {
    const mode = plateModes('round').find((c) => c.m === m && c.n === n);
    return mode === undefined ? [] : [{ order: mode.order, amp }];
  });
  const lead = figure[0]?.order ?? 1;
  return {
    modes: figure.map(({ order, amp }) => ({
      freq: (pitchForOrder(lead) * order) / lead,
      decay: 0.5,
      amp,
      phase: 0,
    })),
    noise: { level: 0, decay: 0.01, centroid: 1000 },
    material: { kind: 'metal', confidence: 1, damping: 0.001 },
  };
}
