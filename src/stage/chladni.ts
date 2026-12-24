/**
 * From measured resonances to plate figures.
 *
 * Physically true:
 *  - Round plates use the real mode shapes of a free-edged thin plate, J_n(λr) + C·I_n(λr) times
 *    cos(nθ), with λ solved from Kirchhoff's free-edge conditions. Their frequencies go as λ².
 *  - Plate frequencies grow with the square of the wavenumber, so measured frequency *ratios* pick
 *    the (m, n) pairs: a body whose second mode is 2.3 times its first gets figures 2.3 times apart.
 *  - Loudness, relative decay and the order of the modes are the measured ones. Sand leaves places
 *    that move and stays on the nodal lines.
 *
 * Artistic licence:
 *  - Tapped things are mugs and tables, not plates. We ask "which plate would ring like this?".
 *  - Square plates use cos·cos products, the textbook approximation (the exact free square plate
 *    has no closed form).
 *  - Modes are added with fixed signs into one figure. In a real plate modes of different
 *    frequency average out in energy, which blurs the lines; the sum keeps them drawn.
 *  - Audible motion would be an invisible blur, so it is slowed (visualRate) and enlarged, and very
 *    short decays are stretched to a visible length (visualDecay). Order is always preserved.
 */
import type { MaterialKind, Mode } from '@/types/resonance';

export type PlateShape = 'round' | 'square';

/** One (m, n) figure. Round: m nodal diameters, n nodal circles. Square: half-waves per side. */
export interface PlateMode {
  readonly shape: PlateShape;
  readonly m: number;
  readonly n: number;
  /** Relative frequency of this figure on its plate (λ² or m² + n²) */
  readonly order: number;
}

/** A figure tied to the measured mode it stands for */
export interface PlacedMode extends PlateMode {
  readonly source: Mode;
  /** Share of the motion, all weights of a voice sum to 1 */
  readonly weight: number;
  /** Round: rotation in radians. Square: +1 or -1, how the two crossed waves combine */
  readonly twist: number;
}

/** Figures per voice: one RGBA texel holds them all */
export const MODES_PER_PLATE = 4;

const POISSON = 0.33;
const MAX_DIAMETERS = 7;
const MAX_CIRCLES = 4;
const MAX_LAMBDA = 13.5;
const MAX_HALF_WAVES = 7;

export function plateShape(kind: MaterialKind): PlateShape {
  return kind === 'metal' || kind === 'glass' || kind === 'ceramic' ? 'round' : 'square';
}

/** Bessel J_n (sign -1) or modified Bessel I_n (sign +1) by power series; exact enough to x = 15 */
function besselSeries(n: number, x: number, sign: 1 | -1): number {
  const half = x / 2;
  let term = 1;
  for (let k = 1; k <= n; k++) term *= half / k;
  let sum = term;
  for (let k = 1; k < 60; k++) {
    term *= (sign * half * half) / (k * (k + n));
    sum += term;
    if (Math.abs(term) < 1e-17 * Math.abs(sum)) break;
  }
  return sum;
}

export const besselJ = (n: number, x: number): number => besselSeries(n, x, -1);
export const besselI = (n: number, x: number): number => besselSeries(n, x, 1);

function derivative(n: number, x: number, sign: 1 | -1): number {
  if (n === 0) return sign * besselSeries(1, x, sign);
  return besselSeries(n - 1, x, sign) - (n / x) * besselSeries(n, x, sign);
}

/** Bending moment and edge shear of J_n / I_n at a free edge of radius 1 */
function edgeTerms(n: number, x: number): { mj: number; mi: number; vj: number; vi: number } {
  const j = besselJ(n, x);
  const i = besselI(n, x);
  const dj = derivative(n, x, -1);
  const di = derivative(n, x, 1);
  const c = 1 - POISSON;
  const n2 = n * n;
  return {
    mj: x * x * j + c * (x * dj - n2 * j),
    mi: x * x * i - c * (x * di - n2 * i),
    vj: x * x * x * dj + c * n2 * (x * dj - j),
    vi: x * x * x * di - c * n2 * (x * di - i),
  };
}

/** Zero exactly when a free round plate can ring with n diameters at wavenumber x */
function freeEdge(n: number, x: number): number {
  const { mj, mi, vj, vi } = edgeTerms(n, x);
  // Scaled by the I terms so the exponential growth does not swamp the bisection
  return mj / mi - vj / vi;
}

/** Wavenumbers of the free round plate with n nodal diameters, lowest first */
export function roundPlateRoots(n: number, limit = MAX_LAMBDA): number[] {
  const roots: number[] = [];
  const step = 0.05;
  // Below x = 1 lie only the rigid motions (translation, tilt)
  let a = 1;
  let fa = freeEdge(n, a);
  for (let b = a + step; b <= limit; b += step) {
    const fb = freeEdge(n, b);
    if (Math.sign(fa) !== Math.sign(fb) && Math.abs(fa) < 50 && Math.abs(fb) < 50) {
      let lo = a;
      let hi = b;
      let flo = fa;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        const fm = freeEdge(n, mid);
        if (Math.sign(fm) === Math.sign(flo)) {
          lo = mid;
          flo = fm;
        } else {
          hi = mid;
        }
      }
      const root = (lo + hi) / 2;
      if (Math.abs(freeEdge(n, root)) < 1e-6) roots.push(root);
    }
    a = b;
    fa = fb;
  }
  return roots;
}

function roundCandidates(): PlateMode[] {
  const list: PlateMode[] = [];
  for (let m = 0; m <= MAX_DIAMETERS; m++) {
    // With 0 or 1 diameters the first ringing mode already has one nodal circle
    const firstCircles = m < 2 ? 1 : 0;
    roundPlateRoots(m).forEach((root, i) => {
      const n = i + firstCircles;
      if (n <= MAX_CIRCLES) list.push({ shape: 'round', m, n, order: root * root });
    });
  }
  return list.sort((a, b) => a.order - b.order);
}

function squareCandidates(): PlateMode[] {
  const list: PlateMode[] = [];
  for (let m = 1; m <= MAX_HALF_WAVES; m++) {
    for (let n = 0; n <= m; n++) {
      if (m + n < 2) continue;
      list.push({ shape: 'square', m, n, order: m * m + n * n });
    }
  }
  return list.sort((a, b) => a.order - b.order);
}

let candidateCache: Record<PlateShape, PlateMode[]> | null = null;

/** Every figure a plate can show, lowest frequency first */
export function plateModes(shape: PlateShape): readonly PlateMode[] {
  candidateCache ??= { round: roundCandidates(), square: squareCandidates() };
  return candidateCache[shape];
}

/** How intricate a loudest mode's figure should be, from absolute pitch: 8 at 100 Hz, 60 at 2 kHz */
const orderForPitch = (freq: number): number => 8 * Math.pow(freq / 100, 0.67);
/** The pitch at which a figure of this order looks right; inverse of the above */
export const pitchForOrder = (order: number): number => 100 * Math.pow(order / 8, 1 / 0.67);
const MAX_WANTED = MAX_LAMBDA * MAX_LAMBDA;

function nearestFree(
  candidates: readonly PlateMode[],
  used: ReadonlySet<PlateMode>,
  order: number,
): PlateMode | null {
  let best: PlateMode | null = null;
  let bestError = Infinity;
  for (const c of candidates) {
    if (used.has(c)) continue;
    const error = Math.abs(Math.log(c.order / order));
    if (error < bestError) {
      best = c;
      bestError = error;
    }
  }
  return best;
}

/**
 * Finds the plate whose figures best reproduce the measured frequency ratios, then returns the
 * figure for each of the loudest modes. Higher-pitched bodies lean toward finer figures.
 */
export function placeModes(modes: readonly Mode[], shape: PlateShape): PlacedMode[] {
  const loudest = [...modes]
    .filter((mode) => mode.amp > 0 && mode.freq > 0)
    .sort((a, b) => b.amp - a.amp)
    .slice(0, MODES_PER_PLATE);
  const lead = loudest[0];
  if (lead === undefined) return [];

  const candidates = plateModes(shape);
  const wanted = Math.min(MAX_WANTED, Math.max(5, orderForPitch(lead.freq)));

  let best: PlateMode[] = [];
  let bestCost = Infinity;
  for (const base of candidates) {
    const used = new Set<PlateMode>([base]);
    const chosen = [base];
    let cost = 0.35 * Math.abs(Math.log(base.order / wanted));
    for (const mode of loudest.slice(1)) {
      const target = (base.order * mode.freq) / lead.freq;
      const match = nearestFree(candidates, used, target);
      if (match === null) break;
      used.add(match);
      chosen.push(match);
      cost += (mode.amp / lead.amp) * Math.abs(Math.log(match.order / target));
    }
    if (cost < bestCost) {
      best = chosen;
      bestCost = cost;
    }
  }

  const total = loudest.reduce((sum, mode) => sum + mode.amp, 0);
  return best.flatMap((figure, i) => {
    const source = loudest[i];
    if (source === undefined) return [];
    const twist =
      shape === 'round'
        ? source.phase / Math.max(1, figure.m)
        : Math.cos(source.phase) >= 0 || figure.m === figure.n
          ? 1
          : -1;
    return [{ ...figure, source, weight: source.amp / total, twist }];
  });
}

/** Height of a figure at (x, y), both -1..1 across the plate. Not normalised. */
export function modeHeight(mode: PlacedMode, x: number, y: number): number {
  if (mode.shape === 'square') {
    const u = (Math.PI * (x + 1)) / 2;
    const v = (Math.PI * (y + 1)) / 2;
    return (
      Math.cos(mode.m * u) * Math.cos(mode.n * v) +
      mode.twist * Math.cos(mode.n * u) * Math.cos(mode.m * v)
    );
  }
  const lambda = Math.sqrt(mode.order);
  const { mj, mi } = edgeTerms(mode.m, lambda);
  // Beyond the rim (texture corners) hold the edge value so filtering stays smooth
  const r = Math.min(1.02, Math.hypot(x, y));
  const radial = besselJ(mode.m, lambda * r) + (mj / mi) * besselI(mode.m, lambda * r);
  return radial * Math.cos(mode.m * (Math.atan2(y, x) + mode.twist));
}

/**
 * Samples the figures of one plate on a size × size grid, interleaved four per texel and each
 * scaled to a peak of 1 inside the plate. Missing modes stay zero.
 */
export function bakeModes(modes: readonly PlacedMode[], size: number): Float32Array {
  const out = new Float32Array(size * size * MODES_PER_PLATE);
  modes.slice(0, MODES_PER_PLATE).forEach((mode, channel) => {
    let peak = 0;
    for (let row = 0; row < size; row++) {
      const y = ((row + 0.5) / size) * 2 - 1;
      for (let col = 0; col < size; col++) {
        const x = ((col + 0.5) / size) * 2 - 1;
        const h = modeHeight(mode, x, y);
        out[(row * size + col) * MODES_PER_PLATE + channel] = h;
        if (mode.shape === 'square' || x * x + y * y <= 1) peak = Math.max(peak, Math.abs(h));
      }
    }
    if (peak === 0) return;
    for (let i = channel; i < out.length; i += MODES_PER_PLATE) out[i] = (out[i] ?? 0) / peak;
  });
  return out;
}

/** Slowed-down vibration rate in Hz: keeps the order of the modes, compresses their spread */
export function visualRate(freq: number): number {
  return Math.min(11, 3.2 * Math.pow(Math.max(20, freq) / 100, 0.36));
}

/** Decay to animate with, in seconds: the measured one, but never too short to see */
export function visualDecay(decay: number): number {
  return Math.min(4, Math.hypot(decay, 0.16));
}

/** Bigger bodies ring lower (f ∝ 1/size²), gently applied so every plate stays readable */
export function plateScale(modes: readonly Mode[]): number {
  let lowest = Infinity;
  for (const mode of modes) if (mode.amp > 0.1) lowest = Math.min(lowest, mode.freq);
  if (!Number.isFinite(lowest)) return 1;
  return Math.min(1.08, Math.max(0.84, Math.pow(300 / lowest, 0.08)));
}
