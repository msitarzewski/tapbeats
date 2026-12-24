import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TapListener } from '@/audio/listen/TapListener';
import type { AudioCaptureError } from '@/types/audio';
import type { LiveHit, LiveHitAudio } from '@/types/resonance';

import {
  createMockAudioContext,
  createMockAudioWorkletNode,
  createMockMediaStream,
} from '../../../helpers/audioMocks';

import type { MockInstance } from 'vitest';

type Mocked = ReturnType<typeof createMockAudioWorkletNode>;

let nodes: Mocked[];
let ctx: ReturnType<typeof createMockAudioContext> & {
  outputLatency: number;
  baseLatency: number;
};
let mic: ReturnType<typeof createMockMediaStream>;
let openMic: MockInstance<MediaDevices['getUserMedia']>;

function createListener(stream?: MediaStream): TapListener {
  return new TapListener(ctx as unknown as AudioContext, stream === undefined ? {} : { stream });
}

function post(node: Mocked, data: unknown): void {
  node.port.onmessage?.(new MessageEvent('message', { data }));
}

const hitMessage = (id: number): object => ({
  type: 'hit',
  id,
  time: 1.5,
  velocity: 0.7,
  attack: new Float32Array(14),
});

const audioMessage = (id: number): object => ({
  type: 'audio',
  id,
  samples: Float32Array.from([1, 2, 3, 0, 0, 0]),
  length: 3,
  preRoll: 0.01,
  sampleRate: 48000,
  echo: 0.4,
});

beforeEach(() => {
  nodes = [];
  ctx = Object.assign(createMockAudioContext(), { outputLatency: 0.02, baseLatency: 0.005 });
  vi.restoreAllMocks();
  mic = createMockMediaStream();
  // jsdom tracks have no settings
  Object.assign(mic.track, { getSettings: () => ({}) });
  openMic = vi
    .spyOn(navigator.mediaDevices, 'getUserMedia')
    .mockResolvedValue(mic.stream as unknown as MediaStream);
  globalThis.AudioWorkletNode = vi.fn(() => {
    const mocked = createMockAudioWorkletNode();
    nodes.push(mocked);
    return mocked.node;
  }) as unknown as typeof AudioWorkletNode;
});

describe('TapListener start', () => {
  it('opens the mic without any browser clean-up', async () => {
    await createListener().start();
    expect(openMic).toHaveBeenCalledWith({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledWith('/worklets/listener.js');
  });

  it('connects the mic to input 0 and the reference to input 1', async () => {
    const reference = { connect: vi.fn(), disconnect: vi.fn() };
    const listener = createListener();
    await listener.start(reference as unknown as AudioNode);
    const { node } = nodes[0]!;
    const source = ctx.createMediaStreamSource.mock.results[0]!.value as {
      connect: ReturnType<typeof vi.fn>;
    };
    expect(source.connect).toHaveBeenCalledWith(node, 0, 0);
    expect(reference.connect).toHaveBeenCalledWith(node, 0, 1);
    listener.stop();
    expect(reference.disconnect).toHaveBeenCalledWith(node, 0, 1);
  });

  it('uses an injected stream and leaves its tracks running', async () => {
    const listener = createListener(mic.stream as unknown as MediaStream);
    await listener.start();
    listener.stop();
    expect(openMic).not.toHaveBeenCalled();
    expect(mic.track.stop).not.toHaveBeenCalled();
  });

  it('lets go of the mic when stopped while the permission prompt is open', async () => {
    const listener = createListener();
    const starting = listener.start();
    listener.stop();
    await starting;
    expect(nodes).toHaveLength(0);
    expect(mic.track.stop).toHaveBeenCalled();
  });

  it.each([
    [
      'the worklet never loads',
      () => ctx.audioWorklet.addModule.mockReturnValue(new Promise(() => undefined)),
    ],
    [
      'the context never resumes',
      () => {
        vi.spyOn(ctx, 'state', 'get').mockReturnValue('suspended');
        ctx.resume.mockReturnValue(new Promise(() => undefined));
      },
    ],
  ])('closes the mic at once when stopped while %s', async (_name, hang) => {
    hang();
    const errors = vi.fn();
    const listener = createListener();
    listener.on('error', errors);
    void listener.start();
    await vi.waitFor(() => {
      expect((mic.track as unknown as { onended: unknown }).onended).toBeTypeOf('function');
    });
    expect(mic.track.stop).not.toHaveBeenCalled();
    listener.stop();
    expect(mic.track.stop).toHaveBeenCalledTimes(1);
    expect(nodes).toHaveLength(0);
    expect(errors).not.toHaveBeenCalled();
  });

  it('can be started again while an earlier start hangs, and closes the earlier mic', async () => {
    ctx.audioWorklet.addModule.mockReturnValueOnce(new Promise(() => undefined));
    const listener = createListener();
    void listener.start();
    await vi.waitFor(() => {
      expect(ctx.audioWorklet.addModule).toHaveBeenCalled();
    });
    await listener.start();
    expect(mic.track.stop).toHaveBeenCalledTimes(1);
    expect(nodes).toHaveLength(1);
  });

  it.each([
    ['NotAllowedError', 'PERMISSION_DENIED'],
    ['NotFoundError', 'DEVICE_NOT_FOUND'],
    ['AbortError', 'UNKNOWN'],
  ])('reports %s as %s without rejecting', async (name, code) => {
    openMic.mockRejectedValue(new DOMException('', name));
    const errors: AudioCaptureError[] = [];
    const listener = createListener();
    listener.on('error', (e) => errors.push(e));
    await listener.start();
    expect(errors.map((e) => e.code)).toEqual([code]);
  });

  it('reports a worklet that does not load, and closes the mic', async () => {
    ctx.audioWorklet.addModule.mockRejectedValue(new Error('404'));
    const errors: AudioCaptureError[] = [];
    const listener = createListener();
    listener.on('error', (e) => errors.push(e));
    await listener.start();
    expect(errors.map((e) => e.code)).toEqual(['WORKLET_LOAD_FAILED']);
    expect(mic.track.stop).toHaveBeenCalled();
  });

  it('reports a mic that is unplugged', async () => {
    const errors: AudioCaptureError[] = [];
    const listener = createListener();
    listener.on('error', (e) => errors.push(e));
    await listener.start();
    (mic.track as unknown as { onended: () => void }).onended();
    expect(errors.map((e) => e.code)).toEqual(['STREAM_ENDED']);
  });
});

describe('TapListener events', () => {
  it('passes on a hit, then its recording under the same id', async () => {
    const hits: LiveHit[] = [];
    const recordings: LiveHitAudio[] = [];
    const listener = createListener();
    listener.on('hit', (h) => hits.push(h));
    listener.on('audio', (a) => recordings.push(a));
    await listener.start();
    post(nodes[0]!, hitMessage(0));
    post(nodes[0]!, audioMessage(0));
    expect(hits[0]).toMatchObject({ time: 1.5, velocity: 0.7 });
    expect(recordings[0]).toMatchObject({
      id: hits[0]!.id,
      preRoll: 0.01,
      sampleRate: 48000,
      echo: 0.4,
    });
    expect([...recordings[0]!.samples]).toEqual([1, 2, 3]);
  });

  it('still delivers the last recording after stop, but no more hits', async () => {
    const hit = vi.fn();
    const audio = vi.fn();
    const listener = createListener();
    listener.on('hit', hit);
    listener.on('audio', audio);
    await listener.start();
    post(nodes[0]!, hitMessage(0));
    listener.stop();
    expect(nodes[0]!.port.postMessage).toHaveBeenCalledWith({ type: 'stop' });
    post(nodes[0]!, hitMessage(1));
    post(nodes[0]!, audioMessage(0));
    expect(hit).toHaveBeenCalledTimes(1);
    expect(audio).toHaveBeenCalledTimes(1);
  });

  it('never reuses an id when the mic is opened again', async () => {
    const ids: number[] = [];
    const listener = createListener();
    listener.on('hit', (h) => ids.push(h.id));
    await listener.start();
    post(nodes[0]!, hitMessage(0));
    listener.stop();
    await listener.start();
    post(nodes[1]!, hitMessage(0));
    expect(new Set(ids).size).toBe(2);
  });

  it('stops calling back once unsubscribed', async () => {
    const level = vi.fn();
    const listener = createListener();
    const off = listener.on('level', level);
    await listener.start();
    post(nodes[0]!, { type: 'level', level: 0.4, echoDelay: -1 });
    off();
    post(nodes[0]!, { type: 'level', level: 0.5, echoDelay: -1 });
    expect(level.mock.calls).toEqual([[0.4]]);
  });
});

describe('TapListener settings', () => {
  it('keeps the sensitivity set before start, clamped to 0..1', async () => {
    const listener = createListener();
    listener.setSensitivity(3);
    await listener.start();
    expect(nodes[0]!.port.postMessage).toHaveBeenCalledWith({ type: 'sensitivity', value: 1 });
  });

  it('tells the next listener on the same context how long echoes take', async () => {
    const first = createListener();
    await first.start();
    const asked = (node: Mocked): unknown[] =>
      node.port.postMessage.mock.calls
        .map(([message]) => message as { type: string })
        .filter(({ type }) => type === 'echoDelay');
    expect(asked(nodes[0]!)).toEqual([]);
    post(nodes[0]!, { type: 'level', level: 0, echoDelay: 0.086 });
    post(nodes[0]!, { type: 'level', level: 0, echoDelay: -1 });
    first.stop();

    const second = createListener();
    await second.start();
    expect(asked(nodes[1]!)).toEqual([{ type: 'echoDelay', value: 0.086 }]);
    // Only a guess until this listener has heard an echo itself
    expect(second.inputLatency).toBe(0.01);
  });

  it('measures the input latency from its own echo when it can', async () => {
    const listener = createListener();
    expect(listener.inputLatency).toBe(0.01);
    Object.assign(mic.track, { getSettings: () => ({ latency: 0.03 }) });
    await listener.start();
    expect(listener.inputLatency).toBe(0.03);
    post(nodes[0]!, { type: 'level', level: 0, echoDelay: 0.065 });
    // 65 ms from context to mic, 20 of them on the way out
    expect(listener.inputLatency).toBeCloseTo(0.045, 6);
  });
});
