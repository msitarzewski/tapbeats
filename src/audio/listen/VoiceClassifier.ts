import type { LiveHitAudio } from '@/types/resonance';

import { ATTACK_BAND_COUNT, attackDistance, bodyDistance, describeBody } from './tapFeatures';
import { NO_VOICE, TaughtSounds } from './TaughtSounds';

import type { Taught } from './TaughtSounds';

export interface Classification {
  readonly voiceId: number;
  /** 0..1 */
  readonly confidence: number;
  /** This tap founded the voice */
  readonly isNew: boolean;
}

export interface Correction {
  readonly voiceId: number;
  /** The voice differs from what classify() answered for this hit */
  readonly changed: boolean;
}

interface VoiceState {
  readonly id: number;
  readonly attack: readonly number[];
  readonly attackCount: number;
  /** Empty until a full recording has been heard */
  readonly body: readonly number[];
  readonly bodyCount: number;
}

/** Plain JSON */
export interface ClassifierState {
  readonly nextId: number;
  readonly voices: readonly VoiceState[];
}

interface Prototype {
  id: number;
  attack: number[];
  attackCount: number;
  body: number[];
  bodyCount: number;
}

/** Voices that are near each other. Sounds the player joined by hand keep their parts. */
interface Part {
  readonly name: number | undefined;
  readonly voices: Prototype[];
}

interface Group {
  readonly parts: Part[];
  readonly fixed: number | undefined;
  whole: number | undefined;
  /** The taught sound it belongs to */
  readonly host: number | null;
  readonly guests: Prototype[];
  readonly isGuest?: boolean;
}

export interface SoundRules {
  readonly width: number;
  readonly most: number;
  /** A sound this far from all others needs no proof */
  readonly clear: number;
  readonly fixed?: ReadonlyMap<number, number> | undefined;
  /** Voices the player joined: the sound they make up, and the sound they were before */
  readonly joined?: ReadonlyMap<number, { readonly whole: number; readonly part: number }>;
  /** Voices that have stood as sounds of their own */
  readonly settled?: ReadonlySet<number>;
  /** Voices that are not sounds of the player's at all */
  readonly ignored?: ReadonlySet<number>;
}

export interface SoundGroup {
  readonly voiceIds: readonly number[];
  /** Voices that count as this sound until they have proved to be another */
  readonly guests: readonly number[];
  readonly whole: number | null;
  /** The taught sound that all of these count as */
  readonly taught: number | null;
}

interface PendingHit {
  readonly attack: readonly number[];
  voiceId: number;
  /** Its attack went into the voice's average */
  readonly learned: boolean;
}

interface Ranked {
  readonly voice: Prototype;
  /** 1 = the edge of being the same sound */
  readonly distance: number;
}

/**
 * Voices are kept finer than the player's sounds, since a tap a finger's width away can ring
 * differently; groups() then decides which of them count as one sound.
 */
export const MAX_VOICES = 16;

/** An instant guess prefers a known voice; the recording will tell if that was wrong */
const ATTACK_NEW_VOICE = 1.3;
/** Weight of the attack against the body when the body is entirely buried */
const ATTACK_SAY = 0.8;
/** A voice follows its player's changing touch: older taps weigh less than this many new ones */
const MEMORY_TAPS = 24;
/** With more echo than this in a recording, a known voice may be recognised but nothing learned */
export const MAX_ECHO = 0.25;
const MAX_PENDING = 32;
/** Played this often, a sound is no accident */
const PROVEN_TAPS = 3;

export { NO_VOICE };

/**
 * Decides which of the player's sounds a tap is, with no training step. classify() answers at
 * once from the attack; learn() looks at the whole recording later and may correct it.
 */
export class VoiceClassifier {
  private voices: Prototype[] = [];
  private nextId = 0;
  private latest: Prototype | undefined;
  private readonly pending = new Map<number, PendingHit>();
  private readonly taught = new TaughtSounds();
  private onlyTaught = false;
  private lastId = NO_VOICE;

  constructor(private readonly maxVoices = MAX_VOICES) {}

  /** Instant answer from LiveHit.attack; hitId links it to the recording that follows. */
  classify(hitId: number, attack: Float32Array): Classification {
    const features = Array.from(attack);
    const answer = this.recogniseTaught(features);
    if (answer !== null) {
      this.lastId = answer;
      this.expect(hitId, { attack: features, voiceId: answer, learned: false });
      return { voiceId: answer, confidence: answer === NO_VOICE ? 0 : 0.9, isNew: false };
    }
    const ranked = this.rank((v) => attackDistance(v.attack, features));
    const nearest = ranked[0];
    // Everything buried under an earlier sound: this tap tells us nothing about its voice
    const isAudible = features.slice(0, ATTACK_BAND_COUNT).some((level) => level >= 0);
    const isUnlike = nearest === undefined || nearest.distance > ATTACK_NEW_VOICE;
    const known = nearest?.voice ?? this.recent();
    const isNew =
      known === undefined || (isAudible && isUnlike && this.voices.length < this.maxVoices);

    const voice = isNew ? this.found() : known;
    this.latest = voice;
    if (isAudible) learnInto(voice, 'attack', features);
    this.lastId = voice.id;
    this.expect(hitId, { attack: features, voiceId: voice.id, learned: isAudible });
    return { voiceId: voice.id, confidence: isNew ? 0.5 : confidence(ranked), isNew };
  }

  /** Refine with the full recording of a classified hit. */
  learn(hitId: number, audio: LiveHitAudio): Correction {
    return this.learnBody(hitId, describeBody(audio), audio.echo ?? 0);
  }

  /** The same, from what describeBody() made of the recording */
  learnBody(hitId: number, body: readonly number[], echo: number): Correction {
    const hit = this.pending.get(hitId);
    this.pending.delete(hitId);

    // Under the ring of an earlier tap little of the body shows; then the attack has more say
    const buried = body.filter((level) => level < 0).length / body.length;
    const isClear = buried < 1 && echo <= MAX_ECHO;
    const attackShare = hit === undefined ? 0 : ATTACK_SAY * buried;
    const guessed = this.voices.find((v) => v.id === hit?.voiceId);
    const taught = this.taught.byRecording(body, hit?.attack ?? [], attackShare, hit?.voiceId);
    const keepsGuess =
      hit !== undefined &&
      !isClear &&
      this.taught.has(hit.voiceId) &&
      !this.taught.contradicts(hit.voiceId, body);
    if (taught !== null || keepsGuess || this.onlyTaught) {
      const voiceId = taught ?? (keepsGuess ? hit.voiceId : NO_VOICE);
      if (hit !== undefined && guessed !== undefined) {
        if (hit.learned) unlearn(guessed, hit.attack);
        this.dropIfEmpty(guessed);
      }
      return { voiceId, changed: hit !== undefined && hit.voiceId !== voiceId };
    }

    const known = this.rank((v) => {
      if (v.body.length === 0) return Infinity;
      const byBody = bodyDistance(v.body, body);
      const byAttack = attackDistance(v.attack, hit?.attack ?? []);
      if (!Number.isFinite(byAttack)) return byBody;
      return Math.hypot(byBody * Math.sqrt(1 - attackShare), byAttack * Math.sqrt(attackShare));
    });
    const nearest = known[0];

    const fallback = guessed ?? nearest?.voice ?? this.recent();

    let voice: Prototype;
    if (nearest !== undefined && nearest.distance <= 1) {
      voice = nearest.voice;
    } else if (guessed?.bodyCount === 0) {
      // First recording of a voice the attack already told apart
      voice = guessed;
    } else if (fallback === undefined || (isClear && this.voices.length < this.maxVoices)) {
      voice = this.found();
    } else {
      voice = isClear ? (nearest?.voice ?? fallback) : fallback;
    }

    if (isClear) learnInto(voice, 'body', body);
    if (hit !== undefined && guessed !== undefined && voice !== guessed) {
      if (hit.learned) {
        unlearn(guessed, hit.attack);
        learnInto(voice, 'attack', hit.attack);
      }
      this.dropIfEmpty(guessed);
    } else if (hit !== undefined && guessed === undefined) {
      // It was taken for a taught sound, and is not
      if (hit.attack.slice(0, ATTACK_BAND_COUNT).some((x) => x >= 0)) {
        learnInto(voice, 'attack', hit.attack);
      }
    }
    return { voiceId: voice.id, changed: hit !== undefined && hit.voiceId !== voice.id };
  }

  /**
   * Voices sorted into at most `most` sounds, oldest first. Voices closer than `width` belong
   * together; 1 is where a new voice is founded. Voices with the same value in `fixed` stay
   * together, and those with different values stay apart, whatever the distances say.
   */
  groups(width: number, most: number, fixed: ReadonlyMap<number, number> = new Map()): number[][] {
    return this.divide({ width, most, fixed, clear: 0 }).map((group) => [...group.voiceIds]);
  }

  /**
   * The same, for voices that must earn their place: until a sound has been played a few times
   * it is the guest of its nearest neighbour, unless it is clearly something else.
   */
  divide(rules: SoundRules): SoundGroup[] {
    const { width, most, clear, fixed, joined, settled, ignored } = rules;
    let groups: Group[] = [];
    for (const voice of this.voices) {
      if (ignored?.has(voice.id) === true) continue;
      const key = fixed?.get(voice.id);
      const join = joined?.get(voice.id);
      const group = groups.find((g) =>
        key === undefined ? join !== undefined && g.whole === join.whole : g.fixed === key,
      );
      if (group === undefined) {
        groups.push({
          parts: [{ name: join?.part, voices: [voice] }],
          fixed: key,
          whole: join?.whole,
          host: key !== undefined && this.taught.has(key) ? key : null,
          guests: [],
        });
        continue;
      }
      group.whole ??= join?.whole;
      const part = group.parts.find((x) => x.name === join?.part);
      if (part === undefined) group.parts.push({ name: join?.part, voices: [voice] });
      else part.voices.push(voice);
    }
    groups = gather(groups, width, Infinity);

    const isOften = (g: Group): boolean =>
      g.fixed !== undefined ||
      g.whole !== undefined ||
      voicesOf(g).reduce((sum, v) => sum + Math.max(v.attackCount, v.bodyCount), 0) >= PROVEN_TAPS;
    const isProven = (g: Group): boolean =>
      isOften(g) || voicesOf(g).some((v) => settled?.has(v.id) === true);
    const standing = groups.filter(isProven);
    for (const young of groups.filter((g) => !standing.includes(g))) {
      const near = standing
        .map((group) => ({ group, distance: closest(group, young).distance }))
        .sort((a, b) => a.distance - b.distance)[0];
      const kin = this.taught.nearest(
        voicesOf(young).map((v) => ({ attack: v.attack, body: v.body })),
      );
      const neighbour = near?.distance ?? Infinity;
      if (Math.min(neighbour, kin?.distance ?? Infinity) >= clear) {
        standing.push(young);
      } else if (kin !== null && kin.distance <= neighbour) {
        standing.push({ ...young, host: kin.voiceId, isGuest: true });
      } else {
        near?.group.guests.push(...voicesOf(young));
      }
    }

    // With too many sounds, a stray gives way before two real ones are taken for each other
    let places = standing.filter((g) => g.host === null);
    for (const stray of places.filter((g) => !isOften(g)).reverse()) {
      if (places.length <= most) break;
      const others = places.filter((g) => g !== stray);
      const [near] = others
        .map((group) => ({ group, distance: closest(group, stray).distance }))
        .sort((a, b) => a.distance - b.distance);
      if (near === undefined) break;
      near.group.guests.push(...voicesOf(stray), ...stray.guests);
      places = others;
    }
    const elsewhere = standing.filter((g) => g.host !== null);
    const ids = (voices: readonly Prototype[]) => voices.map((v) => v.id).sort((a, b) => a - b);
    return [...gather(places, width, most), ...elsewhere]
      .map((g) => ({
        voiceIds: ids(g.isGuest === true ? [] : voicesOf(g)),
        guests: ids(g.isGuest === true ? voicesOf(g) : g.guests),
        whole: g.whole ?? null,
        taught: g.host,
      }))
      .sort((a, b) => firstOf(a) - firstOf(b));
  }

  has(voiceId: number): boolean {
    return this.voices.some((v) => v.id === voiceId);
  }

  /** The sounds the player has taught. With `only`, every other sound is answered NO_VOICE. */
  teach(sounds: readonly Taught[], only: boolean): void {
    this.taught.set(sounds);
    this.onlyTaught = only && sounds.length > 0;
  }

  /** LiveHit.attack of a tap whose recording has not been learned from yet */
  attackOf(hitId: number): readonly number[] | null {
    return this.pending.get(hitId)?.attack ?? null;
  }

  /** An id no voice has or will get */
  newId(): number {
    return this.nextId++;
  }

  /** Forget these voices, because a taught sound with this id takes their place */
  replace(voiceIds: ReadonlySet<number>, by: number): void {
    this.voices = this.voices.filter((v) => !voiceIds.has(v.id));
    for (const hit of this.pending.values()) {
      if (voiceIds.has(hit.voiceId)) hit.voiceId = by;
    }
  }

  /** Declare b to be the same sound as a. b disappears. */
  merge(a: number, b: number): void {
    const into = this.voices.find((v) => v.id === a);
    const from = this.voices.find((v) => v.id === b);
    if (into === undefined || from === undefined || into === from) return;
    blend(into, 'attack', from.attack, from.attackCount);
    blend(into, 'body', from.body, from.bodyCount);
    this.voices = this.voices.filter((v) => v !== from);
    for (const hit of this.pending.values()) {
      if (hit.voiceId === b) hit.voiceId = a;
    }
  }

  reset(): void {
    this.voices = [];
    this.latest = undefined;
    this.pending.clear();
    this.nextId = 0;
    this.lastId = NO_VOICE;
    this.taught.set([]);
    this.onlyTaught = false;
  }

  get state(): ClassifierState {
    return {
      nextId: this.nextId,
      voices: this.voices.map((v) => ({ ...v, attack: [...v.attack], body: [...v.body] })),
    };
  }

  restore(state: ClassifierState): void {
    this.pending.clear();
    this.nextId = state.nextId;
    this.latest = undefined;
    this.voices = state.voices.map((v) => ({ ...v, attack: [...v.attack], body: [...v.body] }));
  }

  /** Null when the tap is for the untaught voices to answer */
  private recogniseTaught(attack: readonly number[]): number | null {
    const isAudible = attack.slice(0, ATTACK_BAND_COUNT).some((level) => level >= 0);
    // Nothing of it can be made out: most likely the last sound again
    if (!isAudible && this.taught.has(this.lastId)) return this.lastId;
    const found = isAudible ? this.taught.byAttack(attack) : null;
    return found ?? (this.onlyTaught ? NO_VOICE : null);
  }

  private expect(hitId: number, hit: PendingHit): void {
    this.pending.set(hitId, hit);
    for (const oldest of this.pending.keys()) {
      if (this.pending.size <= MAX_PENDING) break;
      this.pending.delete(oldest);
    }
  }

  /** The voice played last: the likeliest one when a tap cannot be made out */
  private recent(): Prototype | undefined {
    const { latest } = this;
    return latest !== undefined && this.voices.includes(latest) ? latest : this.voices.at(-1);
  }

  /** Callers check maxVoices first */
  private found(): Prototype {
    const voice = { id: this.nextId++, attack: [], attackCount: 0, body: [], bodyCount: 0 };
    this.voices.push(voice);
    return voice;
  }

  /** A voice whose only tap turned out to be another voice never existed */
  private dropIfEmpty(voice: Prototype): void {
    if (voice.attackCount > 0 || voice.bodyCount > 0) return;
    this.voices = this.voices.filter((v) => v !== voice);
  }

  private rank(distanceTo: (voice: Prototype) => number): Ranked[] {
    return this.voices
      .map((voice) => ({ voice, distance: distanceTo(voice) }))
      .filter((r) => Number.isFinite(r.distance))
      .sort((a, b) => a.distance - b.distance);
  }
}

const voicesOf = (group: Group): Prototype[] => group.parts.flatMap((p) => p.voices);
const firstOf = (g: SoundGroup): number => g.voiceIds[0] ?? g.guests[0] ?? 0;

/** The nearest two parts: a sound joined from two is near anything that is near either */
function closest(a: Group, b: Group): { distance: number; a?: Part; b?: Part } {
  let best: ReturnType<typeof closest> = { distance: Infinity };
  for (const x of a.parts) {
    for (const y of b.parts) {
      const distance = averageDistance(x.voices, y.voices);
      if (distance < best.distance) best = { distance, a: x, b: y };
    }
  }
  return best;
}

/** Join the nearest groups until all are further apart than `width` and there are at most `most` */
function gather(all: readonly Group[], width: number, most: number): Group[] {
  let groups = [...all];
  for (;;) {
    let best: { a: Group; b: Group; near: ReturnType<typeof closest> } | null = null;
    for (const [i, a] of groups.entries()) {
      for (const b of groups.slice(i + 1)) {
        if (a.fixed !== undefined && b.fixed !== undefined) continue;
        const near = closest(a, b);
        if (near.distance < (best?.near.distance ?? Infinity)) best = { a, b, near };
      }
    }
    if (best === null || (best.near.distance > width && groups.length <= most)) return groups;
    const { a, b, near } = best;
    const joined: Group = {
      parts: [
        ...a.parts.filter((p) => p !== near.a),
        ...b.parts.filter((p) => p !== near.b),
        {
          name: near.a?.name ?? near.b?.name,
          voices: [...(near.a?.voices ?? []), ...(near.b?.voices ?? [])],
        },
      ],
      fixed: a.fixed ?? b.fixed,
      whole: a.whole ?? b.whole,
      host: a.host ?? b.host,
      guests: [...a.guests, ...b.guests],
    };
    groups = groups.map((g) => (g === a ? joined : g)).filter((g) => g !== b);
  }
}

/** Mean over all pairs, so that a chain of small steps does not join two unlike sounds */
function averageDistance(a: readonly Prototype[], b: readonly Prototype[]): number {
  let sum = 0;
  for (const v of a) {
    for (const w of b) {
      const isRecorded = v.body.length > 0 && w.body.length > 0;
      sum += isRecorded ? bodyDistance(v.body, w.body) : attackDistance(v.attack, w.attack);
    }
  }
  return sum / (a.length * b.length);
}

function confidence(ranked: readonly Ranked[]): number {
  const first = ranked[0]?.distance ?? Infinity;
  const second = ranked[1]?.distance ?? 2;
  const fit = Math.exp(-0.5 * first * first);
  const margin = Math.min(1, Math.max(0, (second - first) / (second + first + 1e-9)) * 2);
  return fit * (0.4 + 0.6 * margin);
}

type Aspect = 'attack' | 'body';

function learnInto(voice: Prototype, aspect: Aspect, features: readonly number[]): void {
  blend(voice, aspect, features, 1);
}

function blend(
  voice: Prototype,
  aspect: Aspect,
  features: readonly number[],
  weight: number,
): void {
  if (weight === 0) return;
  const count = aspect === 'attack' ? voice.attackCount : voice.bodyCount;
  const total = Math.min(MEMORY_TAPS, count + weight);
  const share = count === 0 ? 1 : weight / (count + weight);
  const keep = count === 0 ? 0 : 1 - Math.max(share, 1 / MEMORY_TAPS);
  voice[aspect] = features.map((f, i) => {
    const mean = voice[aspect][i];
    if (mean === undefined || count === 0) return Math.abs(f);
    // A buried band is only news if the voice was thought to be louder there
    if (f < 0 && -f >= mean) return mean;
    return keep * mean + (1 - keep) * Math.abs(f);
  });
  if (aspect === 'attack') voice.attackCount = total;
  else voice.bodyCount = total;
}

/** Take one earlier tap back out of the running average */
function unlearn(voice: Prototype, attack: readonly number[]): void {
  if (voice.attackCount <= 1) {
    voice.attack = [];
    voice.attackCount = 0;
    return;
  }
  const n = voice.attackCount;
  voice.attack = voice.attack.map((mean, i) => (mean * n - Math.abs(attack[i] ?? 0)) / (n - 1));
  voice.attackCount = n - 1;
}
