import { findRepeated } from '@/audio/listen/findRepeated';
import type { Repeated, Shown } from '@/audio/listen/findRepeated';
import { areAlike, strays } from '@/audio/listen/TaughtSounds';
import type { Take } from '@/audio/listen/TaughtSounds';
import { mergeBodies } from '@/audio/resonance/modal';
import { MAX_TAKES } from '@/state/kit';
import type { Instrument } from '@/state/kit';
import type { LessonState } from '@/state/liveStore';
import type { Body, VoiceRole } from '@/types/resonance';

/** Fewer say too little about how much the sound varies */
const ENOUGH_TAKES = 4;
/** With this many, and the latest of them like the others, there is little left to learn */
const SURE_TAKES = 6;
const LATEST = 3;
/** Takes whose bodies are averaged into the one that sounds */
const BODY_TAKES = 6;
/** Everything heard, the sound itself and what is around it */
const MAX_SHOWN = 64;
const MAX_AROUND = 16;

export interface LessonStart {
  readonly voiceId: number;
  readonly instrumentId: string | null;
  readonly takes: readonly Take[];
  readonly around: readonly Take[];
  /** How the sound was understood before; null to work it out from the takes */
  readonly body: Body | null;
  readonly role: VoiceRole | null;
}

const bare = ({ attack, body }: Take): Take => ({ attack, body });

/**
 * The player teaching one sound by making it over and over. Everything the microphone hears is
 * kept, and what the player meant is worked out anew each time from what keeps coming back.
 */
export class Lesson {
  readonly voiceId: number;
  readonly instrumentId: string | null;
  role: VoiceRole | null;
  private shown: readonly Shown[];
  /** Noises known from an earlier lesson */
  private readonly known: readonly Take[];
  private readonly given: Body | null;
  private readonly hadTakes: boolean;
  private readonly bodies = new Map<number, Body>();
  private readonly begun = new Map<number, Omit<Shown, 'body'>>();
  /** Hits of the sound the player chose instead of the one that was found */
  private picked: ReadonlySet<number> = new Set();
  private found: Repeated | null = null;

  constructor(start: LessonStart) {
    this.voiceId = start.voiceId;
    this.instrumentId = start.instrumentId;
    this.role = start.role;
    this.given = start.body;
    this.known = start.around;
    this.hadTakes = start.takes.length > 0;
    // Ids of earlier examples only have to differ from those of hits, which count up from 0
    this.shown = start.takes.map((take, i) => ({
      ...take,
      id: -1 - i,
      velocity: 0.7,
      time: -Infinity,
    }));
  }

  begin(id: number, attack: readonly number[], velocity: number, time: number): void {
    this.begun.set(id, { id, attack, velocity, time });
  }

  /** Drop what was heard since: it was not the sound but a key or a button */
  dropSince(time: number): void {
    for (const [id, hit] of this.begun) if (hit.time >= time) this.begun.delete(id);
    for (const e of this.shown) if (e.time >= time) this.remove(e.id);
  }

  /** Returns whether the hit belonged to this lesson */
  add(id: number, body: readonly number[]): boolean {
    const hit = this.begun.get(id);
    if (hit === undefined) return false;
    this.begun.delete(id);
    this.shown = [...this.shown, { ...hit, body }].slice(-MAX_SHOWN);
    this.found = null;
    return true;
  }

  remove(id: number): void {
    this.shown = this.shown.filter((e) => e.id !== id);
    this.bodies.delete(id);
    this.found = null;
  }

  /** It is not this one the player meant, but the next one that kept coming back */
  pickOther(): void {
    const [rival] = this.repeated.rivals;
    if (rival === undefined) return;
    this.picked = new Set(rival.map((e) => e.id));
    this.found = null;
  }

  /** The analysed recording of an example. False if the example is gone or another lesson's. */
  analysed(id: number, body: Body): boolean {
    if (!this.shown.some((e) => e.id === id)) return false;
    this.bodies.set(id, body);
    return true;
  }

  get body(): Body | null {
    // Once every take it was made from is gone, the sound is being taught afresh
    const isKept = !this.hadTakes || this.shown.some((e) => e.id < 0);
    if (this.given !== null && isKept) return this.given;
    const used = this.repeated.takes.flatMap((e) => this.bodies.get(e.id) ?? []).slice(-BODY_TAKES);
    return used.length === 0 ? null : mergeBodies(used);
  }

  get takes(): Take[] {
    return this.repeated.takes.slice(-MAX_TAKES).map(bare);
  }

  /** What to ignore from now on */
  get around(): Take[] {
    return [...this.known, ...this.repeated.around.map(bare)].slice(-MAX_AROUND);
  }

  describe(others: readonly Instrument[]): LessonState {
    const { takes, repeated } = this;
    const shown = repeated.takes.slice(-MAX_TAKES);
    const alike =
      takes.length < ENOUGH_TAKES
        ? undefined
        : others.find((i) => i.id !== this.instrumentId && areAlike(takes, i.takes));
    const isReady = takes.length >= ENOUGH_TAKES && this.body !== null;
    return {
      voiceId: this.voiceId,
      wasThere: this.given !== null,
      instrumentId: this.instrumentId,
      role: this.role,
      takes: shown.map(({ id, velocity }) => ({ id, velocity })),
      ignored: repeated.around.length + repeated.unsure.length,
      hasOther: !this.hadTakes && repeated.rivals.length > 0,
      isReady,
      isSure:
        isReady &&
        takes.length >= SURE_TAKES &&
        strays(takes)
          .slice(-LATEST)
          .every((distance) => distance <= 1),
      alike: alike?.name ?? null,
    };
  }

  private get repeated(): Repeated {
    const kept = new Set(this.shown.filter((e) => e.id < 0).map((e) => e.id));
    this.found ??= findRepeated(this.shown, kept, this.picked);
    return this.found;
  }
}
