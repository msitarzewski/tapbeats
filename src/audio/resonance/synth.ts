import type { Body, ContactNoise, Mode, VoiceRole } from '@/types/resonance';

import { addPartial, createNoise } from './linalg';
import { bodyDamping } from './material';
import { toPartial } from './modal';
import { bodyPitch } from './pitch';

export interface RenderBodyOptions {
  readonly sampleRate: number;
  /** 0..1 */
  readonly velocity: number;
  readonly seconds?: number;
}

export interface RenderPitchedOptions {
  readonly sampleRate: number;
  readonly midi: number;
  /** 0..1 */
  readonly velocity: number;
  readonly seconds: number;
  /** 0 = struck and left to ring, 1 = kept sounding until the note ends */
  readonly sustain: number;
}

const TAU = 2 * Math.PI;
/** Amplitude time constants until a sound is 60 dB down */
const T60 = 6.9;
const MAX_SECONDS = 12;

const clamp = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;

function bufferFor(seconds: number, fs: number): Float64Array {
  return new Float64Array(Math.max(16, Math.round(clamp(seconds, 0.001, MAX_SECONDS) * fs)));
}

/**
 * A softer blow stays in contact longer, which low-passes the force and so the upper
 * modes. Full velocity leaves the body exactly as analysed.
 */
function brightness(freq: number, velocity: number): number {
  if (velocity >= 0.999) return 1;
  const corner = (5000 * velocity) / (1 - velocity) + 150;
  return 1 / Math.sqrt(1 + (freq / corner) ** 2);
}

function energyOf(x: Float64Array): number {
  let sum = 0;
  for (const v of x) sum += v * v;
  return sum;
}

function addModes(out: Float64Array, modes: readonly Mode[], fs: number, velocity: number): void {
  for (const m of modes) {
    if (m.freq > 0 && m.freq < 0.47 * fs && m.decay > 0) {
      addPartial(out, toPartial(m, fs), brightness(m.freq, velocity));
    }
  }
}

/** Add a decaying band of noise with the given total energy, its spectrum centred as asked */
function addBurst(
  out: Float64Array,
  energy: number,
  decay: number,
  centroid: number,
  fs: number,
  seed: number,
): void {
  if (!(energy > 0)) return;
  const length = Math.min(out.length, Math.ceil(T60 * decay * fs) + 8);
  const burst = new Float64Array(length);
  // Two band-pass stages in cascade; the skirts put the centroid a little above centre
  const w = (TAU * clamp(centroid / 1.2, 60, 0.4 * fs)) / fs;
  const alpha = Math.sin(w) / 1.6;
  const b0 = alpha / (1 + alpha);
  const a1 = (-2 * Math.cos(w)) / (1 + alpha);
  const a2 = (1 - alpha) / (1 + alpha);
  const random = createNoise(seed);
  let [x1, x2, y1, y2, z1, z2] = [0, 0, 0, 0, 0, 0];
  const fall = Math.exp(-1 / (Math.max(1e-4, decay) * fs));
  let envelope = 1;
  // Run the filters in first, so the burst is at full strength from its first sample
  for (let n = -200; n < length; n++) {
    const x = random();
    const y = b0 * (x - x2) - a1 * y1 - a2 * y2;
    const z = b0 * (y - y2) - a1 * z1 - a2 * z2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    z2 = z1;
    z1 = z;
    if (n < 0) continue;
    burst[n] = z * envelope;
    envelope *= fall;
  }
  const gain = Math.sqrt(energy / Math.max(1e-30, energyOf(burst)));
  for (let n = 0; n < length; n++) out[n] = (out[n] ?? 0) + gain * (burst[n] ?? 0);
}

/** The struck object itself: its modes plus contact noise in the measured proportion */
function addBody(out: Float64Array, body: Body, fs: number, velocity: number): void {
  const modal = new Float64Array(out.length);
  addModes(modal, body.modes, fs, velocity);
  const reference = energyOf(modal);
  const { level, decay, centroid } = body.noise;
  addBurst(
    modal,
    (reference > 0 ? reference : 1) * level * level * brightness(centroid, velocity) ** 2,
    decay,
    centroid,
    fs,
    11,
  );
  for (let n = 0; n < out.length; n++) out[n] = (out[n] ?? 0) + (modal[n] ?? 0);
}

/** Fade the edges, scale to a peak and convert. Silence stays silence. */
function finish(
  x: Float64Array,
  fs: number,
  peak: number,
  attack: number,
  release: number,
): Float32Array {
  const rise = Math.min(x.length >> 2, Math.max(2, Math.round(attack * fs)));
  const fall = Math.min(x.length >> 1, Math.max(2, Math.round(release * fs)));
  for (let n = 0; n < rise; n++) {
    x[n] = (x[n] ?? 0) * (0.5 - 0.5 * Math.cos((Math.PI * n) / rise));
  }
  for (let n = 0; n < fall; n++) {
    const i = x.length - 1 - n;
    x[i] = (x[i] ?? 0) * (0.5 - 0.5 * Math.cos((Math.PI * n) / fall));
  }
  let most = 0;
  for (const v of x) if (Number.isFinite(v)) most = Math.max(most, Math.abs(v));
  const out = new Float32Array(x.length);
  if (most < 1e-9) return out;
  const gain = peak / most;
  for (let n = 0; n < out.length; n++) {
    const v = x[n] ?? 0;
    out[n] = Number.isFinite(v) ? v * gain : 0;
  }
  return out;
}

const loudness = (velocity: number): number => 0.95 * Math.pow(clamp(velocity, 0, 1), 1.3);

function ringTime(modes: readonly Mode[], noise: ContactNoise): number {
  let longest = noise.level > 0 ? noise.decay : 0;
  for (const m of modes) {
    // Quieter modes sink below audibility sooner
    longest = Math.max(longest, m.decay * (1 + Math.log(Math.max(1e-3, m.amp)) / T60));
  }
  return T60 * longest;
}

/** Re-create the tap this body was measured from */
export function renderBody(body: Body, opts: RenderBodyOptions): Float32Array {
  const { sampleRate: fs, velocity } = opts;
  const seconds = opts.seconds ?? clamp(ringTime(body.modes, body.noise), 0.08, 4);
  const out = bufferFor(seconds, fs);
  addBody(out, body, fs, clamp(velocity, 0, 1));
  return finish(out, fs, loudness(velocity), 0.0003, Math.min(0.01, seconds / 8));
}

/** Partials a tuned bar, bowl or string can have without sounding out of tune */
const CONSONANT = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16] as const;

/** Bright, dense series for things that ring; marimba-like 1:4:10 for things that thud */
const RINGING: Readonly<Record<number, number>> = {
  1: 1,
  2: 0.32,
  3: 0.2,
  4: 0.28,
  5: 0.1,
  6: 0.1,
  8: 0.07,
  10: 0.05,
};
const WOODEN: Readonly<Record<number, number>> = { 1: 1, 2: 0.06, 3: 0.04, 4: 0.24, 10: 0.07 };

/** How much faster decay gets with frequency: 1 for a constant loss factor */
function dampingSlope(modes: readonly Mode[]): number {
  let [w, sx, sy, sxx, sxy] = [0, 0, 0, 0, 0];
  for (const m of modes) {
    const x = Math.log(m.freq);
    const y = Math.log(m.decay);
    const k = Math.sqrt(m.amp);
    w += k;
    sx += k * x;
    sy += k * y;
    sxx += k * x * x;
    sxy += k * x * y;
  }
  // The prior of 1 wins when modes are few or bunched together
  const spread = Math.max(0, sxx - (sx * sx) / Math.max(w, 1e-9));
  const cross = sxy - (sx * sy) / Math.max(w, 1e-9);
  return clamp((-cross + 1) / (spread + 1), 0.6, 1.4);
}

/** The body as a tuned instrument: its decay, spectrum and touch on a musical series */
function tune(body: Body, f0: number, fs: number): Mode[] {
  const loss = body.modes.length > 0 ? bodyDamping(body.modes) : body.material.damping;
  // Real tabletops lose half their energy every cycle or two; as notes they would only
  // click. Compressing the loss keeps the order of materials but lets all of them sing.
  const musical = loss < 0.002 ? Math.max(loss, 4e-4) : 0.002 * Math.pow(loss / 0.002, 0.36);
  const reference = 440 * Math.pow(f0 / 440, 0.65);
  const decay0 = Math.min(3.5, 1 / (Math.PI * reference * musical));
  const slope = dampingSlope(body.modes);
  const ringing = clamp((-1.6 - Math.log10(loss)) / 1.1, 0, 1);

  const print = new Map<number, { energy: number; cents: number }>();
  const root = 440 * Math.pow(2, (bodyPitch(body).midi - 69) / 12);
  for (const m of body.modes) {
    let ratio = m.freq / root;
    while (ratio < 0.75) ratio *= 2;
    let slot = 1;
    for (const c of CONSONANT) {
      if (Math.abs(Math.log(ratio / c)) < Math.abs(Math.log(ratio / slot))) slot = c;
    }
    const entry = print.get(slot) ?? { energy: 0, cents: 0 };
    if (m.amp * m.amp > entry.energy) entry.cents = 1200 * Math.log2(ratio / slot);
    entry.energy += m.amp * m.amp;
    print.set(slot, entry);
  }
  let strongest = 0;
  for (const e of print.values()) strongest = Math.max(strongest, e.energy);

  const modes: Mode[] = [];
  for (const slot of CONSONANT) {
    const entry = print.get(slot);
    const own = entry === undefined ? 0 : Math.sqrt(entry.energy / strongest);
    const base = ringing * (RINGING[slot] ?? 0) + (1 - ringing) * (WOODEN[slot] ?? 0);
    // Small speakers cannot play a low fundamental; the ear rebuilds it from these
    const bass = f0 < 160 ? ((slot === 2 ? 0.4 : slot === 3 ? 0.22 : 0) * (160 - f0)) / 120 : 0;
    const amp = slot === 1 ? 1 : Math.min(0.6, 0.6 * base + 0.45 * own + bass);
    // A trace of the object's own inharmonicity, too small to sound out of tune
    const cents = slot === 1 ? 0 : 5 * Math.tanh((entry?.cents ?? 0) / 100);
    const freq = f0 * slot * Math.pow(2, cents / 1200);
    if (amp < 0.004 || freq > 0.45 * fs) continue;
    modes.push({
      freq,
      decay: decay0 / Math.pow(slot, slope),
      amp: amp / (1 + (freq / 7000) ** 2),
      phase: 0,
    });
  }
  return modes;
}

/** Play a note on the body, as if it had been carved into a tuned instrument */
export function renderPitched(body: Body, opts: RenderPitchedOptions): Float32Array {
  const fs = opts.sampleRate;
  const velocity = clamp(opts.velocity, 0, 1);
  const sustain = clamp(opts.sustain, 0, 1);
  const seconds = clamp(opts.seconds, 0.02, MAX_SECONDS);
  const f0 = 440 * Math.pow(2, (clamp(opts.midi, 0, 127) - 69) / 12);
  const out = bufferFor(seconds, fs);
  const modes = tune(body, f0, fs);

  // Held notes lean on a second, slowly fading copy whose upper partials are weaker
  for (const m of modes) {
    const held = sustain * Math.pow(f0 / m.freq, 0.5);
    // Relative to the note, so that a soft touch mellows low notes as much as high ones
    const gain = brightness(m.freq, velocity) * Math.pow(f0 / m.freq, 1.1 * (1 - velocity));
    addPartial(out, toPartial(m, fs), gain * (1 - 0.7 * held));
    if (held > 0.01) {
      const long = Math.max(m.decay, (0.4 + 2.6 * sustain) * Math.min(1.5, seconds));
      addPartial(out, toPartial({ ...m, decay: long }, fs), gain * 0.7 * held);
    }
  }

  // The first instant is the object itself, untuned: that is what makes it recognisable
  const touch = new Float64Array(Math.min(out.length, Math.round(0.12 * fs)));
  addBody(
    touch,
    { ...body, modes: body.modes.map((m) => ({ ...m, decay: Math.min(m.decay, 0.014) })) },
    fs,
    velocity,
  );
  let touchPeak = 0;
  for (const v of touch) touchPeak = Math.max(touchPeak, Math.abs(v));
  const touchGain = touchPeak > 0 ? (0.22 + 0.16 * velocity) / touchPeak : 0;
  for (let n = 0; n < touch.length; n++) out[n] = (out[n] ?? 0) + touchGain * (touch[n] ?? 0);

  return finish(out, fs, 0.85 * loudness(velocity), 0.0012, Math.min(0.12, seconds * 0.3));
}

interface DrumRecipe {
  readonly seconds: number;
  /** Multiplies the decay of the object's own modes */
  readonly ring: number;
  /** Extra noise: energy relative to the object, seconds, and centroid multiplier */
  readonly snap: number;
  readonly snapDecay: number;
  readonly snapShift: number;
  readonly minCentroid: number;
  readonly drive: number;
}

const RECIPES: Readonly<Record<VoiceRole, DrumRecipe>> = {
  low: {
    seconds: 0.55,
    ring: 1.3,
    snap: 0,
    snapDecay: 0.01,
    snapShift: 1,
    minCentroid: 300,
    drive: 1.6,
  },
  mid: {
    seconds: 0.4,
    ring: 1.5,
    snap: 0.15,
    snapDecay: 0.035,
    snapShift: 1.3,
    minCentroid: 1200,
    drive: 1.5,
  },
  high: {
    seconds: 0.22,
    ring: 1,
    snap: 0.7,
    snapDecay: 0.028,
    snapShift: 2,
    minCentroid: 6000,
    drive: 1.2,
  },
  accent: {
    seconds: 0.6,
    ring: 2,
    snap: 0.12,
    snapDecay: 0.03,
    snapShift: 1.5,
    minCentroid: 3000,
    drive: 1.7,
  },
};

/** Lift a role's modes into the register its part of the kit needs */
function voiceModes(body: Body, role: VoiceRole, ring: number): Mode[] {
  return body.modes.map((m) => {
    const tilt = role === 'high' ? (m.freq * m.freq) / (m.freq * m.freq + 900 * 900) : 1;
    return { ...m, amp: m.amp * tilt, decay: Math.min(m.decay * ring, 0.35) };
  });
}

/** A sine that falls quickly to its resting pitch, like a slack drum head */
function addDrop(
  out: Float64Array,
  fs: number,
  freq: number,
  sweep: number,
  decay: number,
  gain: number,
): void {
  let phase = 0;
  const fall = Math.exp(-1 / (0.022 * fs));
  const fade = Math.exp(-1 / (decay * fs));
  let bend = sweep;
  let level = gain;
  for (let n = 0; n < out.length; n++) {
    out[n] = (out[n] ?? 0) + level * Math.sin(phase);
    phase += (TAU * freq * (1 + bend)) / fs;
    bend *= fall;
    level *= fade;
  }
}

/** The tap made strong enough to carry a part in a track */
export function renderDrum(body: Body, role: VoiceRole, opts: RenderBodyOptions): Float32Array {
  const fs = opts.sampleRate;
  const velocity = clamp(opts.velocity, 0, 1);
  const recipe = RECIPES[role];
  const seconds = opts.seconds ?? recipe.seconds;
  const out = bufferFor(seconds, fs);
  if (body.modes.length === 0 && body.noise.level <= 0) return new Float32Array(out.length);

  addBody(out, { ...body, modes: voiceModes(body, role, recipe.ring) }, fs, velocity);
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  const scale = peak > 0 ? 1 / peak : 0;
  for (let n = 0; n < out.length; n++) out[n] = (out[n] ?? 0) * scale;

  if (recipe.snap > 0) {
    const centroid = Math.min(
      12000,
      Math.max(recipe.minCentroid, body.noise.centroid * recipe.snapShift),
    );
    // Bright for hard strikes only
    const energy = recipe.snap * energyOf(out) * (0.3 + 0.7 * velocity);
    addBurst(out, energy, recipe.snapDecay, centroid, fs, 23);
  }

  if (role === 'low' || role === 'mid') {
    // The weight is tuned to the object: its own pitch, dropped by octaves into range
    let freq = 440 * Math.pow(2, (bodyPitch(body).midi - 69) / 12);
    const ceiling = role === 'low' ? 72 : 240;
    while (freq > ceiling) freq /= 2;
    while (freq < ceiling / 2) freq *= 2;
    if (role === 'low') addDrop(out, fs, freq, 1.8 + velocity, 0.13, 1.1);
    else addDrop(out, fs, freq, 0.5, 0.045, 0.5);
  }

  // Gentle saturation adds density and holds the peaks together
  const norm = 1 / Math.tanh(recipe.drive);
  for (let n = 0; n < out.length; n++) out[n] = Math.tanh(recipe.drive * (out[n] ?? 0)) * norm;
  return finish(out, fs, loudness(velocity), 0.0004, seconds * 0.25);
}
