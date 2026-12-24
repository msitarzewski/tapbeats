import { create } from 'zustand';

import type { BandPart, Loop, Voice, VoiceRole } from '@/types/resonance';

/**
 * idle: nothing started · listening: mic open, no loop yet · playing: the loop is running
 * paused: a loop exists but is silent
 */
export type LivePhase = 'idle' | 'starting' | 'listening' | 'playing' | 'paused';

export type LiveError = 'MIC_DENIED' | 'MIC_MISSING' | 'AUDIO_FAILED';

/** The sound being taught */
export interface LessonState {
  readonly voiceId: number;
  /** It was on the plate before the lesson */
  readonly wasThere: boolean;
  /** Null until it is first kept */
  readonly instrumentId: string | null;
  readonly role: VoiceRole | null;
  readonly takes: readonly {
    readonly id: number;
    readonly velocity: number;
  }[];
  /** Other things heard meanwhile, such as fingers on the way, that are not the sound */
  readonly ignored: number;
  /** Something else kept coming back too, and may be what the player means */
  readonly hasOther: boolean;
  /** Enough examples to recognise it by */
  readonly isReady: boolean;
  /** The latest examples taught nothing new */
  readonly isSure: boolean;
  /** Name of a kept sound that this one could be mistaken for */
  readonly alike: string | null;
}

/** One instrument being played into the loop */
export interface Recording {
  readonly voiceId: number;
  /** There is no loop yet: this one starts it */
  readonly isFirst: boolean;
  readonly taps: number;
}

export interface LiveState {
  phase: LivePhase;
  /** True while the microphone is open */
  micOpen: boolean;
  error: LiveError | null;
  voices: readonly Voice[];
  loop: Loop | null;
  parts: readonly BandPart[];
  seed: number;
  /** 0 = exactly as played, 1 = on the grid */
  tightness: number;
  title: string;
  /** Hits heard so far while finding the loop */
  heard: number;
  /** Hits since the last one that counted that are none of the player's instruments */
  strange: number;
  /** Voices that are sounds from the player's kit, by voice id */
  kit: ReadonlyMap<number, string>;
  lesson: LessonState | null;
  /** One more sound can be taught */
  hasRoom: boolean;
  recording: Recording | null;
  /** Sounds on the plate that can be told from others, and so can be played into the loop */
  playable: ReadonlySet<number>;
  /** In the loop, but not heard */
  muted: ReadonlySet<number>;
  /** An instrument's part was just replaced or removed */
  canUndoLayer: boolean;
  /** Two sounds were just joined */
  canUndoJoin: boolean;
  /** The player's taps differ enough to be divided into more or fewer sounds */
  divisible: boolean;
  /** The player stopped, but no clear loop was found */
  unsure: boolean;
  /** Taps played over the running loop that the player may keep */
  extraHits: number;
  /** Some taps were left out because a piece can hold no more */
  full: boolean;
  /** Where an unchanged piece came from; null once it is the player's own */
  source: 'link' | 'example' | null;
  set: (patch: Partial<Omit<LiveState, 'set' | 'reset'>>) => void;
  reset: () => void;
}

const INITIAL = {
  phase: 'idle' as LivePhase,
  micOpen: false,
  error: null as LiveError | null,
  voices: [] as readonly Voice[],
  loop: null as Loop | null,
  parts: ['bass'] as readonly BandPart[],
  seed: 1,
  tightness: 0.5,
  title: 'Untitled',
  heard: 0,
  strange: 0,
  kit: new Map() as ReadonlyMap<number, string>,
  lesson: null as LessonState | null,
  hasRoom: true,
  recording: null as Recording | null,
  playable: new Set() as ReadonlySet<number>,
  muted: new Set() as ReadonlySet<number>,
  canUndoLayer: false,
  canUndoJoin: false,
  divisible: false,
  unsure: false,
  extraHits: 0,
  full: false,
  source: null as LiveState['source'],
};

export const useLiveStore = create<LiveState>()((set) => ({
  ...INITIAL,
  set: (patch) => {
    set(patch);
  },
  reset: () => {
    set({ ...INITIAL });
  },
}));
