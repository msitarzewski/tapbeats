import type { AudioCaptureError } from '@/types/audio';
import type { LiveHit, LiveHitAudio } from '@/types/resonance';

export interface TapListenerOptions {
  /** Listen to this instead of opening the microphone (tests, demos) */
  readonly stream?: MediaStream;
}

export interface TapListenerEventMap {
  hit: LiveHit;
  audio: LiveHitAudio;
  /** 0..1, about 20 times a second; loud taps reach ~0.9 whatever the mic's gain */
  level: number;
  error: AudioCaptureError;
}

/** Messages from public/worklets/listener.js */
type ListenerMessage =
  | {
      readonly type: 'hit';
      readonly id: number;
      readonly time: number;
      readonly velocity: number;
      readonly attack: Float32Array;
    }
  | {
      readonly type: 'audio';
      readonly id: number;
      /** Fixed-size buffer; only the first `length` samples are the recording */
      readonly samples: Float32Array;
      readonly length: number;
      readonly preRoll: number;
      readonly sampleRate: number;
      readonly echo: number;
    }
  | { readonly type: 'level'; readonly level: number; readonly echoDelay: number };

type Listener<T> = (data: T) => void;

const WORKLET_URL = '/worklets/listener.js';
const DEFAULT_SENSITIVITY = 0.5;
/** When neither the browser nor an echo has told us better */
const FALLBACK_INPUT_LATENCY = 0.01;

/** Ids stay unique when the mic is closed and opened again: late audio must find its own hit */
let nextHitId = 0;

/** Reopening the mic hardly changes the round trip, so the next listener need not start blind */
const knownEchoDelays = new WeakMap<AudioContext, number>();

/**
 * Hears taps through the microphone while ignoring the app's own sound. The work happens in the
 * audio thread (public/worklets/listener.js); this class opens the mic and passes messages on.
 */
export class TapListener {
  private readonly listeners: {
    [K in keyof TapListenerEventMap]: Set<Listener<TapListenerEventMap[K]>>;
  } = { hit: new Set(), audio: new Set(), level: new Set(), error: new Set() };

  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private reference: AudioNode | null = null;
  private sensitivity = DEFAULT_SENSITIVITY;
  private echoDelay = -1;
  /** Changes with every start and stop, so that a start overtaken by a stop can tell */
  private session = 0;

  constructor(
    private readonly ctx: AudioContext,
    private readonly options: TapListenerOptions = {},
  ) {}

  /** Returns a function that unsubscribes. */
  on<K extends keyof TapListenerEventMap>(
    event: K,
    callback: Listener<TapListenerEventMap[K]>,
  ): () => void {
    const callbacks: Set<Listener<TapListenerEventMap[K]>> = this.listeners[event];
    callbacks.add(callback);
    return () => {
      callbacks.delete(callback);
    };
  }

  /**
   * Seconds between a sound reaching the mic and its LiveHit.time. Once the app's own echo has
   * been heard this is measured (echo round trip minus output latency) rather than reported.
   */
  get inputLatency(): number {
    if (this.echoDelay >= 0) return Math.max(0, this.echoDelay - this.outputLatency());
    const settings = this.stream?.getAudioTracks()[0]?.getSettings();
    if (settings !== undefined && 'latency' in settings && typeof settings.latency === 'number') {
      return settings.latency;
    }
    return FALLBACK_INPUT_LATENCY;
  }

  /**
   * Open the mic. `reference` is the node carrying everything the app plays; without it the app
   * hears its own speakers as taps. Failures arrive as 'error' events; this never rejects.
   */
  async start(reference?: AudioNode): Promise<void> {
    if (this.node !== null) return;
    // A start still under way is replaced by this one
    this.stop();
    const { session } = this;
    try {
      const stream = this.options.stream ?? (await openMicrophone());
      if (session !== this.session) {
        this.release(stream);
        return;
      }
      // Ours from here on: loading may take forever, and stop() must close the mic at once
      this.hold(stream);
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      if (session !== this.session) return;
      await this.loadWorklet();
      if (session !== this.session) return;
      this.connect(stream, reference ?? null);
    } catch (cause) {
      if (session !== this.session) return;
      this.stop();
      this.emit('error', describeError(cause));
    }
  }

  /** Close the mic. The recording of a tap that is still ringing arrives shortly after. */
  stop(): void {
    this.session++;
    this.source?.disconnect();
    this.source = null;
    if (this.node !== null) {
      this.reference?.disconnect(this.node, 0, 1);
      this.node.port.postMessage({ type: 'stop' });
      this.node.disconnect();
      this.node = null;
    }
    this.reference = null;
    if (this.stream !== null) this.release(this.stream);
    this.stream = null;
  }

  /** 0 = only firm taps, 1 = the lightest touch */
  setSensitivity(value: number): void {
    this.sensitivity = Math.min(1, Math.max(0, value));
    this.node?.port.postMessage({ type: 'sensitivity', value: this.sensitivity });
  }

  private async loadWorklet(): Promise<void> {
    try {
      await this.ctx.audioWorklet.addModule(WORKLET_URL);
    } catch (cause) {
      throw new WorkletLoadError('The tap listener could not be loaded', { cause });
    }
  }

  private hold(stream: MediaStream): void {
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    if (track === undefined) return;
    track.onended = () => {
      this.stop();
      this.emit('error', { code: 'STREAM_ENDED', message: 'The microphone went away' });
    };
  }

  private connect(stream: MediaStream, reference: AudioNode | null): void {
    const node = new AudioWorkletNode(this.ctx, 'tap-listener', {
      numberOfInputs: 2,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    const hitIds = new Map<number, number>();
    node.port.onmessage = (event: MessageEvent<ListenerMessage>) => {
      this.receive(event.data, node, hitIds);
    };
    this.node = node;
    this.setSensitivity(this.sensitivity);
    this.echoDelay = -1;
    const expected = knownEchoDelays.get(this.ctx);
    if (expected !== undefined) node.port.postMessage({ type: 'echoDelay', value: expected });

    this.source = this.ctx.createMediaStreamSource(stream);
    this.source.connect(node, 0, 0);
    if (reference !== null) {
      reference.connect(node, 0, 1);
      this.reference = reference;
    }
    // Its output is silence; browsers only promise to run nodes that lead somewhere
    node.connect(this.ctx.destination);
  }

  private receive(
    message: ListenerMessage,
    from: AudioWorkletNode,
    hitIds: Map<number, number>,
  ): void {
    if (message.type === 'audio') {
      const id = hitIds.get(message.id);
      if (id === undefined) return;
      hitIds.delete(message.id);
      const { preRoll, sampleRate, echo } = message;
      const samples = message.samples.slice(0, message.length);
      this.emit('audio', { id, samples, preRoll, sampleRate, echo });
      return;
    }
    if (from !== this.node) return;
    if (message.type === 'hit') {
      const id = nextHitId++;
      hitIds.set(message.id, id);
      const { time, velocity, attack } = message;
      this.emit('hit', { id, time, velocity, attack });
    } else {
      this.echoDelay = message.echoDelay;
      if (this.echoDelay >= 0) knownEchoDelays.set(this.ctx, this.echoDelay);
      this.emit('level', message.level);
    }
  }

  private outputLatency(): number {
    const { outputLatency, baseLatency } = this.ctx;
    return Number.isFinite(outputLatency) && outputLatency > 0 ? outputLatency : baseLatency;
  }

  /** Stop the mic's tracks, unless the stream was handed to us */
  private release(stream: MediaStream): void {
    for (const track of stream.getAudioTracks()) track.onended = null;
    if (stream === this.options.stream) return;
    for (const track of stream.getTracks()) track.stop();
  }

  private emit<K extends keyof TapListenerEventMap>(event: K, data: TapListenerEventMap[K]): void {
    const callbacks: Set<Listener<TapListenerEventMap[K]>> = this.listeners[event];
    for (const callback of callbacks) callback(data);
  }
}

class WorkletLoadError extends Error {}

function openMicrophone(): Promise<MediaStream> {
  // Browser clean-up is made for speech: it smears attacks and removes ring-outs as "noise"
  return navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });
}

function describeError(cause: unknown): AudioCaptureError {
  if (cause instanceof DOMException) {
    if (cause.name === 'NotAllowedError') {
      return { code: 'PERMISSION_DENIED', message: 'Microphone permission denied', cause };
    }
    if (cause.name === 'NotFoundError') {
      return { code: 'DEVICE_NOT_FOUND', message: 'No microphone found', cause };
    }
  }
  if (cause instanceof WorkletLoadError) {
    return { code: 'WORKLET_LOAD_FAILED', message: cause.message, cause: cause.cause };
  }
  const message = cause instanceof Error ? cause.message : 'The microphone could not be opened';
  return { code: 'UNKNOWN', message, cause };
}
