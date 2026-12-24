import { ATTACK_BAND_COUNT, attackDistance, bodyDistance } from './tapFeatures';

/** One example the player gave of a sound */
export interface Take {
  /** LiveHit.attack */
  readonly attack: readonly number[];
  /** describeBody() of its recording */
  readonly body: readonly number[];
}

export interface Taught {
  readonly voiceId: number;
  readonly takes: readonly Take[];
  /** What is heard around this sound and is not it, such as fingers on their way to it */
  readonly around?: readonly Take[];
}

/** The answer for what is none of the player's sounds */
export const NO_VOICE = -1;

interface Known extends Taught {
  /** How far a tap may be from the takes and still be this sound, learned from their spread */
  readonly attackReach: number;
  readonly bodyReach: number;
}

/** A sound always made the same way still gets some room, and a wild one does not get it all */
const LEAST_REACH = 0.75;
const MOST_REACH = 1;
/** New taps stray further than the takes did among themselves */
const ROOM = 1.35;
/** A tap already answered as this sound needs a clearer reason to become something else */
const LOYALTY = 1.1;
/** With the app's own sound in the recording a tap may look this much further away */
const DOUBT = 1.2;

/** As far from the noises heard in a lesson as one of them may be */
const NOISE_REACH = 0.9;

/** With more than this share of a tap buried under other sounds, it matches nearly anything */
const MOST_BURIED = 0.5;

/** Whether enough of a tap can be made out to say that it is, or is not, a taught sound */
export function isReadable(levels: readonly number[]): boolean {
  return levels.filter((level) => level < 0).length <= MOST_BURIED * levels.length;
}

const measureBody = (a: Take, b: Take): number => bodyDistance(a.body, b.body);
const measureAttack = (a: Take, b: Take): number => attackDistance(a.attack, b.attack);

/** Distance to the closest examples; two of them, so that one odd take cannot decide alone */
function nearest(distances: readonly number[]): number {
  const [first = Infinity, second = first] = [...distances].sort((a, b) => a - b);
  return (first + second) / 2;
}

/** How far each take is from the others */
export function strays(
  takes: readonly Take[],
  measure: (a: Take, b: Take) => number = measureBody,
): number[] {
  return takes.map((take) =>
    nearest(takes.filter((other) => other !== take).map((other) => measure(other, take))),
  );
}

function reach(takes: readonly Take[], measure: (a: Take, b: Take) => number): number {
  const spread = strays(takes, measure)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  // The widest take may be a mistake: with enough of them, the second widest sets the range
  const widest = spread[spread.length - (spread.length >= 6 ? 2 : 1)] ?? 0;
  return Math.min(MOST_REACH, Math.max(LEAST_REACH, widest * ROOM));
}

/**
 * True when the two sounds overlap: a fair share of the takes of one are nearer to the other
 * sound than to their own.
 */
export function areAlike(a: readonly Take[], b: readonly Take[]): boolean {
  const confused = (from: readonly Take[], to: readonly Take[]): number => {
    const own = strays(from);
    const wrong = from.filter((take, i) => {
      const other = nearest(to.map((t) => measureBody(t, take)));
      return other < Math.max(own[i] ?? 0, 0.5);
    });
    return wrong.length / Math.max(1, from.length);
  };
  return confused(a, b) >= 0.25 || confused(b, a) >= 0.25;
}

/** Recognises sounds from the player's own examples, each with the range its takes covered. */
export class TaughtSounds {
  private known: readonly Known[] = [];
  private noises: readonly Take[] = [];

  set(sounds: readonly Taught[]): void {
    this.known = sounds
      .filter((sound) => sound.takes.length > 0)
      .map((sound) => ({
        ...sound,
        attackReach: reach(sound.takes, measureAttack),
        bodyReach: reach(sound.takes, measureBody),
      }));
    // What is in the way of one sound may be another: rubbing can be an instrument too
    this.noises = sounds
      .flatMap((sound) => sound.around ?? [])
      .filter((noise) =>
        this.known.every(
          ({ takes }) => nearest(takes.map((take) => measureBody(take, noise))) > LEAST_REACH,
        ),
      );
  }

  has(voiceId: number): boolean {
    return this.known.some((sound) => sound.voiceId === voiceId);
  }

  /** The taught sound closest to these examples; by attack where there is no body yet */
  nearest(examples: readonly Take[]): { voiceId: number; distance: number } | null {
    let best: { voiceId: number; distance: number } | null = null;
    for (const { voiceId, takes } of this.known) {
      const distances = examples.map((example) =>
        nearest(
          takes.map((t) =>
            example.body.length > 0 ? measureBody(t, example) : measureAttack(t, example),
          ),
        ),
      );
      const distance = distances.reduce((a, b) => a + b, 0) / Math.max(1, distances.length);
      if (distance < (best?.distance ?? Infinity)) best = { voiceId, distance };
    }
    return best;
  }

  /** Whether a recording speaks clearly against this sound, though the first moments did not */
  contradicts(voiceId: number, body: readonly number[]): boolean {
    const sound = this.known.find((s) => s.voiceId === voiceId);
    if (sound === undefined || !isReadable(body)) return false;
    return nearest(sound.takes.map((t) => bodyDistance(t.body, body))) > sound.bodyReach * DOUBT;
  }

  /** Instant answer, from the first moments of a tap. NO_VOICE for a noise around a sound. */
  byAttack(attack: readonly number[]): number | null {
    if (!isReadable(attack.slice(0, ATTACK_BAND_COUNT))) return null;
    return this.closest(
      (sound) => nearest(sound.takes.map((t) => attackDistance(t.attack, attack))),
      (sound) => sound.attackReach,
      nearest(this.noises.map((noise) => attackDistance(noise.attack, attack))),
    );
  }

  /** Final answer. `attackShare` is how much the attack counts when the body is partly buried. */
  byRecording(
    body: readonly number[],
    attack: readonly number[],
    attackShare: number,
    guess: number | undefined,
  ): number | null {
    if (!isReadable(body)) return this.byAttack(attack);
    const distanceTo = (takes: readonly Take[]): number => {
      const byBody = nearest(takes.map((t) => bodyDistance(t.body, body)));
      const byAttack = nearest(takes.map((t) => attackDistance(t.attack, attack)));
      if (!Number.isFinite(byAttack)) return byBody;
      return Math.hypot(byBody * Math.sqrt(1 - attackShare), byAttack * Math.sqrt(attackShare));
    };
    return this.closest(
      (sound) => distanceTo(sound.takes),
      (sound) => sound.bodyReach * (sound.voiceId === guess ? LOYALTY : 1),
      distanceTo(this.noises),
    );
  }

  private closest(
    distanceTo: (sound: Known) => number,
    reachOf: (sound: Known) => number,
    toNoise: number,
  ): number | null {
    let best: number | null = toNoise <= NOISE_REACH ? NO_VOICE : null;
    let smallest = toNoise;
    for (const sound of this.known) {
      const distance = distanceTo(sound);
      if (distance > reachOf(sound) || distance >= smallest) continue;
      smallest = distance;
      best = sound.voiceId;
    }
    return best;
  }
}
