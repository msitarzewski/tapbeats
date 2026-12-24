/** Where the plates stand on the plinth. Units: one plate is 2 wide. */

export interface StageLayout {
  /** Plate centres as x, z pairs; z grows toward the viewer */
  readonly spots: readonly (readonly [number, number])[];
  /** Half axes of the oval that encloses every plate */
  readonly rx: number;
  readonly rz: number;
}

const SPACING = 2.26;
/** Room each plate needs around its centre */
const CLEARANCE = 1.08;
const ALONE = 1.22;

type Spots = readonly (readonly [number, number])[];

const LANDSCAPE: readonly Spots[] = [
  [[0, 0]],
  [[-0.52, 0], [0.52, 0]],
  [[-0.58, -0.36], [0.58, -0.36], [0, 0.56]],
  [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]],
  [[-1, -0.46], [0, -0.46], [1, -0.46], [-0.52, 0.46], [0.52, 0.46]],
  [[-1, -0.44], [0, -0.54], [1, -0.44], [-1, 0.56], [0, 0.46], [1, 0.56]],
]; // prettier-ignore

const PORTRAIT: readonly Spots[] = [
  [[0, 0]],
  [[0, -0.52], [0, 0.52]],
  [[0, -0.58], [-0.5, 0.36], [0.5, 0.36]],
  [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]],
  [[-0.52, -0.86], [0.52, -0.86], [0, 0], [-0.52, 0.86], [0.52, 0.86]],
  [[-0.5, -1], [0.5, -1], [-0.5, 0], [0.5, 0], [-0.5, 1], [0.5, 1]],
]; // prettier-ignore

export const MAX_VOICES = LANDSCAPE.length;

/** Half width of the smallest oval of this stretch (depth / width) around all plates */
function reachFor(spots: readonly (readonly [number, number])[], stretch: number): number {
  let reach = 0;
  for (const [x, z] of spots) {
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * 2 * Math.PI;
      const px = x + CLEARANCE * Math.cos(a);
      const pz = z + CLEARANCE * Math.sin(a);
      reach = Math.max(reach, Math.hypot(px, pz / stretch));
    }
  }
  return reach;
}

export function layoutFor(count: number, aspect: number): StageLayout {
  const portrait = aspect < 1;
  const table = portrait ? PORTRAIT : LANDSCAPE;
  const index = Math.min(MAX_VOICES, Math.max(1, count)) - 1;
  const spots = (table[index] ?? [[0, 0] as const]).map(
    ([x, z]) => [x * SPACING, z * SPACING] as const,
  );
  // A single plate gets a round plinth; groups get the oval that lets them appear largest
  if (spots.length === 1) return { spots, rx: ALONE, rz: ALONE };
  let best = { rx: 0, rz: 0 };
  let bestCost = Infinity;
  for (let stretch = 0.7; stretch <= 1.32; stretch += 0.05) {
    const rx = reachFor(spots, stretch);
    const rz = rx * stretch;
    // Tilted view: depth appears shortened. The sum keeps the oval compact when either fits
    const cost = Math.max(rx / aspect, rz * (portrait ? 0.88 : 0.72)) + 0.12 * (rx + rz);
    if (cost < bestCost) {
      best = { rx, rz };
      bestCost = cost;
    }
  }
  return { spots, ...best };
}
