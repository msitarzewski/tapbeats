import { Color } from 'three';

import type { MaterialKind } from '@/types/resonance';

/** One of several looks for bodies of the same material, so two woods never look alike */
export interface Finish {
  /** Average colour of the surface as lit by white light; the pins take it too */
  readonly color: string;
  /** Contrast of the grain, 1 as modelled */
  readonly grain: number;
  /** Quarter turns of the body, so that the grain runs another way (square bodies only) */
  readonly turn: number;
}

const look = (color: string, grain = 1, turn = 0): Finish => ({ color, grain, turn });

/** Neighbours in each list differ most, as voices are numbered in the order they were found */
const FINISHES: Record<MaterialKind, readonly [Finish, ...Finish[]]> = {
  wood: [
    look('#6b4227'), // walnut
    look('#b48d5a', 0.8, 1), // oak
    look('#74241a', 0.9, 2), // padauk
    look('#2a2422', 1.3, 3), // ebony
    look('#a5642a', 1.2), // pine
    look('#7f786b', 1.1, 1), // weathered ash
  ],
  metal: [
    look('#bc935c'), // brass
    look('#aeb3b8', 0.6), // steel
    look('#b4583a', 0.9), // copper
    look('#474b52', 1.2), // gunmetal
    look('#7a5a30', 1.3), // old bronze
    look('#4a648c', 1), // blued steel
  ],
  glass: [
    look('#598e80'), // bottle
    look('#b06f22'), // amber
    look('#2f5fb4'), // cobalt
    look('#77777c'), // smoke
    look('#ab4a5e'), // ruby
    look('#8b9136'), // olive
  ],
  ceramic: [
    look('#263c42'), // teal
    look('#7a9473', 0.7), // celadon
    look('#641c17', 0.9), // oxblood
    look('#1b3272', 1), // cobalt
    look('#a2702a', 0.8), // ochre
    look('#1d1a19', 1.2), // tenmoku
  ],
  cardboard: [
    look('#94704f'), // kraft
    look('#6b6d70', 1, 1), // grey board
    look('#74402f', 1.1, 2), // red board
    look('#38332f', 1.1, 3), // black board
    look('#8c7a55', 1.1), // straw board
    look('#686b45', 1, 1), // green board
  ],
  soft: [
    look('#535255'), // charcoal
    look('#7d6d57', 1, 1), // oatmeal
    look('#26375e', 1, 2), // navy
    look('#4b5a33', 1, 3), // moss
    look('#5f2330'), // wine
    look('#a07a34', 1, 1), // mustard
  ],
};

/** Average linear colour of each baked texture, which a finish replaces with its own */
export const TEXTURE_MEAN: Record<MaterialKind, readonly [number, number, number]> = {
  wood: [0.2271, 0.1125, 0.0534],
  metal: [0.5036, 0.2922, 0.1072],
  glass: [1, 1, 1],
  ceramic: [0.0192, 0.0459, 0.0549],
  cardboard: [0.3591, 0.2149, 0.1098],
  soft: [0.0854, 0.0848, 0.09],
};

/** A slim pin catches less light than a broad plate; this evens the two out */
const PIN_GAIN: Record<MaterialKind, number> = {
  wood: 2.3,
  metal: 1.4,
  glass: 1.6,
  ceramic: 2.4,
  cardboard: 1.6,
  soft: 1.7,
};

/** Linear luminance */
const DARKEST_PIN = 0.07;

export const FINISH_COUNT = 6;

export function finishFor(kind: MaterialKind, index: number): Finish {
  return FINISHES[kind][index] ?? FINISHES[kind][0];
}

export function pinColor(kind: MaterialKind, index: number): Color {
  const color = new Color(finishFor(kind, index).color).multiplyScalar(PIN_GAIN[kind]);
  // Black pins would vanish on the dark stone
  const light = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
  color.multiplyScalar(Math.max(1, DARKEST_PIN / light));
  // Scale rather than clip, so the hue survives
  return color.multiplyScalar(1 / Math.max(1, color.r, color.g, color.b));
}

/**
 * Gives every voice its own finish number: the one its id asks for, or the next free one. Voices
 * that already have one keep it for as long as they exist.
 */
export function assignFinishes(
  ids: readonly number[],
  before: ReadonlyMap<number, number>,
): Map<number, number> {
  const given = new Map<number, number>();
  for (const id of ids) {
    const kept = before.get(id);
    if (kept !== undefined) given.set(id, kept);
  }
  const taken = new Set(given.values());
  for (const id of ids) {
    if (given.has(id)) continue;
    let index = ((id % FINISH_COUNT) + FINISH_COUNT) % FINISH_COUNT;
    for (let tries = 0; tries < FINISH_COUNT && taken.has(index); tries++) {
      index = (index + 1) % FINISH_COUNT;
    }
    given.set(id, index);
    taken.add(index);
  }
  return given;
}
