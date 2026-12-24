import { FORM_CYCLES } from '@/audio/band/arrange';
import { triggerDownload } from '@/audio/export/exportWav';
import { mixPiece, mixToWav } from '@/audio/export/renderPiece';
import type { MixEvent, MixInput } from '@/audio/export/renderPiece';

import { playedBeat } from './loopEdits';
import { NOTE_RELEASE, placeHit, placeNote } from './Mixer';

import type { LiveSession } from './LiveSession';

/** Slow, long loops get fewer repeats: five minutes of audio is too much for a phone */
const MAX_SECONDS = 180;

/** Cut a note to its written length with the same release as live playback. */
function release(samples: Float32Array, seconds: number, sampleRate: number): Float32Array {
  const from = Math.floor(seconds * sampleRate);
  if (from >= samples.length) return samples;
  const out = samples.slice(0, from + Math.floor(0.5 * sampleRate));
  const keep = Math.exp(-1 / (NOTE_RELEASE * sampleRate));
  let gain = 1;
  for (let i = from; i < out.length; i++) {
    gain *= keep;
    out[i] = (out[i] ?? 0) * gain;
  }
  return out;
}

/** One full pass of the band's form, the way it plays live. Null when there is no loop. */
function eventsFrom(session: LiveSession): MixInput | null {
  const piece = session.piece();
  const loop = session.audible();
  if (piece === null || loop === null) return null;
  const { bank, sampleRate, notesFor } = session.audio;
  const { tightness } = piece;
  const spb = 60 / loop.bpm;
  const cycleSeconds = loop.beats * spb;
  const cycles = Math.min(FORM_CYCLES, Math.max(1, Math.floor(MAX_SECONDS / cycleSeconds)));
  const events: MixEvent[] = [];

  for (let cycle = 0; cycle < cycles; cycle++) {
    const origin = cycle * loop.beats;
    for (const hit of loop.hits) {
      const buffer = bank.drum(hit.voiceId)?.getChannelData(0);
      if (buffer === undefined) continue;
      const time = (origin + playedBeat(hit, tightness, loop.beats)) * spb;
      events.push({ time, buffer, ...placeHit(bank.role(hit.voiceId), hit.velocity) });
    }
    for (const note of notesFor(cycle)) {
      const samples = bank.note(note.part, note.midi, note.velocity)?.getChannelData(0);
      if (samples === undefined) continue;
      events.push({
        time: (origin + note.beat) * spb,
        buffer: release(samples, note.beats * spb, sampleRate),
        ...placeNote(note.part, note.velocity),
      });
    }
  }

  return { events, sampleRate, duration: cycles * cycleSeconds };
}

function mixHere(input: MixInput): Blob {
  return mixToWav(mixPiece(input), input.sampleRate);
}

/** Off the main thread, so a loop that is playing keeps playing. */
async function mix(input: MixInput): Promise<Blob> {
  if (typeof Worker === 'undefined') return mixHere(input);
  const worker = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<Blob>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<Blob>) => {
        resolve(data);
      };
      worker.onerror = reject;
      worker.postMessage(input);
    });
  } finally {
    worker.terminate();
  }
}

export async function downloadPiece(session: LiveSession): Promise<void> {
  // Let the "making the file" message appear before the main thread gets busy
  await new Promise((resolve) => setTimeout(resolve, 30));
  const piece = session.piece();
  const input = eventsFrom(session);
  if (input === null || piece === null) throw new Error('Nothing to export');
  const blob = await mix(input);
  const name = piece.title.replace(/[^a-zA-Z0-9-_ ]/g, '').trim() || 'tapbeats';
  triggerDownload(blob, `${name}-${String(Math.round(piece.loop.bpm))}bpm.wav`);
}
