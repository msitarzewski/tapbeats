/**
 * Development preview of the stage with synthetic voices. Not part of the production build.
 *   npx vite --port 8091  →  /art/stage-preview/index.html?voices=3&theme=light&loop=1&play=1&band=1
 * Click a plate to hit it; keys 1-6 hit, +/- change the voice count, space plays, l toggles light.
 */
import { Stage } from '../../src/stage/Stage';

import type {
  BandPart,
  Body,
  Loop,
  MaterialKind,
  Voice,
  VoiceRole,
} from '../../src/types/resonance';

const query = new URLSearchParams(location.search);
const number = (key: string, fallback: number): number => Number(query.get(key) ?? fallback);

const body = (kind: MaterialKind, base: number, ratios: number[], decay: number): Body => ({
  modes: ratios.map((ratio, i) => ({
    freq: base * ratio,
    decay: decay / (1 + i * 0.4),
    amp: Math.pow(0.68, i),
    phase: i * 1.9 + base,
  })),
  noise: { level: 0.3, decay: 0.01, centroid: 2500 },
  material: { kind, confidence: 0.9, damping: 0.01 },
});

const BODIES: [VoiceRole, Body][] = [
  ['low', body('wood', 148, [1, 2.4, 4.1, 5.9], 0.09)],
  ['high', body('metal', 742, [1, 1.72, 2.8, 4.3], 0.8)],
  ['mid', body('ceramic', 1180, [1, 1.9, 2.7, 4.4], 0.22)],
  ['accent', body('glass', 1650, [1, 2.3, 3.9], 0.5)],
  ['mid', body('cardboard', 210, [1, 1.6, 3.2, 4.4], 0.05)],
  ['low', body('soft', 84, [1, 2.2, 3.1], 0.04)],
];
const pool: Voice[] = BODIES.map(([role, b], i) => ({ id: i + 1, role, body: b }));
// ?kinds=wood,wood,metal picks bodies by material; ?from=0 sets the first voice id
const kinds = query.get('kinds')?.split(',');
const ordered =
  kinds === undefined
    ? pool
    : kinds.flatMap((k, i) => {
        const found = pool.find((v) => v.body.material.kind === k);
        if (found === undefined) return [];
        // The same table tapped in several places rings higher each time
        const modes = found.body.modes.map((m, j) => ({
          ...m,
          freq: m.freq * (1 + i * 0.8 + i * j * 0.13),
        }));
        return [{ ...found, id: i + number('from', 1), body: { ...found.body, modes } }];
      });

const BEATS = 8;
const PATTERNS: [number, number][][] = [
  [[0.02, 1], [2.04, 0.8], [2.97, 0.6], [4.01, 1], [6.05, 0.85]],
  [[0.5, 0.4], [1.02, 0.6], [1.56, 0.35], [2.5, 0.5], [3.03, 0.6], [4.53, 0.4], [5.02, 0.6], [6.55, 0.4], [7.04, 0.7]],
  [[1.03, 0.9], [2.98, 0.9], [5.05, 0.9], [7.02, 1], [7.55, 0.5]],
  [[3.55, 0.7], [7.76, 0.8]],
  [[0.26, 0.4], [2.28, 0.5], [4.24, 0.45], [6.3, 0.5]],
  [[1.5, 0.7], [5.52, 0.75]],
]; // prettier-ignore

let count = number('voices', 3);
let playing = number('play', 0) === 1;
let withLoop = number('loop', playing ? 1 : 0) === 1;
let theme: 'dark' | 'light' = query.get('theme') === 'light' ? 'light' : 'dark';
let started = performance.now();
const BPM = 104;
const beatNow = (): number =>
  playing ? (((performance.now() - started) / 60000) * BPM) % BEATS : NaN;

const canvas = document.querySelector('canvas');
const info = document.querySelector('pre');
if (canvas === null || info === null) throw new Error('Preview markup missing');
document.documentElement.dataset.theme = theme;

const stage = new Stage(canvas, {
  clock: beatNow,
  reducedMotion: number('calm', 0) === 1,
  theme,
});

const loopFor = (n: number): Loop => ({
  bpm: BPM,
  beats: BEATS,
  swing: 0.55,
  hits: ordered.slice(0, n).flatMap((voice, i) =>
    (PATTERNS[i] ?? []).map(([beat, velocity]) => ({
      beat,
      grid: Math.round(beat * 2) / 2,
      voiceId: voice.id,
      velocity,
    })),
  ),
});
let loop = loopFor(count);
const refresh = (): void => {
  loop = loopFor(count);
  stage.setVoices(ordered.slice(0, count));
  stage.setLoop(withLoop ? loop : null);
};
refresh();
stage.setTightness(number('tight', 0));
stage.setLevel(number('level', 0));

const BAND: [BandPart, number, number][] = [
  ['bass', 0, 38], ['chords', 0.5, 62], ['chords', 0.5, 65], ['chords', 0.5, 69], ['lead', 1, 77],
  ['lead', 1.5, 74], ['bass', 2, 38], ['lead', 2.5, 81], ['bass', 3.5, 45], ['bass', 4, 43],
  ['chords', 4.5, 58], ['chords', 4.5, 62], ['chords', 4.5, 67], ['lead', 5.5, 72], ['bass', 6, 43], ['lead', 7, 74],
]; // prettier-ignore
const withBand = number('band', 0) === 1;
let previous = NaN;
const times: number[] = [];
let lastFrame = performance.now();
const drive = (): void => {
  requestAnimationFrame(drive);
  const now = performance.now();
  times.push(now - lastFrame);
  if (times.length > 240) times.shift();
  lastFrame = now;
  const beat = beatNow();
  if (Number.isFinite(beat)) {
    const passed = (at: number): boolean =>
      previous <= beat ? at > previous && at <= beat : at > previous || at <= beat;
    if (Number.isFinite(previous)) {
      for (const hit of loop.hits)
        if (withLoop && passed(hit.beat)) stage.hit(hit.voiceId, hit.velocity);
      if (withBand)
        for (const [part, at, midi] of BAND)
          if (passed(at + 0.001)) stage.note(part, midi, 0.8, 0.4);
    }
  }
  previous = beat;
};

await stage.load();
drive();

addEventListener('resize', () => {
  stage.resize();
});
canvas.addEventListener('pointerdown', (event) => {
  const id = stage.pick(event.clientX, event.clientY);
  if (id !== null) stage.hit(id, 0.9);
});
addEventListener('keydown', (event) => {
  const digit = Number(event.key);
  if (digit >= 1 && digit <= 6) stage.hit(ordered[digit - 1]?.id ?? 0, 0.9);
  if (event.key === '+' || event.key === '=') count = Math.min(6, count + 1);
  if (event.key === '-') count = Math.max(0, count - 1);
  if (event.key === 'o') withLoop = !withLoop;
  if (event.key === ' ') {
    playing = !playing;
    started = performance.now();
  }
  if (event.key === 'l') {
    theme = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    stage.setTheme(theme);
  }
  if ('+-=o'.includes(event.key)) refresh();
});

Object.assign(window, {
  stage,
  preview: {
    setCount: (n: number) => {
      count = n;
      refresh();
    },
    setLoop: (on: boolean) => {
      withLoop = on;
      refresh();
    },
    play: (on: boolean) => {
      playing = on;
      started = performance.now();
    },
    frameTimes: () => [...times],
    /** Lays stills side by side over the page, running `between` before each */
    sheet: async (tiles: number, columns: number, between: (index: number) => Promise<void>) => {
      document.getElementById('sheet')?.remove();
      const sheet = document.createElement('canvas');
      sheet.id = 'sheet';
      sheet.width = innerWidth * 2;
      sheet.height = innerHeight * 2;
      sheet.style.cssText = 'position:fixed;inset:0;z-index:9;pointer-events:none';
      const pen = sheet.getContext('2d');
      const w = sheet.width / columns;
      const h = sheet.height / Math.ceil(tiles / columns);
      for (let i = 0; i < tiles; i++) {
        await between(i);
        const still = await createImageBitmap(await stage.snapshot(w, h));
        pen?.drawImage(still, (i % columns) * w, Math.floor(i / columns) * h);
      }
      document.body.append(sheet);
    },
  },
});
