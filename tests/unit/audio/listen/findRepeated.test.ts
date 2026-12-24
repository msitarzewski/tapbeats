import { afterAll, describe, expect, it } from 'vitest';

import { findRepeated } from '@/audio/listen/findRepeated';
import type { Repeated, Shown } from '@/audio/listen/findRepeated';
import { describeBody } from '@/audio/listen/tapFeatures';
import { NO_VOICE, VoiceClassifier } from '@/audio/listen/VoiceClassifier';

import { addNoise, createRng, OBJECTS, renderTap, runListener, strikeAt } from './simulate';

import type { ObjectModel, Rng, WorkletAudio } from './simulate';

const RATE = 48000;
const table: string[] = [];

type Kind = 'hit' | 'rub' | 'release';
interface Heard extends Shown {
  readonly kind: Kind;
  readonly audio: WorkletAudio;
}

type Maker = (rng: Rng) => ObjectModel;
const mug: Maker = (rng) => strikeAt(OBJECTS.mug, rng.next(), 5);
const desk: Maker = (rng) => strikeAt(OBJECTS.knuckleDesk, rng.next(), 5);
/** A button is short and bright, as the friction of a finger is too */
const button = (hz: number, grit: number): Maker => {
  return (rng) => {
    const k = 1 + 0.04 * rng.gauss();
    return {
      name: 'button',
      modes: [
        [hz * k, 0.007, 0.6 + 0.2 * rng.next()],
        [hz * 1.8 * k, 0.005, 1],
      ],
      contact: 0.0003,
      grit,
    };
  };
};
const press = button(1850, 0.3);
const release = button(2900, 0.4);
const SOUNDS = { mug, desk, press };

/** Skin over plastic: hiss that swells and catches, with small cracks where it slips */
function renderRub(level: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.round(RATE * (0.06 + 0.14 * rng.next())));
  const bright = 0.35 + 0.3 * rng.next();
  let low = 0;
  let slow = 0;
  let catching = 1;
  out.forEach((_, i) => {
    const white = rng.gauss();
    low += bright * (white - low);
    slow += 0.05 * (low - slow);
    if (rng.next() < 50 / RATE) catching = 0.4 + 2 * rng.next();
    catching += (1 - catching) * 0.002;
    const swell = Math.sin((Math.PI * i) / out.length) ** 0.7;
    out[i] = level * swell * catching * (low - slow);
  });
  return out;
}

/** One sound made over and over, with a finger rubbing its way there each time */
function perform(make: Maker, times: number, rubLevel: number, seed: number, gap = 0.7): Heard[] {
  const rng = createRng(seed);
  const mic = new Float32Array(Math.round(RATE * (times * gap + 1.6)));
  const starts: { at: number; kind: Kind }[] = [];
  const put = (sound: Float32Array, at: number) => {
    const from = Math.round(at * RATE);
    sound.forEach((x, i) => {
      if (from + i < mic.length) mic[from + i]! += x;
    });
  };
  for (let k = 0; k < times; k++) {
    const at = 0.8 + k * gap + 0.03 * rng.gauss();
    const loud = 0.2 + 0.4 * rng.next();
    const rub = renderRub(loud * rubLevel * (0.6 + 0.8 * rng.next()), rng);
    put(rub, at - rub.length / RATE - 0.02 - 0.12 * rng.next());
    put(renderTap(make(rng), loud, RATE, rng, 0.5), at);
    starts.push({ at, kind: 'hit' });
    if (make === press) {
      const later = at + 0.08 + 0.01 * rng.gauss();
      put(renderTap(release(rng), loud * 0.3, RATE, rng, 0.5), later);
      starts.push({ at: later, kind: 'release' });
    }
  }
  addNoise(mic, 0.0008, RATE, rng);
  const { hits, audio } = runListener(mic, RATE);
  return hits.flatMap((hit) => {
    const own = audio.find((a) => a.id === hit.id);
    if (own === undefined) return [];
    const kind = starts.find((s) => Math.abs(s.at - hit.time) < 0.012)?.kind ?? 'rub';
    const recording = { ...own, samples: own.samples.slice(0, own.length) };
    const { id, time, velocity } = hit;
    const attack = Array.from(hit.attack);
    return [{ id, time, velocity, kind, attack, body: describeBody(recording), audio: recording }];
  });
}

const kindsOf = (shown: readonly Shown[]): Kind[] => shown.map((s) => (s as Heard).kind);
const share = (kinds: readonly Kind[], kind: Kind): number =>
  kinds.filter((k) => k === kind).length / Math.max(1, kinds.length);

/** Play on after the lesson, with everything else ignored: what counts as the instrument? */
function playOn({ takes, around }: Pick<Repeated, 'takes' | 'around'>, heard: readonly Heard[]) {
  const c = new VoiceClassifier();
  const id = c.newId();
  c.teach([{ voiceId: id, takes: takes.slice(-16), around: around.slice(-16) }], true);
  const answered: Heard[] = [];
  const counted = heard.filter((h, i) => {
    if (c.classify(i, Float32Array.from(h.attack)).voiceId === id) answered.push(h);
    const { voiceId } = c.learn(i, { ...h.audio, id: i });
    expect([id, NO_VOICE]).toContain(voiceId);
    return voiceId === id;
  });
  const of = (xs: readonly Heard[], is: boolean) =>
    xs.filter((h) => (h.kind === 'hit') === is).length;
  return {
    hits: of(counted, true),
    noises: of(counted, false),
    allHits: of(heard, true),
    allNoises: of(heard, false),
    hitsAnswered: of(answered, true),
    noisesAnswered: of(answered, false),
  };
}

afterAll(() => {
  console.log(`Finding the sound among the rubbing\n${table.join('\n')}`);
});

describe('findRepeated', () => {
  const total = {
    hits: 0,
    noises: 0,
    allHits: 0,
    allNoises: 0,
    hitsAnswered: 0,
    noisesAnswered: 0,
  };
  const before = { ...total };
  const tally = (into: typeof total, x: typeof total) => {
    for (const key of Object.keys(into) as (keyof typeof total)[]) into[key] += x[key];
  };

  it.each(Object.entries(SOUNDS))('learns %s, not the finger on its way there', (name, make) => {
    for (const rubLevel of [0.15, 0.4]) {
      for (const seed of [1, 2, 3]) {
        const heard = perform(make, 7, rubLevel, seed);
        const found = findRepeated(heard);
        const later = perform(make, 16, rubLevel, seed + 50, 0.5);
        const after = playOn(found, later);
        tally(total, after);
        tally(before, playOn({ takes: heard, around: [] }, later));
        const kinds = kindsOf(heard);
        table.push(
          `${name} rub ${String(rubLevel)}: heard ${String(kinds.length)} (${String(kinds.filter((k) => k !== 'hit').length)} noise), ` +
            `takes ${kindsOf(found.takes)
              .map((k) => k[0])
              .join('')}, around ${kindsOf(found.around)
              .map((k) => k[0])
              .join('')}, unsure ${kindsOf(found.unsure)
              .map((k) => k[0])
              .join('')}, ` +
            `then hits ${String(after.hits)}/${String(after.allHits)}, noises ${String(after.noises)}/${String(after.allNoises)}`,
        );
        expect(share(kindsOf(found.takes), 'hit')).toBeGreaterThan(0.8);
        expect(kindsOf(found.around)).not.toContain('hit');
      }
    }
  });

  it('then hears the sound and lets the rubbing pass', () => {
    const show = (x: typeof total) =>
      `hits ${String(x.hits)}/${String(x.allHits)}, noises taken for it ${String(x.noises)}/${String(x.allNoises)}; ` +
      `answered at once: hits ${String(x.hitsAnswered)}, noises ${String(x.noisesAnswered)}`;
    table.push(`all: ${show(total)}`, `with every noise as an example: ${show(before)}`);
    expect(total.hits / total.allHits).toBeGreaterThan(0.9);
    expect(total.noises).toBeLessThan(before.noises / 10);
  });
});
