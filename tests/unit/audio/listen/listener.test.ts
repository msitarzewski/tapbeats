import { afterAll, describe, expect, it } from 'vitest';

import { plainEcho, renderSession } from './session';
import {
  add,
  addNoise,
  addScores,
  addTail,
  answerAloud,
  createRng,
  mixTaps,
  OBJECTS,
  percentile,
  precision,
  recall,
  runListener,
  scoreHits,
  speakerEcho,
} from './simulate';

import type { ObjectName, Rng, Score, TapEvent, WorkletRun } from './simulate';

const RATE = 48000;
const NAMES = Object.keys(OBJECTS) as ObjectName[];
const table: string[] = [];

function play(rng: Rng, seconds: number, gap: number, objects: readonly ObjectName[]): TapEvent[] {
  const taps: TapEvent[] = [];
  const jitter = gap > 0.1 ? 0.012 : 0.0025;
  for (let at = 0.5; at < seconds - 0.5; at += gap * (rng.next() < 0.2 ? 2 : 1)) {
    taps.push({
      time: at + jitter * rng.gauss(),
      velocity: 0.08 * Math.pow(7.5, rng.next()),
      object: objects[Math.floor(rng.next() * objects.length)]!,
    });
  }
  return taps;
}

function record(taps: readonly TapEvent[], seconds: number, noise: number, rng: Rng): Float32Array {
  const mic = mixTaps(taps, seconds, RATE, rng);
  addNoise(mic, noise, RATE, rng);
  return mic;
}

function report(name: string, score: Score): Score {
  const ms = (values: readonly number[], p: number): string =>
    values.length === 0 ? '-' : (percentile(values, p) * 1000).toFixed(2);
  const cells = [
    name.padEnd(30),
    `n=${String(score.matched + score.missed)}`.padEnd(7),
    `P ${precision(score).toFixed(3)}`,
    `R ${recall(score).toFixed(3)}`,
    `extra ${String(score.extra)}`.padEnd(9),
    `timing p50/p95 ${ms(score.timing, 0.5)}/${ms(score.timing, 0.95)} ms`,
    `latency p50/p95 ${ms(score.latency, 0.5)}/${ms(score.latency, 0.95)} ms`,
  ];
  table.push(cells.join('  '));
  return score;
}

afterAll(() => {
  console.log(`tap-listener, simulated taps\n${table.join('\n')}`);
});

describe('tap-listener worklet: hearing taps', () => {
  it.each([
    ['quiet room', 0.001, 0.98, 0.98],
    ['noisy room (-40 dBFS)', 0.01, 0.97, 0.96],
  ])('finds mixed taps in a %s', (name, noise, minPrecision, minRecall) => {
    const scores = [1, 2, 3, 4].map((seed) => {
      const rng = createRng(seed * 7 + 100);
      const taps = play(rng, 12, 0.25, NAMES);
      return scoreHits(taps, runListener(record(taps, 12, noise, rng), RATE).hits);
    });
    const score = report(name, addScores(scores));
    expect(precision(score)).toBeGreaterThan(minPrecision);
    expect(recall(score)).toBeGreaterThan(minRecall);
    expect(percentile(score.timing, 0.5)).toBeLessThan(0.0005);
    expect(percentile(score.latency, 0.95)).toBeLessThan(0.0065);
  });

  /** Strengths spread evenly (in dB) over a factor of `range`, up to a firm 0.6 */
  function roll(object: ObjectName, range: number): Score {
    const scores = [1, 2, 3].map((seed) => {
      const rng = createRng(seed * 7 + 1);
      const taps = play(rng, 5, 0.06, [object]).map((t) => ({
        ...t,
        velocity: 0.6 / Math.pow(range, rng.next()),
      }));
      return scoreHits(taps, runListener(record(taps, 5, 0.001, rng), RATE).hits);
    });
    return addScores(scores);
  }

  it.each(NAMES)('hears each %s tap of an even 60 ms roll once', (object) => {
    const score = report(`60 ms roll, even, ${object}`, roll(object, 1.6));
    expect(precision(score)).toBeGreaterThan(0.98);
    expect(recall(score)).toBeGreaterThan(0.95);
  });

  // A palm still thuds after 60 ms: taps 6 dB or more below the one before are often lost in it
  it.each(NAMES)('hears most %s taps of a 60 ms roll of very uneven strength', (object) => {
    const score = report(`60 ms roll, 10 dB range, ${object}`, roll(object, 3));
    expect(precision(score)).toBeGreaterThan(0.98);
    expect(recall(score)).toBeGreaterThan(object === 'palmDesk' ? 0.8 : 0.9);
  });

  it('stays quiet in steady noise', () => {
    const rng = createRng(5);
    const mic = new Float32Array(RATE * 30);
    addNoise(mic, 0.01, RATE, rng);
    expect(runListener(mic, RATE).hits.length).toBeLessThanOrEqual(1);
  });

  it.each([44100, 48000, 96000])('reports context time at %i Hz', (rate) => {
    const rng = createRng(3);
    const taps: TapEvent[] = [0.5, 0.9, 1.3].map((time) => ({
      time,
      velocity: 0.4,
      object: 'knuckleDesk',
    }));
    const mic = mixTaps(taps, 2, rate, rng);
    addNoise(mic, 0.001, rate, rng);
    const start = 1000;
    const { hits } = runListener(mic, rate, { startTime: start });
    // The run starts on a block boundary
    const origin = (Math.round((start * rate) / 128) * 128) / rate;
    expect(hits).toHaveLength(3);
    hits.forEach((hit, i) => {
      expect(Math.abs(hit.time - origin - taps[i]!.time)).toBeLessThan(0.0005);
    });
  });
});

describe('tap-listener worklet: velocity', () => {
  const strengths = [0.6, 0.08, 0.3, 0.15, 0.6, 0.08, 0.3, 0.15];

  function velocities(gain: number): number[] {
    const rng = createRng(8);
    const taps = strengths.map(
      (velocity, i): TapEvent => ({ time: 0.5 + i * 0.4, velocity, object: 'knuckleDesk' }),
    );
    const mic = record(taps, 4, 0.0005, rng).map((x) => x * gain);
    const { hits } = runListener(mic, RATE);
    expect(hits).toHaveLength(strengths.length);
    return hits.map((h) => h.velocity);
  }

  it('orders soft, medium and hard taps', () => {
    const [hard, softest, medium, soft] = velocities(1).slice(4);
    expect(softest!).toBeLessThan(soft!);
    expect(soft!).toBeLessThan(medium!);
    expect(medium!).toBeLessThan(hard!);
    expect(hard! - softest!).toBeGreaterThan(0.25);
  });

  it('does not depend on the gain of the mic', () => {
    const loud = velocities(1);
    velocities(0.05).forEach((v, i) => {
      expect(Math.abs(v - loud[i]!)).toBeLessThan(0.05);
    });
  });
});

describe('tap-listener worklet: the app plays through the speakers', () => {
  const PATHS = [
    { delay: 0.02, gainDb: -10 },
    { delay: 0.045, gainDb: -18 },
    { delay: 0.08, gainDb: -12 },
    { delay: 0.12, gainDb: -25 },
  ];

  function perform(withTaps: boolean): { score: Score; runs: WorkletRun[]; drums: number } {
    const runs: WorkletRun[] = [];
    let drums = 0;
    const scores = PATHS.map((path, k) => {
      const rng = createRng(k * 13 + 3);
      const objects = NAMES.slice(k % 3, (k % 3) + 3);
      const drumming = play(rng, 16, 0.25, objects);
      drums += drumming.length;
      const reference = mixTaps(drumming, 16, RATE, rng);
      const taps = withTaps ? play(rng, 16, 0.5, objects).filter((t) => t.time > 3) : [];
      const mic = mixTaps(taps, 16, RATE, rng);
      add(mic, speakerEcho(reference, RATE, { ...path, drive: 0.5, seed: k }));
      addNoise(mic, 0.001, RATE, rng);
      const run = runListener(mic, RATE, { reference });
      runs.push(run);
      return scoreHits(taps, run.hits);
    });
    return { score: addScores(scores), runs, drums };
  }

  it('does not mistake its own drums for taps, and finds their delay', () => {
    const { runs, drums } = perform(false);
    let falseHits = 0;
    let falseOnceKnown = 0;
    runs.forEach((run, k) => {
      const known = run.levels.findIndex((l) => l.echoDelay >= 0) * 0.05;
      falseHits += run.hits.length;
      falseOnceKnown += run.hits.filter((h) => h.time > known).length;
      const found = run.levels[run.levels.length - 1]!.echoDelay;
      expect(Math.abs(found - PATHS[k]!.delay)).toBeLessThan(0.003);
    });
    table.push(
      `echo only: ${String(falseHits)} false hits from ${String(drums)} drums, ` +
        `${String(falseOnceKnown)} of them after the delay was learned`,
    );
    // Before the delay is known only the levels protect against the echo
    expect(falseHits / drums).toBeLessThan(0.025);
    expect(falseOnceKnown).toBeLessThanOrEqual(1);
  });

  it('still hears the player over its own drums', () => {
    const score = report('echo and real taps', perform(true).score);
    expect(precision(score)).toBeGreaterThan(0.93);
    expect(recall(score)).toBeGreaterThan(0.95);
  });

  it('hears every tap that it answers aloud only once', () => {
    const scores = [0, 1, 2, 3].map((k) => {
      const rng = createRng(k * 17 + 9);
      const taps = play(rng, 12, k % 2 === 0 ? 0.5 : 0.25, [NAMES[k]!]);
      const answers = taps.map((t) => ({ ...t, time: t.time + 0.008, velocity: t.velocity * 1.5 }));
      const reference = mixTaps(answers, 12, RATE, rng);
      const mic = record(taps, 12, 0.001, rng);
      const path = { delay: 0.02 + 0.03 * k, gainDb: -10 - 3 * k, drive: 0.3, seed: k };
      add(mic, speakerEcho(reference, RATE, path));
      return scoreHits(taps, runListener(mic, RATE, { reference }).hits);
    });
    const score = report('every tap answered aloud', addScores(scores));
    expect(precision(score)).toBeGreaterThan(0.93);
    expect(recall(score)).toBeGreaterThan(0.9);
  });
});

describe('tap-listener worklet: a quiet room', () => {
  it('hears nothing in two minutes of noise', () => {
    [0.0006, 0.002, 0.01].forEach((rms, k) => {
      const mic = new Float32Array(40 * RATE);
      addNoise(mic, rms, RATE, createRng(900 + k));
      expect(runListener(mic, RATE).hits).toEqual([]);
    });
  });
});

describe('tap-listener worklet: tapping alone, answered aloud', () => {
  // Chrome's round trip was 86 ms here; the other delays are for other machines
  const DELAYS = [0.03, 0.06, 0.0857, 0.12];
  const BEAT: [number, ObjectName, number][] = [
    [0, 'palmDesk', 0.5],
    [1, 'knuckleDesk', 0.45],
    [1.5, 'mug', 0.28],
    [2, 'palmDesk', 0.48],
    [2.5, 'palmDesk', 0.38],
    [3, 'knuckleDesk', 0.48],
    [3.5, 'mug', 0.3],
  ];

  function solo(
    delay: number,
    gainDb: number,
    startAt: number,
    seed: number,
    tail: boolean,
    echoDelay?: number,
  ) {
    const sampleRate = 44100;
    const rng = createRng(seed);
    const taps = [0, 1, 2].flatMap((bar) =>
      BEAT.map(([beat, object, velocity]) => ({
        time: startAt + (bar * 4 + beat) * 0.6 + 0.008 * rng.gauss(),
        velocity: velocity * (0.9 + 0.2 * rng.next()),
        object,
      })),
    );
    const seconds = startAt + 7.6;
    const reference = answerAloud(taps, seconds, sampleRate, rng);
    if (tail) addTail(reference, sampleRate, rng);
    const mic = mixTaps(taps, seconds, sampleRate, rng);
    add(mic, plainEcho(reference, sampleRate, delay, gainDb));
    addNoise(mic, 0.0006, sampleRate, rng);
    const run = runListener(mic, sampleRate, {
      reference,
      ...(echoDelay === undefined ? {} : { echoDelay }),
    });
    return { run, score: scoreHits(taps, run.hits) };
  }

  it('is not fooled by the late first answer to a new sound', () => {
    const scores = DELAYS.flatMap((delay, k) =>
      [-6, -12].map((gainDb) => solo(delay, gainDb, 0.5, 60 + k, false).score),
    );
    const score = report('solo, late first answers', addScores(scores));
    expect(score.extra).toBeLessThanOrEqual(1);
    expect(recall(score)).toBeGreaterThan(0.97);
  });

  it.each([0.3, 2])('is not deafened by a loop stopped just before, %f s to first tap', (at) => {
    const scores = DELAYS.map((delay, k) => solo(delay, -12, at, 70 + k, true).score);
    const score = report(`solo ${String(at)} s after a loop`, addScores(scores));
    expect(score.extra).toBeLessThanOrEqual(1);
    expect(recall(score)).toBeGreaterThan(0.97);
  });

  it('hears as well with headphones, where answers leave no echo', () => {
    const scores = NAMES.map((object, k) => {
      const rng = createRng(90 + k);
      const taps = play(rng, 10, 0.3, [object, NAMES[(k + 3) % NAMES.length]!]);
      const mic = record(taps, 10, 0.001, rng);
      // Only a tap that was heard gets an answer, and the answers change what is heard next
      let { hits } = runListener(mic, RATE);
      for (let pass = 0; pass < 3; pass++) {
        const heard = taps.filter((t) => hits.some((h) => Math.abs(h.time - t.time) < 0.012));
        const reference = answerAloud(heard, 10, RATE, createRng(k));
        ({ hits } = runListener(mic, RATE, { reference }));
      }
      return scoreHits(taps, hits);
    });
    const score = report('solo, headphones', addScores(scores));
    expect(precision(score)).toBeGreaterThan(0.99);
    expect(recall(score)).toBeGreaterThan(0.93);
  });

  it.each([
    ['right', 0.0857],
    ['3 ms off', 0.0887],
    ['quite wrong', 0.2],
  ])('starts from a remembered delay that is %s, and proves it anew', (_name, echoDelay) => {
    const { score, run } = solo(0.0857, -8, 0.5, 95, false, echoDelay);
    expect(score.extra).toBeLessThanOrEqual(1);
    expect(recall(score)).toBeGreaterThan(0.9);
    expect(run.levels[0]!.echoDelay).toBe(-1);
    expect(Math.abs(run.levels.at(-1)!.echoDelay - 0.0857)).toBeLessThan(0.003);
  });

  // Before a long delay is proven some echoes get through; a wrong memory must not add to them
  it.each([0.03, 0.06, 0.12])(
    'does no worse for remembering %f s after the sound moved to another speaker',
    (remembered) => {
      const extras = (echoDelay?: number): number =>
        addScores(
          [0, 1, 2, 3, 4, 5].map((k) => solo(0.0857, -8, 0.5, 110 + k, false, echoDelay).score),
        ).extra;
      expect(extras(remembered)).toBeLessThanOrEqual(extras() + 1);
    },
  );

  it('says how much of a recording is its own sound', () => {
    const { run } = solo(0.0857, -12, 0.5, 80, false);
    run.audio.forEach(({ echo }) => {
      expect(echo).toBeGreaterThanOrEqual(0);
      expect(echo).toBeLessThan(0.5);
    });
    const quiet = runListener(
      record(play(createRng(1), 4, 0.4, NAMES), 4, 0.001, createRng(2)),
      RATE,
    );
    expect(quiet.audio.length).toBeGreaterThan(3);
    expect(quiet.audio.every(({ echo }) => echo === 0)).toBe(true);
  });
});

describe('tap-listener worklet: the band carries on after the player', () => {
  // Bass, chords and drums made by the app itself, starting abruptly after a solo of answered taps
  const OBJECT_OF_VOICE: ObjectName[] = ['palmDesk', 'knuckleDesk', 'nail'];
  const ECHOES = [
    { name: '-12 dB, 45 ms, clean', delay: 0.045, gainDb: -12, drive: null },
    { name: '-12 dB, 45 ms, small speaker', delay: 0.045, gainDb: -12, drive: 0.3 },
    { name: '-8 dB, 37 ms, small speaker', delay: 0.037, gainDb: -8, drive: 0.4 },
  ];

  it.each(ECHOES)('ignores it and hears the player: $name', ({ name, delay, gainDb, drive }) => {
    const sampleRate = 44100;
    const session = renderSession({
      piece: 0,
      parts: ['bass', 'chords'],
      sampleRate,
      soloSeconds: 6,
      bandSeconds: 30,
    });
    const { reference, bandAt, seconds } = session;
    const rng = createRng(77);
    const solo = session.solo.map(
      ({ time, voiceId, velocity }): TapEvent => ({
        time,
        velocity: 0.5 * velocity,
        object: OBJECT_OF_VOICE[voiceId]!,
      }),
    );
    const taps: TapEvent[] = [];
    // The band has the first 20 seconds to itself
    for (let at = bandAt + 20; at < seconds - 0.5; at += 0.45 + 0.25 * rng.next()) {
      const object = OBJECT_OF_VOICE[Math.floor(rng.next() * OBJECT_OF_VOICE.length)]!;
      taps.push({ time: at, velocity: 0.2 * Math.pow(3, rng.next()), object });
    }
    const mic = mixTaps([...solo, ...taps], seconds, sampleRate, rng);
    add(
      mic,
      drive === null
        ? plainEcho(reference, sampleRate, delay, gainDb)
        : speakerEcho(reference, sampleRate, { delay, gainDb, drive, seed: 5 }),
    );
    addNoise(mic, 0.0015, sampleRate, rng);

    const { hits } = runListener(mic, sampleRate, { reference });
    const score = scoreHits(
      taps,
      hits.filter((h) => h.time > bandAt - 0.05),
    );
    report(`band, ${name}`, score);
    expect(score.extra).toBeLessThanOrEqual(1);
    expect(recall(score)).toBeGreaterThan(0.9);
  });

  it.each([
    { name: '-6 dB, 30 ms', delay: 0.03, gainDb: -6 },
    { name: '-15 dB, 250 ms', delay: 0.25, gainDb: -15 },
  ])('is not fooled when the mic opens mid-song: $name', ({ name, delay, gainDb }) => {
    const sampleRate = 48000;
    const { reference, seconds } = renderSession({
      piece: 1,
      parts: ['bass', 'chords'],
      sampleRate,
      soloSeconds: 0,
      bandSeconds: 20,
    });
    const rng = createRng(78);
    const taps: TapEvent[] = [];
    for (let at = 10; at < seconds - 0.5; at += 0.6) {
      taps.push({ time: at, velocity: 0.4, object: 'knuckleDesk' });
    }
    const mic = mixTaps(taps, seconds, sampleRate, rng);
    add(mic, plainEcho(reference, sampleRate, delay, gainDb));
    addNoise(mic, 0.0015, sampleRate, rng);
    const score = scoreHits(taps, runListener(mic, sampleRate, { reference }).hits);
    report(`mic opens mid-song, ${name}`, score);
    expect(score.extra).toBeLessThanOrEqual(1);
    expect(recall(score)).toBeGreaterThan(0.9);
  });
});

describe('tap-listener worklet: recordings and messages', () => {
  const taps: TapEvent[] = [
    { time: 0.5, velocity: 0.5, object: 'glass' },
    { time: 0.65, velocity: 0.5, object: 'knuckleDesk' },
    { time: 1.5, velocity: 0.5, object: 'palmDesk' },
  ];
  const mic = record(taps, 2.5, 0.0005, createRng(4));

  it('posts each hit at once and its own sound later', () => {
    const run = runListener(mic, RATE);
    const order = run.types.filter((type) => type !== 'level');
    expect(order.filter((type) => type === 'hit')).toHaveLength(taps.length);
    let waiting = 0;
    for (const type of order) {
      waiting += type === 'hit' ? 1 : -1;
      expect(waiting).toBeGreaterThanOrEqual(0);
    }
    expect(run.hits.map((h) => h.id)).toEqual(run.audio.map((a) => a.id));
    run.audio.forEach((audio, k) => {
      expect(audio.preRoll).toBeCloseTo(0.01, 4);
      expect(audio.sampleRate).toBe(RATE);
      // The samples are the mic's own, from 10 ms before this very tap
      const from = Math.round((run.hits[k]!.time - audio.preRoll) * RATE);
      for (let i = 0; i < audio.length; i += 97) {
        expect(Math.abs(audio.samples[i]! - mic[from + i]!)).toBeLessThan(1e-6);
      }
    });
  });

  it('ends a recording before the next tap, else after 400 ms of ring', () => {
    const { audio, hits } = runListener(mic, RATE);
    const ends = audio.map((a, k) => hits[k]!.time - a.preRoll + a.length / RATE);
    expect(ends[0]!).toBeLessThanOrEqual(hits[1]!.time);
    expect(ends[0]!).toBeGreaterThan(hits[1]!.time - 0.005);
    expect(audio[1]!.length / RATE).toBeCloseTo(0.41, 2);
    expect(audio[2]!.length / RATE).toBeCloseTo(0.41, 2);
  });

  it('hands over what it has of the last tap when stopped', () => {
    const { audio, hits } = runListener(mic, RATE, { stopAt: 1.6 });
    expect(audio).toHaveLength(hits.length);
    expect(audio[2]!.length / RATE).toBeCloseTo(0.11, 2);
  });

  it('reports the level about 20 times a second', () => {
    const { levels } = runListener(mic, RATE);
    expect(levels.length).toBeGreaterThan(45);
    expect(levels.length).toBeLessThan(55);
    for (const { level } of levels) {
      expect(level).toBeGreaterThanOrEqual(0);
      expect(level).toBeLessThanOrEqual(1);
    }
  });

  it('hears lighter taps at a higher sensitivity', () => {
    const rng = createRng(6);
    const faint = play(rng, 8, 0.4, ['knuckleDesk']).map((t) => ({ ...t, velocity: 0.03 }));
    const quiet = record(faint, 8, 0.01, rng);
    const count = (sensitivity: number): number =>
      runListener(quiet, RATE, { sensitivity }).hits.length;
    expect(count(1)).toBeGreaterThan(count(0));
  });
});
