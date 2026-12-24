/** Frames longer than this are too slow */
const SLOW_FRAME = 1 / 42;
/** Smoothing of the frame time. In seconds, not frames, so it is as quick on a slow device. */
const MEMORY = 0.4;
/** How long it has to stay slow before anything is given up */
const PATIENCE = 2;
/** How long a step down gets to show that it helped */
const TRIAL = 1.6;
/** Longer gaps are tab switches and loading, not slow drawing */
const GAP = 1;
/** One long frame adds no more than this to the time spent slow */
const LONGEST = 0.25;

/**
 * Chooses the drawing quality from measured frame times: 0 is best, `levels - 1` cheapest. Steps
 * down while frames run long, and takes a step back for good if it did not help, because then
 * the drawing is not what is slow (a browser capped at 30 fps, for one).
 */
export class Pace {
  private level = 0;
  private locked = false;
  private frameTime = 1 / 60;
  private slowFor = 0;
  private before = 0;
  private sinceStep = 0;

  constructor(private readonly levels: number) {}

  get quality(): number {
    return this.level;
  }

  /** Takes the seconds since the last frame; true when the quality changed */
  frame(elapsed: number): boolean {
    if (this.locked || elapsed > GAP) return false;
    this.frameTime += (elapsed - this.frameTime) * (1 - Math.exp(-elapsed / MEMORY));
    if (this.before > 0) {
      this.sinceStep += elapsed;
      if (this.sinceStep < TRIAL) return false;
      const helped = this.frameTime < this.before * 0.92;
      this.before = 0;
      if (!helped) {
        this.level--;
        this.locked = true;
        return true;
      }
      // It helped; if that is still not enough, go on at once
      this.slowFor = PATIENCE;
    }
    this.slowFor = this.frameTime > SLOW_FRAME ? this.slowFor + Math.min(elapsed, LONGEST) : 0;
    if (this.slowFor < PATIENCE || this.level >= this.levels - 1) return false;
    this.before = this.frameTime;
    this.level++;
    this.slowFor = 0;
    this.sinceStep = 0;
    return true;
  }
}
