import { slotToBeat, SLOTS_PER_BEAT } from '@/audio/band/groove';
import type { Loop, LoopHit } from '@/types/resonance';

/** How much playing the caller should keep. Longer than this and the opening is forgotten. */
export const MEMORY_SECONDS = 120;

export interface TimedHit {
  readonly time: number;
  readonly velocity: number;
  readonly voiceId: number;
}

export interface InferredLoop {
  readonly loop: Loop;
  /** When beat 0 of the player's latest pass fell, by their tempo at the end of the performance */
  readonly startTime: number;
  readonly confidence: number;
}

/*
 * Every reading of the performance (tempo, swing, loop length, downbeat) is scored as the log
 * probability of hearing exactly these taps if that reading were true, so readings of different
 * kinds compete on one scale:
 *
 *   timing   how closely taps fall on a grid that is allowed to speed up and slow down;
 *   pattern  how well "the same thing every L slots" predicts which slots are hit and which are
 *            empty. Only slots inside the performance count, so a pass cut short or an extra
 *            closing downbeat says nothing false about the length;
 *   habit    people start on the downbeat, and tap nearer 110 than 70 or 180.
 */

const MIN_HITS = 4;
const SLOWEST = 60 / 70;
const FASTEST = 60 / 180;
const PERIODS = 60;
const SWINGS = [0.5, 0.56, 0.61, 0.667] as const;
/** Taps further apart than this belong to different performances */
const NEW_START_SECONDS = 4;
const DOUBLE_TRIGGER_SECONDS = 0.045;

/** Spread of a human tap around its intended time, seconds */
const JITTER = 0.014;
/** How far the tempo may wander per beat, as a share of itself */
const WANDER = 0.006;
/** Squared distance, in standard deviations, beyond which a tap is off the grid */
const OFF_GRID = 9;
/** Log density of a stray tap: about one in seven seconds */
const STRAY = -2;

const LENGTHS = [8, 16, 32, 64] as const;
const LENGTH_HABIT = [-1, 0, -1.5, -3.5] as const;
/** How readily each sixteenth of the beat is used, before hearing anything */
const SLOT_USE = [0.55, 0.12, 0.36, 0.16] as const;
/** Below 1: a slot is nearly always played or nearly never, not now and then */
const DECISIVENESS = 0.4;

/** Share of wrong hits a shorter loop may make before the longer phrase is kept */
const MISREPRESENTED = 0.18;

const QUICK_HITS = 12;
const QUICK_KEEP = 40;
const FULL_KEEP = 14;

/** A Kalman filter on (time of the current grid position, seconds per beat) */
interface Tracker {
  position: number;
  time: number;
  period: number;
  varTime: number;
  covariance: number;
  varPeriod: number;
}

interface Track {
  readonly swing: number;
  readonly tracker: Tracker;
  next: number;
  score: number;
}

/** A tempo reading over all hits: which slot each fell on, NaN for strays */
interface Fit {
  readonly swing: number;
  readonly slots: number[];
  readonly start: Tracker;
  readonly end: Tracker;
  /** Log score of each hit's timing */
  readonly timing: readonly number[];
}

interface Reading {
  readonly fit: Fit;
  readonly length: number;
  /** Any slot number that is a downbeat */
  readonly downbeat: number;
  /** Hits before this one were only trying the surface */
  readonly from: number;
  readonly score: number;
}

const modulo = (value: number, size: number): number => ((value % size) + size) % size;

function nearestSlot(position: number, swing: number): number {
  const beat = Math.floor(position);
  const phase = position - beat;
  const first = swing / 2;
  const third = (1 + swing) / 2;
  if (phase < swing) {
    if (phase < first / 2) return beat * 4;
    return beat * 4 + (phase < (first + swing) / 2 ? 1 : 2);
  }
  if (phase < (swing + third) / 2) return beat * 4 + 2;
  return beat * 4 + (phase < (third + 1) / 2 ? 3 : 4);
}

/** Move to the slot nearest `time` and learn from the miss. Returns the slot, or NaN for a stray. */
function follow(tracker: Tracker, time: number, swing: number): { slot: number; score: number } {
  const slot = nearestSlot(tracker.position + (time - tracker.time) / tracker.period, swing);
  const beats = slotToBeat(slot, swing) - tracker.position;
  const varTime =
    tracker.varTime + 2 * beats * tracker.covariance + beats * beats * tracker.varPeriod;
  const spread = varTime + JITTER * JITTER;
  const miss = time - (tracker.time + beats * tracker.period);
  if ((miss * miss) / spread > OFF_GRID) return { slot: NaN, score: STRAY };

  const covariance = tracker.covariance + beats * tracker.varPeriod;
  const varPeriod = tracker.varPeriod + Math.abs(beats) * (WANDER * tracker.period) ** 2;
  const gainTime = varTime / spread;
  const gainPeriod = covariance / spread;
  tracker.position += beats;
  tracker.time += beats * tracker.period + gainTime * miss;
  tracker.period += gainPeriod * miss;
  tracker.varTime = varTime * (1 - gainTime);
  tracker.covariance = covariance * (1 - gainTime);
  tracker.varPeriod = varPeriod - gainPeriod * covariance;
  return { slot, score: -0.5 * (Math.log(2 * Math.PI * spread) + (miss * miss) / spread) };
}

/** Cheap stand-in for the pattern score while there are too many tempos to look at closely */
const QUICK_SLOT = SLOT_USE.map((use) => Math.log(use / 1.6));

/**
 * Follow the performance backwards from its end at every plausible tempo and swing, dropping
 * hopeless ones early. Backwards, because the end is the part that must be right.
 */
function trackTempos(hits: readonly TimedHit[]): Track[] {
  let tracks: Track[] = [];
  const step = Math.log(SLOWEST / FASTEST) / (PERIODS - 1);
  // The very last tap may be a stray, so also try leaving it out
  for (const skipped of hits.length > 5 ? [0, 1] : [0]) {
    const anchor = hits[hits.length - 1 - skipped];
    if (anchor === undefined) continue;
    for (let i = 0; i < PERIODS; i++) {
      const period = FASTEST * Math.exp(i * step);
      for (const swing of SWINGS) {
        // On a straight grid all four slots look alike; the pattern decides later which is the beat
        for (const slot of swing === 0.5 ? [0] : [0, 2]) {
          tracks.push({
            swing,
            tracker: {
              position: slotToBeat(slot, swing),
              time: anchor.time,
              period,
              varTime: JITTER * JITTER,
              covariance: 0,
              varPeriod: (0.6 * step * period) ** 2,
            },
            next: hits.length - 2 - skipped,
            score: skipped * STRAY,
          });
        }
      }
    }
  }
  const run = (track: Track, until: number): void => {
    for (; track.next >= until; track.next--) {
      const { slot, score } = follow(track.tracker, hits[track.next]?.time ?? 0, track.swing);
      track.score += score;
      if (Number.isNaN(slot)) continue;
      const use =
        track.swing === 0.5 ? Math.log(0.25) : (QUICK_SLOT[modulo(slot, SLOTS_PER_BEAT)] ?? 0);
      track.score += Math.log(track.tracker.period) + use;
    }
  };
  const best = (keep: number): void => {
    tracks.sort((a, b) => b.score - a.score);
    const kept: Track[] = [];
    for (const track of tracks) {
      if (kept.length >= keep) break;
      // Neighbouring tempos quickly converge on the same reading
      const isNew = kept.every(
        ({ swing, tracker }) =>
          swing !== track.swing ||
          Math.abs(tracker.period / track.tracker.period - 1) > 0.004 ||
          Math.abs(
            modulo(
              tracker.position -
                track.tracker.position +
                0.5 -
                (tracker.time - track.tracker.time) / tracker.period,
              1,
            ) - 0.5,
          ) > 0.06,
      );
      if (isNew) kept.push(track);
    }
    tracks = kept;
  };
  for (const track of tracks) run(track, Math.max(0, hits.length - QUICK_HITS));
  best(QUICK_KEEP);
  for (const track of tracks) run(track, 0);
  best(FULL_KEEP);
  return tracks;
}

/** Play the reading forwards from its beginning, so the tracker ends at the player's final tempo */
function fitForwards(hits: readonly TimedHit[], start: Tracker, swing: number): Fit {
  const end: Tracker = {
    ...start,
    varTime: start.varTime + JITTER * JITTER,
    covariance: 0,
    varPeriod: start.varPeriod + (0.01 * start.period) ** 2,
  };
  const timing: number[] = [];
  const slots = hits.map((hit) => {
    const { slot, score } = follow(end, hit.time, swing);
    timing.push(score);
    return slot;
  });
  return { swing, slots, start, end, timing };
}

/** Running sums of log(x), log(x + 1), ... so a slot's evidence is three look-ups */
function risingLogs(start: number, count: number): Float64Array {
  const sums = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) sums[i + 1] = (sums[i] ?? 0) + Math.log(start + i);
  return sums;
}

interface Evidence {
  readonly hit: readonly Float64Array[];
  readonly empty: readonly Float64Array[];
  readonly any: Float64Array;
}

function prepareEvidence(voices: number, passes: number): Evidence {
  const use = SLOT_USE.map((share) => (share * DECISIVENESS) / voices);
  return {
    hit: use.map((a) => risingLogs(a, passes)),
    empty: use.map((a) => risingLogs(DECISIVENESS - a, passes)),
    any: risingLogs(DECISIVENESS, passes),
  };
}

function tempoHabit(period: number): number {
  const distance = Math.log(60 / period / 108) / 0.3;
  return -2.2 * distance * distance;
}

/** Best loop length and downbeat for one tempo reading, taking the groove to begin at hit `from` */
function readPattern(
  hits: readonly TimedHit[],
  voiceOf: readonly number[],
  voices: number,
  evidence: Evidence,
  fit: Fit,
  from: number,
  isWholePerformance: boolean,
): Reading | null {
  const { slots } = fit;
  const used: number[] = [];
  let first = Infinity;
  let last = -Infinity;
  let strays = 0;
  for (let i = from; i < slots.length; i++) {
    const slot = slots[i] ?? NaN;
    if (Number.isNaN(slot)) {
      strays++;
      continue;
    }
    used.push(i);
    first = Math.min(first, slot);
    last = Math.max(last, slot);
  }
  const opening = used[0];
  if (opening === undefined || used.length < MIN_HITS - 1) return null;
  const openingSlot = slots[opening] ?? 0;
  const span = last - first + 1;
  // Hits left out as try-outs are paid for as strays
  const timing = fit.timing.reduce((sum, score, i) => sum + (i < from ? STRAY : score), 0);
  const base = timing + tempoHabit(fit.end.period) - (fit.swing === 0.5 ? 0 : 1);
  const beatPhases = fit.swing === 0.5 ? [0, 1, 2, 3] : [0];
  let best: Reading | null = null;

  LENGTHS.forEach((length, index) => {
    // Two beats is a loop only if that is all there was; repeated, it is half a bar
    const bar = length === 8 && span > 12 ? 16 : length;
    if (length > 16 && span <= length / 2) return;
    const passes = Math.floor(span / length);
    const extra = span % length;
    const counts = new Uint8Array(length * voices);
    const seen = new Set<number>();
    let doubles = 0;
    for (const i of used) {
      const slot = slots[i] ?? 0;
      const voice = voiceOf[i] ?? 0;
      const key = (slot - first) * voices + voice;
      if (seen.has(key)) doubles++;
      else {
        seen.add(key);
        const cell = modulo(slot - first, length) * voices + voice;
        counts[cell] = (counts[cell] ?? 0) + 1;
      }
    }
    const loudness = new Float64Array(length);
    let total = 0;
    for (const i of used) {
      const cell = modulo((slots[i] ?? 0) - first, length);
      loudness[cell] = (loudness[cell] ?? 0) + (hits[i]?.velocity ?? 0);
      total += hits[i]?.velocity ?? 0;
    }

    for (const phase of beatPhases) {
      let pattern = 0;
      for (let cell = 0; cell < length; cell++) {
        const kind = modulo(first + cell - phase, SLOTS_PER_BEAT);
        const chances = passes + (cell < extra ? 1 : 0);
        if (chances === 0) break;
        for (let voice = 0; voice < voices; voice++) {
          const n = counts[cell * voices + voice] ?? 0;
          pattern +=
            (evidence.hit[kind]?.[n] ?? 0) +
            (evidence.empty[kind]?.[chances - n] ?? 0) -
            (evidence.any[chances] ?? 0);
        }
      }
      for (let beat = 0; beat < bar; beat += SLOTS_PER_BEAT) {
        const downbeat = modulo(phase - first, SLOTS_PER_BEAT) + beat + first;
        const wait = modulo(downbeat - openingSlot, bar);
        // Most people begin on the one; some lead into it with a short pickup
        let habit = wait === 0 ? 0 : wait <= 4 ? -3.5 : -5;
        if (!isWholePerformance) habit *= 0.25;
        const accent =
          ((loudness[modulo(downbeat - first, length)] ?? 0) / Math.max(total, 1e-9)) * length;
        habit += Math.min(1.2, accent * 0.15);
        const score =
          base +
          pattern +
          habit +
          (LENGTH_HABIT[index] ?? 0) +
          // Strays inside the groove are already paid for in the timing
          doubles * STRAY -
          from * 1.5 -
          strays * 0.5;
        if (best === null || score > best.score) best = { fit, length: bar, downbeat, from, score };
      }
    }
  });
  return best;
}

/** Share of hits that a loop of `length` slots would get wrong when it stands in for every pass */
function misrepresented(hits: readonly TimedHit[], reading: Reading, length: number): number {
  const slots = reading.fit.slots.filter((slot, i) => i >= reading.from && !Number.isNaN(slot));
  const first = Math.min(...slots);
  const last = Math.max(...slots);
  const counts = new Map<string, { n: number; start: number }>();
  hits.forEach(({ voiceId }, i) => {
    const slot = reading.fit.slots[i] ?? NaN;
    if (i < reading.from || Number.isNaN(slot)) return;
    const place = modulo(slot - first, length);
    const key = `${String(place)} ${String(voiceId)}`;
    const cell = counts.get(key) ?? { n: 0, start: first + place };
    cell.n++;
    counts.set(key, cell);
  });
  let wrong = 0;
  for (const { n, start } of counts.values()) {
    const chances = Math.floor((last - start) / length) + 1;
    wrong += Math.max(0, Math.min(n, chances - n));
  }
  return wrong / slots.length;
}

/**
 * Whether bars take turns: some sound is played every time in one of each pair and never in the
 * other, at least twice over. One such hit is enough to make it a longer phrase, because a slip
 * does not come back on schedule.
 */
function takesTurns(hits: readonly TimedHit[], reading: Reading, length: number): boolean {
  const { slots } = reading.fit;
  const played = new Set<string>();
  let first = Infinity;
  let last = -Infinity;
  hits.forEach(({ voiceId }, i) => {
    const slot = slots[i] ?? NaN;
    if (i < reading.from || Number.isNaN(slot)) return;
    played.add(`${String(slot)} ${String(voiceId)}`);
    first = Math.min(first, slot);
    last = Math.max(last, slot);
  });
  const voices = new Set(hits.map((hit) => hit.voiceId));
  for (let place = first; place < first + length; place++) {
    // Two of each kind of bar
    if (place + 3 * length > last) break;
    for (const voice of voices) {
      const count = [0, 0];
      const chances = [0, 0];
      for (let slot = place, bar = 0; slot <= last; slot += length, bar = 1 - bar) {
        chances[bar] = (chances[bar] ?? 0) + 1;
        if (played.has(`${String(slot)} ${String(voice)}`)) count[bar] = (count[bar] ?? 0) + 1;
      }
      const [a = 0, b = 0] = count;
      if ((a === chances[0] && b === 0) || (b === chances[1] && a === 0)) return true;
    }
  }
  return false;
}

/**
 * Bars can be alike enough to share a pulse yet still say different things. If folding them
 * together would lose what was played, keep the longer phrase.
 */
function keepPhrase(hits: readonly TimedHit[], reading: Reading): Reading {
  const slots = reading.fit.slots.filter((slot, i) => i >= reading.from && !Number.isNaN(slot));
  const opening = slots[0] ?? 0;
  const span = Math.max(...slots) - Math.min(...slots) + 1;
  let { length } = reading;
  while (length >= 16 && length < 64 && span > length + 4) {
    if (takesTurns(hits, reading, length)) {
      length *= 2;
      continue;
    }
    const wrong = misrepresented(hits, reading, length);
    if (wrong < MISREPRESENTED) break;
    // Mistakes look the same at every length; a real second bar explains the differences away
    const isExplained = [2, 4].some(
      (times) =>
        length * times <= 64 && misrepresented(hits, reading, length * times) < wrong * 0.6,
    );
    if (!isExplained) break;
    length *= 2;
  }
  if (length === reading.length) return reading;
  const into = modulo(opening - reading.downbeat, reading.length);
  // A short pickup leads into the first bar, it is not the end of a phrase nobody heard
  const isPickup = reading.length - into <= SLOTS_PER_BEAT;
  return { ...reading, length, downbeat: opening - into + (isPickup ? reading.length : 0) };
}

/** Off-beat position the player actually used, pulled towards straight when there is little to go on */
function measureSwing(hits: readonly TimedHit[], fit: Fit, downbeat: number): number {
  let sum = 0;
  let count = 0;
  const onBeat = hits.flatMap(({ time }, i) => {
    const slot = (fit.slots[i] ?? NaN) - downbeat;
    return modulo(slot, SLOTS_PER_BEAT) === 0 ? [{ time, beat: slot / SLOTS_PER_BEAT }] : [];
  });
  hits.forEach(({ time }, i) => {
    const slot = (fit.slots[i] ?? NaN) - downbeat;
    if (modulo(slot, SLOTS_PER_BEAT) !== 2) return;
    const before = onBeat.filter((other) => other.beat <= slot / SLOTS_PER_BEAT).pop();
    const after = onBeat.find((other) => other.beat > slot / SLOTS_PER_BEAT);
    // Measure between neighbouring beats, where tempo drift cannot reach
    if (before === undefined || after === undefined || after.beat - before.beat > 2) return;
    const position =
      before.beat +
      ((time - before.time) / (after.time - before.time)) * (after.beat - before.beat);
    sum += position - Math.floor(slot / SLOTS_PER_BEAT);
    count++;
  });
  const measured = (sum + 0.5) / (count + 1);
  const swing = count === 0 ? fit.swing : count < 3 ? (measured + fit.swing) / 2 : sum / count;
  // Closer to straight than anyone can hear or this can measure
  return swing < 0.525 ? 0.5 : Math.min(0.667, swing);
}

/** One loop out of many passes: what was played in at least half of them, at its average timing */
function condense(
  hits: readonly TimedHit[],
  { fit, length, downbeat, from }: Reading,
  offsets: readonly number[],
): LoopHit[] {
  interface Cell {
    readonly slot: number;
    readonly voiceId: number;
    count: number;
    offset: number;
    velocity: number;
    latest: number;
  }
  const cells = new Map<string, Cell>();
  const played = new Set<string>();
  const perVoice = new Map<number, number>();
  const used = hits.flatMap((hit, i) => {
    const slot = fit.slots[i] ?? NaN;
    return i < from || Number.isNaN(slot) ? [] : [{ hit, slot, offset: offsets[i] ?? 0 }];
  });
  const first = Math.min(...used.map(({ slot }) => slot));
  const last = Math.max(...used.map(({ slot }) => slot));
  for (const { hit, slot, offset } of used) {
    const once = `${String(slot)} ${String(hit.voiceId)}`;
    if (played.has(once)) continue;
    played.add(once);
    perVoice.set(hit.voiceId, (perVoice.get(hit.voiceId) ?? 0) + 1);
    const place = modulo(slot - downbeat, length);
    const key = `${String(place)} ${String(hit.voiceId)}`;
    const cell = cells.get(key) ?? {
      slot: place,
      voiceId: hit.voiceId,
      count: 0,
      offset: 0,
      velocity: 0,
      latest: 0,
    };
    cell.count++;
    cell.offset += offset;
    cell.velocity += hit.velocity;
    cell.latest = slot;
    cells.set(key, cell);
  }

  const result: LoopHit[] = [];
  const beats = length / SLOTS_PER_BEAT;
  for (let place = 0; place < length; place++) {
    const here = [...cells.values()].filter((cell) => cell.slot === place);
    if (here.length === 0) continue;
    const start = first + modulo(place - modulo(first - downbeat, length), length);
    const chances = Math.floor((last - start) / length) + 1;
    // A misheard voice splits one part's hits over two cells; count hits per pass, not cells
    const wanted = Math.round(here.reduce((sum, cell) => sum + cell.count, 0) / chances);
    here.sort(
      (a, b) =>
        b.count - a.count ||
        (perVoice.get(b.voiceId) ?? 0) - (perVoice.get(a.voiceId) ?? 0) ||
        b.latest - a.latest,
    );
    for (const cell of here.slice(0, wanted)) {
      const grid = slotToBeat(place, fit.swing);
      result.push({
        beat: modulo(grid + cell.offset / cell.count, beats),
        grid,
        voiceId: cell.voiceId,
        velocity: Math.min(1, Math.max(0, cell.velocity / cell.count)),
      });
    }
  }
  return result.sort((a, b) => a.beat - b.beat);
}

/** Keep the latest performance, in order, without the double triggers of a bouncing finger */
function tidy(input: readonly TimedHit[]): TimedHit[] {
  const sorted = input.filter((hit) => Number.isFinite(hit.time)).sort((a, b) => a.time - b.time);
  let hits: TimedHit[] = [];
  for (const hit of sorted) {
    const previous = hits[hits.length - 1];
    if (previous !== undefined && hit.time - previous.time > NEW_START_SECONDS) hits = [];
    const isBounce = hits
      .slice(-3)
      .some((h) => h.voiceId === hit.voiceId && hit.time - h.time < DOUBLE_TRIGGER_SECONDS);
    if (!isBounce) hits.push(hit);
  }
  return hits;
}

/**
 * Find the loop in a free performance: no click, a wandering tempo, and any number of passes
 * including less than two. Pure, and quick enough to run after every tap.
 */
export function inferLoop(input: readonly TimedHit[]): InferredLoop | null {
  const hits = tidy(input);
  const firstTime = hits[0]?.time ?? 0;
  const seconds = (hits[hits.length - 1]?.time ?? 0) - firstTime;
  if (hits.length < MIN_HITS || seconds <= 0) return null;
  // The caller forgets old taps; a full memory may begin anywhere in the groove
  const isWholePerformance = seconds < MEMORY_SECONDS - 4;

  const ids = [...new Set(hits.map((hit) => hit.voiceId))];
  const voiceOf = hits.map((hit) => ids.indexOf(hit.voiceId));
  const passes = Math.ceil((seconds / FASTEST) * SLOTS_PER_BEAT) + 8;
  const evidence = prepareEvidence(ids.length, passes);
  const read = (fit: Fit, from: number): Reading | null =>
    readPattern(hits, voiceOf, ids.length, evidence, fit, from, isWholePerformance);

  const readings: Reading[] = [];
  for (const { tracker, swing } of trackTempos(hits)) {
    const reading = read(fitForwards(hits, tracker, swing), 0);
    if (reading !== null) readings.push(reading);
  }
  readings.sort((a, b) => b.score - a.score);
  // The same pulse counted at half or double speed is always worth a second look
  for (const { fit } of readings.slice(0, 3)) {
    for (const times of [0.5, 2]) {
      const period = fit.start.period * times;
      if (period < FASTEST || period > SLOWEST) continue;
      const reading = read(fitForwards(hits, { ...fit.start, position: 0, period }, fit.swing), 0);
      if (reading !== null) readings.push(reading);
    }
  }
  readings.sort((a, b) => b.score - a.score);
  let best = readings[0];
  if (best === undefined) return null;
  // A tap or two to try the surface may come before the groove
  if (hits.length >= MIN_HITS + 3) {
    for (const { fit } of readings.slice(0, 5)) {
      for (const from of [1, 2]) {
        const reading = read(fit, from);
        if (reading !== null && reading.score > best.score) best = reading;
      }
    }
  }
  return finish(hits, keepPhrase(hits, best), ids.length, seconds);
}

function finish(
  hits: readonly TimedHit[],
  best: Reading,
  voices: number,
  seconds: number,
): InferredLoop | null {
  // Renumber from the downbeat, then follow once more on the player's own swing
  const swing = measureSwing(hits, best.fit, best.downbeat);
  const slots = best.fit.slots.map((slot) => slot - best.downbeat);
  const known = slots.flatMap((slot, i) =>
    i < best.from || Number.isNaN(slot)
      ? []
      : [{ i, beat: slotToBeat(slot, swing), time: hits[i]?.time ?? 0 }],
  );
  const forwards = smooth(known, best.fit.end.period);
  const backwards = smooth([...known].reverse(), best.fit.end.period).reverse();
  const end = forwards[forwards.length - 1];
  const last = known[known.length - 1];
  if (end === undefined || last === undefined) return null;

  // Where the grid was at each hit, judged from both sides, gives the hit's own push or drag
  const offsets = new Array<number>(hits.length).fill(0);
  known.forEach(({ i, time }, k) => {
    const a = forwards[k];
    const b = backwards[k];
    if (a === undefined || b === undefined) return;
    const weight = b.varTime / (a.varTime + b.varTime);
    offsets[i] = (time - (a.time * weight + b.time * (1 - weight))) / end.period;
  });

  const beats = best.length / SLOTS_PER_BEAT;
  const reading = { ...best, downbeat: 0, fit: { ...best.fit, swing, slots } };
  const loopHits = condense(hits, reading, offsets);
  if (loopHits.length === 0) return null;
  const pass = Math.floor(last.beat / beats) * beats;

  // Against the same number of taps falling anywhere at all
  const rate = hits.length / seconds;
  const chance = hits.length * (Math.log(rate / voices) - 1);
  const surprise = best.score - chance;
  // A handful of taps fits some grid or other by luck, so few hits need stronger evidence
  const needed = Math.min(4.8, Math.max(3.5, 4.8 - 0.22 * (hits.length - 8)));
  const strayShare = 1 - known.length / hits.length;
  const confidence =
    Math.min(1, 1.1 - strayShare) / (1 + Math.exp(0.62 - (surprise - needed) / 1.5));
  return {
    loop: { bpm: 60 / end.period, beats, swing, hits: loopHits },
    startTime: end.time + (pass - end.position) * end.period,
    confidence,
  };
}

/** The tracker again, for hits whose place on the grid is already settled */
function smooth(
  known: readonly { readonly beat: number; readonly time: number }[],
  period: number,
): Tracker[] {
  const [first] = known;
  if (first === undefined) return [];
  const { beat, time } = first;
  const states: Tracker[] = [];
  let state: Tracker = {
    position: beat,
    time,
    period,
    varTime: JITTER * JITTER,
    covariance: 0,
    varPeriod: (0.05 * period) ** 2,
  };
  states.push(state);
  for (const next of known.slice(1)) {
    const beats = next.beat - state.position;
    const varTime = state.varTime + 2 * beats * state.covariance + beats * beats * state.varPeriod;
    const covariance = state.covariance + beats * state.varPeriod;
    const varPeriod = state.varPeriod + Math.abs(beats) * (WANDER * period) ** 2;
    const spread = varTime + JITTER * JITTER;
    const miss = next.time - (state.time + beats * state.period);
    state = {
      position: next.beat,
      time: state.time + beats * state.period + (varTime / spread) * miss,
      period: state.period + (covariance / spread) * miss,
      varTime: varTime * (1 - varTime / spread),
      covariance: covariance * (1 - varTime / spread),
      varPeriod: varPeriod - (covariance * covariance) / spread,
    };
    states.push(state);
  }
  return states;
}
