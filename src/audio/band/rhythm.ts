import type { Groove } from './groove';

/** A pitched note on the straight sixteenth grid, before swing is put back */
export interface SlotNote {
  readonly start: number;
  /** Exclusive */
  readonly end: number;
  readonly midi: number;
  readonly velocity: number;
}

/** [onset, length] in sixteenths */
export type Cell = readonly (readonly [number, number])[];

/**
 * How well a rhythm answers the player. Off-beat notes want a gap to sit in; nothing should
 * tread on the backbeat. Averaged over the places the cell will be repeated.
 */
export function conversation(cell: Cell, groove: Groove, starts: readonly number[]): number {
  let score = 0;
  for (const start of starts) {
    for (const [onset] of cell) {
      const slot = (start + onset) % groove.slots;
      const isPlayed = (groove.all[slot] ?? 0) > 0;
      if ((groove.back[slot] ?? 0) > 0) score -= 1.2;
      else if (isPlayed) score += slot % 4 === 0 ? 0.3 : -0.4;
      else score += slot % 4 === 0 ? 0.4 : 0.6;
    }
  }
  return score / Math.max(1, starts.length * cell.length);
}

/** Weight for a seeded choice: good fits are likely, poor fits are nearly impossible */
export function fitness(
  cell: Cell,
  groove: Groove,
  starts: readonly number[],
  wanted: number,
): number {
  const misfit = Math.abs(cell.length - wanted);
  return Math.exp(3 * conversation(cell, groove, starts) - 1.1 * misfit * misfit);
}

export const lerp = (from: number, to: number, amount: number): number =>
  from + (to - from) * amount;
