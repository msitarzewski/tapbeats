/**
 * Shared vocabulary for the resonance engine: the listener, modal analysis, synth,
 * groove inference, band, share links and 3D stage all speak these types.
 */

/** One damped sinusoid: amp * exp(-t / decay) * sin(2π·freq·t + phase) */
export interface Mode {
  /** Hz */
  readonly freq: number;
  /** Time constant in seconds (amplitude falls to 1/e) */
  readonly decay: number;
  /** Linear amplitude; the loudest mode of a body is 1 */
  readonly amp: number;
  /** Radians */
  readonly phase: number;
}

/** The part of a tap that modes cannot explain: the contact click and grit */
export interface ContactNoise {
  /** RMS relative to the modal part, 0..3; above 1 the tap is more noise than tone */
  readonly level: number;
  /** Time constant in seconds */
  readonly decay: number;
  /** Spectral centre in Hz */
  readonly centroid: number;
}

export type MaterialKind = 'wood' | 'metal' | 'glass' | 'ceramic' | 'cardboard' | 'soft';

/** What a tapped thing sounds like it is made of */
export interface Material {
  readonly kind: MaterialKind;
  /** 0..1; show the material by name only when this is reasonably high */
  readonly confidence: number;
  /** Loss factor tan(φ) = 1 / (π·f·decay), a pitch-independent material cue */
  readonly damping: number;
}

/** Everything needed to re-create a tapped object's sound without its recording */
export interface Body {
  /** Loudest-first, at most MAX_MODES */
  readonly modes: readonly Mode[];
  readonly noise: ContactNoise;
  readonly material: Material;
}

export const MAX_MODES = 12;

/** A tap as the listener reports it. Times are AudioContext seconds. */
export interface LiveHit {
  readonly id: number;
  readonly time: number;
  /** 0..1 */
  readonly velocity: number;
  /** Short attack features available immediately, for low-latency triggering */
  readonly attack: Float32Array;
}

/** The complete recording of a tap, delivered once its ring-out has been captured */
export interface LiveHitAudio {
  readonly id: number;
  /** Starts exactly preRoll seconds before the hit */
  readonly samples: Float32Array;
  readonly preRoll: number;
  readonly sampleRate: number;
  /** 0..1: how much of the tap's first moments may be the app's own sound */
  readonly echo?: number;
}

/** Musical job given to a voice, from its pitch and brightness relative to the others */
export type VoiceRole = 'low' | 'mid' | 'high' | 'accent';

/** One distinct sound the player makes */
export interface Voice {
  readonly id: number;
  readonly role: VoiceRole;
  readonly body: Body;
}

export interface LoopHit {
  /** Exact played position in beats from the loop start, 0 <= beat < loop.beats */
  readonly beat: number;
  /** Nearest position on the swung sixteenth grid, in beats; playback blends beat and grid */
  readonly grid: number;
  readonly voiceId: number;
  readonly velocity: number;
}

export interface Loop {
  readonly bpm: number;
  /** Loop length in beats: 2, 4, 8 or 16 */
  readonly beats: number;
  /** 0.5 straight .. 0.667 triplet swing, measured from the playing */
  readonly swing: number;
  readonly hits: readonly LoopHit[];
}

export type BandPart = 'bass' | 'chords' | 'lead';

/** A pitched note the band plays on one of the player's own resonating bodies */
export interface BandNote {
  readonly part: BandPart;
  readonly beat: number;
  readonly beats: number;
  /** MIDI note number */
  readonly midi: number;
  readonly velocity: number;
}

export interface Arrangement {
  /** MIDI pitch class 0..11, taken from the player's most resonant body */
  readonly root: number;
  readonly scale: 'minor' | 'major' | 'dorian' | 'pentatonic';
  readonly notes: readonly BandNote[];
}

/** A whole piece. Small enough to live inside a link. */
export interface Piece {
  readonly title: string;
  readonly voices: readonly Voice[];
  readonly loop: Loop;
  /** 0 = exactly as played, 1 = exactly on the grid */
  readonly tightness: number;
  readonly band: { readonly parts: readonly BandPart[]; readonly seed: number };
}
