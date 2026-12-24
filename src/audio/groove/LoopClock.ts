export type ScheduleListener = (
  fromBeat: number,
  toBeat: number,
  timeOf: (beat: number) => number,
) => void;

/** From `beat` at `time` onwards, at `bpm` */
interface Segment {
  readonly time: number;
  readonly beat: number;
  readonly bpm: number;
}

const TICK_MS = 25;
const LOOKAHEAD = 0.12;
/** Browsers slow timers to about once a second in hidden tabs */
const HIDDEN_LOOKAHEAD = 1.6;
/** After a stall longer than this, missed beats are dropped instead of played all at once */
const MAX_LATE = 0.25;

function beatIn({ time, beat, bpm }: Segment, at: number): number {
  return beat + ((at - time) * bpm) / 60;
}

function timeIn({ time, beat, bpm }: Segment, at: number): number {
  return time + ((at - beat) * 60) / bpm;
}

/** Maps audio time to beats and hands out upcoming stretches of the loop to schedule. */
export class LoopClock {
  private tempo: number;
  private current: Segment | null = null;
  /** The tempo before the last change, still true for beats already handed out */
  private previous: Segment | null = null;
  private next = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners = new Set<ScheduleListener>();

  constructor(
    private readonly ctx: { readonly currentTime: number },
    bpm: number,
  ) {
    this.tempo = bpm;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.pump);
    }
  }

  get running(): boolean {
    return this.current !== null;
  }

  get bpm(): number {
    return this.tempo;
  }

  /** Beat `atBeat` sounds at `atTime`. */
  start(atTime: number, atBeat = 0): void {
    this.stop();
    this.current = { time: atTime, beat: atBeat, bpm: this.tempo };
    this.next = atBeat;
    this.timer = setInterval(this.pump, TICK_MS);
    this.pump();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.current = null;
    this.previous = null;
  }

  /** Beats already handed out keep their times; the new tempo starts right after them. */
  setBpm(bpm: number): void {
    if (this.current !== null && bpm !== this.tempo) {
      const pivot = { time: this.timeOf(this.next), beat: this.next, bpm };
      // A second change before the first takes effect must not lose the tempo still playing
      if (this.previous === null || this.ctx.currentTime >= this.current.time) {
        this.previous = this.current;
      }
      this.current = pivot;
    }
    this.tempo = bpm;
  }

  /** Unbounded: before the start it is less than the start beat. NaN when stopped. */
  beatAt(time: number): number {
    if (this.current === null) return NaN;
    const segment =
      this.previous !== null && time < this.current.time ? this.previous : this.current;
    return beatIn(segment, time);
  }

  readonly timeOf = (beat: number): number => {
    if (this.current === null) return NaN;
    const segment =
      this.previous !== null && beat < this.current.beat ? this.previous : this.current;
    return timeIn(segment, beat);
  };

  /** Called with contiguous half-open ranges [from, to). */
  onSchedule(listener: ScheduleListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.stop();
    this.listeners.clear();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.pump);
    }
  }

  private readonly pump = (): void => {
    if (this.current === null) return;
    const now = this.ctx.currentTime;
    const hidden = typeof document !== 'undefined' && document.hidden;
    const from = now - this.timeOf(this.next) > MAX_LATE ? this.beatAt(now) : this.next;
    const to = this.beatAt(now + (hidden ? HIDDEN_LOOKAHEAD : LOOKAHEAD));
    if (to <= from) return;
    this.next = to;
    for (const listener of this.listeners) listener(from, to, this.timeOf);
  };
}
