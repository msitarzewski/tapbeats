import { FFT } from '@/audio/analysis/FFT';
import type { LiveHitAudio } from '@/types/resonance';

/** Distances at which two taps stop being the same sound */
const ATTACK_EDGE = 0.16;
const BODY_EDGE = 0.21;
/** A tilted spectrum is mostly a harder or softer tap, so tilt counts for less than shape */
const TILT_WEIGHT = 0.45;

/** LiveHit.attack holds this many band levels, then two numbers about its envelope */
export const ATTACK_BAND_COUNT = 12;

// Body: third-octave levels of the first 40 ms or so
const BODY_BANDS = 24;
const BODY_LOW_HZ = 70;
const BODY_HIGH_HZ = 13000;
const BODY_RANGE_DB = 25;
const BODY_SECONDS = 0.04;

let sharedFft: FFT | null = null;

/** Less of a tap than this many of its bands can be made out: it is all but drowned */
const DROWNED_BANDS = 10;
/** The app answers a tap within this time, and may then hear itself */
const ANSWER_SECONDS = { from: 0.1, to: 0.35 };
/** It comes back softer than what it answered */
const FAINTER = 0.8;
/** So much of a recording is the app's own sound that nothing else needs to be in it */
const OWN_ECHO = 0.8;

interface Heard {
  readonly time: number;
  readonly velocity: number;
}

/** Whether this may be the app's answer to an earlier tap, come back through the microphone */
export function mayBeAnswer(
  hit: Heard,
  attack: readonly number[],
  earlier: readonly Heard[],
): boolean {
  const bands = attack.slice(0, ATTACK_BAND_COUNT);
  if (bands.filter((level) => level < 0).length < DROWNED_BANDS) return false;
  return earlier.some(({ time, velocity }) => {
    const wait = hit.time - time;
    return (
      wait >= ANSWER_SECONDS.from && wait <= ANSWER_SECONDS.to && hit.velocity <= FAINTER * velocity
    );
  });
}

/** The recording settles it */
export const isOwnEcho = (echo: number): boolean => echo >= OWN_ECHO;

/** Between two LiveHit.attack; 1 = the edge of being the same sound */
export function attackDistance(a: readonly number[], b: readonly number[]): number {
  return distance(a, b, ATTACK_BAND_COUNT) / ATTACK_EDGE;
}

/** Between two describeBody(); 1 = the edge of being the same sound */
export function bodyDistance(a: readonly number[], b: readonly number[]): number {
  return distance(a, b, BODY_BANDS) / BODY_EDGE;
}

/** Band levels in the same form as LiveHit.attack: 1 = strongest, negative = buried */
export function describeBody(audio: LiveHitAudio): number[] {
  const { samples, sampleRate } = audio;
  const size = 2 ** Math.ceil(Math.log2(BODY_SECONDS * sampleRate));
  if (sharedFft?.size !== size) sharedFft = new FFT(size);
  const fft = sharedFft;
  const start = Math.round(audio.preRoll * sampleRate);
  const length = Math.min(size, samples.length - start);

  const power = bandPower(fft, samples, start, length, sampleRate);
  // What was sounding before the tap (noise, another ring) is not part of it
  const before = bandPower(fft, samples, 0, start, sampleRate);
  const scale = start > 0 ? length / start : 0;
  const own = power.map((p, b) => Math.max(0, p - (before[b] ?? 0) * scale));
  const strongest = Math.max(...own, 1e-20);
  return power.map((p, b) => {
    const isBuried = p < 4 * scale * (before[b] ?? 0);
    const db = 10 * Math.log10((isBuried ? p : (own[b] ?? 0)) / strongest + 1e-12);
    const level = Math.min(1, Math.max(0, 1 + db / BODY_RANGE_DB));
    return isBuried ? -level : level;
  });
}

function bandPower(
  fft: FFT,
  samples: Float32Array,
  start: number,
  length: number,
  sampleRate: number,
): number[] {
  const { size } = fft;
  const frame = new Float32Array(size);
  for (let i = 0; i < length; i++) {
    const fade = 0.5 + 0.5 * Math.cos((Math.PI * i) / length);
    frame[i] = (samples[start + i] ?? 0) * fade;
  }
  fft.forward(frame);
  const magnitudes = new Float32Array(size / 2 + 1);
  fft.magnitudeSpectrum(fft.realBuffer, fft.imagBuffer, magnitudes);

  const top = Math.min(BODY_HIGH_HZ, sampleRate * 0.45);
  const powers = new Array<number>(BODY_BANDS).fill(0);
  for (let i = 1; i < magnitudes.length; i++) {
    const hz = (i * sampleRate) / size;
    const at = (BODY_BANDS * Math.log(hz / BODY_LOW_HZ)) / Math.log(top / BODY_LOW_HZ);
    if (at < 0 || at >= BODY_BANDS) continue;
    // Shared between neighbours, so a mode near a border does not jump from band to band
    const lower = Math.floor(at);
    const m = magnitudes[i] ?? 0;
    const upperShare = at - lower;
    powers[lower] = (powers[lower] ?? 0) + m * m * (1 - upperShare);
    if (lower + 1 < BODY_BANDS) powers[lower + 1] = (powers[lower + 1] ?? 0) + m * m * upperShare;
  }
  return powers;
}

/**
 * RMS difference between a voice and a tap. The first `bands` entries form a spectrum, whose
 * tilt matters less than its shape. A buried band (negative) only counts against the voice if
 * the voice should have been louder than what was heard there.
 */
function distance(voice: readonly number[], tap: readonly number[], bands: number): number {
  const n = Math.min(voice.length, tap.length);
  if (n === 0) return Infinity;
  const differences = tap.map((t, i) => {
    const v = voice[i] ?? 0;
    return t < 0 ? Math.min(0, -t - v) : t - v;
  });

  let mean = 0;
  let heard = 0;
  tap.forEach((t, i) => {
    if (i >= bands || t < 0) return;
    mean += differences[i] ?? 0;
    heard++;
  });
  if (heard === 0) return Infinity;
  mean /= heard;
  const middle = (Math.min(bands, n) - 1) / 2;
  let slope = 0;
  let spread = 1e-9;
  tap.forEach((t, i) => {
    if (i >= bands || t < 0) return;
    slope += (i - middle) * ((differences[i] ?? 0) - mean);
    spread += (i - middle) ** 2;
  });
  slope /= spread;

  let sum = 0;
  let weight = 0;
  tap.forEach((t, i) => {
    const difference = differences[i] ?? 0;
    const isSpectrum = i < bands;
    const expected = isSpectrum && t >= 0 ? mean + slope * (i - middle) : 0;
    sum += (difference - expected) ** 2 + (TILT_WEIGHT * expected) ** 2;
    weight += t < 0 && difference === 0 ? 0.3 : 1;
  });
  return Math.sqrt(sum / weight);
}
