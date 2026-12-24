import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LoopClock } from '@/audio/groove/LoopClock';

describe('LoopClock', () => {
  const ctx = { currentTime: 0 };
  let clock: LoopClock;
  let ranges: [number, number][];

  const run = (seconds: number, step = 0.025) => {
    for (let t = 0; t < seconds - 1e-9; t += step) {
      ctx.currentTime += step;
      vi.advanceTimersByTime(step * 1000);
    }
  };

  beforeEach(() => {
    vi.useFakeTimers();
    ctx.currentTime = 10;
    clock = new LoopClock(ctx, 120);
    ranges = [];
    clock.onSchedule((from, to) => ranges.push([from, to]));
  });

  afterEach(() => {
    clock.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('starts a beat exactly where it is told', () => {
    clock.start(10.5, 8);
    expect(clock.timeOf(8)).toBeCloseTo(10.5);
    expect(clock.timeOf(9)).toBeCloseTo(11);
    expect(clock.beatAt(10.25)).toBeCloseTo(7.5);
  });

  it('hands out contiguous ranges ahead of time, with none before the start', () => {
    clock.start(10.5, 8);
    run(3);
    expect(ranges[0]?.[0]).toBe(8);
    ranges.slice(1).forEach(([from], i) => {
      expect(from).toBe(ranges[i]?.[1]);
    });
    const end = ranges.at(-1)?.[1] ?? 0;
    expect(clock.timeOf(end)).toBeGreaterThan(ctx.currentTime + 0.08);
  });

  it('changes tempo without moving beats already scheduled', () => {
    clock.start(10);
    run(1);
    const scheduled = ranges.at(-1)?.[1] ?? 0;
    const before = clock.timeOf(scheduled - 0.1);
    const now = clock.beatAt(ctx.currentTime);
    clock.setBpm(60);
    expect(clock.timeOf(scheduled - 0.1)).toBeCloseTo(before);
    expect(clock.beatAt(ctx.currentTime)).toBeCloseTo(now);
    expect(clock.timeOf(scheduled + 1) - clock.timeOf(scheduled)).toBeCloseTo(1);
  });

  it('stays continuous while the tempo is dragged', () => {
    clock.start(10);
    run(1);
    const now = clock.beatAt(ctx.currentTime);
    clock.setBpm(100);
    clock.setBpm(80);
    clock.setBpm(140);
    expect(clock.beatAt(ctx.currentTime)).toBeCloseTo(now);
    run(1);
    ranges.slice(1).forEach(([from], i) => {
      expect(from).toBeCloseTo(ranges[i]?.[1] ?? NaN);
    });
  });

  it('keeps playing when timers slow to once a second in a hidden tab', () => {
    clock.start(10);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    for (let i = 0; i < 5; i++) {
      ctx.currentTime += 1;
      expect(clock.timeOf(ranges.at(-1)?.[1] ?? 0)).toBeGreaterThan(ctx.currentTime);
      vi.advanceTimersByTime(25);
    }
  });

  it('drops missed beats after a stall instead of playing them in a burst', () => {
    clock.start(10);
    run(1);
    ctx.currentTime += 4;
    vi.advanceTimersByTime(25);
    expect(ranges.at(-1)?.[0]).toBeCloseTo(10);
  });

  it('is silent and has no position once stopped', () => {
    clock.start(10);
    clock.stop();
    ranges.length = 0;
    run(1);
    expect(ranges).toEqual([]);
    expect(clock.running).toBe(false);
    expect(clock.beatAt(11)).toBeNaN();
  });
});
