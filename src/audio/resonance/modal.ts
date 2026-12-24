import { FFT } from '@/audio/analysis/FFT';
import { MAX_MODES } from '@/types/resonance';
import type { Body, ContactNoise, Mode } from '@/types/resonance';

import { addPartial, esprit, fitPartials } from './linalg';
import { classifyMaterial } from './material';

import type { DampedPartial, PartialFit, Pole } from './linalg';

const TAU = 2 * Math.PI;

/** Free vibration starts once the finger has left; fitting earlier would model the push */
const CONTACT_SECONDS = 0.001;
const MAX_CONTACT_SECONDS = 0.004;
const MIN_DECAY = 0.0012;
const MAX_DECAY = 6;
const MIN_FREQ = 40;
/**
 * Energy ratios a partial must reach to count as a mode. Against steady room noise the bar
 * is high, because hundreds of time-frequency cells were searched for it. Against the
 * decaying remainder of the tap it is lower: real objects have more modes than we keep, so
 * that remainder is itself mostly resonance. Very short partials get no such benefit, as
 * they are what a contact click looks like.
 */
const OVER_ROOM = 25;
const OVER_REMAINDER = 6;
const CLICK_DECAY = 0.003;

/** Beyond this the modes are a detail, and the exact proportion is inaudible */
const MAX_NOISE_LEVEL = 3;
const SILENT_NOISE: ContactNoise = { level: 0, decay: 0.005, centroid: 1000 };

const makeBody = (modes: readonly Mode[], noise: ContactNoise): Body => ({
  modes,
  noise,
  material: classifyMaterial(modes, noise),
});

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function meanSquare(x: Float64Array, from: number, to: number): number {
  let sum = 0;
  let mean = 0;
  const count = to - from;
  if (count <= 0) return 0;
  for (let i = from; i < to; i++) {
    const v = x[i] ?? 0;
    sum += v * v;
    mean += v;
  }
  mean /= count;
  return Math.max(0, sum / count - mean * mean);
}

/** Copy with NaN and infinities zeroed, and the offset seen in the tail removed */
function sanitize(samples: Float32Array): Float64Array {
  const x = new Float64Array(samples.length);
  for (let i = 0; i < x.length; i++) {
    const v = samples[i] ?? 0;
    x[i] = Number.isFinite(v) ? v : 0;
  }
  const from = Math.floor(x.length * 0.6);
  let mean = 0;
  for (let i = from; i < x.length; i++) mean += x[i] ?? 0;
  mean /= Math.max(1, x.length - from);
  for (let i = 0; i < x.length; i++) x[i] = (x[i] ?? 0) - mean;
  return x;
}

/** The nominal contact time is good to a few ms; find where the sound really starts */
function findOnset(x: Float64Array, fs: number, preRoll: number, floor: number): number {
  const nominal = Math.round(preRoll * fs);
  const from = Math.max(0, nominal - Math.round(0.004 * fs));
  const to = Math.min(x.length, nominal + Math.round(0.015 * fs));
  let peak = 0;
  for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(x[i] ?? 0));
  const threshold = Math.max(0.08 * peak, 5 * Math.sqrt(floor));
  for (let i = from; i < to; i++) if (Math.abs(x[i] ?? 0) >= threshold) return i;
  return Math.min(nominal, x.length);
}

/**
 * First sample of a following tap, or the end of the recording. Beating modes also make
 * the level rise, but symmetrically around each null, so a jump above everything heard in
 * the preceding 20 ms marks a new strike.
 */
function findNextTap(x: Float64Array, fs: number, onset: number, floor: number): number {
  const hop = Math.max(1, Math.round(0.001 * fs));
  const frames = Math.floor((x.length - onset) / hop);
  const level = new Float64Array(frames);
  const edge = new Float64Array(frames);
  let peakLevel = 0;
  let peakEdge = 0;
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    let diff = 0;
    for (let i = onset + f * hop; i < onset + (f + 1) * hop; i++) {
      const v = x[i] ?? 0;
      const d = v - (x[i - 1] ?? v);
      sum += v * v;
      diff += d * d;
    }
    level[f] = sum / hop;
    edge[f] = diff / hop;
    peakLevel = Math.max(peakLevel, sum / hop);
    peakEdge = Math.max(peakEdge, diff / hop);
  }
  const jumps = (e: Float64Array, f: number, least: number): boolean => {
    const now = e[f] ?? 0;
    if (now < least) return false;
    let before = 0;
    for (let g = f - 21; g < f; g++) before = Math.max(before, e[g] ?? 0);
    return now > 4 * before;
  };
  for (let f = 30; f < frames; f++) {
    if (
      jumps(level, f, Math.max(0.002 * peakLevel, 20 * floor)) ||
      jumps(edge, f, Math.max(0.004 * peakEdge, 20 * floor))
    ) {
      return onset + (f - 1) * hop;
    }
  }
  return x.length;
}

/**
 * Where the free decay can first be trusted (after contact), and where the recording is at
 * least undistorted (after any clipping)
 */
function findFreeDecay(
  x: Float64Array,
  fs: number,
  onset: number,
): { free: number; usable: number } {
  let peak = 0;
  let peakAt = onset;
  const horizon = Math.min(x.length, onset + Math.round(0.02 * fs));
  for (let i = onset; i < horizon; i++) {
    const v = Math.abs(x[i] ?? 0);
    if (v > peak) {
      peak = v;
      peakAt = i;
    }
  }
  // A soft fingertip pushes for several ms, and the response builds up until it lets go
  const contactEnd = clamp(
    peakAt,
    onset + Math.round(CONTACT_SECONDS * fs),
    onset + Math.round(MAX_CONTACT_SECONDS * fs),
  );
  let lastClipped = 0;
  let run = 0;
  for (let i = onset; i < horizon; i++) {
    const v = x[i] ?? 0;
    const flat = Math.abs(v) > 0.97 * peak && Math.abs(v - (x[i - 1] ?? 0)) < 1e-4 * peak;
    run = flat ? run + 1 : 0;
    if (run >= 2) lastClipped = i + 2;
  }
  return {
    free: Math.max(contactEnd, lastClipped),
    usable: Math.max(onset + Math.round(CONTACT_SECONDS * fs), lastClipped),
  };
}

interface Band {
  readonly low: number;
  readonly high: number;
  /** Filter length: short enough not to swallow a heavily damped mode */
  readonly taps: number;
}

const BANDS: readonly Band[] = [
  { low: MIN_FREQ, high: 560, taps: 0.003 },
  { low: 560, high: 1300, taps: 0.003 },
  { low: 1300, high: 2500, taps: 0.0022 },
  { low: 2500, high: 4400, taps: 0.0016 },
  { low: 4400, high: 7400, taps: 0.0011 },
  { low: 7400, high: 12000, taps: 0.0008 },
  { low: 12000, high: 18000, taps: 0.0006 },
];

/**
 * Poles of one band. The band is mixed to 0 Hz, low-passed and decimated; once the FIR
 * filter lies wholly inside the free decay, its output is again a sum of exponentials
 * with exactly the original poles.
 */
function bandPoles(
  x: Float64Array,
  fs: number,
  start: number,
  end: number,
  preEnd: number,
  band: Band,
): Pole[] {
  if (band.low > fs * 0.42) return [];
  const half = (band.high - band.low) / 2;
  const centre = band.low + half;
  const taps = Math.max(9, Math.round(band.taps * fs));
  const transition = 3.1 / band.taps;
  const cutoff = half + transition / 2;
  const decimation = Math.max(1, Math.floor(fs / (2 * half + transition)));
  const hr = new Float64Array(taps);
  const hi = new Float64Array(taps);
  for (let i = 0; i < taps; i++) {
    const t = i - (taps - 1) / 2;
    const sinc = t === 0 ? (2 * cutoff) / fs : Math.sin((TAU * cutoff * t) / fs) / (Math.PI * t);
    const w = sinc * (0.5 - 0.5 * Math.cos((TAU * (i + 0.5)) / taps));
    hr[i] = w * Math.cos((TAU * centre * t) / fs);
    hi[i] = w * Math.sin((TAU * centre * t) / fs);
  }
  const at = (n: number): [number, number] => {
    let sr = 0;
    let si = 0;
    for (let i = 0; i < taps; i++) {
      const v = x[n - i] ?? 0;
      sr += v * (hr[i] ?? 0);
      si += v * (hi[i] ?? 0);
    }
    return [sr, si];
  };

  const most = Math.min(700, Math.floor((end - start - taps + 1) / decimation));
  if (most < 12) return [];
  const re = new Float64Array(most);
  const im = new Float64Array(most);
  const power = new Float64Array(most);
  const step = (TAU * centre * decimation) / fs;
  for (let m = 0; m < most; m++) {
    const [r, i] = at(start + taps - 1 + m * decimation);
    const c = Math.cos(step * m);
    const s = -Math.sin(step * m);
    re[m] = r * c - i * s;
    im[m] = r * s + i * c;
    power[m] = r * r + i * i;
  }

  // Past the point where the band sinks into its noise there is nothing left to learn
  let floor = Infinity;
  const tail = Math.max(4, Math.floor(most / 5));
  let sum = 0;
  for (let m = most - tail; m < most; m++) sum += power[m] ?? 0;
  floor = sum / tail;
  sum = 0;
  let quiet = 0;
  for (let n = taps - 1; n < preEnd; n += decimation) {
    const [r, i] = at(n);
    sum += r * r + i * i;
    quiet++;
  }
  if (quiet > 3) floor = Math.min(floor, sum / quiet);
  let used = most;
  while (used > 16) {
    let recent = 0;
    for (let m = used - 6; m < used; m++) recent += power[m] ?? 0;
    if (recent / 6 > 4 * floor) break;
    used--;
  }
  used = Math.min(most, Math.max(used, Math.ceil((0.012 * fs) / decimation), 14));

  const poles: Pole[] = [];
  for (const p of esprit(re.subarray(0, used), im.subarray(0, used), 14)) {
    const freq = centre + (p.omega * fs) / decimation / TAU;
    const decay = decimation / (Math.max(p.damp, 1e-9) * fs);
    // A little slack at the edges; duplicates are merged later
    const slack = 0.04 * (band.high - band.low);
    if (freq < Math.max(25, band.low - slack) || freq > band.high + slack) continue;
    if (decay < MIN_DECAY * 0.8) continue;
    poles.push({ omega: (TAU * freq) / fs, damp: 1 / (Math.min(decay, MAX_DECAY) * fs) });
  }
  return poles;
}

/** Two poles closer than a fraction of their bandwidth are one resonance seen twice */
function same(a: Pole, b: Pole): boolean {
  const width = Math.max(a.damp, b.damp);
  const ratio = a.damp / b.damp;
  return Math.abs(a.omega - b.omega) < 0.35 * width && ratio < 2.5 && ratio > 0.4;
}

/** Energy a damped probe picks up from r: a matched filter for one mode */
function probe(r: Float64Array, omega: number, damp: number): number {
  const mag = Math.exp(-damp);
  const zr = mag * Math.cos(omega);
  const zi = mag * Math.sin(omega);
  const stop = Math.min(r.length, Math.ceil(5 / damp));
  let wr = 1;
  let wi = 0;
  let sr = 0;
  let si = 0;
  for (let n = 0; n < stop; n++) {
    const v = r[n] ?? 0;
    sr += v * wr;
    si += v * wi;
    const t = wr * zr - wi * zi;
    wi = wr * zi + wi * zr;
    wr = t;
  }
  const norm = (1 - Math.exp(-2 * damp * stop)) / (2 * damp);
  return (2 * (sr * sr + si * si)) / norm;
}

/** The ear hears little below 80 Hz and above 12 kHz; used only to rank modes */
function audibility(freq: number): number {
  const low = (freq * freq) / (freq * freq + 90 * 90);
  const high = 1 / (1 + (freq / 11000) ** 4);
  return low * high * Math.pow(Math.max(freq, 50) / 1000, 0.5);
}

/** Each partial's energy against what the residual holds around it; 1 is just enough */
function significance(y: Float64Array, fit: PartialFit, fs: number): number[] {
  const residual = Float64Array.from(y);
  for (const p of fit.partials) addPartial(residual, p, -1);
  return fit.partials.map((p, i) => {
    // Noise energy in a normalised probe does not depend on its length, so cap the cost
    const damp = Math.max(p.damp, 1 / 1200);
    // Contact grit fades and room noise does not, so ask both now and later
    const later = residual.subarray(Math.min(residual.length >> 1, Math.ceil(5 / damp)));
    let now = 0;
    let after = 0;
    let count = 0;
    for (const side of [-4, -2.7, -1.6, 1.6, 2.7, 4]) {
      const omega = p.omega + side * damp;
      if (omega < 1e-3 || omega > Math.PI) continue;
      now += probe(residual, omega, damp);
      after += probe(later, omega, damp);
      count++;
    }
    const remainder = 1 / (p.damp * fs) < CLICK_DECAY ? OVER_ROOM : OVER_REMAINDER;
    const needed = Math.max(remainder * now, OVER_ROOM * after) / Math.max(1, count);
    return (fit.marginal[i] ?? 0) / (needed + 1e-20);
  });
}

/** Fit, discard what is spurious, and refit until everything left deserves to stay */
function selectPartials(y: Float64Array, candidates: readonly Pole[], fs: number): PartialFit {
  const poles: Pole[] = [];
  for (const p of [...candidates].sort((a, b) => a.damp - b.damp)) {
    if (!poles.some((q) => same(p, q))) poles.push(p);
  }
  let fit = fitPartials(y, poles, 2);
  let total = 0;
  for (const v of y) total += v * v;

  for (let round = 0; round < 7 && fit.partials.length > 0; round++) {
    const ratios = significance(y, fit, fs);
    const strength = fit.partials.map((_, i) => fit.marginal[i] ?? 0);
    const verdicts = fit.partials.map((p, i) => {
      const freq = (p.omega * fs) / TAU;
      const decay = 1 / (p.damp * fs);
      const twin = fit.partials.some(
        (q, j) => j !== i && same(p, q) && (strength[j] ?? 0) > (strength[i] ?? 0),
      );
      const plausible = decay >= MIN_DECAY && freq < fs * 0.45 && Math.PI * freq * decay > 0.8;
      if (twin || !plausible) return 0;
      if ((strength[i] ?? 0) * audibility(freq) < 1e-6 * total) return 0;
      return ratios[i] ?? 0;
    });
    const weak = verdicts
      .map((v, i) => ({ v, i }))
      .filter((e) => e.v < 1)
      .sort((a, b) => a.v - b.v);
    if (weak.length === 0) {
      if (round > 0) break;
      fit = fitPartials(y, fit.partials, 6);
      continue;
    }
    // Neighbours prop each other up, so remove the worst half and ask again
    const gone = new Set(
      weak.slice(0, round < 5 ? Math.ceil(weak.length / 2) : weak.length).map((e) => e.i),
    );
    fit = fitPartials(
      y,
      fit.partials.filter((_, i) => !gone.has(i)),
      5,
    );
  }
  return fit;
}

function powerSpectrum(x: Float64Array, from: number, count: number, size: number): Float64Array {
  const fft = new FFT(size);
  const frame = new Float32Array(size);
  for (let i = 0; i < count; i++) {
    // Half a window: the burst starts abruptly and its start matters most
    frame[i] = (x[from + i] ?? 0) * (0.5 + 0.5 * Math.cos((Math.PI * i) / count));
  }
  fft.forward(frame);
  const { realBuffer, imagBuffer } = fft;
  const power = new Float64Array(size / 2);
  for (let b = 1; b < power.length; b++) {
    power[b] = (realBuffer[b] ?? 0) ** 2 + (imagBuffer[b] ?? 0) ** 2;
  }
  return power;
}

/** Characterise what the modes leave behind, as an exponentially decaying noise burst */
function measureNoise(
  residual: Float64Array,
  fs: number,
  background: number,
  modalEnergy: number,
): ContactNoise {
  // Grow the window while it still gathers energy, but stop before room noise, whose own
  // fluctuation is what `doubt` estimates, could be taken for a long tail
  let energy = 0;
  let decay = 0;
  let span = 0;
  let running = 0;
  let moment = 0;
  let from = 0;
  for (const seconds of [0.004, 0.008, 0.016, 0.032, 0.064]) {
    const to = Math.min(residual.length, Math.round(seconds * fs));
    const before = running;
    for (let i = from; i < to; i++) {
      const e = (residual[i] ?? 0) ** 2 - background;
      running += e;
      moment += e * i;
    }
    const doubt = 4 * background * Math.sqrt(2 * (to - from));
    if (from > 0 && running - before < Math.max(doubt, 0.05 * before)) break;
    if (from === 0 && !(running > doubt)) return SILENT_NOISE;
    from = to;
    span = to;
    energy = running;
    // The energy of exp(-t/τ) noise has its centre of gravity at τ/2
    decay = (2 * moment) / energy / fs;
  }

  const size = 1024;
  const count = Math.min(size, span);
  const burst = powerSpectrum(residual, 0, count, size);
  const room = powerSpectrum(residual, Math.max(0, residual.length - count), count, size);
  let weighted = 0;
  let sum = 0;
  for (let b = 1; b < burst.length; b++) {
    const p = Math.max(0, (burst[b] ?? 0) - 2 * (room[b] ?? 0));
    weighted += p * b;
    sum += p;
  }
  const centroid = sum > 0 ? ((weighted / sum) * fs) / size : SILENT_NOISE.centroid;
  const level = modalEnergy > 0 ? Math.min(MAX_NOISE_LEVEL, Math.sqrt(energy / modalEnergy)) : 1;
  return {
    level,
    decay: clamp(decay, 0.0004, 0.06),
    centroid: clamp(centroid, 50, fs / 2),
  };
}

/** Recover the damped sinusoids and contact noise in a recording of one tap */
export function analyzeTap(samples: Float32Array, sampleRate: number, preRoll: number): Body {
  const fs = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
  const x = sanitize(samples);
  if (x.length < 0.012 * fs) return makeBody([], SILENT_NOISE);
  const lead = Number.isFinite(preRoll) ? clamp(preRoll, 0, x.length / fs) : 0;
  const preEnd = Math.max(0, Math.round((lead - 0.0025) * fs));
  const tailFrom = Math.floor(x.length * 0.85);
  const before = preEnd > 64 ? meanSquare(x, 0, preEnd) : Infinity;
  const background = Math.min(before, meanSquare(x, tailFrom, x.length));

  const onset = findOnset(x, fs, lead, background);
  const end = findNextTap(x, fs, onset, background);
  const peakPower = meanSquare(x, onset, Math.min(end, onset + Math.round(0.008 * fs)));
  if (!(peakPower > 1e-10) || peakPower < 3 * background) return makeBody([], SILENT_NOISE);

  const { free, usable } = findFreeDecay(x, fs, onset);
  const start = Math.min(free, end);
  const candidates = BANDS.flatMap((b) => bandPoles(x, fs, start, end, preEnd, b));
  const y = x.slice(start, end);
  const { partials: decaying } = selectPartials(y, candidates, fs);
  // Frequencies and decays come from the free decay, but amplitudes from as much of the tap
  // as possible: extrapolating them back through the contact would exaggerate short modes
  const early = Math.min(usable, start);
  const partials =
    early < start ? fitPartials(x.slice(early, end), decaying, 0).partials : decaying;

  // Fit time starts after contact; modes are reported from the onset
  const lag = early - onset;
  const modes: { mode: Mode; partial: DampedPartial; rank: number }[] = [];
  for (const p of partials) {
    const freq = (p.omega * fs) / TAU;
    const decay = 1 / (p.damp * fs);
    if (freq < MIN_FREQ || decay > MAX_DECAY * 0.9) continue;
    const atStart = Math.hypot(p.c, p.s);
    // Hum and whines were there before the tap
    if (decay * fs > 0.5 * y.length && preEnd > 0.005 * fs) {
      const already = Math.sqrt(
        (2 * probe(x.subarray(0, preEnd), p.omega, 1 / (10 * fs))) / preEnd,
      );
      if (already > 0.4 * atStart) continue;
    }
    const amp = atStart * Math.exp(Math.min(1.5, p.damp * lag));
    // c·cos + s·sin = A·sin(ωn + φ) with φ = atan2(c, s), wound back by the lag
    const phase = Math.atan2(p.c, p.s) - p.omega * lag;
    modes.push({
      mode: { freq, decay, amp, phase: phase - TAU * Math.round(phase / TAU) },
      partial: p,
      rank: amp * amp * decay * audibility(freq),
    });
  }
  modes.sort((a, b) => b.rank - a.rank);
  const kept = modes.slice(0, MAX_MODES).sort((a, b) => b.mode.amp - a.mode.amp);

  const residual = x.slice(onset, end);
  const modal = new Float64Array(residual.length);
  for (const { mode } of kept) addPartial(modal, toPartial(mode, fs), 1);
  let modalEnergy = 0;
  for (let i = 0; i < residual.length; i++) {
    const m = modal[i] ?? 0;
    modalEnergy += m * m;
    residual[i] = (residual[i] ?? 0) - m;
  }
  const noise = measureNoise(residual, fs, background, modalEnergy);
  const loudest = kept[0]?.mode.amp ?? 1;
  return makeBody(
    kept.map(({ mode }) => ({ ...mode, amp: mode.amp / loudest })),
    noise,
  );
}

export function toPartial(mode: Mode, fs: number): DampedPartial {
  return {
    omega: (TAU * mode.freq) / fs,
    damp: 1 / (mode.decay * fs),
    c: mode.amp * Math.sin(mode.phase),
    s: mode.amp * Math.cos(mode.phase),
  };
}

const average = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;

/**
 * Fuse several taps of one object. A resonance belongs to the object and recurs at the
 * same frequency; an artefact of a single recording does not, and is dropped.
 */
export function mergeBodies(bodies: readonly Body[]): Body {
  const useful = bodies.filter((b) => b.modes.length > 0);
  const first = useful[0];
  if (first === undefined) return bodies[0] ?? makeBody([], SILENT_NOISE);
  if (useful.length === 1) return first;

  interface Group {
    readonly members: Map<number, Mode>;
    freq: number;
    decay: number;
  }
  const groups: Group[] = [];
  const all = useful
    .flatMap((b, tap) => b.modes.map((mode) => ({ mode, tap })))
    .sort((a, b) => b.mode.amp - a.mode.amp);
  for (const { mode, tap } of all) {
    let best: Group | undefined;
    let bestDistance = 1;
    for (const g of groups) {
      if (g.members.has(tap)) continue;
      // A damped resonance is blurry: allow a third of its bandwidth, at least 1.5 %
      const width = 1 / (Math.PI * Math.min(mode.decay, g.decay));
      const distance = Math.abs(mode.freq - g.freq) / Math.max(0.015 * g.freq, 0.35 * width);
      if (distance < bestDistance) {
        best = g;
        bestDistance = distance;
      }
    }
    if (best === undefined) {
      groups.push({ members: new Map([[tap, mode]]), freq: mode.freq, decay: mode.decay });
      continue;
    }
    best.members.set(tap, mode);
    let weight = 0;
    let logFreq = 0;
    let logDecay = 0;
    for (const m of best.members.values()) {
      weight += m.amp;
      logFreq += m.amp * Math.log(m.freq);
      logDecay += m.amp * Math.log(m.decay);
    }
    best.freq = Math.exp(logFreq / weight);
    best.decay = Math.exp(logDecay / weight);
  }

  const needed = Math.max(2, Math.ceil(useful.length / 4));
  const merged = groups
    .filter((g) => g.members.size >= needed)
    .map((g): Mode => {
      // Phases only make sense together, so take them from the earliest tap that has each
      const lead = g.members.get(Math.min(...g.members.keys()));
      let sum = 0;
      for (const m of g.members.values()) sum += m.amp;
      return {
        freq: g.freq,
        decay: g.decay,
        amp: sum / useful.length,
        phase: lead?.phase ?? 0,
      };
    })
    .sort((a, b) => b.amp - a.amp)
    .slice(0, MAX_MODES);
  const loudest = merged[0]?.amp;
  // Nothing in common: the taps were not of one thing, so averaging would invent an object
  if (loudest === undefined) return first;
  const noise: ContactNoise = {
    level: average(useful.map((b) => b.noise.level)),
    decay: average(useful.map((b) => b.noise.decay)),
    centroid: average(useful.map((b) => b.noise.centroid)),
  };
  return makeBody(
    merged.map((m) => ({ ...m, amp: m.amp / loudest })),
    noise,
  );
}
