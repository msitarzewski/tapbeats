export interface ClickHit {
  readonly id: number;
  readonly time: number;
  readonly velocity: number;
  readonly voice: number;
  /** The sound that voice counts as */
  readonly sound: number;
}

/** Longest wait between an action and its after-click: a button let go, a breath after a pop */
export const MAX_WAIT_SECONDS = 0.11;
/** An after-click is weaker than what caused it. Velocity is on a loudness scale: this is a lot. */
const WEAKER_BY = 0.1;
/** A finger does not time the release as well as a machine would */
const MAX_SPREAD_SECONDS = 0.02;
const ALLOWANCE_SECONDS = 0.035;
const ENOUGH_PAIRS = 3;
/** Nearly every time, or it is part of the rhythm */
const MOSTLY = 0.8;
/** Some after-clicks are too soft to be heard */
const USUALLY = 0.6;
/** The silence around a pair, in lengths of the pair: a fast roll has none */
const ROOM_AROUND = 1.6;

/** Voices known to click twice, and how long after */
export type AfterClickRules = ReadonlyMap<number, number>;

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

export const isWeaker = (next: number, first: number): boolean => next <= first - WEAKER_BY;

/** Whether `next` is the after-click of `first`, going by a rule that was found before */
export function isAfterClick(first: ClickHit, next: ClickHit, rules: AfterClickRules): boolean {
  const wait = rules.get(first.voice);
  return (
    wait !== undefined &&
    Math.abs(next.time - first.time - wait) <= ALLOWANCE_SECONDS &&
    isWeaker(next.velocity, first.velocity)
  );
}

interface Pair {
  readonly first: ClickHit;
  readonly next: ClickHit;
  readonly wait: number;
}

/** Two hits close together with silence around them, the second weaker */
function findPairs(sorted: readonly ClickHit[]): Pair[] {
  const pairs: Pair[] = [];
  sorted.forEach((first, i) => {
    const next = sorted[i + 1];
    if (next === undefined || pairs.at(-1)?.next === first) return;
    const wait = next.time - first.time;
    const roomBefore = first.time - (sorted[i - 1]?.time ?? -Infinity);
    const roomAfter = (sorted[i + 2]?.time ?? Infinity) - next.time;
    if (wait > MAX_WAIT_SECONDS || !isWeaker(next.velocity, first.velocity)) return;
    if (Math.min(roomBefore, roomAfter) >= ROOM_AROUND * wait) pairs.push({ first, next, wait });
  });
  return pairs;
}

/**
 * Finds hits that come in two: as a rule, when the first is played, a weaker click follows after the
 * same short wait, and that click is never heard by itself. A rhythm does not do this. Fast
 * playing has hits all around, and its quieter strokes also fall in other places.
 */
export function findAfterClicks(
  hits: readonly ClickHit[],
  before: AfterClickRules = new Map(),
): { rules: AfterClickRules; after: ReadonlySet<number> } {
  const sorted = [...hits].sort((a, b) => a.time - b.time);
  const pairs = findPairs(sorted);
  const nexts = new Set(pairs.map((p) => p.next));
  const firsts = new Set(pairs.map((p) => p.first));
  // The latest hit may still be waiting for its click
  const played = sorted.slice(0, -1).filter((h) => !nexts.has(h));
  /** How many hits of these voices have a click after them */
  const share = (voices: ReadonlySet<number>, own: readonly Pair[]): number => {
    const all = played.filter((h) => voices.has(h.voice));
    return own.filter((p) => voices.has(p.first.voice)).length / Math.max(1, all.length);
  };

  // By sound first, as a click varies too; by voice where it is lumped in with something else
  const found = new Map<number, number>();
  for (const key of ['sound', 'voice'] as const) {
    for (const click of new Set(pairs.map((p) => p.next[key]))) {
      const own = pairs.filter((p) => p.next[key] === click);
      const all = sorted.filter((h) => h[key] === click && !firsts.has(h));
      if (own.length < MOSTLY * all.length) continue;
      const voices = new Set(
        own.map((p) => p.first.voice).filter((voice) => share(new Set([voice]), own) >= 0.5),
      );
      const counted = own.filter((p) => voices.has(p.first.voice));
      if (counted.length < ENOUGH_PAIRS || share(voices, own) < USUALLY) continue;
      const waits = counted.map((p) => p.wait);
      const wait = mean(waits);
      if (Math.sqrt(mean(waits.map((w) => (w - wait) ** 2))) > MAX_SPREAD_SECONDS) continue;
      for (const voice of voices) if (!found.has(voice)) found.set(voice, wait);
    }
  }

  // What was learned before holds until there is as much to say against it
  const rules = new Map(before);
  for (const voice of before.keys()) {
    if (played.filter((h) => h.voice === voice).length >= ENOUGH_PAIRS) rules.delete(voice);
  }
  for (const [voice, wait] of found) rules.set(voice, wait);

  const after = new Set<number>();
  sorted.forEach((next, i) => {
    const first = sorted[i - 1];
    if (first !== undefined && !after.has(first.id) && isAfterClick(first, next, rules)) {
      after.add(next.id);
    }
  });
  return { rules, after };
}
