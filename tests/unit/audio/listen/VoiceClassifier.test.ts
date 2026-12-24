import { afterAll, describe, expect, it } from 'vitest';

import { VoiceClassifier } from '@/audio/listen/VoiceClassifier';

import {
  addNoise,
  createRng,
  mixTaps,
  OBJECTS,
  renderTap,
  runListener,
  strikeAt,
} from './simulate';

import type { ObjectName, TapEvent } from './simulate';

const RATE = 48000;
const NAMES = Object.keys(OBJECTS) as ObjectName[];
const table: string[] = [];

interface Result {
  taps: number;
  /** Share of taps in the voice that holds most taps of their object */
  instant: number;
  final: number;
  voices: number;
  /** Most common voice of each object */
  main: Map<ObjectName, number>;
}

/** Plays taps with 20 dB of dynamics through the real worklet into a classifier */
function listenTo(
  objects: readonly ObjectName[],
  gap: number,
  noise: number,
  seed: number,
): Result {
  const rng = createRng(seed);
  const taps: TapEvent[] = [];
  for (let at = 0.4; at < 12; at += gap * (1 + 0.1 * rng.gauss())) {
    const object = objects[Math.floor(rng.next() * objects.length)]!;
    taps.push({ time: at, velocity: 0.06 * Math.pow(10, rng.next()), object });
  }
  const mic = mixTaps(taps, 13, RATE, rng);
  addNoise(mic, noise, RATE, rng);
  const { hits, audio } = runListener(mic, RATE);

  const classifier = new VoiceClassifier();
  const truth = new Map<number, ObjectName>();
  const instant = new Map<number, number>();
  const final = new Map<number, number>();
  const events = [
    ...hits.map((hit) => ({
      at: hit.postedAt,
      run: () => {
        const tap = taps.find((t) => Math.abs(t.time - hit.time) < 0.012);
        if (tap !== undefined) truth.set(hit.id, tap.object);
        instant.set(hit.id, classifier.classify(hit.id, hit.attack).voiceId);
      },
    })),
    ...audio.map((a) => ({
      at: hits.find((h) => h.id === a.id)!.time - a.preRoll + a.length / RATE,
      run: () => {
        const samples = a.samples.slice(0, a.length);
        final.set(a.id, classifier.learn(a.id, { ...a, samples }).voiceId);
      },
    })),
  ].sort((a, b) => a.at - b.at);
  for (const event of events) event.run();

  const main = new Map<ObjectName, number>();
  for (const object of objects) {
    const counts = new Map<number, number>();
    for (const [id, o] of truth) {
      const voice = final.get(id);
      if (o === object && voice !== undefined) counts.set(voice, (counts.get(voice) ?? 0) + 1);
    }
    main.set(object, [...counts].sort((a, b) => b[1] - a[1])[0]![0]);
  }
  const share = (answers: Map<number, number>): number => {
    const right = [...truth].filter(([id, object]) => answers.get(id) === main.get(object));
    return right.length / truth.size;
  };
  return {
    taps: truth.size,
    instant: share(instant),
    final: share(final),
    voices: new Set(final.values()).size,
    main,
  };
}

function report(name: string, results: readonly Result[], objects: number): number {
  const taps = results.reduce((sum, r) => sum + r.taps, 0);
  const mean = (of: (r: Result) => number): number =>
    results.reduce((sum, r) => sum + of(r) * r.taps, 0) / taps;
  const extra = results.filter((r) => r.voices > objects).length;
  const joined = results.filter((r) => new Set(r.main.values()).size < objects).length;
  table.push(
    `${name.padEnd(26)}  taps ${String(taps).padEnd(5)} instant ${mean((r) => r.instant).toFixed(3)}` +
      `  final ${mean((r) => r.final).toFixed(3)}  runs with a stray extra voice ` +
      `${String(extra)}/${String(results.length)}  runs with two objects joined ` +
      `${String(joined)}/${String(results.length)}`,
  );
  return mean((r) => r.final);
}

afterAll(() => {
  console.log(`VoiceClassifier, 20 dB of dynamics\n${table.join('\n')}`);
});

describe('VoiceClassifier on simulated objects', () => {
  it('keeps one object one voice, soft or loud', () => {
    const results = NAMES.flatMap((n) => [21, 22].map((seed) => listenTo([n], 0.3, 0.001, seed)));
    expect(report('one object', results, 1)).toBeGreaterThan(0.97);
  });

  it('never merges a knuckle with a palm', () => {
    const results = [21, 22, 23, 24].map((seed) =>
      listenTo(['knuckleDesk', 'palmDesk'], 0.25, 0.001, seed),
    );
    expect(report('knuckle and palm', results, 2)).toBeGreaterThan(0.97);
    for (const { main } of results) {
      expect(main.get('knuckleDesk')).not.toBe(main.get('palmDesk'));
    }
  });

  it('tells any two objects apart', () => {
    const results = NAMES.flatMap((a, i) =>
      NAMES.slice(i + 1).map((b, k) => listenTo([a, b], 0.25, 0.001, 40 + i * 7 + k)),
    );
    expect(report('all 21 pairs', results, 2)).toBeGreaterThan(0.96);
  });

  it('tells five objects apart', () => {
    const five: ObjectName[] = ['knuckleDesk', 'palmDesk', 'glass', 'nail', 'box'];
    const results = [21, 22, 23].map((seed) => listenTo(five, 0.25, 0.002, seed));
    expect(report('five objects', results, 5)).toBeGreaterThan(0.9);
  });
});

/** Taps all over some objects, then the sounds a player would see at a given width */
function wander(objects: readonly ObjectName[], seed: number, width: number) {
  const rng = createRng(seed);
  const mic = new Float32Array(RATE * 13);
  const taps: { time: number; object: ObjectName }[] = [];
  for (let time = 0.4; time < 12; time += 0.45) {
    const object = objects[taps.length % objects.length]!;
    const struck = strikeAt(OBJECTS[object], rng.next(), seed);
    const sound = renderTap(struck, 0.15 + 0.4 * rng.next(), RATE, rng, 0.8);
    const start = Math.round(time * RATE);
    sound.forEach((x, i) => {
      if (start + i < mic.length) mic[start + i]! += x;
    });
    taps.push({ time, object });
  }
  addNoise(mic, 0.001, RATE, rng);
  const { hits, audio } = runListener(mic, RATE);
  const classifier = new VoiceClassifier();
  const answers = hits.map((hit) => {
    classifier.classify(hit.id, hit.attack);
    const a = audio.find((x) => x.id === hit.id)!;
    const samples = a.samples.slice(0, a.length);
    const { voiceId } = classifier.learn(hit.id, { ...a, samples });
    return { voiceId, object: taps.find((t) => Math.abs(t.time - hit.time) < 0.02)?.object };
  });
  const groups = classifier.groups(width, 6);
  const soundOf = (voiceId: number) => groups.findIndex((g) => g.includes(voiceId));
  const used = new Map<string, Set<number>>();
  for (const { voiceId, object } of answers) {
    if (object === undefined) continue;
    used.set(object, (used.get(object) ?? new Set()).add(soundOf(voiceId)));
  }
  const sets = [...used.values()];
  const all = new Set(sets.flatMap((s) => [...s]));
  return {
    voices: classifier.state.voices.length,
    sounds: all.size,
    mixed: sets.reduce((n, s) => n + s.size, 0) > all.size,
  };
}

describe('tapping all over an object', () => {
  const DEFAULT_WIDTH = 1.05;

  it('is one sound by default', () => {
    const runs = NAMES.flatMap((n) => [31, 32, 33].map((seed) => wander([n], seed, DEFAULT_WIDTH)));
    const one = runs.filter((r) => r.sounds === 1).length;
    const before = runs.filter((r) => r.voices === 1).length;
    table.push(
      `all over one object: one sound in ${String(one)}/${String(runs.length)} (ungrouped ${String(before)})`,
    );
    expect(one / runs.length).toBeGreaterThan(0.9);
  });

  it('is still told apart from another object', () => {
    const pairs = [
      ['knuckleDesk', 'mug'],
      ['palmDesk', 'nail'],
      ['knuckleDesk', 'glass'],
      ['box', 'mug'],
      ['palmDesk', 'lamp'],
      ['knuckleDesk', 'palmDesk'],
    ] as const;
    const runs = pairs.flatMap((p) => [31, 32].map((seed) => wander(p, seed, DEFAULT_WIDTH)));
    const right = runs.filter((r) => r.sounds === 2 && !r.mixed).length;
    const mixed = runs.filter((r) => r.mixed).length;
    table.push(
      `all over two objects: exactly two in ${String(right)}/${String(runs.length)}, mixed up ${String(mixed)}`,
    );
    expect(right / runs.length).toBeGreaterThan(0.7);
  });
});

describe('VoiceClassifier', () => {
  const LOW = Float32Array.from([1, 0.8, 0.4, 0.1, 0, 0, 0, 0, 0, 0, 0, 0, 0.3, 0.4]);
  const HIGH = Float32Array.from([0, 0, 0, 0, 0, 0, 0.2, 0.5, 0.9, 1, 0.8, 0.5, 0.7, 0.2]);

  function tone(id: number, hz: number, gain = 0.5): Parameters<VoiceClassifier['learn']>[1] {
    const samples = new Float32Array(9600);
    for (let i = 480; i < samples.length; i++) {
      const t = (i - 480) / RATE;
      samples[i] = gain * Math.exp(-t / 0.05) * Math.sin(2 * Math.PI * hz * t);
    }
    return { id, samples, preRoll: 0.01, sampleRate: RATE };
  }

  it('founds a voice for the first tap and knows it again', () => {
    const c = new VoiceClassifier();
    expect(c.classify(1, LOW)).toMatchObject({ voiceId: 0, isNew: true });
    const again = c.classify(2, LOW);
    expect(again).toMatchObject({ voiceId: 0, isNew: false });
    expect(again.confidence).toBeGreaterThan(0.8);
    expect(c.classify(3, HIGH)).toMatchObject({ voiceId: 1, isNew: true });
  });

  it('corrects an instant guess once it hears the recording', () => {
    const c = new VoiceClassifier();
    c.classify(1, LOW);
    expect(c.learn(1, tone(1, 150))).toEqual({ voiceId: 0, changed: false });
    c.classify(2, HIGH);
    expect(c.learn(2, tone(2, 4000))).toEqual({ voiceId: 1, changed: false });
    // The attack says low, the recording is unmistakably the high one
    expect(c.classify(3, LOW).voiceId).toBe(0);
    expect(c.learn(3, tone(3, 4000))).toEqual({ voiceId: 1, changed: true });
  });

  it('ignores loudness', () => {
    const c = new VoiceClassifier();
    c.classify(1, LOW);
    c.learn(1, tone(1, 150, 0.9));
    c.classify(2, LOW);
    expect(c.learn(2, tone(2, 150, 0.009))).toEqual({ voiceId: 0, changed: false });
  });

  it('never makes more than six voices', () => {
    const c = new VoiceClassifier(6);
    const ids = [100, 220, 480, 1000, 2100, 4400, 9000, 300, 6000].map((hz, i) => {
      const attack = new Float32Array(14);
      attack[i] = 1;
      c.classify(i, attack);
      return c.learn(i, tone(i, hz)).voiceId;
    });
    expect(new Set(ids).size).toBe(6);
  });

  /** Six voices, each with a recording */
  function full(): VoiceClassifier {
    const c = new VoiceClassifier(6);
    [100, 220, 480, 1000, 2100, 9000].forEach((hz, i) => {
      const attack = new Float32Array(14);
      attack[i * 2] = 1;
      c.classify(i, attack);
      c.learn(i, tone(i, hz));
    });
    expect(c.state.voices).toHaveLength(6);
    return c;
  }

  /** Something loud dies away as the tap begins: nothing of the tap can be heard */
  function buriedTone(id: number): Parameters<VoiceClassifier['learn']>[1] {
    const rng = createRng(id);
    return {
      ...tone(id, 500),
      samples: new Float32Array(9600).map((_, i) => (i < 480 ? 0.3 : 0.01) * rng.gauss()),
    };
  }

  const BURIED = new Float32Array(14).fill(-0.5);

  it('gives a tap that is wholly buried to the latest voice, and learns nothing from it', () => {
    const c = full();
    c.classify(50, Float32Array.from([1, ...new Array<number>(13).fill(0)]));
    c.learn(50, tone(50, 100));
    const before = c.state;
    for (let id = 100; id < 120; id++) {
      expect(c.classify(id, BURIED)).toMatchObject({ voiceId: 0, isNew: false });
      expect(c.learn(id, buriedTone(id))).toEqual({ voiceId: 0, changed: false });
    }
    expect(c.state).toEqual(before);
  });

  it('keeps to six voices when buried taps have no guess to fall back on', () => {
    const c = full();
    expect(c.learn(999, buriedTone(999)).voiceId).toBe(5);
    expect(c.state.voices).toHaveLength(6);

    // After loading a piece there are no voices, but their ids are taken
    c.restore({ nextId: 4, voices: [] });
    expect(c.classify(1, BURIED)).toMatchObject({ voiceId: 4, isNew: true });
    expect(c.classify(2, BURIED)).toMatchObject({ voiceId: 4, isNew: false });
    expect(c.state.voices).toHaveLength(1);
  });

  it('neither learns nor makes a voice from a recording that holds the app itself', () => {
    const c = new VoiceClassifier();
    c.classify(1, LOW);
    c.learn(1, tone(1, 150));
    c.classify(2, LOW);
    const before = c.state;
    expect(c.learn(2, { ...tone(2, 4000), echo: 0.6 })).toEqual({ voiceId: 0, changed: false });
    expect(c.state).toEqual(before);
    // Cleanly recorded, the same sound is a voice of its own
    c.classify(3, LOW);
    expect(c.learn(3, { ...tone(3, 4000), echo: 0.05 })).toEqual({ voiceId: 1, changed: true });
  });

  it('groups voices more coarsely the wider a sound may be', () => {
    const c = full();
    const count = (width: number, most = 6) => c.groups(width, most).length;
    expect(count(0)).toBe(6);
    expect(count(100)).toBe(1);
    expect(count(0, 3)).toBe(3);
    const counts = [0, 0.8, 1.2, 1.6, 2, 2.4, 3].map((w) => count(w));
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
  });

  it('never rearranges sounds that are fixed', () => {
    const c = full();
    const fixed = new Map([
      [0, 0],
      [5, 0],
      [1, 1],
    ]);
    const tight = c.groups(0, 6, fixed);
    expect(tight).toContainEqual([0, 5]);
    expect(tight).toContainEqual([1]);
    const wide = c.groups(100, 1, fixed);
    expect(wide).toHaveLength(2);
    expect(wide.find((g) => g.includes(0))).toContain(5);
    expect(wide.find((g) => g.includes(0))).not.toContain(1);
  });

  it('merges voices on request, including taps still waiting for their recording', () => {
    const c = new VoiceClassifier();
    c.classify(1, LOW);
    c.learn(1, tone(1, 150));
    c.classify(2, HIGH);
    c.merge(0, 1);
    expect(c.state.voices.map((v) => v.id)).toEqual([0]);
    expect(c.learn(2, tone(2, 150))).toEqual({ voiceId: 0, changed: false });
  });

  it('survives a trip through JSON', () => {
    const c = new VoiceClassifier();
    c.classify(1, LOW);
    c.learn(1, tone(1, 150));
    c.classify(2, HIGH);
    c.learn(2, tone(2, 4000));
    const copy = new VoiceClassifier();
    copy.restore(JSON.parse(JSON.stringify(c.state)) as typeof c.state);
    expect(copy.classify(3, HIGH)).toEqual(c.classify(3, HIGH));
    expect(copy.state).toEqual(c.state);
  });

  it('starts over after reset', () => {
    const c = new VoiceClassifier();
    c.classify(1, LOW);
    c.reset();
    expect(c.state).toEqual({ nextId: 0, voices: [] });
    expect(c.classify(2, HIGH)).toMatchObject({ voiceId: 0, isNew: true });
  });
});
