/**
 * A whole session with the app's own sounds: the player taps alone and is answered, pauses, and
 * the band comes in. Renders what the app sends to the speakers.
 */

import { arrange, variation } from '@/audio/band/arrange';
import { mixPiece } from '@/audio/export/renderPiece';
import type { MixEvent } from '@/audio/export/renderPiece';
import { DEMO_PIECES } from '@/audio/live/demoPieces';
import { NOTE_RELEASE, placeHit, placeNote } from '@/audio/live/Mixer';
import { rootMidi, VoiceBank } from '@/audio/live/VoiceBank';
import type { BandPart } from '@/types/resonance';

export interface Session {
  /** What the speakers are asked to play, mono */
  readonly reference: Float32Array;
  readonly sampleRate: number;
  /** When the band comes in */
  readonly bandAt: number;
  readonly seconds: number;
  /** The player's taps before that, as voice ids of the piece */
  readonly solo: readonly { readonly time: number; readonly voiceId: number; velocity: number }[];
}

export interface SessionOptions {
  /** Which demo piece supplies the rhythm and the sounds */
  readonly piece: number;
  readonly parts: readonly BandPart[];
  readonly sampleRate: number;
  readonly bandSeconds: number;
  /** Seconds of tapping, each tap answered; 0 = the band starts out of nowhere */
  readonly soloSeconds: number;
}

/** Just enough of an AudioContext for the VoiceBank */
function bufferFactory(sampleRate: number): BaseAudioContext {
  const createBuffer = (_channels: number, length: number): unknown => {
    const data = new Float32Array(length);
    return { getChannelData: () => data, duration: length / sampleRate };
  };
  return { sampleRate, createBuffer } as unknown as BaseAudioContext;
}

function release(samples: Float32Array, seconds: number, sampleRate: number): Float32Array {
  const from = Math.floor(seconds * sampleRate);
  const out = samples.slice(0, from + Math.floor(0.5 * sampleRate));
  for (let i = from; i < out.length; i++) {
    out[i] = out[i]! * Math.exp(-(i - from) / (NOTE_RELEASE * sampleRate));
  }
  return out;
}

export function renderSession(options: SessionOptions): Session {
  const { sampleRate, parts, soloSeconds, bandSeconds } = options;
  const piece = DEMO_PIECES[options.piece]!;
  const { loop, voices } = piece;
  const bank = new VoiceBank(bufferFactory(sampleRate));
  bank.load(voices);
  const spb = 60 / loop.bpm;
  const events: MixEvent[] = [];
  const drum = (time: number, voiceId: number, velocity: number): void => {
    const buffer = bank.drum(voiceId)!.getChannelData(0);
    events.push({ time, buffer, ...placeHit(bank.role(voiceId), velocity) });
  };

  const solo: { time: number; voiceId: number; velocity: number }[] = [];
  for (let pass = 0; soloSeconds > 0; pass++) {
    const from = 0.5 + pass * loop.beats * spb;
    if (from >= soloSeconds) break;
    for (const { beat, voiceId, velocity } of loop.hits) {
      const time = from + beat * spb;
      if (time > soloSeconds) continue;
      // A new sound can only be answered once its recording has been analysed
      const isNew = !solo.some((t) => t.voiceId === voiceId);
      drum(time + (isNew ? 0.48 : 0.008), voiceId, velocity * (isNew ? 0.8 : 1));
      solo.push({ time, voiceId, velocity });
    }
  }

  const bandAt = soloSeconds > 0 ? soloSeconds + 1.2 : 0.5;
  const seconds = bandAt + bandSeconds;
  const arrangement = arrange({
    loop,
    voices,
    parts: [...parts],
    seed: piece.band.seed,
    rootMidi: rootMidi(voices),
  });
  for (let cycle = 0; bandAt + cycle * loop.beats * spb < seconds; cycle++) {
    const from = bandAt + cycle * loop.beats * spb;
    for (const hit of loop.hits) drum(from + hit.beat * spb, hit.voiceId, hit.velocity);
    for (const note of variation(arrangement, cycle).notes) {
      const samples = bank.note(note.part, note.midi, note.velocity)!.getChannelData(0);
      events.push({
        time: from + note.beat * spb,
        buffer: release(samples, note.beats * spb, sampleRate),
        ...placeNote(note.part, note.velocity),
      });
    }
  }

  const { left, right } = mixPiece({ events, sampleRate, duration: seconds });
  const reference = new Float32Array(Math.round(seconds * sampleRate));
  let peak = 0;
  for (let i = 0; i < reference.length; i++) {
    reference[i] = (left[i]! + right[i]!) / 2;
    peak = Math.max(peak, Math.abs(reference[i]!));
  }
  for (let i = 0; i < reference.length; i++) reference[i] = (reference[i]! * 0.7) / peak;
  return { reference, sampleRate, bandAt, seconds, solo };
}

/** A clean but muffled copy, bass included: headphones held near the mic, or a good speaker */
export function plainEcho(
  reference: Float32Array,
  sampleRate: number,
  delay: number,
  gainDb: number,
): Float32Array {
  const out = new Float32Array(reference.length);
  const from = Math.round(delay * sampleRate);
  const gain = Math.pow(10, gainDb / 20);
  const smooth = 1 - Math.exp((-2 * Math.PI * 5000) / sampleRate);
  let low1 = 0;
  let low2 = 0;
  for (let i = from; i < out.length; i++) {
    low1 += smooth * (reference[i - from]! - low1);
    low2 += smooth * (low1 - low2);
    out[i] = gain * low2;
  }
  return out;
}
