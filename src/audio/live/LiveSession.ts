import { arrange, variation } from '@/audio/band/arrange';
import type { BandArrangement } from '@/audio/band/arrange';
import { inferLoop, MEMORY_SECONDS } from '@/audio/groove/inferLoop';
import { LoopClock } from '@/audio/groove/LoopClock';
import { findAfterClicks, isAfterClick } from '@/audio/listen/afterClicks';
import type { AfterClickRules, ClickHit } from '@/audio/listen/afterClicks';
import { describeBody, isOwnEcho, mayBeAnswer } from '@/audio/listen/tapFeatures';
import { TapListener } from '@/audio/listen/TapListener';
import type { Take } from '@/audio/listen/TaughtSounds';
import { MAX_ECHO, NO_VOICE, VoiceClassifier } from '@/audio/listen/VoiceClassifier';
import type { ClassifierState } from '@/audio/listen/VoiceClassifier';
import { canonicalPiece, MAX_HITS } from '@/share/codec';
import { MAX_KIT, MAX_TAKES, useKitStore } from '@/state/kit';
import type { Instrument } from '@/state/kit';
import { useLiveStore } from '@/state/liveStore';
import type { LiveState } from '@/state/liveStore';
import { useSettingsStore } from '@/state/settingsStore';
import type {
  Arrangement,
  BandPart,
  Body,
  LiveHit,
  LiveHitAudio,
  Loop,
  Piece,
  Voice,
  VoiceRole,
} from '@/types/resonance';

import { HitLog } from './HitLog';
import { addLayer, widestGap } from './layers';
import { Lesson } from './Lesson';
import { isSameHit, longestGap, mergeExtras, playedBeat, toSounds, toVoices } from './loopEdits';
import { Mixer } from './Mixer';
import { TapAnalyzer } from './TapAnalyzer';
import { rootMidi, VoiceBank } from './VoiceBank';

import type { LayerTap } from './layers';
import type { ExtraHit } from './loopEdits';

/** What the session tells the 3D stage. The app also works with no stage at all. */
export interface StageLink {
  setVoices(voices: readonly Voice[]): void;
  setLoop(loop: Loop | null): void;
  setTightness(tightness: number): void;
  setLevel(level: number): void;
  hit(voiceId: number, velocity: number): void;
  note(part: BandPart, midi: number, velocity: number, seconds: number): void;
}

interface HeardHit {
  readonly id: number;
  readonly time: number;
  readonly velocity: number;
  voiceId: number;
  /** Played over the running loop, so its recording holds more than the tap */
  readonly overLoop: boolean;
  /** False for the first tap of a new sound, which has nothing to answer with yet */
  answered: boolean;
  /** The second click of the hit before it: part of that one, not a hit of its own */
  after: boolean;
  /** All but drowned, and just when the app's answer to an earlier tap may come back */
  mayBeAnswer?: boolean;
  /** What it sounded like, in case the player wants to keep this sound */
  take?: Take;
}

/** One instrument being played into the loop, by itself */
interface Track {
  readonly sound: number;
  /** The loop as it was, to go back to */
  readonly before: Loop | null;
  /** The loop without this instrument; null while there is no other music */
  readonly base: Loop | null;
  /** Earlier taps are not part of it */
  readonly since: number;
  taps: (LayerTap & { readonly id: number })[];
  /** How many of the taps the loop already plays */
  laid: number;
}

interface PendingExtra extends ExtraHit {
  readonly id: number;
  readonly time: number;
  voiceId: number;
  /** Its recording has been heard, so its voice will not change any more */
  settled: boolean;
}

/** By now a tap's recording has arrived, or never will */
const SETTLE_SECONDS = 1;
const MIN_CONFIDENCE = 0.35;
const MAX_SOUNDS = 6;
/**
 * How far apart two voices of one sound may be, for a player who wants few sounds or many. In
 * simulation a spot elsewhere on the same object is up to 1.1 away, another object 1.3 to 2.2.
 * Real mouth sounds and buttons are closer: 0.2 to 0.8 within a sound, from about 1 between two.
 */
const WIDEST_SOUND = 2.4;
const NARROWEST_SOUND = 0.68;
/** This much further away than that, a sound is clearly another and needs no proof */
const CLEARLY_ANOTHER = 1.4;
const UNDO_SECONDS = 12;
/** After this long without a tap, in beats, the loop takes over what was played... */
const TAKE_OVER_BEATS = 1;
/** ...and after a whole bar of silence the player is done */
const BAR_BEATS = 4;
const MIN_PAUSE_SECONDS = 0.8;
/** A pause this long with no loop found means the player is waiting for us */
const UNSURE_SECONDS = 2.2;
const UNSURE_HITS = 5;
const TICK_MS = 60;
/** The page was frozen: taps made meanwhile have yet to be delivered */
const FROZEN_MS = 200;
/** The app plays a sound for the player to judge: what the mic hears meanwhile is not a tap */
const PREVIEW_SECONDS = 0.7;
/** The click of a key or button reaches the mic a little before and after the press is known */
const PRESS_BEFORE_SECONDS = 0.2;
const PRESS_AFTER_SECONDS = 0.35;

/** Whether a body that has been through a link is this one: links round off what no ear can tell */
function isSameBody(a: Body, b: Body): boolean {
  if (a.modes.length !== b.modes.length || a.material.kind !== b.material.kind) return false;
  const near = (x: number, y: number) => Math.abs(x - y) <= 0.06 * Math.max(x, y) + 0.02;
  return (
    near(a.noise.level, b.noise.level) &&
    a.modes.slice(0, 4).every((m, i) => {
      const n = b.modes[i];
      return n !== undefined && Math.abs(Math.log(m.freq / n.freq)) < 0.004 && near(m.amp, n.amp);
    })
  );
}

/** Everything joining two sounds changes, to go back to */
interface BeforeJoin {
  readonly instruments: readonly Instrument[];
  readonly kitVoices: ReadonlyMap<string, number>;
  readonly classifier: ClassifierState;
  readonly sounds: ReadonlyMap<number, number>;
  readonly joined: ReadonlyMap<number, Join>;
  readonly adopted: ReadonlyMap<number, number>;
  readonly settled: ReadonlySet<number>;
  readonly voiced: Loop | null;
  readonly source: LiveState['source'];
  readonly voiceOfHit: ReadonlyMap<number, number>;
}

interface Join {
  readonly whole: number;
  readonly part: number;
}

/**
 * One performance: hears taps, answers them with their own sound, finds the loop, and carries
 * on when the player stops. The interface reads liveStore; it never touches audio directly.
 */
export class LiveSession {
  private readonly ctx: AudioContext;
  private readonly mixer: Mixer;
  private readonly bank: VoiceBank;
  private readonly clock: LoopClock;
  private readonly classifier = new VoiceClassifier();
  private readonly analyzer = new TapAnalyzer((id, body) => {
    this.onBody(id, body);
  });
  private listener: TapListener | null = null;
  private stage: StageLink | null = null;
  /** The sound each voice belongs to, named after one of its voices */
  private sounds: ReadonlyMap<number, number> = new Map();
  /** Voices heard too little to stand as sounds, which count as their nearest neighbour */
  private guests: ReadonlySet<number> = new Set();
  /** Voices that have stood as sounds of their own, and will not go back to being guests */
  private settled: ReadonlySet<number> = new Set();
  /** Voices the player joined by hand */
  private joined: ReadonlyMap<number, Join> = new Map();
  /** The same, where the sound joined to came with a piece and cannot be recognised */
  private adopted: ReadonlyMap<number, number> = new Map();
  private rules: AfterClickRules = new Map();
  /** Voices only ever heard as after-clicks */
  private clicks: ReadonlySet<number> = new Set();
  private undo: BeforeJoin | null = null;
  private undoTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTick = 0;
  private readonly log = new HitLog();
  /** The loop by voice. The one in liveStore, by sound, is made from it. */
  private voiced: Loop | null = null;
  /** The voice each instrument of the kit has in this performance, by instrument id */
  private readonly kitVoices = new Map<string, number>();
  /** The kit stands on the plate, unless someone else's piece was loaded there */
  private showsKit = true;
  private lesson: Lesson | null = null;
  /** What to go back to after the lesson */
  private before = { playing: false, listening: false };
  private deafUntil = 0;
  private track: Track | null = null;
  /** The loop before a part was last replaced or removed */
  private layerUndo: Loop | null = null;
  /** What stood on the plate when layering began stays there, played or not */
  private kept: ReadonlySet<number> = new Set();
  private readonly stopFollowingKit: () => void;
  private heard: HeardHit[] = [];
  private extras: PendingExtra[] = [];
  /** Changes whenever playback is stopped, so that a start overtaken by a stop can tell */
  private epoch = 0;
  /** A loop found while listening, waiting for the player to stop */
  private candidate: { loop: Loop; startTime: number } | null = null;
  private arrangement: BandArrangement | null = null;
  private arrangementCycle = -1;
  private cycleNotes: Arrangement['notes'] = [];
  private ticker: ReturnType<typeof setInterval> | null = null;
  private readonly visuals = new Set<ReturnType<typeof setTimeout>>();
  private disposed = false;

  /**
   * Only taught sounds are heard: a room is never silent, and speech alone sets off several hits
   * a second. `hearsUntaught` is not offered anywhere in the app.
   */
  constructor(private readonly options: { stream?: MediaStream; hearsUntaught?: boolean } = {}) {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.mixer = new Mixer(this.ctx);
    this.bank = new VoiceBank(this.ctx);
    this.clock = new LoopClock(this.ctx, 100);
    this.clock.onSchedule(this.schedule);
    this.stopFollowingKit = useKitStore.subscribe(this.followKit);
    this.followKit();
  }

  /** Current position for the stage, as the player hears it. NaN when nothing plays. */
  readonly beat = (): number =>
    this.clock.running ? this.clock.beatAt(this.ctx.currentTime - this.outputDelay()) : NaN;

  attachStage(stage: StageLink | null): void {
    this.stage = stage;
    if (stage === null) return;
    const s = useLiveStore.getState();
    stage.setVoices(s.voices);
    stage.setLoop(this.audible());
    stage.setTightness(s.tightness);
  }

  async listen(): Promise<void> {
    await this.openMic(true);
  }

  private async openMic(toPlay: boolean): Promise<void> {
    const store = useLiveStore.getState();
    if (this.listener !== null) return;
    store.set({ error: null, ...(this.clock.running ? {} : { phase: 'starting' }) });
    const { stream } = this.options;
    const listener = new TapListener(this.ctx, stream === undefined ? {} : { stream });
    this.listener = listener;
    listener.on('hit', this.onHit);
    listener.on('audio', this.onAudio);
    listener.on('level', (level) => this.stage?.setLevel(level));
    listener.on('error', (error) => {
      this.closeMic();
      store.set({
        error:
          error.code === 'PERMISSION_DENIED'
            ? 'MIC_DENIED'
            : error.code === 'DEVICE_NOT_FOUND'
              ? 'MIC_MISSING'
              : 'AUDIO_FAILED',
        phase: this.restingPhase(),
      });
    });
    if (!(await this.wake()) || this.listener !== listener) {
      if (this.listener === listener) this.closeMic();
      return;
    }
    // With a loop there is something to play along to; without it, taps would start a new one
    if (toPlay) await this.play();
    if (this.listener !== listener) return;
    await listener.start(this.mixer.output);
    if (this.disposed || this.listener !== listener) {
      listener.stop();
      return;
    }
    this.ticker ??= setInterval(this.tick, TICK_MS);
    store.set({ micOpen: true, phase: this.clock.running ? 'playing' : 'listening' });
  }

  /** Close the microphone. A running loop keeps playing. */
  closeMic(): void {
    this.listener?.stop();
    this.listener = null;
    if (this.ticker !== null) clearInterval(this.ticker);
    this.ticker = null;
    this.stage?.setLevel(0);
    this.endTrack();
    useLiveStore.getState().set({ micOpen: false, phase: this.restingPhase() });
  }

  async play(): Promise<void> {
    const { epoch } = this;
    if (useLiveStore.getState().loop === null || this.clock.running) return;
    if (!(await this.wake()) || epoch !== this.epoch || this.isPlaying()) return;
    // Read again: the tempo may have changed while the audio was starting
    const { loop, set } = useLiveStore.getState();
    if (loop === null) return;
    this.begin(loop, this.ctx.currentTime + 0.08, 0);
    set({ phase: 'playing' });
  }

  pause(): void {
    this.halt();
    this.closeMic();
  }

  /** Play a voice by hand: from the keyboard, a click, or a touch on the stage. */
  async tapVoice(voiceId: number, velocity = 0.8): Promise<void> {
    if (!(await this.wake())) return;
    this.sound(voiceId, velocity, this.ctx.currentTime);
  }

  startOver(): void {
    this.clear();
    this.showsKit = true;
    this.followKit();
  }

  private clear(): void {
    this.halt();
    this.lesson = null;
    this.track = null;
    this.layerUndo = null;
    this.kept = new Set();
    this.kitVoices.clear();
    this.analyzer.cancel();
    this.classifier.reset();
    this.bank.clear();
    this.bank.hold(false);
    this.sounds = new Map();
    this.guests = new Set();
    this.settled = new Set();
    this.joined = new Map();
    this.adopted = new Map();
    this.rules = new Map();
    this.clicks = new Set();
    this.forgetUndo();
    this.voiced = null;
    this.heard = [];
    this.extras = [];
    this.candidate = null;
    this.arrangement = null;
    const { reset, set } = useLiveStore.getState();
    const micOpen = this.listener !== null;
    reset();
    set({ micOpen, phase: micOpen ? 'listening' : 'idle' });
    this.stage?.setVoices([]);
    this.stage?.setLoop(null);
  }

  load(piece: Piece, source: 'link' | 'example' | null): void {
    this.closeMic();
    this.clear();
    this.showsKit = source === null;
    this.bank.load(piece.voices);
    this.bank.hold(true);
    // New sounds must not take the id of a voice that came with the piece
    const nextId = Math.max(-1, ...piece.voices.map((v) => v.id)) + 1;
    this.classifier.restore({ nextId, voices: [] });
    this.voiced = piece.loop;
    this.reuniteKit(piece.voices);
    useLiveStore.getState().set({
      voices: this.bank.voices(),
      loop: piece.loop,
      parts: piece.band.parts,
      seed: piece.band.seed,
      tightness: piece.tightness,
      title: piece.title,
      phase: 'paused',
      source,
    });
    this.stage?.setVoices(this.bank.voices());
    this.stage?.setLoop(piece.loop);
    this.stage?.setTightness(piece.tightness);
    this.followKit();
    this.compose();
  }

  piece(): Piece | null {
    const s = useLiveStore.getState();
    if (s.loop === null) return null;
    // Kit sounds that merely stand on the plate are not part of the music
    const used = new Set(s.loop.hits.map((h) => h.voiceId));
    return {
      title: s.title,
      voices: s.voices.filter((v) => used.has(v.id)),
      loop: s.loop,
      tightness: s.tightness,
      band: { parts: s.parts, seed: s.seed },
    };
  }

  setParts(parts: readonly BandPart[]): void {
    useLiveStore.getState().set({ parts, source: null });
    this.compose();
  }

  newIdea(): void {
    const { seed, set } = useLiveStore.getState();
    set({ seed: (seed + 1) % 65536, source: null });
    this.compose();
  }

  setTightness(tightness: number): void {
    useLiveStore.getState().set({ tightness, source: null });
    this.stage?.setTightness(tightness);
  }

  setBpm(bpm: number): void {
    const { loop, set } = useLiveStore.getState();
    if (loop === null) return;
    const next = { ...loop, bpm: Math.min(200, Math.max(50, bpm)) };
    if (this.voiced !== null) this.voiced = { ...this.voiced, bpm: next.bpm };
    if (this.layerUndo !== null) this.layerUndo = { ...this.layerUndo, bpm: next.bpm };
    this.clock.setBpm(next.bpm);
    set({ loop: next, source: null });
  }

  /** 0 = any two taps are one sound, 1 = small differences count. Applies to earlier taps too. */
  setSoundDetail(detail: number): void {
    useSettingsStore.getState().setSoundDetail(detail);
    this.forgetUndo();
    this.forgetLayerUndo();
    this.settled = new Set();
    if (!this.divide(false)) return;
    if (this.voiced === null) {
      this.keepVoices();
      this.findLoop();
      return;
    }
    // The player is choosing the sounds anew, so their parts are cast anew too
    this.bank.hold(false);
    this.keepVoices();
    this.bank.hold(true);
    this.applyLoop(this.voiced);
    useLiveStore.getState().set({ source: null });
  }

  keepExtras(): void {
    const { voiced } = this;
    if (voiced === null) return;
    const isSettled = (e: PendingExtra) =>
      e.settled || this.ctx.currentTime - e.time > SETTLE_SECONDS;
    const ready = this.extras.filter(isSettled);
    if (ready.length === 0) return;
    this.forgetUndo();
    this.setExtras(this.extras.filter((e) => !isSettled(e)));
    useLiveStore.getState().set({ source: null, full: false });
    this.applyLoop(mergeExtras(voiced, ready, this.soundOf));
  }

  dropExtras(): void {
    this.setExtras([]);
    useLiveStore.getState().set({ full: false });
  }

  setTitle(title: string): void {
    useLiveStore.getState().set({ title, source: null });
  }

  /** The same sounds and notes as live playback, for an offline mixdown. */
  get audio(): {
    bank: VoiceBank;
    sampleRate: number;
    notesFor: (cycle: number) => Arrangement['notes'];
  } {
    return {
      bank: this.bank,
      sampleRate: this.ctx.sampleRate,
      notesFor: (cycle) =>
        this.arrangement === null ? [] : variation(this.arrangement, cycle).notes,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.forgetUndo();
    this.stopFollowingKit();
    this.halt();
    this.closeMic();
    this.clock.dispose();
    this.analyzer.dispose();
    this.stage = null;
    void this.ctx.close();
  }

  // --- The kit -------------------------------------------------------------

  /**
   * Teach a sound: a new one, or with `voiceId` one that is already on the plate, starting from
   * the taps that made it. The music waits, so that the mic hears nothing else.
   */
  async teach(voiceId: number | null): Promise<void> {
    if (this.lesson !== null) return;
    if (this.track !== null) this.stopRecording();
    this.forgetUndo();
    this.forgetLayerUndo();
    this.before = { playing: this.clock.running, listening: this.listener !== null };
    this.halt();
    this.candidate = null;
    useLiveStore.getState().set({ phase: this.restingPhase() });
    const instrument = voiceId === null ? undefined : this.instrumentOf(voiceId);
    this.lesson = new Lesson({
      voiceId: voiceId ?? this.classifier.newId(),
      instrumentId: instrument?.id ?? null,
      takes: instrument?.takes ?? (voiceId === null ? [] : this.takesOf(voiceId)),
      around: instrument?.around ?? [],
      body: voiceId === null ? null : this.bank.body(voiceId),
      role: instrument?.role ?? null,
    });
    this.showLesson();
    if (this.listener === null) await this.openMic(false);
  }

  removeTake(id: number): void {
    this.lesson?.remove(id);
    this.showLesson();
  }

  /** The player pressed a key or a button: the mic heard that too */
  ignorePress(): void {
    const now = this.ctx.currentTime;
    this.deafUntil = Math.max(this.deafUntil, now + PRESS_AFTER_SECONDS);
    if (this.lesson === null) return;
    this.lesson.dropSince(now - PRESS_BEFORE_SECONDS);
    this.showLesson();
  }

  /** Make the taught sound into this drum, and let the player hear it */
  setLessonRole(role: VoiceRole | null): void {
    const { lesson } = this;
    if (lesson === null) return;
    lesson.role = role;
    this.showLesson();
    this.hearLesson();
  }

  /** Play the sound as it has been understood so far */
  hearLesson(): void {
    const { lesson } = this;
    if (lesson === null) return;
    this.deafUntil = this.ctx.currentTime + PREVIEW_SECONDS;
    this.sound(lesson.voiceId, 0.85, this.ctx.currentTime);
  }

  /** Not this sound: the other one that kept coming back */
  pickOtherSound(): void {
    this.lesson?.pickOther();
    this.showLesson();
    this.hearLesson();
  }

  /** Keep the taught sound. Returns false when the kit has no room for it. */
  keepLesson(name: string): boolean {
    const { lesson } = this;
    const body = lesson?.body ?? null;
    if (lesson === null || body === null) return false;
    const { voiceId, role, takes, around } = lesson;
    const id = lesson.instrumentId ?? crypto.randomUUID();
    const earlier = this.kitVoices.get(id);
    this.kitVoices.set(id, voiceId);
    if (!useKitStore.getState().keep({ id, name, takes, around, body, role })) {
      if (earlier === undefined) this.kitVoices.delete(id);
      return false;
    }
    this.showsKit = true;
    this.claim(voiceId, voiceId);
    this.endLesson();
    return true;
  }

  /** The sound being taught is one the kit has: its examples go there */
  joinLesson(instrumentId: string): void {
    const { lesson } = this;
    const voiceId = this.kitVoices.get(instrumentId);
    const instrument = useKitStore.getState().instruments.find((i) => i.id === instrumentId);
    if (lesson === null || voiceId === undefined || instrument === undefined) return;
    useKitStore.getState().keep({
      ...instrument,
      takes: [...instrument.takes, ...lesson.takes.slice(-6)],
      around: [...(instrument.around ?? []), ...lesson.around].slice(-MAX_TAKES),
    });
    this.claim(lesson.voiceId, voiceId);
    this.endLesson();
  }

  cancelLesson(): void {
    const { lesson } = this;
    if (lesson === null) return;
    // The kit puts its own sounds right again; others only had a drum tried on them
    const body = this.bank.body(lesson.voiceId);
    if (lesson.instrumentId === null && body !== null) this.bank.set(lesson.voiceId, body, null);
    this.endLesson();
  }

  /** Take the sound being taught out of the kit. A loop that uses it keeps playing it. */
  forgetLesson(): void {
    const id = this.lesson?.instrumentId ?? null;
    if (id === null) return;
    useKitStore.getState().remove(id);
    this.endLesson();
  }

  // --- One instrument at a time ----------------------------------------------

  /**
   * Play this instrument into the loop. Nothing else is listened to, its old part is replaced,
   * and once the player stops, the loop plays the new one. With no other music it starts the loop.
   */
  async record(voiceId: number): Promise<void> {
    if (this.lesson !== null) return;
    if (this.track !== null) this.stopRecording();
    this.forgetUndo();
    this.forgetLayerUndo();
    this.setExtras([]);
    this.setMuted(voiceId, false);
    const before = this.voiced;
    const others = before?.hits.filter((h) => this.soundOf(h.voiceId) !== voiceId) ?? [];
    const base = before === null || others.length === 0 ? null : { ...before, hits: others };
    this.kept = new Set(useLiveStore.getState().voices.map((v) => v.id));
    const now = this.ctx.currentTime;
    // The button that was pressed for this is not part of the music
    this.deafUntil = Math.max(this.deafUntil, now + PRESS_AFTER_SECONDS);
    this.track = { sound: voiceId, before, base, since: now, taps: [], laid: 0 };
    this.candidate = null;
    this.showTrack();
    if (base !== null) {
      this.applyLoop(base);
      if (this.listener === null) await this.listen();
      else await this.play();
      return;
    }
    this.halt();
    this.voiced = null;
    this.arrangement = null;
    this.stage?.setLoop(null);
    useLiveStore.getState().set({ loop: null, heard: 0, unsure: false });
    useLiveStore.getState().set({ phase: this.restingPhase() });
    this.keepVoices();
    await this.openMic(false);
  }

  /** The player is done. What was played stays; if nothing was, the old part comes back. */
  stopRecording(): void {
    // No need to wait and see whether more is coming
    if (this.track?.base === null && this.candidate !== null) this.startLoop(this.candidate);
    else this.closeMic();
  }

  setMuted(voiceId: number, isMuted: boolean): void {
    const muted = new Set(useLiveStore.getState().muted);
    if (muted.has(voiceId) === isMuted) return;
    if (isMuted) muted.add(voiceId);
    else muted.delete(voiceId);
    useLiveStore.getState().set({ muted });
    this.stage?.setLoop(this.audible());
  }

  /** Take an instrument's part out of the loop. The instrument stays on the plate. */
  removePart(voiceId: number): void {
    const { voiced } = this;
    if (voiced === null || this.track !== null) return;
    const hits = voiced.hits.filter((h) => this.soundOf(h.voiceId) !== voiceId);
    if (hits.length === 0 || hits.length === voiced.hits.length) return;
    this.forgetUndo();
    this.kept = new Set(useLiveStore.getState().voices.map((v) => v.id));
    this.setMuted(voiceId, false);
    this.applyLoop({ ...voiced, hits });
    this.keepVoices();
    this.rememberLayer(voiced);
    useLiveStore.getState().set({ source: null });
  }

  undoLayer(): void {
    const { layerUndo } = this;
    if (layerUndo === null || this.track !== null) return;
    this.forgetLayerUndo();
    this.clock.setBpm(layerUndo.bpm);
    this.applyLoop(layerUndo);
    this.keepVoices();
    useLiveStore.getState().set({ source: null });
  }

  private rememberLayer(before: Loop | null): void {
    this.layerUndo = before;
    useLiveStore.getState().set({ canUndoLayer: before !== null });
  }

  private forgetLayerUndo(): void {
    this.rememberLayer(null);
  }

  private showTrack(): void {
    const { track } = this;
    const recording =
      track === null
        ? null
        : { voiceId: track.sound, isFirst: track.base === null, taps: track.taps.length };
    useLiveStore.getState().set({ recording });
  }

  /** Whether a hit is of the instrument being recorded, or nothing is */
  private isWanted(voiceId: number): boolean {
    return this.track === null || this.soundOf(voiceId) === this.soundOf(this.track.sound);
  }

  /** Bring the recording in line with what is now known about a hit over the loop */
  private trackHit({ id, time, velocity, voiceId, after }: HeardHit): void {
    const { track } = this;
    const isOverLoop = (track?.base ?? null) !== null;
    if (track === null || !isOverLoop) return;
    const known = track.taps.find((t) => t.id === id);
    const others = track.taps.filter((t) => t !== known);
    if (voiceId === NO_VOICE || after || !this.isWanted(voiceId)) {
      if (known === undefined) return;
      track.taps = others;
    } else {
      if (known?.voiceId === voiceId) return;
      const beat = known?.beat ?? this.clock.beatAt(this.heardAt(time));
      if (!Number.isFinite(beat)) return;
      track.taps = [...others, { id, beat, velocity, voiceId }].sort((a, b) => a.beat - b.beat);
    }
    // What the loop plays no longer matches
    track.laid = -1;
    this.showTrack();
  }

  private layTrack(track: Track): void {
    if (track.base === null || track.laid === track.taps.length) return;
    track.laid = track.taps.length;
    const loop = addLayer({ ...track.base, bpm: this.clock.bpm }, track.taps);
    this.applyLoop(loop);
    this.keepVoices();
    useLiveStore.getState().set({ source: null, full: loop.hits.length >= MAX_HITS });
  }

  /** While recording over the loop: let it take over when the player pauses, and stop after a bar */
  private followTrack(track: Track): void {
    const last = track.taps.at(-1);
    if (last === undefined) return;
    const silence = this.clock.beatAt(this.heardAt(this.ctx.currentTime)) - last.beat;
    const gap = widestGap(track.taps);
    if (silence >= Math.max(TAKE_OVER_BEATS, gap + 0.5)) this.layTrack(track);
    if (silence >= Math.max(BAR_BEATS, gap) + 1) this.stopRecording();
  }

  private endTrack(): void {
    const { track } = this;
    if (track === null) return;
    this.track = null;
    this.candidate = null;
    this.showTrack();
    const isPlayed = track.base === null ? this.voiced !== null : track.taps.length > 0;
    if (isPlayed) {
      this.layTrack(track);
      if (track.before !== null) this.rememberLayer(track.before);
    } else if (track.before !== null) {
      this.applyLoop(track.before);
      this.keepVoices();
    }
  }

  // --- Joining sounds --------------------------------------------------------

  /** The player says these two are one sound. `from` goes away; what it played, `into` plays. */
  join(from: number, into: number): void {
    const known = useLiveStore.getState().voices.map((v) => v.id);
    if (from === into || !known.includes(from) || !known.includes(into)) return;
    this.rememberForUndo();
    const kit = useKitStore.getState();
    const [gone, kept] = [this.instrumentOf(from), this.instrumentOf(into)];
    if (gone !== undefined && kept !== undefined) {
      const half = MAX_TAKES / 2;
      const takes = [...kept.takes.slice(-half), ...gone.takes.slice(-half)];
      this.claim(from, into);
      kit.remove(gone.id);
      const around = [...(kept.around ?? []), ...(gone.around ?? [])].slice(-MAX_TAKES);
      kit.keep({ ...kept, takes, around });
    } else if (gone !== undefined || kept !== undefined) {
      // The one with a name stays, whichever way round they were put together
      const [instrument, by, other] = kept !== undefined ? [kept, into, from] : [gone, from, into];
      const takes = this.takesOf(other).slice(-MAX_TAKES / 2);
      this.claim(other, by);
      if (instrument !== undefined && takes.length > 0) {
        kit.keep({
          ...instrument,
          takes: [...instrument.takes.slice(takes.length - MAX_TAKES), ...takes],
        });
      }
    } else if (this.membersOf(into).length > 0) {
      const joined = new Map(this.joined);
      const sounds = new Map(this.sounds);
      for (const sound of [into, from]) {
        for (const id of this.membersOf(sound)) {
          joined.set(id, { whole: into, part: joined.get(id)?.part ?? sound });
          sounds.set(id, into);
        }
      }
      if (this.membersOf(from).length === 0) this.claim(from, into);
      this.joined = joined;
      this.sounds = sounds;
    } else {
      const adopted = new Map(this.adopted);
      for (const id of [from, ...this.membersOf(from)]) adopted.set(id, into);
      this.adopted = adopted;
    }
    this.regroup();
    if (this.voiced !== null) useLiveStore.getState().set({ source: null });
  }

  undoJoin(): void {
    const { undo } = this;
    if (undo === null) return;
    this.forgetUndo();
    this.kitVoices.clear();
    for (const [id, voiceId] of undo.kitVoices) this.kitVoices.set(id, voiceId);
    const nextId = Math.max(undo.classifier.nextId, this.classifier.state.nextId);
    this.classifier.restore({ ...undo.classifier, nextId });
    this.sounds = undo.sounds;
    this.joined = undo.joined;
    this.adopted = undo.adopted;
    this.settled = undo.settled;
    // Taps made since then go by what was known before; those of sounds found since are let go
    const isKnown = (id: number) =>
      this.classifier.has(id) || [...undo.kitVoices.values()].includes(id);
    for (const hit of [...this.heard, ...this.extras]) {
      hit.voiceId = undo.voiceOfHit.get(hit.id) ?? hit.voiceId;
    }
    this.heard = this.heard.filter((h) => undo.voiceOfHit.has(h.id) || isKnown(h.voiceId));
    this.setExtras(this.extras.filter((e) => undo.voiceOfHit.has(e.id) || isKnown(e.voiceId)));
    this.voiced = undo.voiced;
    useKitStore.setState({ instruments: undo.instruments });
    this.regroup();
    useLiveStore.getState().set({ source: undo.source });
  }

  private rememberForUndo(): void {
    this.forgetUndo();
    this.forgetLayerUndo();
    this.undo = {
      instruments: useKitStore.getState().instruments,
      kitVoices: new Map(this.kitVoices),
      classifier: this.classifier.state,
      sounds: this.sounds,
      joined: this.joined,
      adopted: this.adopted,
      settled: this.settled,
      voiced: this.voiced,
      source: useLiveStore.getState().source,
      voiceOfHit: new Map([...this.heard, ...this.extras].map((h) => [h.id, h.voiceId])),
    };
    this.undoTimer = setTimeout(() => {
      this.forgetUndo();
    }, UNDO_SECONDS * 1000);
    useLiveStore.getState().set({ canUndoJoin: true });
  }

  private forgetUndo(): void {
    if (this.undoTimer !== null) clearTimeout(this.undoTimer);
    this.undoTimer = null;
    this.undo = null;
    if (useLiveStore.getState().canUndoJoin) useLiveStore.getState().set({ canUndoJoin: false });
  }

  /** The recognisable voices that count as this sound */
  private membersOf(sound: number): number[] {
    return [...this.sounds].flatMap(([id, s]) => (s === sound ? [id] : []));
  }

  /** Bring the plate, the loop and the band in line with who belongs to whom */
  private regroup(): void {
    this.divide(this.voiced !== null);
    this.keepVoices();
    if (this.voiced !== null) this.applyLoop(this.voiced);
    else this.findLoop();
  }

  /** Measurements of the last hits, for tuning. No audio and no names. */
  report(): string {
    return this.log.report({
      detail: useSettingsStore.getState().soundDetail,
      kit: useKitStore
        .getState()
        .instruments.map(
          (i) => `${String(this.kitVoices.get(i.id) ?? NO_VOICE)}:${String(i.takes.length)}`,
        ),
      joined: [...this.joined].map(([voice, { whole }]) => `${String(voice)}>${String(whole)}`),
    });
  }

  private endLesson(): void {
    const { playing, listening } = this.before;
    this.lesson = null;
    useLiveStore.getState().set({ lesson: null });
    this.followKit();
    if (this.voiced !== null) this.applyLoop(this.voiced);
    if (!listening || playing) this.closeMic();
    if (!playing) return;
    if (listening) void this.listen();
    else void this.play();
  }

  /** From now on everything heard as this sound is the taught one */
  private claim(sound: number, by: number): void {
    const members = new Set([...this.membersOf(sound), sound]);
    this.classifier.replace(members, by);
    for (const hit of [...this.heard, ...this.extras]) {
      if (members.has(hit.voiceId)) hit.voiceId = by;
    }
    this.sounds = new Map([...this.sounds].filter(([id]) => !members.has(id)));
    if (this.voiced === null) return;
    const hits = this.voiced.hits.map((h) => (members.has(h.voiceId) ? { ...h, voiceId: by } : h));
    if (this.voiced.hits.some((h) => members.has(h.voiceId))) {
      useLiveStore.getState().set({ source: null });
    }
    this.voiced = { ...this.voiced, hits };
  }

  private takesOf(sound: number): Take[] {
    return this.heard.flatMap((h) =>
      !h.after && this.soundOf(h.voiceId) === sound && h.take !== undefined ? [h.take] : [],
    );
  }

  private instrumentOf(voiceId: number): Instrument | undefined {
    return useKitStore.getState().instruments.find((i) => this.kitVoices.get(i.id) === voiceId);
  }

  /** Bring the classifier, the sounds and the plate in line with the kit */
  private readonly followKit = (): void => {
    if (this.disposed) return;
    const { instruments } = useKitStore.getState();
    const only = this.options.hearsUntaught !== true;
    for (const id of this.kitVoices.keys()) {
      if (!instruments.some((i) => i.id === id)) this.kitVoices.delete(id);
    }
    const taught = instruments.map((instrument) => {
      const voiceId = this.kitVoices.get(instrument.id) ?? this.classifier.newId();
      this.kitVoices.set(instrument.id, voiceId);
      this.bank.set(voiceId, instrument.body, instrument.role);
      return { voiceId, takes: instrument.takes, around: instrument.around ?? [] };
    });
    this.classifier.teach(taught, only);
    if (only) this.forgetUntaught();
    useLiveStore.getState().set({ kit: new Map([...this.kitVoices].map(([id, v]) => [v, id])) });
    this.divide(this.voiced !== null);
    this.keepVoices();
  };

  /** Take what turned up by itself off the plate again, unless there is music made with it */
  private forgetUntaught(): void {
    if (this.lesson !== null || this.voiced !== null) return;
    const taught = new Set(this.kitVoices.values());
    const isStray = (id: number) => !taught.has(id);
    const strays = this.classifier.state.voices.map((v) => v.id).filter(isStray);
    if (strays.length === 0) return;
    this.forgetUndo();
    this.classifier.replace(new Set(strays), NO_VOICE);
    this.heard = this.heard.filter((h) => taught.has(h.voiceId));
    this.countHeard();
    this.findLoop();
  }

  /** A piece made with the kit knows its sounds only as bodies: find which are whose */
  private reuniteKit(voices: readonly Voice[]): void {
    const free = [...voices];
    for (const instrument of useKitStore.getState().instruments) {
      const at = free.findIndex((v) => isSameBody(v.body, instrument.body));
      const [voice] = at < 0 ? [] : free.splice(at, 1);
      if (voice !== undefined) this.kitVoices.set(instrument.id, voice.id);
    }
  }

  private showLesson(): void {
    const { lesson } = this;
    if (lesson === null) return;
    const { body, voiceId, role } = lesson;
    if (body !== null) this.bank.set(voiceId, body, role);
    useLiveStore.getState().set({ lesson: lesson.describe(useKitStore.getState().instruments) });
    this.keepVoices();
  }

  private setExtras(extras: PendingExtra[]): void {
    this.extras = extras;
    useLiveStore.getState().set({ extraHits: extras.length });
  }

  /** Browsers start audio suspended. False when it cannot start or the session is over. */
  private async wake(): Promise<boolean> {
    try {
      await this.ctx.resume();
    } catch {
      if (!this.disposed) {
        useLiveStore.getState().set({ error: 'AUDIO_FAILED', phase: this.restingPhase() });
      }
      return false;
    }
    return !this.disposed;
  }

  /** A method, so the compiler knows the answer can change across an await */
  private isPlaying(): boolean {
    return this.clock.running;
  }

  private readonly soundOf = (voiceId: number): number => {
    const host = this.adopted.get(voiceId);
    if (host !== undefined && host !== voiceId) return this.sounds.get(host) ?? host;
    return this.sounds.get(voiceId) ?? voiceId;
  };

  /**
   * Sort the voices into sounds. Sounds that are already part of a loop can be kept as they are,
   * so that tapping along never rearranges it. Returns whether anything changed.
   */
  private divide(keepSounds: boolean): boolean {
    const { soundDetail } = useSettingsStore.getState();
    const width = WIDEST_SOUND * (NARROWEST_SOUND / WIDEST_SOUND) ** soundDetail;
    // The kit has its places on the plate already
    const room = Math.max(1, MAX_SOUNDS - (this.showsKit ? this.kitVoices.size : 0));
    const inLoop = new Set(this.voiced?.hits.map((h) => h.voiceId));
    // A guest may still turn out to be another sound, except where the loop already plays it
    const fixed = keepSounds
      ? new Map([...this.sounds].filter(([id]) => !this.guests.has(id) || inLoop.has(id)))
      : undefined;
    const groups = this.classifier.divide({
      width,
      most: room,
      clear: width * CLEARLY_ANOTHER,
      fixed,
      joined: this.joined,
      settled: this.settled,
      ignored: this.clicks,
    });
    const next = new Map<number, number>();
    const settled = new Set(this.settled);
    for (const { voiceIds, guests, whole, taught } of groups) {
      const adopter = voiceIds.map((id) => this.adopted.get(id)).find((id) => id !== undefined);
      const first = voiceIds.find((id) => this.bank.has(id)) ?? voiceIds[0] ?? 0;
      const sound = taught ?? adopter ?? whole ?? first;
      for (const id of [...voiceIds, ...guests]) next.set(id, sound);
      for (const id of voiceIds) if (this.bank.has(id)) settled.add(id);
    }
    this.settled = settled;
    this.guests = new Set(groups.flatMap((g) => g.guests));
    const changed =
      next.size !== this.sounds.size || [...next].some(([id, s]) => this.sounds.get(id) !== s);
    this.sounds = next;
    const divisible = next.size > 1;
    if (divisible !== useLiveStore.getState().divisible) useLiveStore.getState().set({ divisible });
    return changed;
  }

  // --- Hearing -------------------------------------------------------------

  private readonly onHit = (hit: LiveHit): void => {
    if (this.lesson !== null) {
      if (hit.time < this.deafUntil) return;
      this.lesson.begin(hit.id, Array.from(hit.attack), hit.velocity, hit.time);
      this.stage?.hit(this.lesson.voiceId, hit.velocity);
      return;
    }
    if (hit.time < this.deafUntil) return;
    const { id, time, velocity } = hit;
    const { voiceId, isNew } = this.classifier.classify(id, hit.attack);
    if (isNew) this.divide(this.voiced !== null);
    this.log.begin(hit, voiceId);
    const overLoop = this.clock.running;
    const heard: HeardHit = {
      id,
      time,
      velocity,
      voiceId,
      answered: false,
      overLoop,
      after: false,
    };
    const last = this.heard.filter((h) => !h.after && h.voiceId !== NO_VOICE).at(-1);
    this.heard = [...this.heard.filter((h) => time - h.time < MEMORY_SECONDS), heard];
    if (last !== undefined && isAfterClick(this.asClick(last), this.asClick(heard), this.rules)) {
      heard.after = true;
      return;
    }
    if (!this.isWanted(voiceId)) return;
    // A kit sound that is not on the plate yet, because a loaded piece is
    if (this.isKit(voiceId) && !useLiveStore.getState().voices.some((v) => v.id === voiceId)) {
      this.keepVoices(voiceId);
    }
    const earlier = this.taps().filter((h) => h !== heard);
    heard.mayBeAnswer = mayBeAnswer(heard, Array.from(hit.attack), earlier);
    // Answering its own answer, the app would go on by itself
    if (!heard.mayBeAnswer) {
      heard.answered = this.sound(this.soundOf(voiceId), velocity, this.ctx.currentTime);
    }
    // Not in the kit, as far as can be told yet: its recording has the last word
    if (voiceId === NO_VOICE) return;

    this.findAfterClicks();
    if (!heard.after) this.count(id, time, velocity, voiceId, overLoop);
  };

  /** The hits that count */
  private taps(): HeardHit[] {
    const since = this.track?.since ?? -Infinity;
    return this.heard.filter(
      (h) => !h.after && h.voiceId !== NO_VOICE && h.time >= since && this.isWanted(h.voiceId),
    );
  }

  private asClick({ id, time, velocity, voiceId }: HeardHit): ClickHit {
    return { id, time, velocity, voice: voiceId, sound: this.soundOf(voiceId) };
  }

  /** Buttons click again when let go, and lips part after a pop: take those out of the music */
  private findAfterClicks(): void {
    const hits = this.heard.filter((h) => h.voiceId !== NO_VOICE);
    const { rules, after } = findAfterClicks(
      hits.map((h) => this.asClick(h)),
      this.rules,
    );
    this.rules = rules;
    const changed = hits.filter((h) => h.after !== after.has(h.id));
    if (changed.length === 0) return;
    for (const hit of changed) hit.after = after.has(hit.id);
    const alone = new Set(this.taps().map((h) => h.voiceId));
    const clicks = new Set(this.clicks);
    for (const { voiceId } of hits) {
      if (alone.has(voiceId)) clicks.delete(voiceId);
      else clicks.add(voiceId);
    }
    this.clicks = clicks;
    this.setExtras(this.extras.filter((e) => !after.has(e.id)));
    for (const hit of changed) this.trackHit(hit);
    this.divide(this.voiced !== null);
    this.keepVoices();
    if (this.voiced === null) {
      this.countHeard();
      this.findLoop();
    }
  }

  private count(
    id: number,
    time: number,
    velocity: number,
    voiceId: number,
    overLoop: boolean,
  ): void {
    if (overLoop && this.track !== null) {
      this.trackHit({ id, time, velocity, voiceId, overLoop, answered: true, after: false });
    } else if (overLoop) {
      const beat = this.clock.beatAt(this.heardAt(time));
      this.extras.push({ id, time, beat, voiceId, velocity, settled: false });
      this.setExtras(this.extras);
    } else {
      this.countHeard();
      this.findLoop();
    }
  }

  private countHeard(): void {
    useLiveStore.getState().set({ heard: this.taps().length, strange: 0, unsure: false });
  }

  private isKit(voiceId: number): boolean {
    return useLiveStore.getState().kit.has(voiceId);
  }

  private readonly onAudio = (audio: LiveHitAudio): void => {
    const isClear = (audio.echo ?? 0) <= MAX_ECHO;
    if (this.lesson !== null) {
      if (!isClear || !this.lesson.add(audio.id, describeBody(audio))) return;
      this.analyzer.analyze(audio);
      this.showLesson();
      return;
    }
    const hit = this.heard.find((h) => h.id === audio.id);
    // A tap from before Start over, or from a session that has ended
    if (this.disposed || hit === undefined) return;
    const guess = hit.voiceId;
    const pending = this.classifier.attackOf(audio.id);
    const { voiceId } = this.classifier.learn(audio.id, audio);
    hit.voiceId = hit.mayBeAnswer === true && isOwnEcho(audio.echo ?? 0) ? NO_VOICE : voiceId;
    if (isClear && pending !== null) hit.take = { attack: pending, body: describeBody(audio) };
    if (hit.voiceId === NO_VOICE) {
      this.log.end(audio, NO_VOICE, NO_VOICE, false);
      this.heard = this.heard.filter((h) => h !== hit);
      const { strange, set } = useLiveStore.getState();
      if (guess === NO_VOICE) set({ strange: strange + 1 });
      this.setExtras(this.extras.filter((e) => e.id !== audio.id));
      this.trackHit(hit);
      if (guess !== NO_VOICE && !hit.overLoop) {
        this.countHeard();
        this.divide(this.voiced !== null);
        this.keepVoices();
        if (this.voiced === null) this.findLoop();
      }
      return;
    }
    if (guess === NO_VOICE) this.count(hit.id, hit.time, hit.velocity, hit.voiceId, hit.overLoop);
    else if (hit.overLoop) this.trackHit(hit);
    else if (this.track !== null) this.countHeard();
    this.divide(this.voiced !== null);
    this.findAfterClicks();
    this.log.end(audio, hit.voiceId, this.soundOf(hit.voiceId), hit.after);
    this.settle(audio.id, hit.voiceId);
    // A known sound learns nothing from a recording that holds the app's own playing
    if (!isClear && this.bank.has(hit.voiceId)) return;
    if (this.isKit(hit.voiceId)) {
      // Its sound was settled when it was taught
      this.keepVoices();
      if (this.voiced === null) this.findLoop();
      return;
    }
    this.analyzer.analyze(audio);
  };

  /** An overdub's voice is now certain. Keep the hit only if it adds something to the loop. */
  private settle(id: number, voiceId: number): void {
    const { voiced: loop, soundOf } = this;
    const extra = this.extras.find((e) => e.id === id);
    if (extra === undefined || loop === null) return;
    extra.voiceId = voiceId;
    extra.settled = true;
    const others = this.extras.filter((e) => e !== extra && e.settled);
    const without = mergeExtras(loop, others, soundOf);
    if (mergeExtras(loop, [...others, extra], soundOf).hits.length > without.hits.length) return;
    const isDoubled = without.hits.some((h) => isSameHit(h, extra, loop, soundOf));
    if (!isDoubled) useLiveStore.getState().set({ full: true });
    this.setExtras(this.extras.filter((e) => e !== extra));
  }

  private onBody(id: number, body: Body): void {
    if (this.lesson?.analysed(id, body) === true) {
      this.showLesson();
      return;
    }
    const hit = this.heard.find((h) => h.id === id);
    if (this.disposed || hit === undefined) return;
    const { voiceId } = hit;
    // With music playing the recording is no longer just the tap, so known sounds stop learning
    if ((this.clock.running || hit.overLoop) && this.bank.has(voiceId)) return;
    const isNew = this.bank.addTake(voiceId, body);
    this.divide(this.voiced !== null);
    if (hit.after) return;
    this.keepVoices(voiceId);
    if (isNew && !hit.answered)
      this.sound(this.soundOf(voiceId), hit.velocity * 0.8, this.ctx.currentTime);
    if (this.voiced === null) this.findLoop();
  }

  /** Show and sound what the loop and the taps use, and leave out the rest */
  private keepVoices(...also: readonly number[]): void {
    const taps = this.voiced === null ? this.taps() : this.extras;
    const hits = [...taps, ...(this.voiced?.hits ?? [])];
    const used = new Set([...hits.map((h) => h.voiceId), ...also].map(this.soundOf));
    used.delete(NO_VOICE);
    const taught = this.lesson === null ? [] : [this.lesson.voiceId];
    // What is played comes first; the kit fills the places that are left
    const waiting = [
      ...new Set([...(this.showsKit ? this.kitVoices.values() : []), ...this.kept]),
    ].filter((id) => !used.has(id) && !taught.includes(id));
    const room = Math.max(0, MAX_SOUNDS - new Set([...used, ...taught]).size);
    const shown = [...waiting.slice(0, room), ...taught];
    // Until there is music every sound counts; then those outside it must not colour the band
    const idle = this.voiced === null ? [] : shown.filter((id) => !used.has(id));
    this.bank.use(new Set([...used, ...shown]), new Set(idle));
    const voices = this.bank.voices();
    const hasRoom = used.size < MAX_SOUNDS && useKitStore.getState().instruments.length < MAX_KIT;
    const kit = new Set(this.kitVoices.values());
    const isPlayable = (id: number) => kit.has(id) || this.membersOf(id).length > 0;
    const playable = new Set(voices.map((v) => v.id).filter(isPlayable));
    useLiveStore.getState().set({ voices, hasRoom, playable });
    this.stage?.setVoices(voices);
  }

  private findLoop(): void {
    const found = inferLoop(this.taps().map((h) => ({ ...h, voiceId: this.soundOf(h.voiceId) })));
    this.candidate = found !== null && found.confidence >= MIN_CONFIDENCE ? found : null;
  }

  /** Start the loop once the player has clearly stopped, landing where their next beat would be. */
  private readonly tick = (): void => {
    const sinceTick = performance.now() - this.lastTick;
    this.lastTick = performance.now();
    if (sinceTick > FROZEN_MS) return;
    const { track } = this;
    const isOverLoop = (track?.base ?? null) !== null;
    if (track !== null && isOverLoop && this.clock.running) {
      this.followTrack(track);
      return;
    }
    const last = this.taps().at(-1);
    if (this.clock.running || last === undefined || this.lesson !== null) return;
    if (this.candidate === null) {
      const waiting = this.ctx.currentTime - last.time > UNSURE_SECONDS;
      const unsure = waiting && this.taps().length >= UNSURE_HITS;
      if (unsure !== useLiveStore.getState().unsure) useLiveStore.getState().set({ unsure });
      return;
    }
    const { loop } = this.candidate;
    const beatSeconds = 60 / loop.bpm;
    // Longer than any silence that belongs to the rhythm itself
    const pause = Math.max(MIN_PAUSE_SECONDS, (longestGap(loop) + 0.5) * beatSeconds);
    if (this.ctx.currentTime - last.time >= pause) this.startLoop(this.candidate);
  };

  private startLoop({ loop, startTime }: { loop: Loop; startTime: number }): void {
    const beatSeconds = 60 / loop.bpm;
    const now = this.ctx.currentTime;
    // The player's beat 0, moved to when it must be scheduled to be heard in time with them
    const origin = startTime - this.roundTrip();
    const nextBeat = Math.ceil((now + 0.06 - origin) / beatSeconds);
    this.voiced = toVoices(loop, startTime, this.taps(), this.soundOf);
    this.forgetUndo();
    // Strays, such as a cough or the speaker's own echo, leave the stage here
    this.keepVoices();
    this.applyLoop(this.voiced);
    this.begin(loop, origin + nextBeat * beatSeconds, nextBeat);
    this.candidate = null;
    // Done listening: with the mic closed the loop can never mistake its own sound for a tap
    this.closeMic();
    useLiveStore.getState().set({ source: null });
  }

  // --- Playing -------------------------------------------------------------

  private begin(loop: Loop, atTime: number, atBeat: number): void {
    this.arrangementCycle = -1;
    this.bank.hold(true);
    this.clock.setBpm(loop.bpm);
    this.clock.start(atTime, atBeat);
  }

  private halt(): void {
    this.epoch++;
    this.clock.stop();
    this.mixer.silence();
    for (const timer of this.visuals) clearTimeout(timer);
    this.visuals.clear();
  }

  private applyLoop(voiced: Loop): void {
    this.voiced = voiced;
    const loop = toSounds(voiced, this.soundOf);
    useLiveStore.getState().set({ loop });
    this.stage?.setLoop(this.audible());
    this.compose();
  }

  /** The loop without its muted instruments, for eyes and ears alike */
  audible(): Loop | null {
    const { loop, muted } = useLiveStore.getState();
    if (loop === null || muted.size === 0) return loop;
    return { ...loop, hits: loop.hits.filter((h) => !muted.has(h.voiceId)) };
  }

  private compose(): void {
    this.arrangementCycle = -1;
    this.arrangement = null;
    const piece = this.piece();
    if (piece === null || piece.voices.length === 0) return;
    // Composed from what a link would carry, so whoever opens it hears the same band
    const { loop, voices, band } = canonicalPiece(piece);
    this.arrangement = arrange({ loop, voices, ...band, rootMidi: rootMidi(voices) });
  }

  private readonly schedule = (
    from: number,
    to: number,
    timeOf: (beat: number) => number,
  ): void => {
    const { tightness } = useLiveStore.getState();
    const loop = this.audible();
    if (loop === null) return;
    const firstCycle = Math.floor(from / loop.beats);
    const lastCycle = Math.floor(to / loop.beats);
    for (let cycle = firstCycle; cycle <= lastCycle; cycle++) {
      const origin = cycle * loop.beats;
      for (const hit of loop.hits) {
        const beat = origin + playedBeat(hit, tightness, loop.beats);
        if (beat >= from && beat < to) {
          const when = timeOf(beat);
          this.sound(hit.voiceId, hit.velocity, when);
        }
      }
      for (const note of this.notesIn(cycle)) {
        const beat = origin + note.beat;
        if (beat < from || beat >= to) continue;
        const when = timeOf(beat);
        const seconds = (note.beats * 60) / loop.bpm;
        const buffer = this.bank.note(note.part, note.midi, note.velocity);
        if (buffer === null) continue;
        this.mixer.note(buffer, note.part, when, note.velocity, seconds);
        this.show(when, () => this.stage?.note(note.part, note.midi, note.velocity, seconds));
      }
    }
  };

  private notesIn(cycle: number): Arrangement['notes'] {
    if (this.arrangement === null) return [];
    if (cycle !== this.arrangementCycle) {
      this.cycleNotes = variation(this.arrangement, cycle).notes;
      this.arrangementCycle = cycle;
    }
    return this.cycleNotes;
  }

  private sound(voiceId: number, velocity: number, when: number): boolean {
    const buffer = this.bank.drum(voiceId);
    if (buffer === null) return false;
    this.mixer.hit(buffer, when, this.bank.role(voiceId), velocity);
    this.show(when, () => this.stage?.hit(voiceId, velocity));
    return true;
  }

  /** Run a visual when its sound reaches the ear, not when it is queued. */
  private show(when: number, draw: () => void): void {
    const delay = (when - this.ctx.currentTime + this.outputDelay()) * 1000;
    if (delay <= 4) {
      draw();
      return;
    }
    const timer = setTimeout(() => {
      this.visuals.delete(timer);
      draw();
    }, delay);
    this.visuals.add(timer);
  }

  private outputDelay(): number {
    const { outputLatency, baseLatency } = this.ctx;
    return Number.isFinite(outputLatency) && outputLatency > 0 ? outputLatency : baseLatency;
  }

  private roundTrip(): number {
    return (this.listener?.inputLatency ?? 0) + this.outputDelay();
  }

  /** Clock time whose sound the player was hearing when they made this tap. */
  private heardAt(hitTime: number): number {
    return hitTime - this.roundTrip();
  }

  private restingPhase(): 'idle' | 'listening' | 'paused' | 'playing' {
    if (this.clock.running) return 'playing';
    if (useLiveStore.getState().loop !== null) return 'paused';
    return this.listener !== null ? 'listening' : 'idle';
  }
}
