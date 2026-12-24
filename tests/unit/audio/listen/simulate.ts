/**
 * Synthetic microphone for testing the listener: struck objects, rooms, and a laptop speaker
 * that leaks the app's own sound back into the mic. Everything is seeded and deterministic.
 */

import listenerSource from '../../../../public/worklets/listener.js?raw';

// ---------------------------------------------------------------------------
// Randomness
// ---------------------------------------------------------------------------

export interface Rng {
  next(): number;
  gauss(): number;
}

export function createRng(seed: number): Rng {
  let state = seed >>> 0 || 1;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    gauss: () => Math.sqrt(-2 * Math.log(next() + 1e-12)) * Math.cos(2 * Math.PI * next()),
  };
}

// ---------------------------------------------------------------------------
// Struck objects
// ---------------------------------------------------------------------------

export interface ObjectModel {
  readonly name: string;
  /** [Hz, decay time constant in seconds, strength] */
  readonly modes: readonly (readonly [number, number, number])[];
  /** Contact time in seconds at medium velocity; harder taps are shorter, hence brighter */
  readonly contact: number;
  readonly grit: number;
}

export const OBJECTS = {
  knuckleDesk: {
    name: 'knuckle on desk',
    modes: [
      [185, 0.05, 0.5],
      [410, 0.04, 1],
      [790, 0.025, 0.8],
      [1530, 0.012, 0.5],
      [2700, 0.006, 0.3],
    ],
    contact: 0.0007,
    grit: 0.15,
  },
  palmDesk: {
    name: 'palm on desk',
    modes: [
      [95, 0.07, 1],
      [185, 0.05, 0.7],
      [320, 0.03, 0.3],
      [410, 0.03, 0.2],
    ],
    contact: 0.004,
    grit: 0.12,
  },
  glass: {
    name: 'glass',
    modes: [
      [1890, 0.25, 1],
      [3350, 0.16, 0.7],
      [5240, 0.09, 0.5],
      [7900, 0.04, 0.3],
    ],
    contact: 0.00025,
    grit: 0.05,
  },
  mug: {
    name: 'ceramic mug',
    modes: [
      [910, 0.09, 0.8],
      [2430, 0.07, 1],
      [2520, 0.07, 0.7],
      [4180, 0.04, 0.5],
    ],
    contact: 0.0003,
    grit: 0.08,
  },
  lamp: {
    name: 'metal lamp',
    modes: [
      [620, 0.35, 0.8],
      [638, 0.33, 0.7],
      [1480, 0.28, 1],
      [2950, 0.22, 0.7],
      [6100, 0.1, 0.5],
    ],
    contact: 0.0003,
    grit: 0.05,
  },
  box: {
    name: 'cardboard box',
    modes: [
      [130, 0.022, 1],
      [265, 0.018, 0.9],
      [520, 0.01, 0.5],
    ],
    contact: 0.0015,
    grit: 0.5,
  },
  nail: {
    name: 'fingernail',
    modes: [
      [2900, 0.006, 0.6],
      [4700, 0.005, 1],
      [8200, 0.003, 0.7],
    ],
    contact: 0.00015,
    grit: 0.3,
  },
} as const satisfies Record<string, ObjectModel>;

export type ObjectName = keyof typeof OBJECTS;

/**
 * The same object struck elsewhere. Every mode has places where it barely moves, so its strength
 * rises and falls with the position (0..1); the seed is the object's shape.
 */
export function strikeAt(object: ObjectModel, position: number, seed: number): ObjectModel {
  const rng = createRng(seed);
  const modes = object.modes.map(([hz, decay, strength]): readonly [number, number, number] => {
    const phase = rng.next() * Math.PI + (1 + 3 * rng.next()) * 1.6 * position;
    return [hz, decay, strength * (0.08 + Math.abs(Math.sin(phase)))];
  });
  return { ...object, modes };
}

/** One tap, peak-normalised to `velocity`, driven by a half-sine contact force */
export function renderTap(
  object: ObjectModel,
  velocity: number,
  sampleRate: number,
  rng: Rng,
  seconds = 0.6,
): Float32Array {
  const out = new Float32Array(Math.round(seconds * sampleRate));
  const contact = object.contact * Math.pow(Math.max(velocity, 0.02) / 0.4, -0.2);
  const contactSamples = Math.max(2, Math.round(contact * sampleRate));

  for (const [nominal, decay, strength] of object.modes) {
    if (nominal > sampleRate * 0.45) continue;
    // A different spot on the object excites the modes differently
    const amp = strength * Math.pow(10, (rng.gauss() * 2.5) / 20);
    const w = (2 * Math.PI * nominal * (1 + 0.002 * rng.gauss())) / sampleRate;
    const r = Math.exp(-1 / (decay * sampleRate));
    const a1 = 2 * r * Math.cos(w);
    const a2 = -r * r;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < out.length; i++) {
      const force = i < contactSamples ? Math.sin((Math.PI * i) / contactSamples) : 0;
      const y = a1 * y1 + a2 * y2 + force * Math.sin(w) * amp;
      y2 = y1;
      y1 = y;
      out[i] = out[i]! + y / Math.sqrt(contactSamples);
    }
  }

  let peak = 0;
  for (const s of out) peak = Math.max(peak, Math.abs(s));
  // Grit: noise that lasts a little longer than the contact, dulled by a soft contact
  let low = 0;
  const dull = Math.min(1, 1 / (contactSamples * 0.35));
  const gritDecay = (contact * 1.5 + 0.001) * sampleRate;
  for (let i = 0; i < Math.min(out.length, gritDecay * 8); i++) {
    low += dull * (rng.gauss() - low);
    out[i] = out[i]! + (low / Math.sqrt(dull)) * object.grit * peak * Math.exp(-i / gritDecay);
  }

  peak = 0;
  for (const s of out) peak = Math.max(peak, Math.abs(s));
  for (let i = 0; i < out.length; i++) out[i] = (out[i]! / peak) * velocity;
  return out;
}

export interface TapEvent {
  /** Seconds */
  readonly time: number;
  /** Peak amplitude at the mic */
  readonly velocity: number;
  readonly object: ObjectName;
}

export function mixTaps(
  taps: readonly TapEvent[],
  seconds: number,
  sampleRate: number,
  rng: Rng,
): Float32Array {
  const out = new Float32Array(Math.round(seconds * sampleRate));
  for (const tap of taps) {
    const sound = renderTap(OBJECTS[tap.object], tap.velocity, sampleRate, rng, 1.2);
    const start = Math.round(tap.time * sampleRate);
    for (let i = 0; i < sound.length && start + i < out.length; i++) {
      out[start + i] = out[start + i]! + sound[i]!;
    }
  }
  return out;
}

/**
 * What the app plays while someone taps alone, as recorded in Chrome: each object has one sound,
 * played back about 12 ms after a tap; but the first tap on an object is answered 0.48 s late,
 * once its recording has been analysed.
 */
export function answerAloud(
  taps: readonly TapEvent[],
  seconds: number,
  sampleRate: number,
  rng: Rng,
): Float32Array {
  const out = new Float32Array(Math.round(seconds * sampleRate));
  const sounds = new Map<ObjectName, Float32Array>();
  for (const { object, time, velocity } of taps) {
    const known = sounds.get(object);
    const sound = known ?? renderTap(OBJECTS[object], 0.5, sampleRate, rng, 1.2);
    sounds.set(object, sound);
    const start = Math.round((time + (known === undefined ? 0.48 : 0.012)) * sampleRate);
    const gain = Math.min(1, Math.sqrt(velocity / 0.6));
    for (let i = 0; i < sound.length && start + i < out.length; i++) {
      out[start + i] = out[start + i]! + gain * sound[i]!;
    }
  }
  return out;
}

/** The reverb of a loop that was stopped just before the mic opened: -55 dB, gone in 0.7 s */
export function addTail(reference: Float32Array, sampleRate: number, rng: Rng): void {
  for (let i = 0; i < Math.min(reference.length, sampleRate); i++) {
    const level = 0.0018 * Math.exp(-i / (0.164 * sampleRate));
    reference[i] = reference[i]! + level * rng.gauss();
  }
}

// ---------------------------------------------------------------------------
// Surroundings
// ---------------------------------------------------------------------------

/** Room noise (hiss plus rumble) with mains hum; `rms` is the total level */
export function addNoise(audio: Float32Array, rms: number, sampleRate: number, rng: Rng): void {
  let rumble = 0;
  for (let i = 0; i < audio.length; i++) {
    const white = rng.gauss();
    rumble += 0.02 * (white - rumble);
    const hum = Math.sin((2 * Math.PI * 50 * i) / sampleRate);
    audio[i] = audio[i]! + rms * (0.6 * white + 6 * rumble + 0.5 * hum);
  }
}

export interface EchoPath {
  readonly delay: number;
  readonly gainDb: number;
  /** 0 = linear speaker; 1 = a small driver being pushed */
  readonly drive?: number;
  readonly seed?: number;
}

/** What the mic hears of the app: small speaker, delay, a direct path and a short room tail */
export function speakerEcho(
  reference: Float32Array,
  sampleRate: number,
  path: EchoPath,
): Float32Array {
  const rng = createRng(path.seed ?? 99);
  const speaker = new Float32Array(reference.length);
  const drive = path.drive ?? 0;
  // One-pole band limits, twice: 350 Hz to 7 kHz
  const hp = Math.exp((-2 * Math.PI * 350) / sampleRate);
  const lp = 1 - Math.exp((-2 * Math.PI * 7000) / sampleRate);
  let x1 = 0;
  let h1 = 0;
  let h2 = 0;
  let h1Prev = 0;
  let l1 = 0;
  let l2 = 0;
  for (let i = 0; i < reference.length; i++) {
    let x = reference[i]!;
    if (drive > 0) x = Math.tanh(x * (1 + 3 * drive)) / (1 + 3 * drive) + 0.15 * drive * x * x;
    h1 = hp * (h1 + x - x1);
    x1 = x;
    h2 = hp * (h2 + h1 - h1Prev);
    h1Prev = h1;
    l1 += lp * (h2 - l1);
    l2 += lp * (l1 - l2);
    speaker[i] = l2;
  }

  const taps: { at: number; gain: number }[] = [{ at: 0, gain: 1 }];
  for (let k = 0; k < 60; k++) {
    const at = 0.001 + 0.05 * rng.next();
    taps.push({
      at: Math.round(at * sampleRate),
      gain: 0.35 * rng.gauss() * Math.exp(-at / 0.015),
    });
  }
  const out = new Float32Array(reference.length);
  const delay = Math.round(path.delay * sampleRate);
  const gain = Math.pow(10, path.gainDb / 20);
  for (const tap of taps) {
    for (let i = delay + tap.at; i < out.length; i++) {
      out[i] = out[i]! + gain * tap.gain * speaker[i - delay - tap.at]!;
    }
  }
  return out;
}

export function add(target: Float32Array, source: Float32Array): void {
  for (let i = 0; i < Math.min(target.length, source.length); i++) {
    target[i] = target[i]! + source[i]!;
  }
}

/** A sustained bass and chord under the drums, as the band plays them */
export function addBand(
  reference: Float32Array,
  sampleRate: number,
  beatSeconds: number,
  level: number,
): void {
  const roots = [55, 55, 65.4, 49];
  for (let i = 0; i < reference.length; i++) {
    const t = i / sampleRate;
    const beat = Math.floor(t / beatSeconds);
    const since = t - beat * beatSeconds;
    const f = roots[Math.floor(beat / 4) % 4]!;
    const env = Math.min(1, since / 0.005) * Math.exp(-since / 0.25);
    const chord = Math.sin(2 * Math.PI * f * 8 * t) + Math.sin(2 * Math.PI * f * 9.51 * t);
    reference[i] = reference[i]! + level * env * (Math.sin(2 * Math.PI * f * 2 * t) + 0.4 * chord);
  }
}

// ---------------------------------------------------------------------------
// Running the worklet
// ---------------------------------------------------------------------------

export interface WorkletHit {
  readonly type: 'hit';
  readonly id: number;
  readonly time: number;
  readonly velocity: number;
  readonly attack: Float32Array;
  /** Added by this harness: context time at which the message left the worklet */
  readonly postedAt: number;
}

export interface WorkletAudio {
  readonly type: 'audio';
  readonly id: number;
  readonly samples: Float32Array;
  readonly length: number;
  readonly preRoll: number;
  readonly sampleRate: number;
  readonly echo: number;
}

export interface WorkletLevel {
  readonly type: 'level';
  readonly level: number;
  readonly echoDelay: number;
}

export interface WorkletRun {
  readonly hits: WorkletHit[];
  readonly audio: WorkletAudio[];
  readonly levels: WorkletLevel[];
  readonly types: string[];
  readonly cpuSeconds: number;
}

interface ListenerProcessor {
  readonly port: { onmessage: ((event: { data: unknown }) => void) | null };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

type ListenerConstructor = new () => ListenerProcessor;

export interface RunOptions {
  readonly reference?: Float32Array;
  readonly sensitivity?: number;
  /** Learned by an earlier listener, seconds */
  readonly echoDelay?: number;
  /** AudioContext time of the first sample */
  readonly startTime?: number;
  /** Stop the listener this many seconds in */
  readonly stopAt?: number;
  readonly blockSize?: number;
}

/** Run the real public/worklets/listener.js over a recording, as the browser would */
export function runListener(
  mic: Float32Array,
  sampleRate: number,
  options: RunOptions = {},
): WorkletRun {
  const run: WorkletRun & { cpuSeconds: number } = {
    hits: [],
    audio: [],
    levels: [],
    types: [],
    cpuSeconds: 0,
  };
  const scope = globalThis as unknown as { currentFrame: number; currentTime: number };
  const blockSize = options.blockSize ?? 128;
  let postedAt = 0;

  class Processor {
    readonly port = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      // The browser copies messages as they are posted; the worklet relies on that
      postMessage: (message: { type: string }): void => {
        const copy = structuredClone(message);
        run.types.push(copy.type);
        if (copy.type === 'hit') run.hits.push({ ...(copy as WorkletHit), postedAt });
        else if (copy.type === 'audio') run.audio.push(copy as WorkletAudio);
        else if (copy.type === 'level') run.levels.push(copy as WorkletLevel);
      },
    };
  }

  const registered: ListenerConstructor[] = [];
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const load = new Function(
    'AudioWorkletProcessor',
    'registerProcessor',
    'sampleRate',
    listenerSource,
  ) as (
    base: typeof Processor,
    register: (name: string, processor: ListenerConstructor) => void,
    rate: number,
  ) => void;
  load(Processor, (_name, processor) => registered.push(processor), sampleRate);
  const processor = new registered[0]!();
  const send = (data: unknown): void => processor.port.onmessage?.({ data });
  if (options.sensitivity !== undefined) {
    send({ type: 'sensitivity', value: options.sensitivity });
  }

  if (options.echoDelay !== undefined) send({ type: 'echoDelay', value: options.echoDelay });

  const firstFrame = Math.round(((options.startTime ?? 0) * sampleRate) / blockSize) * blockSize;
  const end = Math.min(mic.length, Math.round((options.stopAt ?? Infinity) * sampleRate));
  const outputs: Float32Array[][] = [];
  const started = performance.now();
  for (let i = 0; i + blockSize <= end; i += blockSize) {
    scope.currentFrame = firstFrame + i;
    scope.currentTime = scope.currentFrame / sampleRate;
    postedAt = (scope.currentFrame + blockSize) / sampleRate;
    const reference = options.reference;
    processor.process(
      [
        [mic.subarray(i, i + blockSize)],
        reference === undefined ? [] : [reference.subarray(i, i + blockSize)],
      ],
      outputs,
    );
  }
  run.cpuSeconds = (performance.now() - started) / 1000;
  if (options.stopAt !== undefined) send({ type: 'stop' });
  return run;
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

export interface Score {
  matched: number;
  missed: number;
  extra: number;
  /** |detected - true| for matched taps, seconds */
  timing: number[];
  /** Attack to message, seconds */
  latency: number[];
}

export function scoreHits(
  truth: readonly TapEvent[],
  hits: readonly WorkletHit[],
  tolerance = 0.012,
): Score {
  const used = new Set<number>();
  const score: Score = { matched: 0, missed: 0, extra: 0, timing: [], latency: [] };
  for (const tap of truth) {
    let best = -1;
    let bestError = tolerance;
    hits.forEach((hit, i) => {
      const error = Math.abs(hit.time - tap.time);
      if (!used.has(i) && error <= bestError) {
        best = i;
        bestError = error;
      }
    });
    if (best < 0) {
      score.missed++;
    } else {
      used.add(best);
      score.matched++;
      score.timing.push(bestError);
      score.latency.push(hits[best]!.postedAt - tap.time);
    }
  }
  score.extra = hits.length - used.size;
  return score;
}

export function addScores(scores: readonly Score[]): Score {
  return {
    matched: scores.reduce((n, s) => n + s.matched, 0),
    missed: scores.reduce((n, s) => n + s.missed, 0),
    extra: scores.reduce((n, s) => n + s.extra, 0),
    timing: scores.flatMap((s) => s.timing),
    latency: scores.flatMap((s) => s.latency),
  };
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

export const precision = (s: Score): number =>
  s.matched + s.extra === 0 ? 1 : s.matched / (s.matched + s.extra);
export const recall = (s: Score): number =>
  s.matched + s.missed === 0 ? 1 : s.matched / (s.matched + s.missed);
