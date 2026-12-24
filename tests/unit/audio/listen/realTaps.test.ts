import { describe, expect, it } from 'vitest';

import { findRepeated } from '@/audio/listen/findRepeated';
import { isOwnEcho, mayBeAnswer } from '@/audio/listen/tapFeatures';
import { NO_VOICE, VoiceClassifier } from '@/audio/listen/VoiceClassifier';

import recording from '../../../fixtures/real-taps.txt?raw';

/** What the app measured of 73 seconds of real mouth pops, clicks and controller taps */
interface Tap {
  readonly time: number;
  readonly velocity: number;
  readonly echo: number;
  readonly attack: number[];
  readonly body: number[];
}

const unpack = (hex: string): number[] =>
  (hex.match(/../g) ?? []).map((byte) => (parseInt(byte, 16) - 128) / 127);

const TAPS: readonly Tap[] = recording
  .trim()
  .split('\n')
  .map((line) => {
    const c = line.split(' ');
    return {
      time: Number(c[0]) / 1000,
      velocity: Number(c[1]),
      echo: Number(c[6]),
      attack: unpack(c[7] ?? ''),
      body: unpack(c[8] ?? ''),
    };
  });

/** Stretches in which the player clearly kept to one sound, in seconds */
const RUNS = {
  a: [0, 1.5],
  b: [19.7, 27.8],
  c: [28.1, 33],
  d: [33.9, 38.3],
  e: [39, 43.4],
  f: [49, 55.2],
} as const;

const isIn = (tap: Tap, [from, to]: readonly [number, number]): boolean =>
  tap.time >= from && tap.time <= to;
const buriedShare = (levels: readonly number[]): number =>
  levels.filter((x) => x < 0).length / levels.length;
const isReadable = (tap: Tap): boolean =>
  buriedShare(tap.attack.slice(0, 12)) <= 0.5 && buriedShare(tap.body) <= 0.5;

/** Teach one run, then play everything: which taps does the taught sound claim? */
function claims(run: readonly [number, number]) {
  const classifier = new VoiceClassifier();
  const id = classifier.newId();
  const own = TAPS.filter((t) => isIn(t, run) && t.echo <= 0.25 && isReadable(t));
  // Every other one is an example, so that the rest can show whether it is known again
  const takes = own.filter((_, i) => i % 2 === 0).slice(0, 16);
  classifier.teach([{ voiceId: id, takes }], false);
  const claimed = TAPS.filter((tap, i) => {
    classifier.classify(i, Float32Array.from(tap.attack));
    return classifier.learnBody(i, tap.body, tap.echo).voiceId === id;
  });
  const fresh = own.filter((t) => !takes.includes(t));
  return {
    known: fresh.filter((t) => claimed.includes(t)).length,
    fresh: fresh.length,
    unreadable: claimed.filter((t) => !isIn(t, run) && !isReadable(t)).length,
    others: claimed.filter((t) => !isIn(t, run) && isReadable(t)).length,
  };
}

/** Everything in order, as a session does it: the sound each tap counted as, then and in the end */
function perform(width: number) {
  const classifier = new VoiceClassifier();
  const settled = new Set<number>();
  const divide = () => classifier.divide({ width, most: 6, clear: 1.4 * width, settled });
  const soundOf = (voice: number): number => {
    const group = divide().find((g) => g.voiceIds.includes(voice) || g.guests.includes(voice));
    return group?.voiceIds[0] ?? NO_VOICE;
  };
  const voices = TAPS.map((tap, i) => {
    classifier.classify(i, Float32Array.from(tap.attack));
    const voice = classifier.learnBody(i, tap.body, tap.echo).voiceId;
    for (const { voiceIds } of divide()) for (const id of voiceIds) settled.add(id);
    return voice;
  });
  return voices.map(soundOf);
}

/** The sound most taps of a run count as, and how many of them do */
function main(run: readonly [number, number], sounds: readonly number[]) {
  const own = sounds.filter((_, i) =>
    TAPS.some((t, j) => j === i && isIn(t, run) && isReadable(t)),
  );
  const count = (sound: number) => own.filter((s) => s === sound).length;
  const [sound = NO_VOICE] = [...new Set(own)].sort((a, b) => count(b) - count(a));
  return { sound, share: count(sound) / own.length };
}

describe('real taps', () => {
  it.each(Object.entries(RUNS))('a taught sound knows itself and little else: %s', (name, run) => {
    const { known, fresh, unreadable, others } = claims(run);
    expect(known).toBe(fresh);
    expect(unreadable).toBeLessThanOrEqual(20);
    // Run a is three loose examples, and other runs may well be the same object
    expect(others).toBeLessThanOrEqual(name === 'a' ? 46 : 12);
  });

  it.each(Object.entries(RUNS))('finds one sound in a steady run: %s', (name, run) => {
    const own = TAPS.flatMap((t, id) => (isIn(t, run) && t.echo <= 0.25 ? [{ ...t, id }] : []));
    const { takes } = findRepeated(own);
    // Run a is six rushed taps, not a lesson
    expect(takes.length / own.length).toBeGreaterThan(name === 'a' ? 0.45 : 0.6);
  });

  it('keeps every steady run in one sound, and four sounds apart, by default', () => {
    const sounds = perform(1.05);
    const mains = Object.values(RUNS).map((run) => main(run, sounds));
    for (const { share } of mains) expect(share).toBeGreaterThan(0.95);
    expect(new Set(mains.map((m) => m.sound)).size).toBe(4);
  });

  it('hears its own answers for what they are', () => {
    const own = TAPS.filter(
      (tap, i) => mayBeAnswer(tap, tap.attack, TAPS.slice(0, i)) && isOwnEcho(tap.echo),
    );
    expect(own.map((t) => t.time)).toEqual([
      19.254, 23.848, 48.218, 50.418, 51.7, 51.968, 52.792, 53.631,
    ]);
  });
});
