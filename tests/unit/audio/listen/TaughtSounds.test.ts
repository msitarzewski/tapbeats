import { afterAll, describe, expect, it } from 'vitest';

import { describeBody } from '@/audio/listen/tapFeatures';
import { areAlike } from '@/audio/listen/TaughtSounds';
import type { Take } from '@/audio/listen/TaughtSounds';
import { NO_VOICE, VoiceClassifier } from '@/audio/listen/VoiceClassifier';

import { addNoise, createRng, OBJECTS, renderTap, runListener, strikeAt } from './simulate';

import type { ObjectModel, Rng, WorkletAudio, WorkletHit } from './simulate';

const RATE = 48000;
const table: string[] = [];

interface Heard {
  readonly hit: WorkletHit;
  readonly audio: WorkletAudio;
}

/** A mouth is never the same shape twice: pitch, brightness and breath all wander */
function mouth(hz: number, breath: number): (rng: Rng) => ObjectModel {
  return (rng) => {
    const pitch = hz * Math.pow(2, rng.gauss() * 0.16);
    const second = pitch * (2.4 + 0.25 * rng.gauss());
    return {
      name: 'mouth',
      modes: [
        [pitch, 0.012 + 0.004 * rng.next(), 1],
        [second, 0.006, 0.25 + 0.4 * rng.next()],
        [second * 1.7, 0.004, 0.1 + 0.2 * rng.next()],
      ],
      contact: 0.0006 + 0.0006 * rng.next(),
      grit: breath * (0.6 + 0.8 * rng.next()),
    };
  };
}

const pop = mouth(620, 0.15);
const click = mouth(2300, 0.35);
const desk = (rng: Rng) => strikeAt(OBJECTS.knuckleDesk, rng.next(), 5);
const mug = (rng: Rng) => strikeAt(OBJECTS.mug, rng.next(), 5);
const glass = (rng: Rng) => strikeAt(OBJECTS.glass, rng.next(), 5);
const palm = (rng: Rng) => strikeAt(OBJECTS.palmDesk, rng.next(), 5);

/** Makes a sound over and over and hears it through the real worklet */
function hear(make: (rng: Rng) => ObjectModel, times: number, seed: number): Heard[] {
  const rng = createRng(seed);
  const mic = new Float32Array(Math.round(RATE * (times * 0.4 + 1.2)));
  for (let k = 0; k < times; k++) {
    const sound = renderTap(make(rng), 0.12 + 0.5 * rng.next(), RATE, rng, 0.5);
    const start = Math.round((0.4 + k * 0.4) * RATE);
    sound.forEach((x, i) => {
      if (start + i < mic.length) mic[start + i]! += x;
    });
  }
  addNoise(mic, 0.001, RATE, rng);
  const { hits, audio } = runListener(mic, RATE);
  return hits.flatMap((hit) => {
    const own = audio.find((a) => a.id === hit.id);
    if (own === undefined) return [];
    return [{ hit, audio: { ...own, samples: own.samples.slice(0, own.length) } }];
  });
}

const toTakes = (heard: readonly Heard[]): Take[] =>
  heard.map(({ hit, audio }) => ({ attack: Array.from(hit.attack), body: describeBody(audio) }));

let nextId = 0;
function answer(c: VoiceClassifier, { hit, audio }: Heard): { instant: number; final: number } {
  const id = nextId++;
  const instant = c.classify(id, hit.attack).voiceId;
  return { instant, final: c.learn(id, audio).voiceId };
}

afterAll(() => {
  console.log(`Taught sounds\n${table.join('\n')}`);
});

describe('taught sounds', () => {
  it('recognises a mouth pop that is different every time', () => {
    let right = 0;
    let instant = 0;
    let total = 0;
    let untaught = 0;
    const seeds = [1, 2, 3, 4];
    for (const seed of seeds) {
      const c = new VoiceClassifier();
      const id = c.newId();
      c.teach([{ voiceId: id, takes: toTakes(hear(pop, 8, seed)) }], false);
      const plain = new VoiceClassifier();
      const heard = hear(pop, 20, seed + 100);
      const answers = heard.map((h) => answer(c, h));
      right += answers.filter((a) => a.final === id).length;
      instant += answers.filter((a) => a.instant === id).length;
      total += heard.length;
      for (const h of heard) answer(plain, h);
      untaught += plain.groups(1.05, 6).length;
    }
    table.push(
      `pop, taught 8 times: final ${String(right)}/${String(total)}, instant ${String(instant)}` +
        `; untaught it becomes ${String(untaught / seeds.length)} sounds on average`,
    );
    expect(right / total).toBeGreaterThan(0.9);
  });

  it('tells taught sounds from each other', () => {
    const makers = [pop, click, desk, mug];
    const c = new VoiceClassifier();
    const ids = makers.map(() => c.newId());
    c.teach(
      makers.map((make, i) => ({ voiceId: ids[i]!, takes: toTakes(hear(make, 8, 10 + i)) })),
      false,
    );
    let right = 0;
    let wrong = 0;
    let total = 0;
    makers.forEach((make, i) => {
      for (const h of hear(make, 24, 60 + i)) {
        const { final } = answer(c, h);
        total++;
        if (final === ids[i]) right++;
        else if (ids.includes(final)) wrong++;
      }
    });
    table.push(`four taught: right ${String(right)}/${String(total)}, mixed up ${String(wrong)}`);
    expect(right / total).toBeGreaterThan(0.9);
    expect(wrong / total).toBeLessThan(0.03);
  });

  it('leaves other sounds alone, or ignores them when only taught sounds count', () => {
    const takes = [toTakes(hear(pop, 8, 31)), toTakes(hear(mug, 8, 32))];
    let stolen = 0;
    let total = 0;
    for (const only of [false, true]) {
      const c = new VoiceClassifier();
      const sounds = takes.map((t) => ({ voiceId: c.newId(), takes: t }));
      c.teach(sounds, only);
      for (const make of [palm, glass, desk]) {
        for (const h of hear(make, 16, 33)) {
          const { final } = answer(c, h);
          total++;
          if (final === 0 || final === 1) stolen++;
          else if (only) expect(final).toBe(NO_VOICE);
          else expect(final).toBeGreaterThan(1);
        }
      }
      expect(c.state.voices.length > 0).toBe(!only);
    }
    table.push(`other objects taken for a taught sound: ${String(stolen)}/${String(total)}`);
    // All of them a ringing glass taken for a mug, its nearest relative here
    expect(stolen / total).toBeLessThan(0.1);
  });

  it('stops taking a glass for a mug once the glass is taught too', () => {
    const c = new VoiceClassifier();
    const ids = [mug, glass].map(() => c.newId());
    c.teach(
      [mug, glass].map((make, i) => ({ voiceId: ids[i]!, takes: toTakes(hear(make, 8, 32 + i)) })),
      false,
    );
    const answers = [33, 71, 72].flatMap((seed) => hear(glass, 16, seed).map((h) => answer(c, h)));
    const right = answers.filter((a) => a.final === ids[1]).length;
    const asMug = answers.filter((a) => a.final === ids[0]).length;
    table.push(
      `glass, with mug and glass taught: right ${String(right)}/${String(answers.length)}, ` +
        `taken for the mug ${String(asMug)}`,
    );
    expect(asMug / answers.length).toBeLessThan(0.05);
  });

  it('notices when two sounds are too alike to tell apart', () => {
    const [a, b, c] = [hear(mug, 8, 41), hear(mug, 8, 42), hear(palm, 8, 43)].map(toTakes);
    expect(areAlike(a!, b!)).toBe(true);
    expect(areAlike(a!, c!)).toBe(false);
    expect(areAlike(toTakes(hear(pop, 8, 44)), toTakes(hear(click, 8, 45)))).toBe(false);
  });
});
