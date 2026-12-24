import { describe, expect, it } from 'vitest';

import { bodyDamping, classifyMaterial, lossFactor } from '@/audio/resonance/material';
import type { Mode } from '@/types/resonance';

import { QUIET } from './signals';

/** Modes of one material: constant loss factor, so decay = 1 / (π·f·tanφ) */
function withLoss(tan: number, freqs: readonly number[]): Mode[] {
  return freqs.map((freq, i) => ({
    freq,
    decay: 1 / (Math.PI * freq * tan),
    amp: 1 / (1 + i / 2),
    phase: 0,
  }));
}

describe('classifyMaterial', () => {
  it('measures the loss factor independently of pitch', () => {
    const [low, high] = withLoss(0.02, [200, 3000]);
    expect(lossFactor(low!)).toBeCloseTo(0.02, 9);
    expect(lossFactor(high!)).toBeCloseTo(0.02, 9);
  });

  it('takes a robust centre when one mode is wild', () => {
    const modes = [...withLoss(0.03, [180, 320, 500, 760]), ...withLoss(0.0005, [5000])];
    expect(bodyDamping(modes)).toBeCloseTo(0.03, 6);
  });

  it('knows a wooden table from a ringing bowl', () => {
    const wood = classifyMaterial(withLoss(0.03, [190, 340, 560, 900]), QUIET);
    expect(wood.kind).toBe('wood');
    expect(wood.confidence).toBeGreaterThan(0.6);
    const bowl = classifyMaterial(withLoss(0.0006, [700, 1500, 2600, 4100]), QUIET);
    expect(bowl.kind).toBe('metal');
  });

  it('calls a very lossy low thump soft', () => {
    expect(classifyMaterial(withLoss(0.3, [80, 130, 190]), QUIET).kind).toBe('soft');
  });

  it('is unsure where materials overlap or evidence is thin', () => {
    // Glass, glazed ceramic and metal share this damping
    const hard = classifyMaterial(withLoss(0.0022, [1900, 3000, 4800, 7000]), QUIET);
    expect(['glass', 'ceramic', 'metal']).toContain(hard.kind);
    expect(hard.confidence).toBeLessThan(0.65);
    const four = classifyMaterial(withLoss(0.03, [190, 340, 560, 900]), QUIET);
    const one = classifyMaterial(withLoss(0.03, [340]), QUIET);
    expect(one.confidence).toBeLessThan(four.confidence);
    const noisy = classifyMaterial(withLoss(0.03, [190, 340, 560, 900]), { ...QUIET, level: 1 });
    expect(noisy.confidence).toBeLessThan(0.6 * four.confidence);
    expect(classifyMaterial([], QUIET).confidence).toBe(0);
  });
});
