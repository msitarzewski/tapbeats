import { describe, it, expect, beforeEach, vi } from 'vitest';

import { SENSITIVITY_PRESETS } from '@/types/audio';
import type { SensitivityParams } from '@/types/audio';

import workletSource from '../../../../public/worklets/tap-processor.js?raw';
import {
  addNoise,
  addScores,
  createRng,
  mixTaps,
  OBJECTS,
  precision,
  recall,
  scoreHits,
} from '../listen/simulate';

import type { ObjectName, Score, TapEvent } from '../listen/simulate';

/**
 * Tests for the tap-processor.js AudioWorkletProcessor message protocol.
 * We mock AudioWorkletProcessor since it doesn't exist in Node.js.
 */

// ---------------------------------------------------------------------------
// Mock AudioWorkletProcessor base class for Node.js testing
// ---------------------------------------------------------------------------

class MockAudioWorkletProcessor {
  readonly port: {
    onmessage: ((event: MessageEvent) => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
  };

  constructor() {
    this.port = {
      onmessage: null,
      postMessage: vi.fn(),
    };
  }
}

// Make it available as global for the worklet code
(globalThis as Record<string, unknown>).AudioWorkletProcessor = MockAudioWorkletProcessor;
(globalThis as Record<string, unknown>).currentTime = 0;

// Since we can't easily import a non-module JS file in vitest,
// we test the protocol by creating a mock processor that mirrors
// the real tap-processor.js behavior.

describe('tap-processor worklet protocol', () => {
  let processor: ReturnType<typeof createMockTapProcessor>;

  beforeEach(() => {
    // Reset currentTime
    (globalThis as Record<string, unknown>).currentTime = 0;

    // Create a minimal mock processor that mirrors tap-processor.js behavior
    processor = createMockTapProcessor();
  });

  it('posts ready message on construction', () => {
    expect(processor.port.postMessage).toHaveBeenCalledWith({ type: 'ready' });
  });

  it('returns true from process when not stopped', () => {
    const input = [[new Float32Array(128)]];
    const result = processor.process(input);
    expect(result).toBe(true);
  });

  it('returns false from process after stop command', () => {
    // Send stop command
    if (processor.port.onmessage) {
      processor.port.onmessage(new MessageEvent('message', { data: { type: 'stop' } }));
    }

    const input = [[new Float32Array(128)]];
    const result = processor.process(input);
    expect(result).toBe(false);
  });

  it('handles updateSensitivity command', () => {
    const params = { medianWindowSize: 8, multiplier: 1.2, minInterOnsetMs: 30 };
    if (processor.port.onmessage) {
      processor.port.onmessage(
        new MessageEvent('message', { data: { type: 'updateSensitivity', params } }),
      );
    }

    expect(processor._medianWindowSize).toBe(8);
    expect(processor._multiplier).toBe(1.2);
    expect(processor._minInterOnsetMs).toBe(30);
  });

  it('posts buffer messages when waveform buffer is full', () => {
    // Feed enough samples to fill the 2048-sample waveform buffer
    const chunk = new Float32Array(128);
    chunk.fill(0.1);

    // Need 2048 / 128 = 16 process calls
    for (let i = 0; i < 16; i++) {
      processor.process([[chunk]]);
    }

    const bufferMessages = getPostedMessages(processor, 'buffer');
    expect(bufferMessages.length).toBeGreaterThanOrEqual(1);
  });

  it('posts amplitude messages periodically', () => {
    const chunk = new Float32Array(128);
    chunk.fill(0.5);

    // Feed enough samples to trigger amplitude reporting (every ~2048 samples)
    for (let i = 0; i < 20; i++) {
      processor.process([[chunk]]);
    }

    const ampMessages = getPostedMessages(processor, 'amplitude');
    expect(ampMessages.length).toBeGreaterThanOrEqual(1);

    // Peak should reflect the input amplitude
    if (ampMessages.length > 0) {
      const firstAmp = ampMessages[0] as { type: string; peak: number };
      expect(firstAmp.peak).toBeCloseTo(0.5, 1);
    }
  });

  it('detects onset for loud burst after silence', () => {
    // First fill with silence to establish low threshold
    const silence = new Float32Array(128);
    for (let i = 0; i < 40; i++) {
      processor.process([[silence]]);
    }

    // Now send a loud burst
    (globalThis as Record<string, unknown>).currentTime = 1.0;
    const loud = new Float32Array(128);
    loud.fill(0.9);
    for (let i = 0; i < 10; i++) {
      processor.process([[loud]]);
    }

    const onsetMessages = getPostedMessages(processor, 'onset');
    expect(onsetMessages.length).toBeGreaterThanOrEqual(1);
  });

  it('onset message has correct shape', () => {
    // Establish baseline then trigger onset
    const silence = new Float32Array(128);
    for (let i = 0; i < 40; i++) {
      processor.process([[silence]]);
    }

    (globalThis as Record<string, unknown>).currentTime = 1.0;
    const loud = new Float32Array(128);
    loud.fill(0.9);
    for (let i = 0; i < 10; i++) {
      processor.process([[loud]]);
    }

    const onsetMessages = getPostedMessages(processor, 'onset');
    if (onsetMessages.length > 0) {
      const onset = onsetMessages[0] as {
        type: string;
        timestamp: number;
        strength: number;
        snippet: Float32Array;
      };
      expect(onset.type).toBe('onset');
      expect(typeof onset.timestamp).toBe('number');
      expect(typeof onset.strength).toBe('number');
      expect(onset.strength).toBeGreaterThan(0);
      expect(onset.snippet).toBeInstanceOf(Float32Array);
    }
  });

  it('snippet has correct length (9261 samples)', () => {
    const silence = new Float32Array(128);
    for (let i = 0; i < 40; i++) {
      processor.process([[silence]]);
    }

    (globalThis as Record<string, unknown>).currentTime = 1.0;
    const loud = new Float32Array(128);
    loud.fill(0.9);
    for (let i = 0; i < 10; i++) {
      processor.process([[loud]]);
    }

    const onsetMessages = getPostedMessages(processor, 'onset');
    if (onsetMessages.length > 0) {
      const onset = onsetMessages[0] as { snippet: Float32Array };
      expect(onset.snippet.length).toBe(9261);
    }
  });

  it('respects minInterOnsetMs gap', () => {
    // Set a 200ms gap
    if (processor.port.onmessage) {
      processor.port.onmessage(
        new MessageEvent('message', {
          data: {
            type: 'updateSensitivity',
            params: { medianWindowSize: 10, multiplier: 1.5, minInterOnsetMs: 200 },
          },
        }),
      );
    }

    // Establish baseline
    const silence = new Float32Array(128);
    for (let i = 0; i < 40; i++) {
      processor.process([[silence]]);
    }

    // First onset
    (globalThis as Record<string, unknown>).currentTime = 1.0;
    const loud = new Float32Array(128);
    loud.fill(0.9);
    for (let i = 0; i < 10; i++) {
      processor.process([[loud]]);
    }

    // Try another onset too soon (50ms later)
    (globalThis as Record<string, unknown>).currentTime = 1.05;
    for (let i = 0; i < 10; i++) {
      processor.process([[loud]]);
    }

    const onsetMessages = getPostedMessages(processor, 'onset');
    // Should only have 1 onset due to minInterOnsetMs
    expect(onsetMessages.length).toBeLessThanOrEqual(1);
  });

  it('handles empty input gracefully', () => {
    const result = processor.process([[]]);
    expect(result).toBe(true);
  });

  it('handles missing channel data gracefully', () => {
    const result = processor.process([]);
    expect(result).toBe(true);
  });
});

/**
 * Regression: the real worklet used to cut the 210ms snippet at the moment of onset, so it
 * returned ring-buffer contents from ~290ms earlier: the previous tap, or silence.
 */
describe('tap-processor.js onset snippets', () => {
  const SAMPLE_RATE = 44100;

  interface OnsetMessage {
    type: 'onset';
    timestamp: number;
    strength: number;
    snippet: Float32Array;
  }

  type RealTapProcessor = MockAudioWorkletProcessor & {
    process: (inputs: Float32Array[][]) => boolean;
  };

  interface Tap {
    readonly at: number;
    readonly freq: number;
  }

  /** Decaying sines, one frequency per tap so each snippet shows whose audio it holds */
  function renderTaps(taps: readonly Tap[], seconds: number): Float32Array {
    const audio = new Float32Array(Math.round(seconds * SAMPLE_RATE));
    for (const tap of taps) {
      const start = Math.round(tap.at * SAMPLE_RATE);
      for (let i = start; i < audio.length; i++) {
        const t = (i - start) / SAMPLE_RATE;
        audio[i] = audio[i]! + 0.8 * Math.exp(-t / 0.05) * Math.sin(2 * Math.PI * tap.freq * t);
      }
    }
    return audio;
  }

  function runWorklet(
    audio: Float32Array,
    stopAt?: number,
    params?: SensitivityParams,
  ): { type: string }[] {
    const registered: (new () => RealTapProcessor)[] = [];
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const load = new Function('AudioWorkletProcessor', 'registerProcessor', workletSource) as (
      base: typeof MockAudioWorkletProcessor,
      register: (name: string, processor: new () => RealTapProcessor) => void,
    ) => void;
    load(MockAudioWorkletProcessor, (_name, processor) => {
      registered.push(processor);
    });
    const processor = new registered[0]!();
    if (params !== undefined) {
      const data = { type: 'updateSensitivity', params };
      processor.port.onmessage!(new MessageEvent('message', { data }));
    }
    const end = stopAt === undefined ? audio.length : Math.round(stopAt * SAMPLE_RATE);
    for (let i = 0; i + 128 <= end; i += 128) {
      (globalThis as Record<string, unknown>).currentTime = i / SAMPLE_RATE;
      processor.process([[audio.subarray(i, i + 128)]]);
    }
    if (stopAt !== undefined) {
      processor.port.onmessage!(new MessageEvent('message', { data: { type: 'stop' } }));
    }
    return processor.port.postMessage.mock.calls.map((call) => call[0] as { type: string });
  }

  function onsets(messages: { type: string }[]): OnsetMessage[] {
    return messages.filter((m): m is OnsetMessage => m.type === 'onset');
  }

  function dominantFreq(samples: Float32Array, candidates: readonly number[]): number {
    const power = (freq: number): number => {
      let re = 0;
      let im = 0;
      samples.forEach((s, i) => {
        re += s * Math.cos((2 * Math.PI * freq * i) / SAMPLE_RATE);
        im += s * Math.sin((2 * Math.PI * freq * i) / SAMPLE_RATE);
      });
      return re * re + im * im;
    };
    return candidates.reduce((best, f) => (power(f) > power(best) ? f : best));
  }

  const TAPS: readonly Tap[] = [
    { at: 0.3, freq: 300 },
    { at: 0.6, freq: 900 },
    { at: 0.9, freq: 2100 },
  ];
  const FREQS = TAPS.map((t) => t.freq);

  it('each snippet holds the audio of its own tap, not the previous one', () => {
    const hits = onsets(runWorklet(renderTaps(TAPS, 1.4)));

    expect(hits).toHaveLength(3);
    hits.forEach((hit, i) => {
      expect(hit.snippet).toHaveLength(9261);
      expect(dominantFreq(hit.snippet, FREQS)).toBe(TAPS[i]!.freq);
    });
  });

  it('snippet is the recorded audio from 10ms before to 200ms after the onset', () => {
    const audio = renderTaps(TAPS, 1.4);
    for (const hit of onsets(runWorklet(audio))) {
      // timestamp is the start of the 128-sample block in which the onset was detected
      const start = Math.round(hit.timestamp * SAMPLE_RATE) + 128 - 441;
      expect(Array.from(hit.snippet)).toEqual(Array.from(audio.subarray(start, start + 9261)));
    }
  });

  it('keeps onset order and tap times when taps overlap the 200ms wait', () => {
    const roll = [0.3, 0.38, 0.46, 0.54].map((at, i) => ({ at, freq: 400 + 700 * i }));
    const hits = onsets(runWorklet(renderTaps(roll, 1)));

    expect(hits).toHaveLength(4);
    hits.forEach((hit, i) => {
      expect(Math.abs(hit.timestamp - roll[i]!.at)).toBeLessThan(0.02);
    });
  });

  it('flushes a tap that is still ringing when stopped, then reports stopped', () => {
    const messages = runWorklet(renderTaps(TAPS, 1.4), 0.96);
    const hits = onsets(messages);

    expect(hits).toHaveLength(3);
    const last = hits[2]!.snippet;
    expect(last).toHaveLength(9261);
    expect(dominantFreq(last, FREQS)).toBe(2100);
    // Nothing was recorded after the stop, so the rest is silence rather than stale audio
    expect(last.subarray(5000).every((s) => s === 0)).toBe(true);
    expect(messages.at(-1)).toEqual({ type: 'stopped' });
  });

  /**
   * Regression: the beating ring of one tap used to count as further taps (63 taps on a desk
   * and a mug gave 114 onsets at medium sensitivity, a lamp five per tap).
   */
  describe.each(Object.entries(SENSITIVITY_PRESETS))(
    'one onset per tap, %s sensitivity',
    (_level, params) => {
      function score(taps: readonly TapEvent[], seconds: number, seed: number): Score {
        const rng = createRng(seed);
        const audio = mixTaps(taps, seconds, SAMPLE_RATE, rng);
        addNoise(audio, 0.001, SAMPLE_RATE, rng);
        const hits = onsets(runWorklet(audio, undefined, params)).map((hit) => ({
          type: 'hit' as const,
          id: 0,
          time: hit.timestamp,
          velocity: 1,
          attack: new Float32Array(0),
          postedAt: hit.timestamp,
        }));
        return scoreHits(taps, hits, 0.03);
      }

      const names = Object.keys(OBJECTS) as ObjectName[];

      it.each(names)('%s', (object) => {
        const taps = Array.from({ length: 24 }, (_, i) => ({
          time: 0.4 + 0.3 * i,
          velocity: 0.15 + 0.4 * ((i * 7) % 5) * 0.25,
          object,
        }));
        const result = score(taps, 8, 3);
        expect(result.extra).toBeLessThanOrEqual(1);
        expect(recall(result)).toBeGreaterThan(0.95);
      });

      it('still hears fast rolls', () => {
        const rolls = names.map((object, k) => {
          const taps = Array.from({ length: 48 }, (_, i) => ({
            time: 0.4 + 0.09 * i + 0.4 * Math.floor(i / 8),
            velocity: 0.25 + 0.1 * (i % 3),
            object,
          }));
          return score(taps, 8, 20 + k);
        });
        expect(precision(addScores(rolls))).toBeGreaterThan(0.99);
        expect(recall(addScores(rolls))).toBeGreaterThan(0.95);
      });

      it('still hears a soft tap 150 ms after a loud one', () => {
        const pairs = names.map((object, k) => {
          const taps = Array.from({ length: 16 }, (_, i) => ({
            time: 0.4 + 0.9 * Math.floor(i / 2) + 0.15 * (i % 2),
            velocity: i % 2 === 0 ? 0.5 : 0.15,
            object: i % 2 === 0 ? object : names[(k + i) % names.length]!,
          }));
          return score(taps, 8, 40 + k);
        });
        expect(precision(addScores(pairs))).toBeGreaterThan(0.95);
        expect(recall(addScores(pairs))).toBeGreaterThan(0.93);
      });
    },
  );
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Create a mock tap processor that mirrors the real tap-processor.js behavior.
 * This is a simplified version for protocol testing.
 */
function createMockTapProcessor() {
  const port = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    postMessage: vi.fn(),
  };

  // Internal state mirroring tap-processor.js
  const fftSize = 1024;
  const hopSize = 256;
  const magnitudeBins = 513;

  const frameBuffer = new Float32Array(fftSize);
  const hannWindow = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hannWindow[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  const magnitudes = new Float32Array(magnitudeBins);
  const prevMagnitudes = new Float32Array(magnitudeBins);
  const fluxHistory = new Float32Array(15);
  let fluxHistoryIndex = 0;
  let fluxHistoryCount = 0;

  const ringBuffer = new Float32Array(22050);
  let ringWriteIndex = 0;

  const waveformBuffer = new Float32Array(2048);
  let waveformWriteIndex = 0;
  let amplitudeSampleCounter = 0;

  let frameWriteIndex = 0;
  let hopCounter = 0;
  let stopped = false;
  let lastOnsetTime = -Infinity;

  let medianWindowSize = 10;
  let multiplier = 1.5;
  let minInterOnsetMs = 50;

  // Port message handler
  port.onmessage = (event: MessageEvent) => {
    const data = event.data as {
      type: string;
      params?: { medianWindowSize: number; multiplier: number; minInterOnsetMs: number };
    } | null;
    if (!data) return;
    if (data.type === 'stop') {
      stopped = true;
    } else if (data.type === 'updateSensitivity' && data.params) {
      medianWindowSize = data.params.medianWindowSize;
      multiplier = data.params.multiplier;
      minInterOnsetMs = data.params.minInterOnsetMs;
    }
  };

  // Post ready
  port.postMessage({ type: 'ready' });

  const processor = {
    port,
    get _stopped() {
      return stopped;
    },
    get _medianWindowSize() {
      return medianWindowSize;
    },
    get _multiplier() {
      return multiplier;
    },
    get _minInterOnsetMs() {
      return minInterOnsetMs;
    },
    get _lastOnsetTime() {
      return lastOnsetTime;
    },

    process(inputs: Float32Array[][]): boolean {
      if (stopped) return false;

      const input = inputs[0];
      if (!input?.[0] || input[0].length === 0) return true;

      const channelData = input[0];
      const chunkLen = channelData.length;

      // Peak amplitude
      let peak = 0;
      for (let i = 0; i < chunkLen; i++) {
        const absVal = Math.abs(channelData[i] ?? 0);
        if (absVal > peak) peak = absVal;
      }

      amplitudeSampleCounter += chunkLen;
      if (amplitudeSampleCounter >= 2048) {
        port.postMessage({ type: 'amplitude', peak });
        amplitudeSampleCounter = 0;
      }

      for (let i = 0; i < chunkLen; i++) {
        const sample = channelData[i] ?? 0;

        if (frameWriteIndex < fftSize) {
          frameBuffer[frameWriteIndex] = sample;
        }
        frameWriteIndex++;

        ringBuffer[ringWriteIndex] = sample;
        ringWriteIndex = (ringWriteIndex + 1) % 22050;

        waveformBuffer[waveformWriteIndex] = sample;
        waveformWriteIndex++;
        if (waveformWriteIndex >= 2048) {
          port.postMessage({ type: 'buffer', buffer: new Float32Array(waveformBuffer) });
          waveformWriteIndex = 0;
        }
      }

      hopCounter += chunkLen;

      if (hopCounter >= hopSize) {
        // Compute simple magnitude approximation (skip full FFT for mock)
        // Use RMS-based heuristic for onset detection
        let energy = 0;
        for (let i = 0; i < fftSize; i++) {
          const windowed = (frameBuffer[i] ?? 0) * (hannWindow[i] ?? 0);
          energy += windowed * windowed;
        }

        // Distribute energy across bins (simplified)
        const binEnergy = Math.sqrt(energy / magnitudeBins);
        for (let i = 0; i < magnitudeBins; i++) {
          magnitudes[i] = binEnergy;
        }

        // Spectral flux
        let flux = 0;
        for (let i = 0; i < magnitudeBins; i++) {
          const diff = (magnitudes[i] ?? 0) - (prevMagnitudes[i] ?? 0);
          if (diff > 0) flux += diff;
        }

        // Update history
        fluxHistory[fluxHistoryIndex] = flux;
        fluxHistoryIndex = (fluxHistoryIndex + 1) % 15;
        if (fluxHistoryCount < 15) fluxHistoryCount++;

        // Adaptive threshold
        const windowSz = Math.min(medianWindowSize, fluxHistoryCount);
        let threshold = 0;
        if (windowSz > 0) {
          const arr = new Float32Array(windowSz);
          for (let k = 0; k < windowSz; k++) {
            let idx = fluxHistoryIndex - 1 - k;
            if (idx < 0) idx += 15;
            arr[k] = fluxHistory[idx] ?? 0;
          }
          arr.sort();
          const mid = windowSz >>> 1;
          const median =
            windowSz % 2 === 0 ? ((arr[mid - 1] ?? 0) + (arr[mid] ?? 0)) / 2 : (arr[mid] ?? 0);
          threshold = median * multiplier;
        }

        // Onset detection
        const nowMs = ((globalThis as Record<string, unknown>).currentTime as number) * 1000;
        const timeSinceLastOnset = nowMs - lastOnsetTime;

        if (flux > threshold && flux > 0.05 && timeSinceLastOnset >= minInterOnsetMs) {
          const snippetData = new Float32Array(9261);
          const preSamples = 441;
          let snippetStart = ringWriteIndex - preSamples;
          if (snippetStart < 0) snippetStart += 22050;

          for (let k = 0; k < 9261; k++) {
            snippetData[k] = ringBuffer[(snippetStart + k) % 22050] ?? 0;
          }

          port.postMessage({
            type: 'onset',
            timestamp: (globalThis as Record<string, unknown>).currentTime as number,
            strength: flux / (threshold > 0 ? threshold : 1),
            snippet: snippetData,
          });

          lastOnsetTime = nowMs;
        }

        // Swap magnitudes
        prevMagnitudes.set(magnitudes);

        // Shift frame buffer
        for (let i = 0; i < fftSize - hopSize; i++) {
          frameBuffer[i] = frameBuffer[i + hopSize] ?? 0;
        }
        frameWriteIndex = fftSize - hopSize;
        hopCounter = 0;
      }

      return true;
    },
  };

  return processor;
}

/** Extract posted messages of a given type from mock */
function getPostedMessages(
  proc: { port: { postMessage: ReturnType<typeof vi.fn> } },
  type: string,
): unknown[] {
  return proc.port.postMessage.mock.calls
    .map((call) => call[0] as { type: string })
    .filter((msg) => msg.type === type);
}
