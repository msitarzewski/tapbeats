import { isWeaker, MAX_WAIT_SECONDS } from './afterClicks';
import { bodyDistance } from './tapFeatures';

import type { Take } from './TaughtSounds';

/** Something heard while the player was showing a sound */
export interface Shown extends Take {
  readonly id: number;
  /** -Infinity for examples from before */
  readonly time: number;
  readonly velocity: number;
}

export interface Repeated {
  /** The sound the player was making, once for every time it was made */
  readonly takes: readonly Shown[];
  /** What it takes to make that sound, but is not it: fingers on the way, a button let go */
  readonly around: readonly Shown[];
  /** Heard, and neither */
  readonly unsure: readonly Shown[];
  /** Other sounds that kept coming back, heaviest first, in case the wrong one was picked */
  readonly rivals: readonly (readonly Shown[])[];
}

/** A finger on its way and the hit it is on its way to are this close together */
const AROUND_SECONDS = 0.5;
/** Voices of one sound lie within this of each other on average; 1 is the edge of a sound */
const SAME = 1.1;
/** A take this much further from the others than usual, and at least this far, is a slip */
const ODD_FACTOR = 2.2;
const ODD_DISTANCE = 1;
/** Softer hits next to a louder one are takes only if they are plainly the same sound */
const PLAINLY_SAME = 0.6;
/** Nearer than this to the sound it could be the sound, and must not be taught as noise */
const CLEARLY_NOT = 0.75;
/** Twice may be chance */
const KEEPS_COMING = 3;

/** Buried bands make the distance depend on which one is asked about */
const between = (a: Take, b: Take): number =>
  (bodyDistance(a.body, b.body) + bodyDistance(b.body, a.body)) / 2;

/** To the closest two, as TaughtSounds does it */
function toNearest(from: Shown, group: readonly Shown[]): number {
  const [first = Infinity, second = first] = group
    .filter((e) => e !== from)
    .map((e) => between(e, from))
    .sort((a, b) => a - b);
  return (first + second) / 2;
}

/** Groups of like sounds, by average distance. `kept` ones are one sound whatever they are like. */
function sort(events: readonly Shown[], kept: ReadonlySet<number>): Shown[][] {
  const known = events.filter((e) => kept.has(e.id));
  let groups = events.filter((e) => !kept.has(e.id)).map((e) => ({ members: [e] }));
  if (known.length > 0) groups.unshift({ members: known });
  let links = groups.map((a) =>
    groups.map((b) => {
      const all = a.members.flatMap((x) => b.members.map((y) => between(x, y)));
      return all.reduce((sum, d) => sum + d, 0) / all.length;
    }),
  );
  for (;;) {
    let best = { i: 0, j: 0, distance: Infinity };
    links.forEach((row, i) => {
      row.forEach((distance, j) => {
        if (i < j && distance < best.distance) best = { i, j, distance };
      });
    });
    const { i, j } = best;
    const [a, b] = [groups[i], groups[j]];
    if (best.distance > SAME || a === undefined || b === undefined) break;
    const [n, m] = [a.members.length, b.members.length];
    const merged = links.map((row) => ((row[i] ?? 0) * n + (row[j] ?? 0) * m) / (n + m));
    links = links.map((row, x) =>
      row.map((d, y) => (x === i ? merged[y] : y === i ? merged[x] : d) ?? d),
    );
    links = links.filter((_, x) => x !== j).map((row) => row.filter((_, y) => y !== j));
    groups[i] = { members: [...a.members, ...b.members] };
    groups = groups.filter((_, x) => x !== j);
  }
  return groups.map((g) => g.members);
}

/** Loud and often. Velocity is on a loudness scale, so many soft rubs do not add up to one hit. */
const weigh = (group: readonly Shown[]): number =>
  group.reduce((sum, e) => sum + e.velocity ** 2, 0);

/**
 * Finds the sound a player keeps making among everything else the microphone picked up. In each
 * attempt the sound is what stands out, and it is what the attempts have in common.
 *
 * `kept`: examples from before, which are the sound. `picked`: hits the player said are the sound.
 */
export function findRepeated(
  events: readonly Shown[],
  kept: ReadonlySet<number> = new Set(),
  picked: ReadonlySet<number> = new Set(),
): Repeated {
  const near = (a: Shown, b: Shown): boolean =>
    a !== b && Math.abs(a.time - b.time) <= AROUND_SECONDS;
  const isOutdone = (e: Shown): boolean =>
    events.some((other) => near(e, other) && isWeaker(e.velocity, other.velocity));
  const groups = sort(events, kept).sort((a, b) => weigh(b) - weigh(a));
  const count = (group: readonly Shown[], ids: ReadonlySet<number>): number =>
    group.filter((e) => ids.has(e.id)).length;

  const standsOut = events.filter((e) => kept.has(e.id) || !isOutdone(e));
  const chosen =
    count(events, picked) > 0
      ? [...groups].sort((a, b) => count(b, picked) - count(a, picked))[0]
      : (groups.find((g) => count(g, kept) > 0) ??
        sort(standsOut, kept).sort((a, b) => weigh(b) - weigh(a))[0]);
  if (chosen === undefined) return { takes: [], around: [], unsure: [], rivals: [] };

  const spread = chosen
    .map((e) => toNearest(e, chosen))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const middle = spread[spread.length >> 1] ?? 0;
  const odd = Math.max(ODD_DISTANCE, middle * ODD_FACTOR);
  const isTake = (e: Shown): boolean => {
    if (kept.has(e.id) || picked.has(e.id)) return true;
    const distance = toNearest(e, chosen);
    if (count(events, picked) > 0 || !isOutdone(e)) {
      return chosen.length === 1 ? chosen.includes(e) : distance <= odd;
    }
    // A button let go sounds much like the button pressed
    const isAfter = events.some((o) => o.time < e.time && e.time - o.time <= MAX_WAIT_SECONDS);
    return !isAfter && distance <= PLAINLY_SAME;
  };
  const takes = events.filter(isTake);
  const rest = events.filter((e) => !takes.includes(e));
  const around = rest.filter(
    (e) =>
      toNearest(e, takes) > CLEARLY_NOT &&
      takes.some(
        (take) => near(e, take) && (picked.size > 0 || isWeaker(e.velocity, take.velocity)),
      ),
  );
  const isRival = (group: readonly Shown[]): boolean =>
    group.length >= KEEPS_COMING && group.every((e) => rest.includes(e));
  return {
    takes,
    around,
    unsure: rest.filter((e) => !around.includes(e)),
    rivals: sort(rest, new Set())
      .filter(isRival)
      .sort((a, b) => weigh(b) - weigh(a)),
  };
}
