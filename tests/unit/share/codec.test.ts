import { describe, expect, it } from 'vitest';

import { arrange } from '@/audio/band/arrange';
import {
  canonicalPiece,
  cleanTitle,
  decodePiece,
  encodePiece,
  MAX_HITS,
  MAX_TITLE_LENGTH,
  MAX_VOICES,
} from '@/share/codec';
import { MAX_MODES } from '@/types/resonance';
import type { LoopHit, Piece } from '@/types/resonance';

import { KIT, makeVoice, randomLoop, testRandom } from '../audio/band/grooves';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function makePiece(over: Partial<Piece> = {}, hitCount = 32): Piece {
  const random = testRandom(5);
  const hits: LoopHit[] = Array.from({ length: hitCount }, (_, i) => {
    const grid = (i * 8) / hitCount;
    return {
      grid,
      beat: Math.max(0, grid + (random() - 0.5) * 0.08),
      voiceId: i % 3,
      velocity: random(),
    };
  });
  return {
    title: 'My desk',
    voices: KIT,
    loop: { bpm: 120, beats: 8, swing: 0.58, hits },
    tightness: 0.4,
    band: { parts: ['bass', 'chords', 'lead'], seed: 0xdeadbeef },
    ...over,
  };
}

const fromText = (text: string): number[] =>
  Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
const toText = (bytes: number[]): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** Everything a consumer may rely on without checking */
function expectSafe(piece: Piece): void {
  expect(Array.from(piece.title).length).toBeLessThanOrEqual(MAX_TITLE_LENGTH);
  expect(piece.voices.length).toBeLessThanOrEqual(MAX_VOICES);
  expect(piece.loop.hits.length).toBeLessThanOrEqual(MAX_HITS);
  expect([2, 4, 8, 16]).toContain(piece.loop.beats);
  const ids = piece.voices.map((voice) => voice.id);
  expect(new Set(ids).size).toBe(ids.length);
  const within = (value: number, low: number, high: number): void => {
    if (!(value >= low && value <= high)) expect.fail(`${String(value)} is out of range`);
  };
  within(piece.loop.bpm, 30, 358);
  within(piece.loop.swing, 0.5, 0.75);
  within(piece.tightness, 0, 1);
  for (const { body } of piece.voices) {
    expect(body.modes.length).toBeLessThanOrEqual(MAX_MODES);
    for (const mode of body.modes) {
      within(mode.freq, 20, 20480);
      within(mode.decay, 0.001, 10);
      within(mode.amp, 0, 1);
      within(mode.phase, -Math.PI, Math.PI);
    }
    within(body.noise.level, 0, 3);
    within(body.material.confidence, 0, 1);
  }
  for (const hit of piece.loop.hits) {
    within(hit.beat, 0, piece.loop.beats - 1e-9);
    within(hit.grid, 0, piece.loop.beats);
    within(hit.velocity, 0, 1);
    if (!ids.includes(hit.voiceId)) expect.fail('hit without a voice');
  }
}

describe('piece codec', () => {
  it('fits a full piece well inside 600 URL-safe characters', () => {
    const text = encodePiece(makePiece());
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(text.length).toBeLessThan(450);
  });

  it('round-trips within what an ear can tell', () => {
    const piece = makePiece();
    const back = decodePiece(encodePiece(piece));
    expect(back).not.toBeNull();
    if (back === null) return;
    expectSafe(back);
    expect(back.title).toBe(piece.title);
    expect(back.band).toEqual(piece.band);
    expect(back.tightness).toBeCloseTo(0.4, 9);
    expect(back.loop.swing).toBeCloseTo(0.58, 9);
    back.voices.forEach((voice, v) => {
      const original = piece.voices[v]!;
      expect(voice.id).toBe(original.id);
      expect(voice.role).toBe(original.role);
      expect(voice.body.material.kind).toBe(original.body.material.kind);
      voice.body.modes.forEach((mode, m) => {
        const was = original.body.modes[m]!;
        expect(Math.abs(mode.freq / was.freq - 1)).toBeLessThan(0.005);
        expect(Math.abs(mode.decay / was.decay - 1)).toBeLessThan(0.04);
        expect(Math.abs(20 * Math.log10(mode.amp / was.amp))).toBeLessThan(0.26);
        expect(Math.cos(mode.phase - was.phase)).toBeGreaterThan(0.99);
      });
    });
    const seconds = (beat: number, bpm: number): number => (beat * 60) / bpm;
    back.loop.hits.forEach((hit, i) => {
      const was = piece.loop.hits[i]!;
      const error = seconds(hit.beat, back.loop.bpm) - seconds(was.beat, piece.loop.bpm);
      expect(Math.abs(error)).toBeLessThan(0.002);
      expect(hit.grid).toBeCloseTo(was.grid, 9);
      expect(Math.abs(hit.velocity - was.velocity)).toBeLessThan(0.01);
    });
  });

  it('carries contact noise louder than the modes, and clamps beyond 3', () => {
    const levelAfter = (level: number): number => {
      const first = KIT[0]!;
      const body = { ...first.body, noise: { ...first.body.noise, level } };
      const back = decodePiece(encodePiece(makePiece({ voices: [{ ...first, body }] })));
      expect(back).not.toBeNull();
      if (back !== null) expectSafe(back);
      return back?.voices[0]?.body.noise.level ?? NaN;
    };
    for (let level = 0.1; level <= 3; level += 0.0137) {
      expect(Math.abs(20 * Math.log10(levelAfter(level) / level))).toBeLessThan(0.4);
      if (level >= 1) {
        expect(Math.abs(20 * Math.log10(levelAfter(level) / level))).toBeLessThan(0.13);
      }
    }
    expect(levelAfter(0)).toBe(0);
    expect(levelAfter(3)).toBe(3);
    expect(levelAfter(50)).toBe(3);
    expect(levelAfter(-1)).toBe(0);
    expect(levelAfter(NaN)).toBe(0);
  });

  it('holds the 2 ms bound at the end of the longest loop, at awkward tempos', () => {
    for (let i = 0; i < 200; i++) {
      const bpm = 119.5 + i / 197;
      const beat = 15 + i / 200.3;
      const hits = [{ beat, grid: 15, voiceId: 0, velocity: 1 }];
      const back = decodePiece(
        encodePiece(makePiece({ loop: { bpm, beats: 16, swing: 0.5, hits } })),
      );
      const heard = ((back?.loop.hits[0]?.beat ?? NaN) * 60) / (back?.loop.bpm ?? NaN);
      expect(Math.abs(heard - (beat * 60) / bpm)).toBeLessThan(0.002);
    }
  });

  it('is stable: a received piece shares as the same link and plays the same band', () => {
    for (let i = 1; i <= 100; i++) {
      const { loop, voices } = randomLoop(i * 131);
      const text = encodePiece(makePiece({ loop, voices }));
      const once = canonicalPiece(makePiece({ loop, voices }));
      expect(encodePiece(once)).toBe(text);
      expect(decodePiece(encodePiece(once))).toEqual(once);
      const play = (piece: Piece) =>
        arrange({
          loop: piece.loop,
          voices: piece.voices,
          parts: piece.band.parts,
          seed: piece.band.seed,
          rootMidi: 45,
        }).notes;
      expect(play(canonicalPiece(once))).toEqual(play(once));
    }
  });

  it('keeps a hit that anticipates the loop point, and triplets, exactly', () => {
    const hits = [
      { beat: 4 / 3, grid: 4 / 3, voiceId: 1, velocity: 1 },
      { beat: 3.96875, grid: 0, voiceId: 0, velocity: 1 },
    ];
    const back = decodePiece(
      encodePiece(makePiece({ loop: { bpm: 90, beats: 4, swing: 0.5, hits } })),
    );
    expect(back?.loop.hits[0]?.beat).toBeCloseTo(4 / 3, 12);
    expect(back?.loop.hits[1]).toMatchObject({ beat: 3.96875, grid: 0 });
  });

  it('caps oversize pieces and clamps nonsense instead of failing', () => {
    const voices = Array.from({ length: 20 }, (_, i) => makeVoice(i * 100, 'mid', 50 * (i + 1)));
    const hits = Array.from({ length: 900 }, (_, i) => ({
      beat: (i / 900) * 16,
      grid: (i / 900) * 16,
      voiceId: (i % 20) * 100,
      velocity: i,
    }));
    const huge = makePiece({
      title: 'x'.repeat(5000),
      voices,
      loop: { bpm: 1e9, beats: 99, swing: 9, hits },
    });
    const back = decodePiece(encodePiece(huge));
    expect(back).not.toBeNull();
    if (back !== null) expectSafe(back);
    expect(back?.loop.hits.length).toBe(MAX_HITS);

    const mode = { freq: NaN, decay: Infinity, amp: -1, phase: NaN };
    const broken = makePiece({
      voices: [{ ...KIT[0]!, id: NaN, body: { ...KIT[0]!.body, modes: [mode] } }],
      loop: {
        bpm: NaN,
        beats: NaN,
        swing: NaN,
        hits: [{ beat: NaN, grid: -9, voiceId: 4, velocity: 1 }],
      },
      tightness: NaN,
      band: { parts: [], seed: NaN },
    });
    const mended = decodePiece(encodePiece(broken));
    expect(mended).not.toBeNull();
    if (mended !== null) expectSafe(mended);
  });

  it('treats titles as plain, visible, short text', () => {
    expect(cleanTitle('  a\n\tb\u0000 ')).toBe('a b');
    expect(cleanTitle('safe\u202Egnp.exe\u200B')).toBe('safegnp.exe');
    expect(cleanTitle('bad \uD800 half')).toBe('bad half');
    expect(Array.from(cleanTitle('🥁'.repeat(100))).length).toBe(MAX_TITLE_LENGTH);
    const title = '<img src=x onerror=alert(1)> Ünï 木 🥁';
    expect(decodePiece(encodePiece(makePiece({ title })))?.title).toBe(title);
  });

  it('refuses other versions, truncation, padding and non-text', () => {
    const text = encodePiece(makePiece());
    expect(decodePiece('')).toBeNull();
    expect(decodePiece(`Ag${text.slice(2)}`)).toBeNull();
    expect(decodePiece(`${text}AAAA`)).toBeNull();
    expect(decodePiece(`${text}=`)).toBeNull();
    expect(decodePiece('A'.repeat(1e6))).toBeNull();
    expect(decodePiece(undefined as unknown as string)).toBeNull();
    for (let length = 0; length < text.length; length++) {
      expect(decodePiece(text.slice(0, length))).toBeNull();
    }
  });

  it('never throws and never lets anything unsafe through, over 30,000 hostile strings', () => {
    const random = testRandom(99);
    const text = encodePiece(makePiece());
    const letter = (): string => ALPHABET.charAt(Math.floor(random() * 64));
    let accepted = 0;
    const attempt = (candidate: string): void => {
      const piece = decodePiece(candidate);
      if (piece === null) return;
      accepted++;
      expectSafe(piece);
    };
    for (let i = 0; i < 10000; i++) {
      attempt(Array.from({ length: Math.floor(random() * 500) }, letter).join(''));
      const chars = Array.from(text);
      for (let n = 0; n <= random() * 4; n++) chars[Math.floor(random() * chars.length)] = letter();
      attempt(chars.join(''));
      attempt(
        String.fromCharCode(...Array.from({ length: 40 }, () => Math.floor(random() * 65536))),
      );
    }
    // Only a mutation that happens to restore the original, or beat the checksum, gets this far
    expect(accepted).toBeLessThan(200);
  });

  it('is just as strict when an attacker gets the checksum right', () => {
    const crcOf = (bytes: number[]): number => {
      let crc = 0xffff;
      for (const byte of bytes) {
        crc ^= byte << 8;
        for (let i = 0; i < 8; i++)
          crc = ((crc << 1) ^ ((crc & 0x8000) !== 0 ? 0x1021 : 0)) & 0xffff;
      }
      return crc;
    };
    const random = testRandom(3);
    const valid = fromText(encodePiece(makePiece({}, 6))).slice(0, -2);
    let accepted = 0;
    for (let i = 0; i < 10000; i++) {
      let bytes = [...valid];
      if (i % 4 === 0) bytes = [1, ...bytes.slice(1).map(() => Math.floor(random() * 256))];
      else bytes[1 + Math.floor(random() * (bytes.length - 1))] = Math.floor(random() * 256);
      const crc = crcOf(bytes);
      const piece = decodePiece(toText([...bytes, crc >> 8, crc & 255]));
      if (piece === null) continue;
      accepted++;
      expectSafe(piece);
    }
    // The point is reaching the parser: plenty must get through, all of them safe
    expect(accepted).toBeGreaterThan(1000);
  });
});
