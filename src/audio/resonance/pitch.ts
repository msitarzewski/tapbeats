import type { Body } from '@/types/resonance';

const midiOf = (freq: number): number => 69 + 12 * Math.log2(freq / 440);

/**
 * The pitch a listener would hum after hearing the body, as a fractional MIDI number.
 *
 * Every mode votes for itself and, because the ear hears missing fundamentals, for its
 * first subharmonics. A mode votes in proportion to its loudness and to how many cycles
 * it completes: a resonance that dies within two or three cycles is a thud, not a note.
 */
export function bodyPitch(body: Body): { midi: number; confidence: number } {
  const voices = body.modes
    .filter((m) => m.freq > 20 && m.decay > 0 && m.amp > 0)
    .map((m) => {
      const cycles = m.freq * m.decay;
      const audible = (m.freq * m.freq) / (m.freq * m.freq + 110 * 110);
      const high = 1 / (1 + (m.freq / 4500) ** 2);
      return {
        freq: m.freq,
        cycles,
        weight: m.amp * Math.sqrt(m.decay) * audible * high * (cycles / (cycles + 3)),
      };
    });
  const total = voices.reduce((sum, v) => sum + v.weight, 0);
  if (!(total > 0)) return { midi: 57, confidence: 0 };

  let best = 0;
  let bestScore = -1;
  for (const candidate of voices) {
    for (const divisor of [1, 2, 3]) {
      const f0 = candidate.freq / divisor;
      if (f0 < 40) continue;
      let score = 0;
      let partials = 0;
      let grounded = false;
      for (const v of voices) {
        const harmonic = Math.round(v.freq / f0);
        if (harmonic < 1 || harmonic > 8) continue;
        const cents = Math.abs(1200 * Math.log2(v.freq / (harmonic * f0)));
        const match = Math.exp(-((cents / 30) ** 2));
        if (match < 0.3) continue;
        partials++;
        if (harmonic === 1) grounded = true;
        score += (v.weight * match) / Math.pow(harmonic, 0.35);
      }
      // A fundamental nobody plays needs several harmonics to be heard
      if (!grounded) score *= partials >= 3 ? 0.75 : 0.35;
      if (score > bestScore) {
        bestScore = score;
        best = f0;
      }
    }
  }

  // Nothing but rumble below the range of any note
  if (best === 0) return { midi: 57, confidence: 0 };

  // Pitch is clear when one candidate explains the sound and it rings for enough cycles
  let cycles = 0;
  for (const v of voices) cycles += (v.weight / total) * v.cycles;
  const ringing = 1 - Math.exp(-((cycles / 14) ** 1.2));
  const agreement = Math.min(1, bestScore / total);
  const clarity = 1 - 0.4 * Math.min(1, body.noise.level);
  return { midi: midiOf(best), confidence: ringing * agreement * clarity };
}
