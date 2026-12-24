/**
 * The film's soundtrack: the "Mug, glass and table" demo piece played by the product's own code.
 * Bodies, loop, drum and pitched synthesis, arrangement, levels and room all come from src/;
 * this file only decides when things enter, and does Mixer.ts's job without a browser.
 *
 *   node_modules/.bin/esbuild art/film/score.ts --bundle --platform=node --alias:@=./src \
 *     --outfile=<cache>/score.cjs && node <cache>/score.cjs <cache>
 */
import { writeFileSync } from 'node:fs';

import { arrange, variation } from '@/audio/band/arrange';
import { DEMO_PIECES } from '@/audio/live/demoPieces';
import { playedBeat } from '@/audio/live/loopEdits';
import { bodyPitch } from '@/audio/resonance/pitch';
import { renderDrum, renderPitched } from '@/audio/resonance/synth';

import type { BandPart, Body } from '@/types/resonance';

const FS = 48000;
const T0 = 2; // seconds before the first tap
const LENGTH = 26;
const LOOP_AT = 12; // beats after the first tap
const BAND_AT = 20;
const END_AT = 36;

const piece = DEMO_PIECES.find((p) => p.title === 'Mug, glass and table');
if (piece === undefined) throw new Error('demo piece is gone');
const { loop, voices, tightness, band } = piece;
const beat = 60 / loop.bpm;
const at = (b: number): number => T0 + b * beat;

interface Hit { time: number; voice: number; velocity: number }
interface Note { time: number; part: BandPart; midi: number; velocity: number; seconds: number }

// Single taps while each object is introduced
const hits: Hit[] = [
  [0, 0, 0.95], [2, 0, 0.75], [4, 0, 0.9],
  [6, 1, 0.8], [6.75, 1, 0.65], [7.5, 1, 0.8],
  [9, 2, 0.8], [11, 2, 0.75],
].map(([b, voice, velocity]) => ({ time: at(b ?? 0), voice: voice ?? 0, velocity: velocity ?? 0 }));
// Then the loop, three times round, with the feel the demo has
for (let start = LOOP_AT; start < END_AT; start += loop.beats)
  for (const h of loop.hits)
    hits.push({ time: at(start + playedBeat(h, tightness, loop.beats)), voice: h.voiceId, velocity: h.velocity });
// One last tap on everything
for (const v of voices) hits.push({ time: at(END_AT), voice: v.id, velocity: 0.75 });

// The band plays whichever body rings longest, as VoiceBank does
const ring = (b: Body): number => b.modes.reduce((sum, m) => sum + m.amp * m.decay, 0);
const bandVoice = voices.reduce((a, b) => (ring(b.body) > ring(a.body) ? b : a));
const { midi, confidence } = bodyPitch(bandVoice.body);
const rootMidi = confidence > 0.2 ? Math.round(midi) : 57;
// Bass and lead as the piece has them; the last time round the chords are switched on too
const parts: readonly BandPart[] = ['bass', 'chords', 'lead'];
const arrangement = arrange({ loop, voices, parts, seed: band.seed, rootMidi });
const notes: Note[] = [];
[0, 3].forEach((cycle, i) => {
  for (const n of variation(arrangement, cycle).notes)
    if (i > 0 || band.parts.includes(n.part)) notes.push({
      time: at(BAND_AT + i * loop.beats + n.beat), part: n.part, midi: n.midi,
      velocity: n.velocity, seconds: n.beats * beat,
    });
});
for (const n of variation(arrangement, 0).notes.filter((x) => x.beat < 0.3))
  notes.push({ time: at(END_AT), part: n.part, midi: n.midi, velocity: n.velocity, seconds: 2.2 });
const firstBass = variation(arrangement, 0).notes.find((n) => n.part === 'bass');
if (firstBass !== undefined && !notes.some((n) => n.time >= at(END_AT) && n.part === 'bass'))
  notes.push({ time: at(END_AT), part: 'bass', midi: firstBass.midi, velocity: 0.8, seconds: 2.2 });

// ---- Mixer.ts and VoiceBank.ts, offline ----
const LEVEL: Record<BandPart, number> = { bass: 0.62, chords: 0.3, lead: 0.42 };
const ROOM: Record<BandPart, number> = { bass: 0.04, chords: 0.35, lead: 0.3 };
const SECONDS: Record<BandPart, number> = { bass: 1.1, chords: 1.8, lead: 1.4 };
const size = Math.ceil(LENGTH * FS);
const stereo = (): [Float32Array, Float32Array] => [new Float32Array(size), new Float32Array(size)];
const stems = { drums: stereo(), bass: stereo(), chords: stereo(), lead: stereo() };
const send = stereo();

function add(
  bus: [Float32Array, Float32Array], src: Float32Array, time: number, gain: number, pan: number,
  roomSend: number, seconds = Infinity,
): void {
  const from = Math.round(time * FS);
  const angle = ((pan + 1) * Math.PI) / 4;
  const sides = [Math.cos(angle), Math.sin(angle)] as const;
  for (let i = 0; i < src.length && from + i < size; i++) {
    const past = i / FS - seconds;
    const v = (src[i] ?? 0) * gain * (past > 0 ? Math.exp(-past / 0.07) : 1);
    for (const c of [0, 1] as const) {
      bus[c][from + i]! += v * sides[c];
      send[c][from + i]! += v * sides[c] * roomSend;
    }
  }
}
const pans = [0, -0.25, 0.25];
const drums = voices.map((v) => renderDrum(v.body, v.role, { sampleRate: FS, velocity: 1 }));
for (const h of hits)
  add(stems.drums, drums[h.voice]!, h.time, 0.25 + 0.75 * h.velocity ** 2, pans[h.voice]!, 0.1);
for (const n of notes) {
  const src = renderPitched(bandVoice.body, {
    sampleRate: FS, midi: n.midi, velocity: Math.max(1, Math.round(n.velocity * 4)) / 4,
    seconds: Math.max(SECONDS[n.part], n.time >= at(END_AT) ? 2.6 : 0), sustain: n.part === 'lead' ? 0.35 : 0.6,
  });
  const pan = n.part === 'lead' ? 0.22 : n.part === 'chords' ? -0.18 : 0;
  add(stems[n.part], src, n.time, LEVEL[n.part] * (0.5 + 0.5 * n.velocity), pan, ROOM[n.part], n.seconds);
}

/** Mixer.ts's room, by direct convolution with its sparse use here kept cheap by block FFT */
function room(input: Float32Array, channel: number): Float32Array {
  const length = Math.floor(0.9 * FS);
  const ir = new Float32Array(length);
  let seed = 7;
  for (let c = 0; c <= channel; c++) {
    let low = 0;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      const t = i / length;
      low += (seed / 2147483648 - 1 - low) * (0.55 - 0.45 * t);
      ir[i] = low * Math.exp(-5.5 * t);
    }
  }
  // ConvolverNode's equal-power normalisation
  let power = 0;
  for (const v of ir) power += v * v;
  const scale = (1 / Math.sqrt(power / length)) * 0.00125 * (44100 / FS) ** 0.5;
  let n = 1;
  while (n < size + length) n *= 2;
  const [ar, ai, br, bi] = [0, 0, 0, 0].map(() => new Float64Array(n)) as Float64Array[];
  ar!.set(input);
  br!.set(ir.map((v) => v * scale));
  fft(ar!, ai!, false);
  fft(br!, bi!, false);
  for (let i = 0; i < n; i++) {
    const re = ar![i]! * br![i]! - ai![i]! * bi![i]!;
    ai![i] = ar![i]! * bi![i]! + ai![i]! * br![i]!;
    ar![i] = re;
  }
  fft(ar!, ai!, true);
  return Float32Array.from(ar!.subarray(0, size));
}
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len *= 2) {
    const a = ((inverse ? 2 : -2) * Math.PI) / len;
    for (let k = 0; k < len / 2; k++) {
      const wr = Math.cos(a * k), wi = Math.sin(a * k);
      for (let i = k; i < n; i += len) {
        const j = i + len / 2;
        const xr = re[j]! * wr - im[j]! * wi, xi = re[j]! * wi + im[j]! * wr;
        re[j] = re[i]! - xr; im[j] = im[i]! - xi;
        re[i]! += xr; im[i]! += xi;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i]! /= n; im[i]! /= n; }
}

const wet = [room(send[0], 0), room(send[1], 1)] as const;
const mix = stereo();
let env = 0;
for (let i = 0; i < size; i++) {
  for (const c of [0, 1] as const)
    mix[c][i] = stems.drums[c][i]! + stems.bass[c][i]! + stems.chords[c][i]! + stems.lead[c][i]! + wet[c][i]!;
  // The bus compressor: -14 dB, 3:1, 6 ms, 160 ms
  const level = Math.max(Math.abs(mix[0][i]!), Math.abs(mix[1][i]!));
  env += (level - env) * (1 - Math.exp(-1 / (FS * (level > env ? 0.006 : 0.16))));
  const over = 20 * Math.log10(Math.max(env, 1e-6)) + 14;
  const gain = over > 0 ? 10 ** ((-over * (2 / 3)) / 20) : 1;
  mix[0][i]! *= gain; mix[1][i]! *= gain;
}

function wav(path: string, [l, r]: readonly [Float32Array, Float32Array], gain: number): void {
  const b = Buffer.alloc(44 + size * 6);
  b.write('RIFF', 0); b.writeUInt32LE(36 + size * 6, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(FS, 24);
  b.writeUInt32LE(FS * 6, 28); b.writeUInt16LE(6, 32); b.writeUInt16LE(24, 34);
  b.write('data', 36); b.writeUInt32LE(size * 6, 40);
  for (let i = 0; i < size; i++)
    for (const [c, s] of [l, r].entries())
      b.writeIntLE(Math.round(Math.max(-1, Math.min(1, s[i]! * gain)) * 8388607), 44 + i * 6 + c * 3, 3);
  writeFileSync(path, b);
}
const out = process.argv[2] ?? '.';
let peak = 0;
for (const side of mix) for (const v of side) peak = Math.max(peak, Math.abs(v));
wav(`${out}/score.wav`, mix, 0.89 / peak);
for (const [name, bus] of Object.entries(stems)) wav(`${out}/stem-${name}.wav`, bus, 0.5);
hits.sort((a, b) => a.time - b.time);
notes.sort((a, b) => a.time - b.time);
writeFileSync(`${out}/events.json`, JSON.stringify({ t0: T0, length: LENGTH, beat, loopAt: at(LOOP_AT),
  bandAt: at(BAND_AT), endAt: at(END_AT), root: rootMidi, scale: arrangement.scale, hits, notes }, null, 1));
console.log('band body', bandVoice.role, 'root', rootMidi, arrangement.scale, 'peak', peak.toFixed(3));
console.log('pitches', [...new Set(notes.map((n) => `${n.part}:${n.midi}`))].sort().join(' '), notes.length, 'notes');
