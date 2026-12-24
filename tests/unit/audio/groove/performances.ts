/**
 * People playing without a metronome, described in seconds and fractions of a beat. This file
 * deliberately shares no code or constants with the inference it tests.
 */
export interface Score {
  readonly name: string;
  readonly bpm: number;
  readonly beats: number;
  /** [position in beats, voice] for one pass */
  readonly notes: readonly (readonly [number, number])[];
  /** Where the off-beat eighth falls; 0.5 = straight */
  readonly swing: number;
}

export interface Playing {
  readonly passes: number;
  readonly seed: number;
  /** Standard deviation, seconds */
  readonly jitter?: number;
  /** Largest departure from the starting tempo, as a share of it */
  readonly drift?: number;
  readonly driftShape?: 'ramp' | 'wave';
  readonly ending?: 'complete' | 'cut' | 'extra downbeat';
  readonly testTaps?: number;
  /** Chance per hit of a wrong voice, a missing tap, a doubled tap */
  readonly mistakes?: number;
}

export interface Performance {
  readonly score: Score;
  readonly hits: { time: number; velocity: number; voiceId: number }[];
  /** Intended time of a beat, counted from the first downbeat */
  readonly timeOf: (beat: number) => number;
  readonly lastBeat: number;
}

export function seeded(seed: number): () => number {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x9e3779b9) >>> 0;
    let z = a;
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
    return ((z ^ (z >>> 15)) >>> 0) / 4294967296;
  };
}

const gaussian = (random: () => number): number =>
  Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

export function perform(score: Score, playing: Playing): Performance {
  const { passes, seed, jitter = 0.012, drift = 0.03, driftShape = 'ramp' } = playing;
  const { ending = 'complete', testTaps = 0, mistakes = 0 } = playing;
  const random = seeded(seed);
  const total = passes * score.beats;
  const direction = random() < 0.5 ? -1 : 1;
  const tempoAt = (beat: number): number => {
    const x = Math.min(1, Math.max(0, beat / total));
    const bend = driftShape === 'ramp' ? x : Math.sin(x * Math.PI * 2);
    return score.bpm * (1 + direction * drift * bend);
  };
  // Add up the time beat by beat, in small steps, at whatever tempo holds just then
  const STEPS = 48;
  const start = 3.7 + random();
  const clock: number[] = [start];
  for (let i = 0; i < (total + 24) * STEPS; i++) {
    clock.push((clock[i] ?? 0) + 60 / tempoAt((i + 0.5) / STEPS) / STEPS);
  }
  const timeOf = (beat: number): number => {
    if (beat < 0) return start + (beat * 60) / tempoAt(0);
    const at = beat * STEPS;
    const i = Math.floor(at);
    const a = clock[i] ?? NaN;
    return at === i ? a : a + ((clock[i + 1] ?? NaN) - a) * (at - i);
  };
  const swung = (position: number): number => {
    const whole = Math.floor(position + 1e-9);
    const part = position - whole;
    if (score.swing === 0.5 || part < 1e-6) return position;
    return part <= 0.5 + 1e-9
      ? whole + (part / 0.5) * score.swing
      : whole + score.swing + ((part - 0.5) / 0.5) * (1 - score.swing);
  };

  const cut = ending === 'cut' ? total - score.beats * (0.3 + 0.4 * random()) : total;
  const hits: Performance['hits'] = [];
  const voices = [...new Set(score.notes.map(([, voice]) => voice))];
  // Everyone leans a little on each sound: ahead with one hand, behind with the other
  const lean = new Map(voices.map((voice) => [voice, (random() - 0.5) * 0.012]));
  const tap = (beat: number, voice: number): void => {
    const time = timeOf(beat) + gaussian(random) * jitter + (lean.get(voice) ?? 0);
    const strong = Math.abs(beat - Math.round(beat)) < 1e-6 ? 0.12 : 0;
    const velocity = Math.min(1, Math.max(0.1, 0.55 + strong + gaussian(random) * 0.13));
    hits.push({ time, velocity, voiceId: voice });
  };
  let lastBeat = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (const [position, voice] of score.notes) {
      const beat = pass * score.beats + swung(position);
      if (beat >= cut) continue;
      if (random() < mistakes) continue;
      const other = voices[Math.floor(random() * voices.length)] ?? voice;
      tap(beat, random() < mistakes ? other : voice);
      if (random() < mistakes) {
        const twin = hits[hits.length - 1];
        if (twin !== undefined) hits.push({ ...twin, time: twin.time + 0.02 + random() * 0.05 });
      }
      lastBeat = Math.max(lastBeat, beat);
    }
  }
  if (ending === 'extra downbeat') {
    tap(total, score.notes[0]?.[1] ?? 0);
    lastBeat = total;
  }
  let time = start - 0.9 - random() * 1.3;
  for (let i = 0; i < testTaps; i++) {
    hits.push({ time, velocity: 0.3 + random() * 0.4, voiceId: voices[0] ?? 0 });
    time -= 0.25 + random() * 0.9;
  }
  hits.sort((a, b) => a.time - b.time);
  return { score, hits, timeOf, lastBeat };
}

/** One text row per voice, one character per sixteenth */
function rows(name: string, bpm: number, lines: readonly string[], swing = 0.5): Score {
  const notes = lines.flatMap((line, voice) =>
    Array.from(line.replace(/ /g, '')).flatMap((mark, i): [number, number][] =>
      mark === 'x' ? [[i / 4, voice]] : [],
    ),
  );
  notes.sort((a, b) => a[0] - b[0]);
  return { name, bpm, beats: (lines[0] ?? '').replace(/ /g, '').length / 4, notes, swing };
}

export const SCORES: readonly Score[] = [
  rows('rock', 118, ['x... .... x.x. ....', '.... x... .... x...', 'x.x. x.x. x.x. x.x.']),
  rows('slow rock', 82, ['x... ...x x... ....', '.... x... .... x...', 'x.x. x.x. x.x. x.x.']),
  rows('fast rock', 164, ['x... .... x.x. ....', '.... x... .... x...', 'x.x. x.x. x.x. x.x.']),
  rows('four on the floor', 124, [
    'x... x... x... x...',
    '..x. ..x. ..x. ..x.',
    '.... x... .... x...',
  ]),
  rows('son clave 3-2', 104, ['x..x ..x. ..x. x...']),
  rows('son clave 2-3, with pulse', 96, ['..x. x... x..x ..x.', 'x... x... x... x...']),
  rows(
    'shuffle',
    112,
    ['x... .... x... ....', '.... x... .... x...', 'x.x. x.x. x.x. x.x.'],
    0.667,
  ),
  rows(
    'light swing',
    98,
    ['x... ..x. x... ....', '.... x... .... x...', 'x.x. x.x. x.x. x.x.'],
    0.6,
  ),
  rows('sparse', 90, ['x... .... ..x. ....', '.... x... .... x...']),
  rows('very sparse', 76, ['x... .... x.x. ....', '.... .... .... x...']),
  rows('syncopated', 102, ['x..x ..x. ...x ..x.', '.... x... .... x..x']),
  rows('boom bap', 88, ['x..x .... ..x. ....', '.... x... .... x...', 'x.x. x.x. x.x. x.x.'], 0.57),
  rows('one sound', 110, ['x.x. x..x ..x. x...']),
  rows('one sound, busy', 126, ['x.xx x.x. x.xx ..x.']),
  rows('two sounds', 132, ['x... ..x. x... ....', '.... x... .... x.x.']),
  rows('tresillo', 100, ['x..x ..x.', '.... x...']),
  rows('two bars', 108, [
    'x... ..x. x... .... x..x .... x.x. ....',
    '.... x... .... x... .... x... .... x.xx',
  ]),
  rows('four bars', 120, [
    'x... .... x... .... x... ..x. x... .... x... .... x... .... x.x. x... ..x. ....',
    '.... x... .... x... .... x... .... x... .... x... .... x..x .... ..x. x... xxxx',
  ]),
];

/** Taps with no pulse: random gaps, sounds and loudness */
export function aimless(seed: number, count: number): Performance['hits'] {
  const random = seeded(seed + 5000);
  let time = 1;
  return Array.from({ length: count }, () => {
    time += 0.09 - Math.log(1 - random()) * 0.35;
    return { time, velocity: 0.3 + 0.6 * random(), voiceId: Math.floor(random() * 3) };
  });
}
