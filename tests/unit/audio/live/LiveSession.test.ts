import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DEMO_PIECES } from '@/audio/live/demoPieces';
import { LiveSession } from '@/audio/live/LiveSession';
import { MAX_HITS } from '@/share/codec';
import { useKitStore } from '@/state/kit';
import { useLiveStore } from '@/state/liveStore';
import { useSettingsStore } from '@/state/settingsStore';
import type { Body, LiveHit, LiveHitAudio, Loop } from '@/types/resonance';

import { createMockAudioContext } from '../../../helpers/audioMocks';

type Callback = (data: unknown) => void;

// The microphone, the analysis worker and the loudspeaker are stood in for; the rest is real
const io = vi.hoisted(() => ({
  hear: new Map<string, (data: unknown) => void>(),
  analysed: null as ((id: number, body: unknown) => void) | null,
  micOpen: false,
  analyze: vi.fn(),
}));

vi.mock('@/audio/listen/TapListener', () => ({
  TapListener: class {
    inputLatency = 0;
    on(event: string, callback: Callback) {
      io.hear.set(event, callback);
    }
    start() {
      io.micOpen = true;
      return Promise.resolve();
    }
    stop() {
      io.micOpen = false;
    }
  },
}));
vi.mock('@/audio/live/TapAnalyzer', () => ({
  TapAnalyzer: class {
    constructor(onBody: (id: number, body: unknown) => void) {
      io.analysed = onBody;
    }
    analyze = io.analyze;
    cancel = vi.fn();
    dispose = vi.fn();
  },
}));
vi.mock('@/audio/live/Mixer', () => ({
  Mixer: class {
    output = {};
    hit = vi.fn();
    note = vi.fn();
    silence = vi.fn();
  },
}));

const [demo] = DEMO_PIECES;
if (demo === undefined) throw new Error('no demo piece');
const piece = demo;

let ctx: { currentTime: number; resume: () => Promise<void> };
let session: LiveSession;

/** A tap whose sound is a single frequency, so the real classifier can tell taps apart */
function tap(id: number, hz: number, attackBand: number): { hit: LiveHit; audio: LiveHitAudio } {
  const sampleRate = 48000;
  const samples = Float32Array.from({ length: 9600 }, (_, i) =>
    i < 480 ? 0 : Math.exp(-(i - 480) / 2400) * Math.sin((2 * Math.PI * hz * i) / sampleRate),
  );
  const attack = Float32Array.from({ length: 14 }, (_, i) => (i === attackBand ? 1 : 0.05));
  return {
    hit: { id, time: ctx.currentTime, velocity: 0.8, attack },
    audio: { id, samples, preRoll: 0.01, sampleRate },
  };
}

const hear = (event: string, data: unknown) => io.hear.get(event)?.(data);
const state = () => useLiveStore.getState();
const body = (): Body => piece.voices[0]?.body ?? ({ modes: [], noise: null as never } as never);

beforeEach(() => {
  io.hear.clear();
  io.micOpen = false;
  state().reset();
  useKitStore.setState({ instruments: [], only: false });
  useSettingsStore.getState().reset();
  ctx = Object.assign(createMockAudioContext(), {
    currentTime: 10,
    outputLatency: 0,
    baseLatency: 0,
    resume: () => Promise.resolve(),
    createBuffer: (_: number, length: number) => ({
      getChannelData: () => new Float32Array(length),
    }),
  }) as unknown as typeof ctx;
  vi.stubGlobal(
    'AudioContext',
    vi.fn(() => ctx),
  );
  session = new LiveSession();
});

describe('starting and stopping', () => {
  it.each(['pause', 'startOver', 'dispose'] as const)(
    'does not start playing after %s, however late the audio wakes up',
    async (stop) => {
      session.load(piece, null);
      let wake: () => void = vi.fn();
      ctx.resume = () =>
        new Promise((resolve) => {
          wake = resolve;
        });
      const started = session.play();
      session[stop]();
      wake();
      await started;
      expect(session.beat()).toBeNaN();
      expect(state().phase).not.toBe('playing');
    },
  );

  it('does not open the microphone when the screen was left meanwhile', async () => {
    let wake: () => void = vi.fn();
    ctx.resume = () =>
      new Promise((resolve) => {
        wake = resolve;
      });
    const opening = session.listen();
    session.dispose();
    wake();
    await opening;
    expect(io.micOpen).toBe(false);
  });

  it('does not open the microphone when the screen was left while the loop was starting', async () => {
    session.load(piece, null);
    let wake: () => void = vi.fn();
    let calls = 0;
    ctx.resume = () =>
      ++calls === 1
        ? Promise.resolve()
        : new Promise((resolve) => {
            wake = resolve;
          });
    const opening = session.listen();
    await vi.waitFor(() => {
      expect(calls).toBe(2);
    });
    session.dispose();
    wake();
    await opening;
    expect(io.micOpen).toBe(false);
  });

  it('reports audio that refuses to start', async () => {
    session.load(piece, null);
    ctx.resume = () => Promise.reject(new Error('refused'));
    await session.play();
    expect(state()).toMatchObject({ error: 'AUDIO_FAILED', phase: 'paused' });
  });
});

describe('tapping along', () => {
  beforeEach(async () => {
    session.load(piece, 'example');
    await session.listen();
    ctx.currentTime = 10.4;
  });

  it('never gives a new sound the id of a loaded voice', () => {
    const { hit, audio } = tap(1, 3000, 9);
    hear('hit', hit);
    hear('audio', audio);
    io.analysed?.(1, body());
    const loaded = piece.voices.map((v) => v.id);
    const added = state().voices.filter((v) => !loaded.includes(v.id));
    expect(added).toHaveLength(1);
    expect(state().voices).toHaveLength(loaded.length + 1);
  });

  it('leaves loaded voices alone when a recording arrives after pausing', () => {
    const first = tap(1, 3000, 9);
    hear('hit', first.hit);
    hear('audio', first.audio);
    io.analysed?.(1, body());
    const before = state().voices;
    const second = tap(2, 3000, 9);
    hear('hit', second.hit);
    session.pause();
    hear('audio', second.audio);
    const other = body();
    io.analysed?.(2, { ...other, noise: { ...other.noise, level: 3, centroid: 9000 } });
    expect(state().voices).toEqual(before);
  });

  it('keeps overdubs through pause and play', async () => {
    const { hit, audio } = tap(1, 3000, 9);
    hear('hit', hit);
    hear('audio', audio);
    expect(state().extraHits).toBe(1);
    session.pause();
    await session.play();
    session.keepExtras();
    expect(state().loop?.hits).toHaveLength(piece.loop.hits.length + 1);
    expect(state()).toMatchObject({ extraHits: 0, source: null });
  });

  it('keeps an overdub under the voice its recording revealed', () => {
    const teach = (id: number, hz: number) => {
      const t = tap(id, hz, 9);
      ctx.currentTime += 0.3;
      hear('hit', { ...t.hit, time: ctx.currentTime });
      hear('audio', t.audio);
      io.analysed?.(id, body());
    };
    // Same attack, different ring: only the recording can tell the second from the first
    teach(1, 300);
    teach(2, 5000);
    session.keepExtras();
    const loaded = new Set(piece.voices.map((v) => v.id));
    const added = state().loop?.hits.filter((h) => !loaded.has(h.voiceId)) ?? [];
    expect(new Set(added.map((h) => h.voiceId)).size).toBe(2);
    const known = new Set(state().voices.map((v) => v.id));
    expect(added.every((h) => known.has(h.voiceId))).toBe(true);
  });

  it('learns nothing about a known sound from a recording full of its own playing', () => {
    const teach = (id: number, echo: number) => {
      const { hit, audio } = tap(id, 3000, 9);
      hear('hit', hit);
      hear('audio', { ...audio, echo });
      io.analysed?.(id, body());
    };
    teach(1, 0);
    io.analyze.mockClear();
    teach(2, 0.6);
    expect(io.analyze).not.toHaveBeenCalled();
    teach(3, 0.1);
    expect(io.analyze).toHaveBeenCalledOnce();
  });

  it('counts a tap repeated every bar once', () => {
    const beats = (piece.loop.beats * 60) / piece.loop.bpm;
    for (let i = 0; i < 20; i++) {
      const { hit, audio } = tap(i, 3000, 9);
      hear('hit', { ...hit, time: 10.4 + i * beats });
      hear('audio', audio);
    }
    expect(state().extraHits).toBe(1);
  });
});

describe('choosing how many sounds there are', () => {
  // Two spots on one object and something else, as frequencies
  const HZ = [300, 380, 5000];
  const pattern = [0, 2, 1, 2];

  /** Four bars of quarter notes, then the pause that starts the loop */
  async function perform(): Promise<void> {
    vi.useFakeTimers();
    await session.listen();
    for (let i = 0; i < 16; i++) {
      ctx.currentTime = 10 + i * 0.5;
      const sound = pattern[i % 4] ?? 0;
      const { hit, audio } = tap(i, HZ[sound] ?? 0, 3 + sound * 3);
      hear('hit', hit);
      hear('audio', audio);
      io.analysed?.(i, body());
    }
    ctx.currentTime += 2;
    vi.advanceTimersByTime(200);
    vi.useRealTimers();
  }
  const sounds = () => new Set(state().loop?.hits.map((h) => h.voiceId)).size;

  it('divides and joins the sounds of a loop, and back again', async () => {
    session.setSoundDetail(1);
    await perform();
    expect(state().phase).toBe('playing');
    expect(state().divisible).toBe(true);
    expect(sounds()).toBe(3);
    const found = state().loop;

    session.setSoundDetail(0);
    expect(sounds()).toBe(1);
    expect(state().voices).toHaveLength(1);
    expect(state().loop?.hits).toHaveLength(found?.hits.length ?? 0);

    session.setSoundDetail(1);
    expect(state().loop).toEqual(found);
    expect(state().voices).toHaveLength(3);
  });

  it('can divide a loop that was found with fewer sounds', async () => {
    session.setSoundDetail(0);
    await perform();
    expect(sounds()).toBe(1);
    session.setSoundDetail(1);
    expect(sounds()).toBe(3);
    const known = new Set(state().voices.map((v) => v.id));
    expect(state().loop?.hits.every((h) => known.has(h.voiceId))).toBe(true);
  });

  it('keeps a changed tempo, and remembers the choice for the next performance', async () => {
    session.setSoundDetail(1);
    await perform();
    session.setBpm(90);
    session.setSoundDetail(0);
    expect(state().loop?.bpm).toBe(90);
    session.startOver();
    expect(state().divisible).toBe(false);
    expect(useSettingsStore.getState().soundDetail).toBe(0);
  });
});

describe('the app hearing its own answer', () => {
  const later = (id: number, seconds: number, velocity: number, drowned: boolean) => {
    ctx.currentTime += seconds;
    const { hit, audio } = tap(id, 300, 4);
    const attack = drowned ? new Float32Array(14).fill(-0.9) : hit.attack;
    return { hit: { ...hit, velocity, attack }, audio };
  };

  it('neither counts it nor answers it again', async () => {
    await session.listen();
    const sound = vi.spyOn(session as unknown as { sound: () => boolean }, 'sound');
    for (let i = 0; i < 4; i++) {
      const real = later(2 * i, 0.3, 0.8, false);
      hear('hit', real.hit);
      hear('audio', real.audio);
      const answered = sound.mock.calls.length;
      const own = later(2 * i + 1, 0.2, 0.3, true);
      hear('hit', own.hit);
      expect(sound).toHaveBeenCalledTimes(answered);
      hear('audio', { ...own.audio, echo: 0.93 });
    }
    expect(state().heard).toBe(4);
  });

  it('keeps a soft tap that is not the app, though it is drowned', async () => {
    await session.listen();
    const real = later(0, 0.3, 0.8, false);
    hear('hit', real.hit);
    hear('audio', real.audio);
    const soft = later(1, 0.2, 0.3, true);
    hear('hit', soft.hit);
    hear('audio', { ...soft.audio, echo: 0.3 });
    expect(state().heard).toBe(2);
  });
});

describe('a page that froze', () => {
  it('waits for the taps it has not been told about before it starts the loop', async () => {
    vi.useFakeTimers();
    await session.listen();
    for (let i = 0; i < 12; i++) {
      ctx.currentTime = 10 + i * 0.5;
      const { hit, audio } = tap(i, i % 2 === 0 ? 300 : 5000, 4 + (i % 2) * 5);
      hear('hit', hit);
      hear('audio', audio);
      io.analysed?.(i, body());
    }
    vi.advanceTimersByTime(120);
    // Two seconds pass in which nothing on the page runs
    vi.setSystemTime(Date.now() + 2000);
    const now = performance.now() + 2000;
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
    ctx.currentTime += 2;
    vi.advanceTimersByTime(60);
    expect(state().phase).toBe('listening');
    clock.mockReturnValue(now + 60);
    vi.advanceTimersByTime(60);
    expect(state().phase).toBe('playing');
    clock.mockRestore();
    vi.useRealTimers();
  });
});

describe('a full piece', () => {
  it('says so instead of losing hits when saving', async () => {
    const voiceIds = piece.voices.map((v) => v.id);
    const grid = Array.from({ length: 64 }, (_, i) => i / 4);
    const hits = voiceIds
      .flatMap((voiceId) => grid.map((g) => ({ beat: g, grid: g, voiceId, velocity: 0.5 })))
      .slice(0, MAX_HITS);
    // Fill up with whatever is missing, a hair off the grid so nothing counts as doubled
    while (hits.length < MAX_HITS) {
      const n = hits.length;
      hits.push({ beat: n / 32, grid: n / 32 + 0.02, voiceId: voiceIds[0] ?? 0, velocity: 0.5 });
    }
    const loop: Loop = { ...piece.loop, beats: 16, swing: 0.5, hits };
    session.load({ ...piece, loop }, null);
    await session.listen();
    const { hit, audio } = tap(1, 3000, 9);
    hear('hit', hit);
    hear('audio', audio);
    expect(state()).toMatchObject({ full: true, extraHits: 0 });
    session.keepExtras();
    expect(state().loop?.hits).toHaveLength(MAX_HITS);
  });
});

describe('teaching an instrument', () => {
  let nextTap = 100;

  /** Make a sound a few times, half a second apart */
  function make(times: number, hz: number, band: number): void {
    for (let i = 0; i < times; i++) {
      ctx.currentTime += 0.5;
      const id = nextTap++;
      const { hit, audio } = tap(id, hz * (1 + 0.01 * (i % 3)), band);
      hear('hit', hit);
      hear('audio', audio);
      io.analysed?.(id, body());
    }
  }
  const kit = () => useKitStore.getState().instruments;
  const voiceOf = (name: string) => {
    const id = kit().find((i) => i.name === name)?.id;
    return [...state().kit].find(([, instrument]) => instrument === id)?.[0];
  };
  async function teach(name: string, hz: number, band: number): Promise<void> {
    await session.teach(null);
    make(6, hz, band);
    expect(session.keepLesson(name)).toBe(true);
  }

  it('learns a sound, puts it on the plate, and knows it in the next performance', async () => {
    await session.teach(null);
    expect(io.micOpen).toBe(true);
    make(3, 600, 4);
    expect(state().lesson).toMatchObject({ isReady: false });
    expect(state().lesson?.takes).toHaveLength(3);
    make(3, 600, 4);
    expect(state().lesson).toMatchObject({ isReady: true, alike: null });
    expect(state().voices).toHaveLength(1);
    expect(state().loop).toBeNull();
    expect(session.keepLesson('Pop')).toBe(true);
    expect(state().lesson).toBeNull();
    expect(io.micOpen).toBe(false);

    session.dispose();
    state().reset();
    session = new LiveSession();
    expect(state().voices).toHaveLength(1);
    await session.listen();
    make(3, 605, 4);
    make(2, 5000, 10);
    expect(state().voices).toHaveLength(2);
    expect(state().voices.map((v) => v.id)).toContain(voiceOf('Pop'));
    expect(state().heard).toBe(5);
  });

  it('ignores every other sound when asked to', async () => {
    await teach('Pop', 600, 4);
    useKitStore.getState().setOnly(true);
    await session.listen();
    make(4, 5000, 10);
    expect(state()).toMatchObject({ heard: 0 });
    expect(state().voices).toHaveLength(1);
    make(2, 600, 4);
    expect(state().heard).toBe(2);
  });

  /** A soft rub, then the sound itself, a few times */
  function makeWithRubs(times: number): void {
    for (let i = 0; i < times; i++) {
      ctx.currentTime += 0.6;
      const rub = tap(nextTap++, 6000 * (1 + 0.02 * (i % 3)), 11);
      hear('hit', { ...rub.hit, velocity: 0.35 });
      hear('audio', rub.audio);
      io.analysed?.(rub.hit.id, body());
      ctx.currentTime += 0.15;
      const own = tap(nextTap++, 600 * (1 + 0.01 * (i % 3)), 4);
      hear('hit', own.hit);
      hear('audio', own.audio);
      io.analysed?.(own.hit.id, body());
    }
  }

  it('learns the sound and not the rubbing that leads to it', async () => {
    await session.teach(null);
    makeWithRubs(6);
    expect(state().lesson?.takes).toHaveLength(6);
    expect(state().lesson).toMatchObject({ ignored: 6, isReady: true, isSure: true });
    session.keepLesson('Pop');
    expect(kit()[0]?.around).toHaveLength(6);
    // Even with an ear for new sounds, this is known to be none
    await session.listen();
    makeWithRubs(4);
    expect(state().voices.map((v) => v.id)).toEqual([voiceOf('Pop')]);
    expect(state().heard).toBe(4);
  });

  it('takes the other sound when told it learned the wrong one', async () => {
    await session.teach(null);
    makeWithRubs(5);
    expect(state().lesson).toMatchObject({ hasOther: true });
    session.pickOtherSound();
    expect(state().lesson?.takes.map((t) => t.velocity)).toEqual([0.35, 0.35, 0.35, 0.35, 0.35]);
    session.pickOtherSound();
    expect(state().lesson?.takes.map((t) => t.velocity)).toEqual([0.8, 0.8, 0.8, 0.8, 0.8]);
  });

  it('listens for nothing but the kit once there is one, until told otherwise', async () => {
    useKitStore.setState({ only: null });
    await session.listen();
    make(4, 5000, 10);
    expect(state().voices).toHaveLength(1);
    await teach('Pop', 600, 4);
    // What had turned up by itself is gone
    expect(state().voices.map((v) => v.id)).toEqual([voiceOf('Pop')]);
    expect(state()).toMatchObject({ heard: 0, strange: 0 });
    make(5, 5000, 10);
    expect(state()).toMatchObject({ heard: 0, strange: 5 });
    expect(state().voices).toHaveLength(1);
    make(1, 600, 4);
    expect(state()).toMatchObject({ heard: 1, strange: 0 });
    useKitStore.getState().setOnly(false);
    make(4, 5000, 10);
    expect(state().voices).toHaveLength(2);
    useKitStore.getState().setOnly(true);
    expect(state().voices).toHaveLength(1);
    expect(state().heard).toBe(1);
  });

  it('turns a sound that is already on the plate into an instrument', async () => {
    await session.listen();
    make(5, 600, 4);
    const [voice] = state().voices;
    await session.teach(voice?.id ?? -1);
    expect(state().lesson?.takes).toHaveLength(5);
    expect(session.keepLesson('Mug')).toBe(true);
    expect(voiceOf('Mug')).toBe(voice?.id);
    expect(state().voices).toHaveLength(1);
    expect(io.micOpen).toBe(true);
    make(2, 600, 4);
    expect(state().voices).toHaveLength(1);
  });

  it('gives the taps of a wrong guess to the instrument they belong to', async () => {
    await teach('Pop', 600, 4);
    await session.listen();
    make(3, 3000, 9);
    const other = state().voices.find((v) => v.id !== voiceOf('Pop'));
    await session.teach(other?.id ?? -1);
    session.joinLesson(kit()[0]?.id ?? '');
    expect(kit()).toHaveLength(1);
    expect(kit()[0]?.takes).toHaveLength(9);
    expect(state().voices.map((v) => v.id)).toEqual([voiceOf('Pop')]);
    make(1, 3000, 9);
    expect(state().voices).toHaveLength(1);
  });

  it('forgets a drum that was only tried on', async () => {
    await session.listen();
    make(5, 600, 4);
    const before = state().voices;
    await session.teach(before[0]?.id ?? -1);
    session.setLessonRole('high');
    expect(state().voices[0]?.role).toBe('high');
    session.cancelLesson();
    expect(state().voices[0]?.role).toBe(before[0]?.role);
    expect(kit()).toHaveLength(0);
  });

  it('does not take the click of a key or its own preview for the sound', async () => {
    await session.teach(null);
    make(4, 600, 4);
    session.ignorePress();
    expect(state().lesson?.takes).toHaveLength(3);
    ctx.currentTime -= 0.4;
    make(1, 5000, 10);
    expect(state().lesson?.takes).toHaveLength(3);
    make(1, 600, 4);
    expect(state().lesson?.takes).toHaveLength(4);
    session.setLessonRole('low');
    ctx.currentTime -= 0.3;
    make(1, 5000, 10);
    expect(state().lesson?.takes).toHaveLength(4);
  });

  it('pauses the loop while teaching and carries on after, with the loop unchanged', async () => {
    session.load(piece, 'example');
    await session.play();
    const { loop } = state();
    await session.teach(null);
    expect(session.beat()).toBeNaN();
    make(5, 600, 4);
    session.keepLesson('Pop');
    await vi.waitFor(() => {
      expect(state().phase).toBe('playing');
    });
    expect(state()).toMatchObject({ loop, source: 'example' });
    expect(state().voices).toHaveLength(piece.voices.length + 1);
    // What only stands on the plate is not part of the piece
    expect(session.piece()?.voices).toHaveLength(piece.voices.length);
  });

  it('keeps a loop sounding when its instrument is deleted', async () => {
    session.load(piece, null);
    const voice = piece.voices[0];
    await session.teach(voice?.id ?? -1);
    make(5, 600, 4);
    session.keepLesson('Kick');
    await session.teach(voice?.id ?? -1);
    session.forgetLesson();
    expect(kit()).toHaveLength(0);
    expect(state().voices.map((v) => v.id)).toEqual(piece.voices.map((v) => v.id));
  });

  it('knows its instruments again in a piece that was saved with them', async () => {
    session.load(piece, null);
    await session.teach(piece.voices[0]?.id ?? -1);
    make(5, 600, 4);
    session.keepLesson('Kick');
    const saved = session.piece();
    if (saved === null) throw new Error('no piece');
    session.load(saved, null);
    expect(voiceOf('Kick')).toBe(piece.voices[0]?.id);
    expect(state().voices).toHaveLength(piece.voices.length);
  });

  it('never puts more on the plate than it can hold', async () => {
    for (let i = 0; i < 6; i++) await teach(`S${String(i)}`, 200 * 1.9 ** i, 2 * i);
    expect(kit()).toHaveLength(6);
    expect(state()).toMatchObject({ hasRoom: false });
    session.load(piece, null);
    expect(state().voices).toHaveLength(6);
    const shown = new Set(state().voices.map((v) => v.id));
    expect(piece.voices.every((v) => shown.has(v.id))).toBe(true);
  });
});

describe('sounds that earn their place', () => {
  let nextTap = 500;

  /** One tap whose ring is a mix of two pitches: the more of the second, the further away */
  function strike(share: number, after = 0.5, velocity = 0.8, hz: [number, number] = [500, 1500]) {
    ctx.currentTime += after;
    const id = nextTap++;
    const [low, high] = [tap(id, hz[0], 4), tap(id, hz[1], 4)];
    const samples = low.audio.samples.map(
      (x, i) => (1 - share) * x + share * (high.audio.samples[i] ?? 0),
    );
    hear('hit', { ...low.hit, velocity });
    hear('audio', { ...low.audio, samples });
    io.analysed?.(id, body());
  }
  /** A share that is another voice, but not so far as to be clearly another sound */
  const BORDERLINE = 0.6;
  const ids = () => state().voices.map((v) => v.id);

  beforeEach(async () => {
    await session.listen();
  });

  it('makes a doubtful sound wait, and shows it once it keeps coming back', () => {
    for (let i = 0; i < 4; i++) strike(0);
    expect(state().voices).toHaveLength(1);
    strike(BORDERLINE);
    expect(state().voices).toHaveLength(1);
    expect(state().heard).toBe(5);
    strike(0);
    strike(BORDERLINE);
    expect(state().voices).toHaveLength(1);
    strike(BORDERLINE);
    expect(state().voices).toHaveLength(2);
  });

  it('shows a clearly different sound at once', () => {
    for (let i = 0; i < 3; i++) strike(0);
    const { hit, audio } = tap(nextTap++, 6000, 11);
    ctx.currentTime += 0.5;
    hear('hit', { ...hit, time: ctx.currentTime });
    hear('audio', audio);
    io.analysed?.(hit.id, body());
    expect(state().voices).toHaveLength(2);
  });

  it('takes the second click of a button out of the music', () => {
    for (let i = 0; i < 5; i++) {
      strike(0);
      strike(1, 0.08, 0.35, [500, 7000]);
    }
    expect(state().voices).toHaveLength(1);
    expect(state().heard).toBe(5);
  });

  it('joins two sounds, keeps new taps of both together, and can undo it', () => {
    const other = () => {
      strike(1, 0.5, 0.8, [500, 7000]);
    };
    for (let i = 0; i < 3; i++) strike(0);
    for (let i = 0; i < 3; i++) other();
    const [first, second] = ids();
    expect(ids()).toHaveLength(2);
    session.join(second ?? -1, first ?? -1);
    expect(ids()).toEqual([first]);
    expect(state().canUndoJoin).toBe(true);
    other();
    strike(0);
    expect(ids()).toEqual([first]);
    session.undoJoin();
    expect(ids()).toEqual([first, second]);
    expect(state()).toMatchObject({ canUndoJoin: false, heard: 8 });
  });

  it('keeps joined sounds joined when the slider moves', () => {
    for (let i = 0; i < 3; i++) strike(0);
    for (let i = 0; i < 3; i++) strike(1, 0.5, 0.8, [500, 7000]);
    const [first, second] = ids();
    session.join(second ?? -1, first ?? -1);
    session.setSoundDetail(1);
    expect(ids()).toEqual([first]);
  });

  it('gives the takes to the instrument that has a name, and takes them back', async () => {
    await session.teach(null);
    for (let i = 0; i < 6; i++) strike(0);
    session.keepLesson('Pop');
    for (let i = 0; i < 3; i++) strike(1, 0.5, 0.8, [500, 7000]);
    const pop = [...state().kit.keys()][0];
    const stray = ids().find((id) => id !== pop);
    // Dragged the other way round: the name still wins
    session.join(pop ?? -1, stray ?? -1);
    expect(ids()).toEqual([pop]);
    expect(useKitStore.getState().instruments[0]).toMatchObject({ name: 'Pop' });
    expect(useKitStore.getState().instruments[0]?.takes).toHaveLength(9);
    strike(1, 0.5, 0.8, [500, 7000]);
    expect(ids()).toEqual([pop]);
    session.undoJoin();
    expect(useKitStore.getState().instruments[0]?.takes).toHaveLength(6);
    expect(ids()).toHaveLength(2);
  });

  it('joins sounds of a piece that was loaded, and puts the loop back on undo', () => {
    session.load(piece, 'example');
    const { loop } = state();
    const [a, b] = piece.voices.map((v) => v.id);
    session.join(a ?? -1, b ?? -1);
    expect(ids()).not.toContain(a);
    expect(state().loop?.hits.some((h) => h.voiceId === a)).toBe(false);
    expect(state().source).toBeNull();
    session.undoJoin();
    expect(state()).toMatchObject({ loop, source: 'example' });
    expect(ids()).toContain(a);
  });

  it('reports measurements without names or audio', () => {
    for (let i = 0; i < 3; i++) strike(0);
    const lines = session.report().split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[2]?.split(' ')).toHaveLength(9);
    expect(lines[2]?.length).toBeLessThan(130);
  });
});

describe('building a loop one instrument at a time', () => {
  let nextTap = 500;
  const KICK = 300;
  const POP = 3000;
  const BEAT = 0.6;

  /** The session's own timer, called by hand: these tests decide how time passes */
  const tick = () => {
    const inner = session as unknown as { tick: () => void; lastTick: number };
    inner.lastTick = performance.now();
    inner.tick();
  };
  const wait = (seconds: number) => {
    for (let t = 0; t < seconds; t += 0.1) {
      ctx.currentTime += 0.1;
      tick();
    }
  };
  const strike = (hz: number) => {
    const id = nextTap++;
    const { hit, audio } = tap(id, hz, hz === KICK ? 2 : 9);
    hear('hit', hit);
    hear('audio', audio);
    io.analysed?.(id, body());
  };
  async function teach(name: string, hz: number): Promise<number> {
    await session.teach(null);
    for (let i = 0; i < 6; i++) {
      ctx.currentTime += 0.6;
      strike(hz);
    }
    session.keepLesson(name);
    const id = useKitStore.getState().instruments.find((i) => i.name === name)?.id;
    return [...state().kit].find(([, instrument]) => instrument === id)?.[0] ?? -1;
  }
  /** Taps at these beats of the running loop, counted from the next time it starts */
  const over = (hz: number, ...beats: number[]) => {
    const { beats: length = 4 } = state().loop ?? {};
    const start = (Math.floor(session.beat() / length) + 1) * length;
    for (const beat of beats) {
      ctx.currentTime += ((start + beat - session.beat()) * 60) / (state().loop?.bpm ?? 100);
      strike(hz);
    }
  };
  const part = (voiceId: number) =>
    (state().loop?.hits ?? []).filter((h) => h.voiceId === voiceId).map((h) => h.grid);

  let kick = -1;
  let pop = -1;
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    kick = await teach('Kick', KICK);
    pop = await teach('Pop', POP);
    await session.record(kick);
    ctx.currentTime += 1;
    for (let i = 0; i < 8; i++) {
      // Fingers and other instruments are not part of this one
      if (i === 3) strike(POP);
      strike(KICK);
      ctx.currentTime += BEAT;
    }
    wait(3);
    return () => {
      vi.useRealTimers();
    };
  });

  it('starts the loop with one instrument, played until the player stops', () => {
    expect(state()).toMatchObject({ phase: 'playing', recording: null, micOpen: false });
    expect(state().loop?.bpm).toBeCloseTo(100, 0);
    expect(new Set(state().loop?.hits.map((h) => h.voiceId))).toEqual(new Set([kick]));
    expect(state().voices).toHaveLength(2);
  });

  it('adds the next one over it and stops listening by itself', async () => {
    const before = part(kick);
    await session.record(pop);
    expect(state()).toMatchObject({ micOpen: true, recording: { voiceId: pop, isFirst: false } });
    over(POP, 1);
    strike(KICK);
    ctx.currentTime += 2 * BEAT;
    strike(POP);
    expect(state().recording?.taps).toBe(2);
    expect(part(pop)).toEqual([]);
    wait(2 * BEAT + 0.8);
    // It already plays along, in case there is more to come
    expect(part(pop)).toEqual([1, 3]);
    expect(state().micOpen).toBe(true);
    wait(5 * BEAT);
    expect(state()).toMatchObject({ phase: 'playing', recording: null, micOpen: false });
    expect(state().loop?.beats).toBe(4);
    expect(new Set(part(kick).map((g) => g % 2))).toEqual(new Set(before.map((g) => g % 2)));
  });

  it('replaces one part and leaves the others, and can bring the old one back', async () => {
    await session.record(pop);
    over(POP, 1, 3);
    session.stopRecording();
    const kicks = part(kick);
    await session.record(pop);
    expect(part(pop)).toEqual([]);
    over(POP, 0.5, 2.5);
    session.stopRecording();
    expect(part(pop)).toEqual([0.5, 2.5]);
    expect(part(kick)).toEqual(kicks);
    expect(state().canUndoLayer).toBe(true);
    session.undoLayer();
    expect(part(pop)).toEqual([1, 3]);
    expect(state().canUndoLayer).toBe(false);
  });

  it('keeps the old part when nothing was played', async () => {
    const { loop } = state();
    await session.record(pop);
    session.stopRecording();
    expect(state().loop).toEqual(loop);
    // The only instrument there is: its loop makes way for a new one, or comes back
    await session.record(kick);
    expect(state().loop).toBeNull();
    session.stopRecording();
    expect(state()).toMatchObject({ loop, phase: 'paused', recording: null });
  });

  it('mutes and removes a part without touching the rest', async () => {
    await session.record(pop);
    over(POP, 1, 3);
    session.stopRecording();
    session.setMuted(pop, true);
    expect(session.audible()?.hits.every((h) => h.voiceId === kick)).toBe(true);
    expect(session.piece()?.loop.hits.some((h) => h.voiceId === pop)).toBe(true);
    session.removePart(pop);
    expect(part(pop)).toEqual([]);
    expect(state().muted.size).toBe(0);
    expect(state().voices).toHaveLength(2);
    session.undoLayer();
    expect(part(pop)).toEqual([1, 3]);
  });

  it('starts at once when the player says they are done', async () => {
    await session.record(kick);
    ctx.currentTime += 1;
    for (let i = 0; i < 8; i++) {
      strike(KICK);
      ctx.currentTime += 0.5;
    }
    session.stopRecording();
    expect(state()).toMatchObject({ phase: 'playing', recording: null });
    expect(state().loop?.bpm).toBeCloseTo(120, 0);
    expect(state().canUndoLayer).toBe(true);
  });
});
