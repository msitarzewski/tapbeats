import type { ContactNoise, Material, MaterialKind, Mode } from '@/types/resonance';

/** What each material tends to look like. Spreads are one standard deviation. */
interface Profile {
  readonly kind: MaterialKind;
  /** How often people tap on such a thing, relative to the others: our assumption */
  readonly prior: number;
  /** log10 of the loss factor */
  readonly damping: number;
  readonly dampingSpread: number;
  /** log2 Hz of the energy centroid */
  readonly centroid: number;
  readonly centroidSpread: number;
}

/**
 * Damping anchors. The loss factor tan(φ) = 1/(π·f·τ) depends on the material and not on
 * shape or size (Wildes & Richards 1988), and listeners judge material mainly by it.
 *
 * - Klatzky, Pai & Krotkov 2000 (Presence 9:4), 50 % points of listeners' labels, as
 *   log10(τd) with τd = 1/(π·tanφ): rubber 0.46, wood 0.50, glass 2.10, steel 2.65,
 *   i.e. tanφ = 0.11, 0.10, 0.0025, 0.0007.
 * - Sterling, Rewkowski, Klatzky & Lin 2019 (IEEE TVCG), Rayleigh fits (Table 1) to real
 *   struck objects, evaluated here at 1 kHz as tanφ = (α1 + α2·ω²)/(2π·f): wood block
 *   0.007, steel wrench 0.0008, glass tile 0.0008, porcelain plate 0.0007.
 *
 * Those objects were held to ring freely; furniture and mugs lose extra energy to their
 * supports, so centres sit on the lossy side of the measurements. Metal, glass and ceramic
 * overlap almost completely in damping: only the weak pitch cue separates them, and the
 * confidence stays low accordingly. The cardboard and damped metal rows, all centroids
 * and the small bonus for dense modes are our own assumptions, not published values.
 */
const PROFILES: readonly Profile[] = [
  {
    kind: 'metal',
    prior: 1,
    damping: -2.95,
    dampingSpread: 0.4,
    centroid: 10.8,
    centroidSpread: 1.3,
  },
  {
    kind: 'glass',
    prior: 1,
    damping: -2.65,
    dampingSpread: 0.35,
    centroid: 11.6,
    centroidSpread: 0.9,
  },
  {
    kind: 'ceramic',
    prior: 1,
    damping: -2.4,
    dampingSpread: 0.35,
    centroid: 11,
    centroidSpread: 0.9,
  },
  // Sheet metal resting on or bolted to something: as dead as wood. Without this row, damped
  // pots and tins in our CC0 trial recordings were called wood with great confidence.
  {
    kind: 'metal',
    prior: 0.6,
    damping: -1.75,
    dampingSpread: 0.35,
    centroid: 9.5,
    centroidSpread: 1.5,
  },
  { kind: 'wood', prior: 2, damping: -1.4, dampingSpread: 0.4, centroid: 8.6, centroidSpread: 1.3 },
  {
    kind: 'cardboard',
    prior: 0.6,
    damping: -1,
    dampingSpread: 0.25,
    centroid: 8.6,
    centroidSpread: 1,
  },
  {
    kind: 'soft',
    prior: 1,
    damping: -0.55,
    dampingSpread: 0.22,
    centroid: 7.4,
    centroidSpread: 1.1,
  },
];

const NOTHING: Material = { kind: 'soft', confidence: 0, damping: 0.3 };

export function lossFactor(mode: Mode): number {
  return 1 / (Math.PI * mode.freq * mode.decay);
}

/** Loss factor of the whole body: energy-weighted median, so stray modes cannot drag it */
export function bodyDamping(modes: readonly Mode[]): number {
  const entries = modes
    .map((m) => ({ loss: lossFactor(m), weight: m.amp * Math.sqrt(m.decay) }))
    .filter((e) => Number.isFinite(e.loss) && e.loss > 0 && e.weight > 0)
    .sort((a, b) => a.loss - b.loss);
  const total = entries.reduce((sum, e) => sum + e.weight, 0);
  let below = 0;
  for (const e of entries) {
    below += e.weight;
    if (below >= total / 2) return e.loss;
  }
  return NOTHING.damping;
}

export function classifyMaterial(modes: readonly Mode[], noise: ContactNoise): Material {
  if (modes.length === 0) return NOTHING;
  const damping = bodyDamping(modes);
  const logDamping = Math.log10(damping);

  let energy = 0;
  let logFreq = 0;
  let spread = 0;
  let weightSum = 0;
  for (const m of modes) {
    const e = m.amp * m.amp * m.decay;
    energy += e;
    logFreq += e * Math.log2(m.freq);
    const w = m.amp * Math.sqrt(m.decay);
    weightSum += w;
    spread += w * (Math.log10(lossFactor(m)) - logDamping) ** 2;
  }
  if (!(energy > 0)) return NOTHING;
  const centroid = logFreq / energy;
  const scatter = Math.sqrt(spread / weightSum);

  // Mode density: a stiff compact object has few, widely spaced modes; a big panel has many
  const freqs = modes.map((m) => m.freq).sort((a, b) => a - b);
  const span = Math.log2((freqs[freqs.length - 1] ?? 1) / (freqs[0] ?? 1));
  const density = modes.length > 2 ? (modes.length - 1) / Math.max(0.5, span) : 0;

  const scores = new Map<MaterialKind, number>();
  let total = 0;
  for (const p of PROFILES) {
    // Scatter between modes is measurement uncertainty: it widens every profile alike
    const variance = p.dampingSpread ** 2 + (scatter * scatter) / modes.length;
    let log = -0.5 * ((logDamping - p.damping) ** 2 / variance) - 0.5 * Math.log(variance);
    log += -0.5 * ((centroid - p.centroid) / p.centroidSpread) ** 2 - Math.log(p.centroidSpread);
    if (p.kind === 'metal' && density > 3) log += 0.3;
    const score = p.prior * Math.exp(log);
    total += score;
    scores.set(p.kind, (scores.get(p.kind) ?? 0) + score);
  }
  if (!(total > 0)) return { ...NOTHING, damping };
  let best: MaterialKind = NOTHING.kind;
  let bestScore = 0;
  for (const [kind, score] of scores) {
    if (score > bestScore) {
      bestScore = score;
      best = kind;
    }
  }
  // One mode is weak evidence, and so is a tap that was mostly noise
  const evidence = Math.min(1, 0.5 + modes.length / 6);
  const clarity = 1 - 0.5 * Math.min(1, noise.level) ** 2;
  // An absolute check: far from every profile, being the nearest one means little
  const fit = Math.min(1, bestScore / 0.4);
  return { kind: best, confidence: (bestScore / total) * evidence * clarity * fit, damping };
}
