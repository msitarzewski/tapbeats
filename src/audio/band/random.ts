/** Independent, repeatable random stream: one per musical decision, so changing one part never disturbs another */
export type Random = () => number;

export function createRandom(seed: number, stream: string): Random {
  // FNV-1a over the stream name, folded into the seed, then mulberry32
  let state = (seed ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < stream.length; i++) {
    state = Math.imul(state ^ stream.charCodeAt(i), 0x01000193) >>> 0;
  }
  state = Math.imul(state ^ (state >>> 15), 0x85ebca6b) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pick by weight. The list must not be empty. */
export function pickWeighted<T>(
  random: Random,
  options: readonly [T, ...T[]],
  weigh: (option: T) => number,
): T {
  let total = 0;
  for (const option of options) total += Math.max(0, weigh(option));
  let ticket = random() * total;
  for (const option of options) {
    ticket -= Math.max(0, weigh(option));
    if (ticket < 0) return option;
  }
  return options[0];
}

export function pick<T>(random: Random, options: readonly [T, ...T[]]): T {
  return pickWeighted(random, options, () => 1);
}
