// @ts-nocheck
/* eslint-disable no-undef */

/**
 * tap-listener
 *
 * Hears taps. Input 0 is the microphone; input 1 is exactly what the app is sending to the
 * speakers, so that the app does not hear itself as a tap.
 *
 *   mic -> echo canceller -> band energies every hop (~0.7 ms) -> onset test -> 'hit', 'audio'
 *   reference -----^------------> band energies -> learned echo level --^
 *
 * An onset must rise above three things in each band: the room's noise, the ring of the
 * previous tap, and the echo the reference predicts.
 *
 * Messages out (objects are reused; postMessage copies them, so process() allocates nothing):
 *   { type: 'hit', id, time, velocity, attack }              ~3-6 ms after the attack
 *   { type: 'audio', id, samples, length, preRoll, sampleRate, echo }   samples.length >= length,
 *                                    echo: 0..1, how much of the first 40 ms may be the app itself
 *   { type: 'level', level, echoDelay }                      echoDelay < 0 until learned
 * Messages in: { type: 'sensitivity', value: 0..1 }, { type: 'stop' },
 *   { type: 'echoDelay', value }   seconds, as learned the last time the mic was open
 */

/** Five frequency bands, plus a sixth "surprise" band: what a linear predictor cannot foresee */
const BANDS = 6;
const FILTERS = 5;
const BAND_CENTRES = [130, 420, 1200, 3500, 9000];
/** One-pole smoothing per band: narrow bands fluctuate more from hop to hop */
const BAND_SMOOTHING = [0.35, 0.6, 0.85, 1, 1, 1];
/**
 * A ringing glass is loud but predictable; the next tap on it is not. The predictor learns the
 * ring within a few milliseconds, so taps stand out from it that no level could reveal.
 */
const PREDICTOR_ORDER = 24;
const PREDICTOR_RATE = 0.5;

const PRE_ROLL_SECONDS = 0.01;
const RING_OUT_SECONDS = 0.4;
/** The part of a recording that decides which voice it is */
const BODY_SECONDS = 0.04;
/** How much of the attack the 'hit' message describes */
const ATTACK_SECONDS = 0.003;
const REFRACTORY_SECONDS = 0.03;
/** An attack is compared with the level this long before it */
const LOOKBACK_SECONDS = 0.0035;
/** How fast a tap's ring is forgotten: if few bands agree, and if most do */
const MASK_DECAY_SECONDS = 0.03;
const FAST_MASK_DECAY_SECONDS = 0.016;
const WARM_UP_SECONDS = 0.12;
const LEVEL_INTERVAL_SECONDS = 0.05;

/** Energy ratios an onset must exceed, at medium sensitivity */
const OVER_NOISE = 16;
const OVER_RING = 2;
/** A guess at the echo must not cost real taps; once it is known, playback comes first */
const OVER_GUESSED_ECHO = 2;
const OVER_ECHO = 3;
/** Echo that is only faded back in is known well, but its attack may be a little off */
const OVER_LEFT_IN = 4;

/** How much of a sound's level can show up as surprise when it starts */
const SURPRISE_SHARE = 0.3;

/** No browser plays and records a sound faster than this */
const MIN_ECHO_DELAY_SECONDS = 0.008;
const MAX_ECHO_DELAY_SECONDS = 0.4;
/** Evidence needed to believe a delay; one clear echo adds up to 9 */
const ENOUGH_ECHOES = 18;
/** What a laptop or phone speaker loses in each band; only a first guess */
const SMALL_SPEAKER_DB = [-12, -4, 0, 0, 0, 0];
const NEAR_SPEAKER_DB = [-2, 0, 0, 0, 0, 0];
/** Sound that starts this long after a tap is not the app answering it, but music of its own */
const ANSWER_SECONDS = 0.15;
/** ...unless that tap is still owed one: a new object is answered once it has been analysed */
const LATE_ANSWER_SECONDS = 1;
/** By then the echo of a late answer has been and gone, on nearly any device */
const LATE_ECHO_SECONDS = 0.25;
/** An echo may show this many hops early or late */
const ECHO_SLACK_HOPS = 4;
/** Below this the reference counts as silence (band energy) */
const REFERENCE_FLOOR = 1e-8;
/** Music is louder than this; the fading end of a loop that was just stopped is not */
const MUSIC_FLOOR = 1e-5;
/** Music does not pause this long. What follows is a new start */
const MUSIC_PAUSE_SECONDS = 0.5;

/** Attack descriptor: band levels, then how the energy is spread over the attack */
const ATTACK_BANDS = [150, 300, 500, 750, 1050, 1500, 2100, 3000, 4200, 6000, 8500, 11500];
const ATTACK_LENGTH = 14;
const ATTACK_RANGE_DB = 40;

// Echo canceller: partitioned frequency-domain Kalman filter, zero added latency
const AEC_BLOCK = 128;
const AEC_SIZE = 256;
const AEC_BINS = 129;
/** Length of echo it models, from just before the learned delay */
const AEC_SECONDS = 0.06;
/** Partitions cleaned per block, at two small FFTs each */
const AEC_CONSTRAINED = 6;
/** Expected power gain of the echo path, per partition, before anything is learned */
const AEC_DOUBT = 0.1;
/** What may be left of the mic's energy before cancelling at a suspected delay is believed */
const USEFUL_RESIDUE = 0.5;

class Fft {
  constructor(size) {
    this.size = size;
    this.cos = new Float32Array(size / 2);
    this.sin = new Float32Array(size / 2);
    this.reverse = new Uint32Array(size);
    const bits = Math.round(Math.log2(size));
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.sin[i] = Math.sin((2 * Math.PI * i) / size);
    }
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      this.reverse[i] = r;
    }
  }

  /** In place. direction -1 = forward, 1 = inverse (unscaled) */
  run(re, im, direction) {
    const n = this.size;
    for (let i = 0; i < n; i++) {
      const j = this.reverse[i];
      if (j > i) {
        const r = re[i];
        re[i] = re[j];
        re[j] = r;
        const m = im[i];
        im[i] = im[j];
        im[j] = m;
      }
    }
    for (let half = 1; half < n; half <<= 1) {
      const step = n / (half << 1);
      for (let i = 0; i < n; i += half << 1) {
        for (let j = 0, t = 0; j < half; j++, t += step) {
          const c = this.cos[t];
          const s = direction * this.sin[t];
          const a = i + j;
          const b = a + half;
          const tr = c * re[b] - s * im[b];
          const ti = c * im[b] + s * re[b];
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }
}

/** Removes the linear part of the speaker-to-mic path from the microphone signal */
class EchoCanceller {
  constructor(rate) {
    this.parts = Math.ceil((AEC_SECONDS * rate) / AEC_BLOCK);
    const size = this.parts * AEC_BINS;
    /** Partitions between the reference and the start of the filter; -1 = delay not known yet */
    this.offset = -1;
    this.stored = this.parts + Math.ceil((MAX_ECHO_DELAY_SECONDS * rate) / AEC_BLOCK);
    this.fft = new Fft(AEC_SIZE);
    this.xr = new Float32Array(this.stored * AEC_BINS);
    this.xi = new Float32Array(this.stored * AEC_BINS);
    this.wr = new Float32Array(size);
    this.wi = new Float32Array(size);
    this.doubt = new Float32Array(size);
    this.noise = new Float32Array(AEC_BINS);
    this.expected = new Float32Array(AEC_BINS);
    this.er = new Float32Array(AEC_BINS);
    this.ei = new Float32Array(AEC_BINS);
    this.re = new Float32Array(AEC_SIZE);
    this.im = new Float32Array(AEC_SIZE);
    this.last = new Float32Array(AEC_BLOCK);
    this.head = 0;
    this.constrain = 0;
    this.changed = new Float32Array(this.parts);
    this.quietBlocks = 1e9;
    /** Blocks to go without learning, because a tap is ringing */
    this.pause = 0;
    this.micEnergy = 0;
    this.residualEnergy = 0;
    this.blend = 1;
    /** The delay is only suspected: do nothing unless the echo clearly shrinks */
    this.mustProve = false;
    /** Echo the filter knows of but, while faded out, leaves in its output */
    this.leftIn = new Float32Array(AEC_BLOCK);
  }

  /** Start afresh for an echo that begins `delayFrames` after the reference */
  aim(delayFrames) {
    this.offset = Math.max(0, Math.floor((delayFrames - AEC_BLOCK / 2) / AEC_BLOCK));
    this.wr.fill(0);
    this.wi.fill(0);
    this.noise.fill(0);
    this.changed.fill(0);
    for (let p = 0; p < this.parts; p++) {
      // Echoes fade: expect little from the late partitions
      this.doubt.fill(AEC_DOUBT * Math.exp(-p / 6) + 1e-4, p * AEC_BINS, (p + 1) * AEC_BINS);
    }
  }

  /** out = mic with the predicted echo of `ref` removed */
  process(mic, ref, out) {
    this.leftIn.fill(0);
    let refEnergy = 0;
    for (let i = 0; i < AEC_BLOCK; i++) refEnergy += ref[i] * ref[i];
    this.quietBlocks = refEnergy > 1e-9 ? 0 : this.quietBlocks + 1;
    if (this.quietBlocks > this.stored) {
      for (let i = 0; i < AEC_BLOCK; i++) out[i] = mic[i];
      this.last.fill(0);
      return;
    }

    const { parts, xr, xi, wr, wi, doubt, noise, expected, re, im, er, ei, changed } = this;
    this.head = this.head === 0 ? this.stored - 1 : this.head - 1;
    for (let i = 0; i < AEC_BLOCK; i++) {
      re[i] = this.last[i];
      re[i + AEC_BLOCK] = ref[i];
      this.last[i] = ref[i];
    }
    im.fill(0);
    this.fft.run(re, im, -1);
    const headOffset = this.head * AEC_BINS;
    for (let k = 0; k < AEC_BINS; k++) {
      xr[headOffset + k] = re[k];
      xi[headOffset + k] = im[k];
    }

    if (this.offset < 0) {
      for (let i = 0; i < AEC_BLOCK; i++) out[i] = mic[i];
      return;
    }

    // Predicted echo, and how much echo the filter's own doubt could account for
    for (let k = 0; k < AEC_BINS; k++) {
      re[k] = 0;
      im[k] = 0;
      expected[k] = 0;
    }
    for (let p = 0; p < parts; p++) {
      const x = ((this.head + this.offset + p) % this.stored) * AEC_BINS;
      const w = p * AEC_BINS;
      for (let k = 0; k < AEC_BINS; k++) {
        const ar = xr[x + k];
        const ai = xi[x + k];
        const br = wr[w + k];
        const bi = wi[w + k];
        re[k] += ar * br - ai * bi;
        im[k] += ar * bi + ai * br;
        expected[k] += (ar * ar + ai * ai) * doubt[w + k];
      }
    }
    for (let k = 1; k < AEC_BLOCK; k++) {
      re[AEC_SIZE - k] = re[k];
      im[AEC_SIZE - k] = -im[k];
    }
    this.fft.run(re, im, 1);

    // If cancelling makes things louder (the path just changed), fade it out at once
    let micEnergy = 0;
    let residualEnergy = 0;
    for (let i = 0; i < AEC_BLOCK; i++) {
      const e = mic[i] - re[i + AEC_BLOCK] / AEC_SIZE;
      micEnergy += mic[i] * mic[i];
      residualEnergy += e * e;
    }
    this.micEnergy += 0.1 * (micEnergy - this.micEnergy);
    this.residualEnergy += 0.1 * (residualEnergy - this.residualEnergy);
    const from = this.blend;
    const isUseful = !this.mustProve || this.residualEnergy < USEFUL_RESIDUE * this.micEnergy;
    if (
      !isUseful ||
      residualEnergy > 1.2 * micEnergy ||
      this.residualEnergy > 1.1 * this.micEnergy
    ) {
      this.blend = 0;
    } else {
      this.blend = Math.min(1, from + 0.25);
    }
    for (let i = 0; i < AEC_BLOCK; i++) {
      const echo = re[i + AEC_BLOCK] / AEC_SIZE;
      const mix = from + ((this.blend - from) * (i + 1)) / AEC_BLOCK;
      out[i] = mic[i] - mix * echo;
      this.leftIn[i] = (1 - mix) * echo;
      re[i] = 0;
      re[i + AEC_BLOCK] = mic[i] - echo;
    }
    im.fill(0);
    this.fft.run(re, im, -1);

    if (this.pause > 0) {
      this.pause--;
      return;
    }

    // A tap is error the echo cannot explain: `noise` jumps with it and learning pauses
    for (let k = 0; k < AEC_BINS; k++) {
      const power = re[k] * re[k] + im[k] * im[k];
      noise[k] = power > noise[k] ? power : noise[k] + 0.1 * (power - noise[k]);
      const scale = 1 / (expected[k] + noise[k] + 1e-9);
      expected[k] = scale;
      er[k] = re[k] * scale;
      ei[k] = im[k] * scale;
    }
    for (let p = 0; p < parts; p++) {
      const x = ((this.head + this.offset + p) % this.stored) * AEC_BINS;
      const w = p * AEC_BINS;
      let change = 0;
      for (let k = 0; k < AEC_BINS; k++) {
        const ar = xr[x + k];
        const ai = xi[x + k];
        const d = doubt[w + k];
        const ur = d * (ar * er[k] + ai * ei[k]);
        const ui = d * (ar * ei[k] - ai * er[k]);
        wr[w + k] += ur;
        wi[w + k] += ui;
        change += ur * ur + ui * ui;
        const certainty = 0.5 * d * (ar * ar + ai * ai) * expected[k];
        const power = wr[w + k] * wr[w + k] + wi[w + k] * wi[w + k];
        doubt[w + k] = 0.998 * d * (1 - certainty) + 0.002 * power + 1e-9;
      }
      changed[p] += change;
    }

    // Circular convolution lets the filter act before its cause. Undo that where the filter
    // changed most, plus one partition in turn so that none is forgotten.
    for (let n = 0; n < AEC_CONSTRAINED; n++) {
      let part = this.constrain;
      if (n > 0) {
        for (let p = 0; p < parts; p++) if (changed[p] > changed[part]) part = p;
      }
      changed[part] = 0;
      this.constrainPartition(part * AEC_BINS);
    }
    this.constrain = (this.constrain + 1) % parts;
  }

  /** Keep only the first half of a partition's impulse response */
  constrainPartition(w) {
    const { wr, wi, re, im } = this;
    for (let k = 0; k < AEC_BINS; k++) {
      re[k] = wr[w + k];
      im[k] = wi[w + k];
    }
    im[0] = 0;
    im[AEC_BLOCK] = 0;
    for (let k = 1; k < AEC_BLOCK; k++) {
      re[AEC_SIZE - k] = re[k];
      im[AEC_SIZE - k] = -im[k];
    }
    this.fft.run(re, im, 1);
    for (let i = 0; i < AEC_BLOCK; i++) {
      re[i] /= AEC_SIZE;
      im[i] = 0;
      re[i + AEC_BLOCK] = 0;
      im[i + AEC_BLOCK] = 0;
    }
    this.fft.run(re, im, -1);
    for (let k = 0; k < AEC_BINS; k++) {
      wr[w + k] = re[k];
      wi[w + k] = im[k];
    }
  }
}

/** Normalised LMS linear predictor */
class Predictor {
  constructor() {
    this.weights = new Float32Array(PREDICTOR_ORDER);
    // Kept twice, so that the last samples are always contiguous
    this.past = new Float32Array(2 * PREDICTOR_ORDER);
    this.at = 0;
    this.energy = 0;
  }

  /** The part of x that the samples before it did not foretell */
  surprise(x) {
    const { weights, past, at } = this;
    let guess = 0;
    for (let i = 0; i < PREDICTOR_ORDER; i++) guess += weights[i] * past[at + i];
    const error = x - guess;
    const step = (PREDICTOR_RATE * error) / (this.energy + 1e-7);
    for (let i = 0; i < PREDICTOR_ORDER; i++) weights[i] += step * past[at + i];
    const oldest = past[at];
    this.energy = Math.max(0, this.energy + x * x - oldest * oldest);
    past[at] = x;
    past[at + PREDICTOR_ORDER] = x;
    this.at = at + 1 === PREDICTOR_ORDER ? 0 : at + 1;
    return error;
  }
}

/** Band energies of one signal, one value per band per hop */
class BandMeter {
  constructor(rate, hop) {
    this.hop = hop;
    this.b0 = new Float64Array(BANDS);
    this.a1 = new Float64Array(BANDS);
    this.a2 = new Float64Array(BANDS);
    this.z1 = new Float64Array(BANDS);
    this.z2 = new Float64Array(BANDS);
    this.sum = new Float64Array(BANDS);
    this.energy = new Float32Array(BANDS);
    this.predictor = new Predictor();
    for (let b = 0; b < FILTERS; b++) {
      const w = (2 * Math.PI * Math.min(BAND_CENTRES[b], rate * 0.35)) / rate;
      const alpha = Math.sin(w) / (2 * 0.8);
      this.b0[b] = alpha / (1 + alpha);
      this.a1[b] = (-2 * Math.cos(w)) / (1 + alpha);
      this.a2[b] = (1 - alpha) / (1 + alpha);
    }
  }

  push(x) {
    for (let b = 0; b < FILTERS; b++) {
      const y = this.b0[b] * x + this.z1[b];
      this.z1[b] = this.z2[b] - this.a1[b] * y;
      this.z2[b] = -this.b0[b] * x - this.a2[b] * y;
      this.sum[b] += y * y;
    }

    const surprise = this.predictor.surprise(x);
    this.sum[FILTERS] += surprise * surprise;
    return surprise;
  }

  endHop() {
    for (let b = 0; b < BANDS; b++) {
      this.energy[b] += BAND_SMOOTHING[b] * (this.sum[b] / this.hop - this.energy[b]);
      this.sum[b] = 0;
    }
  }
}

/** Finds the echo's delay by matching the rises in the reference to rises in the mic */
class DelayFinder {
  constructor(hopSeconds) {
    this.lags = Math.ceil(MAX_ECHO_DELAY_SECONDS / hopSeconds);
    this.shortest = Math.round(MIN_ECHO_DELAY_SECONDS / hopSeconds);
    this.typical = 0.1 / hopSeconds;
    this.rises = new Float32Array(this.lags);
    this.match = new Float32Array(this.lags);
    this.at = 0;
    this.sinceSearch = 0;
    /** In hops; -1 until there is at least a suspicion */
    this.delay = -1;
    /** Proven by several echoes, not just suspected */
    this.isSure = false;
    this.sinceLoneSound = 1e9;
    /** Hops until a suspected echo is overdue, and how many never came */
    this.dueIn = -1;
    this.absences = 0;
  }

  /** Both arguments: how sharply the level just rose, 0 if it did not */
  push(micRise, refRise) {
    const { lags, rises, match } = this;
    this.at = (this.at + 1) % lags;
    this.sinceLoneSound++;
    if (micRise > 0 && this.sinceLoneSound >= this.shortest) {
      this.suspect(this.sinceLoneSound);
      this.sinceLoneSound = 1e9;
    }
    if (!this.isSure && this.delay >= 0) this.checkSuspicion(micRise, refRise);
    rises[this.at] = refRise;
    if (micRise > 0) {
      for (let lag = 0; lag < lags; lag++) {
        const i = this.at - lag;
        match[lag] = match[lag] * 0.99 + micRise * rises[i < 0 ? i + lags : i];
      }
    }
    if (++this.sinceSearch >= 64) {
      this.sinceSearch = 0;
      this.search();
    }
  }

  search() {
    const { lags, match } = this;
    let best = this.shortest;
    for (let lag = best; lag < lags - 1; lag++) if (this.near(lag) > this.near(best)) best = lag;
    if (!this.isSharp(best)) return;
    // In a steady loop the echo also lines up with later repeats; the first is the real one
    for (let lag = this.shortest; lag < best - 4; lag++) {
      if (this.near(lag) > 0.85 * this.near(best) && this.isSharp(lag)) {
        best = match[lag + 1] > match[lag] ? lag + 1 : lag;
        break;
      }
    }
    if (!this.isSure || this.near(best) > 1.3 * this.near(this.delay)) this.delay = best;
    this.isSure = true;
  }

  /** The app just made a sound with no tap beside it: what the mic hears next may be its echo */
  soundedAlone() {
    this.sinceLoneSound = 0;
  }

  /** With headphones there is no echo; what looked like one was the player's next tap */
  checkSuspicion(micRise, refRise) {
    if (this.dueIn >= 0) {
      if (micRise > 0 && this.dueIn <= 2 * ECHO_SLACK_HOPS) {
        this.dueIn = -1;
        this.absences = 0;
      } else if (--this.dueIn < 0 && ++this.absences >= 2) {
        this.delay = -1;
        this.absences = 0;
      }
    }
    if (refRise > 0 && this.dueIn < 0 && this.delay >= 0) {
      this.dueIn = this.delay + ECHO_SLACK_HOPS;
    }
  }

  /** A delay worth guarding against until the real one is proven */
  suspect(lag) {
    if (this.isSure || lag < this.shortest || lag > 2 * this.typical) return;
    this.delay = lag;
    this.dueIn = -1;
    this.absences = 0;
  }

  /** Evidence for a lag, forgiving one hop of rounding */
  near(lag) {
    return this.match[lag - 1] + this.match[lag] + this.match[lag + 1];
  }

  /** An echo always returns after the same time; a player keeping the beat is never that exact */
  isSharp(lag) {
    const { lags, match } = this;
    // Long delays are rare, and a steady player produces look-alikes there
    if (this.near(lag) < ENOUGH_ECHOES * (1 + lag / this.typical)) return false;
    let around = 0;
    let count = 0;
    for (let d = 5; d <= 30; d++) {
      if (lag - d >= 0) {
        around += match[lag - d];
        count++;
      }
      if (lag + d < lags) {
        around += match[lag + d];
        count++;
      }
    }
    return this.near(lag) > (12 * around) / count;
  }
}

/**
 * Learns how loud the echo is in each band, relative to a level derived from the reference.
 * Attacks and sustain are learned apart: a small speaker treats a click and a ring differently.
 */
class EchoLevel {
  /** `windowHops`: how long after a reference attack its echo may still peak */
  constructor(startDb, speakerDb, windowHops, attackDecay, sustainDecay) {
    this.windowHops = windowHops;
    this.attackDecay = attackDecay;
    this.sustainDecay = sustainDecay;
    this.startDb = startDb;
    this.speakerDb = speakerDb;
    this.attackDb = new Float32Array(BANDS);
    this.spreadDb = new Float32Array(BANDS);
    this.sustainDb = new Float32Array(BANDS);
    this.attacks = new Uint32Array(BANDS);
    this.forget();
    this.attackLevel = new Float32Array(BANDS);
    this.sustainLevel = new Float32Array(BANDS);
    this.windowLeft = new Int32Array(BANDS);
    this.refPeak = new Float32Array(BANDS);
    this.micPeak = new Float32Array(BANDS);
    this.micBefore = new Float32Array(BANDS);
    this.micLevel = new Float32Array(BANDS);
    this.predicted = new Float32Array(BANDS);
  }

  /** Back to the first guess: what was learned at one delay says nothing about another */
  forget() {
    for (let b = 0; b < BANDS; b++) {
      this.attackDb[b] = this.startDb + this.speakerDb[b];
      this.sustainDb[b] = this.attackDb[b];
      this.spreadDb[b] = 2;
      this.attacks[b] = 0;
    }
  }

  push(band, mic, ref, noise) {
    const isAttack = ref > REFERENCE_FLOOR && ref > 3 * this.attackLevel[band];
    this.attackLevel[band] = Math.max(ref, this.attackLevel[band] * this.attackDecay);
    this.sustainLevel[band] = Math.max(ref, this.sustainLevel[band] * this.sustainDecay);

    if (isAttack && this.windowLeft[band] === 0) {
      this.windowLeft[band] = this.windowHops;
      this.refPeak[band] = 0;
      this.micPeak[band] = 0;
      this.micBefore[band] = this.micLevel[band];
    }
    this.micLevel[band] = Math.max(mic, this.micLevel[band] * 0.8);
    if (this.windowLeft[band] > 0) {
      if (ref > this.refPeak[band]) this.refPeak[band] = ref;
      if (mic > this.micPeak[band]) this.micPeak[band] = mic;
      if (--this.windowLeft[band] === 0) this.learnAttack(band, noise);
    } else if (this.sustainLevel[band] > REFERENCE_FLOOR) {
      // The level that ~95% of the echo stays under; real taps are the rare exceptions
      const db = 10 * Math.log10((mic + 1e-12) / this.sustainLevel[band]);
      if (db < this.sustainDb[band]) this.sustainDb[band] -= 0.01;
      else if (mic > 6 * noise) this.sustainDb[band] += 0.2;
      // The ring of a real tap can outlast the echo; the same path cannot favour sustain so much
      const ceiling = this.attackDb[band] + this.spreadDb[band];
      if (this.sustainDb[band] > ceiling) this.sustainDb[band] = ceiling;
    }

    const attackDb = this.attackDb[band] + 2 * this.spreadDb[band];
    this.predicted[band] = Math.max(
      this.attackLevel[band] * Math.pow(10, attackDb / 10),
      this.sustainLevel[band] * Math.pow(10, this.sustainDb[band] / 10),
    );
  }

  learnAttack(band, noise) {
    const db = 10 * Math.log10((this.micPeak[band] + 1e-12) / this.refPeak[band]);
    let error = db - this.attackDb[band];
    // Buried in noise or in the ring of a tap, the echo is only known to be no louder than that
    if (error > 0 && this.micPeak[band] < Math.max(6 * noise, 4 * this.micBefore[band])) return;
    // Far above expectation is more likely a tap than a sudden change of volume
    if (error > 9) error = 9;
    let rate = Math.max(0.12, 1 / (2 + this.attacks[band]));
    // Over a long window a tap is likely among the echoes: the quietest windows tell the truth
    if (this.windowHops > 100) rate = error > 0 ? 0.05 : 0.4;
    this.attacks[band]++;
    this.attackDb[band] += rate * error;
    this.spreadDb[band] += rate * (Math.min(6, Math.abs(error)) - this.spreadDb[band]);
    if (this.spreadDb[band] < 1) this.spreadDb[band] = 1;
  }
}

class TapListenerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    const rate = sampleRate;
    this.rate = rate;
    // Power of two near 0.7 ms, so that hops divide the 128-sample block
    this.hop = 1 << Math.round(Math.log2(rate / 1500));
    const hopSeconds = this.hop / rate;
    this.hopFill = 0;

    this.canceller = new EchoCanceller(rate);
    this.clean = new Float32Array(AEC_BLOCK);
    this.refMono = new Float32Array(AEC_BLOCK);

    this.micMeter = new BandMeter(rate, this.hop);
    this.refMeter = new BandMeter(rate, this.hop);
    this.leftInMeter = new BandMeter(rate, this.hop);
    this.leftInPeak = new Float32Array(BANDS);
    this.delayFinder = new DelayFinder(hopSeconds);

    // Recording of the cleaned mic, indexed by absolute frame
    const ringSize = 1 << Math.ceil(Math.log2(0.6 * rate));
    this.ring = new Float32Array(ringSize);
    /** The same, but only what the predictor did not foresee: rings are gone, attacks stand out */
    this.surprises = new Float32Array(ringSize);
    this.ringMask = ringSize - 1;
    this.written = 0;
    this.firstFrame = -1;

    // Onset test
    this.lookback = Math.max(2, Math.round(LOOKBACK_SECONDS / hopSeconds));
    this.history = new Float32Array(BANDS * this.lookback);
    this.historyAt = 0;
    this.noise = new Float32Array(BANDS);
    this.mask = new Float32Array(BANDS);
    this.fastMask = new Float32Array(BANDS);
    this.fastMaskDecay = Math.exp(-hopSeconds / FAST_MASK_DECAY_SECONDS);
    this.maskDecay = Math.exp(-hopSeconds / MASK_DECAY_SECONDS);
    this.hopsHeard = 0;
    this.warmUpHops = Math.round(WARM_UP_SECONDS / hopSeconds);
    this.hopsSinceHit = 1e9;
    this.refractoryHops = Math.round(REFRACTORY_SECONDS / hopSeconds);
    this.sensitivity = 1;

    // Echo prediction, first without and later with a known delay
    this.refHops = this.delayFinder.lags + 8;
    this.refHistory = new Float32Array(BANDS * this.refHops);
    this.refAt = 0;
    const decay = (seconds) => Math.exp(-hopSeconds / seconds);
    const hops = (seconds) => Math.round(seconds / hopSeconds);
    // Two guesses while the delay is unknown. Between the player's own taps a miss costs more
    // than a false hit, so the guess is mild; under music it is the other way round.
    this.echoOfAnswers = new EchoLevel(-11, SMALL_SPEAKER_DB, hops(0.15), decay(0.1), decay(0.1));
    // A late answer comes alone, with no tap of the same moment to excuse the sound: for that one,
    // allow for a speaker with bass
    this.echoOfLateAnswer = new EchoLevel(-11, NEAR_SPEAKER_DB, hops(0.15), decay(0.1), decay(0.1));
    this.echoOfMusic = new EchoLevel(-4, NEAR_SPEAKER_DB, hops(0.4), decay(0.3), decay(0.3));
    this.echoDelayed = new EchoLevel(-10, SMALL_SPEAKER_DB, hops(0.01), decay(0.02), decay(0.03));
    /** Above 1 when the app is playing music rather than answering taps */
    this.unprompted = 0;
    this.answerHops = hops(ANSWER_SECONDS);
    this.lateAnswerHops = hops(LATE_ANSWER_SECONDS);
    /** Taps not answered yet, and how long ago the last of them was */
    this.owed = 0;
    this.owedHops = 0;
    this.sinceLateAnswer = 1e9;
    this.lateEchoHops = hops(LATE_ECHO_SECONDS);
    this.quietHops = 0;
    this.musicPauseHops = hops(MUSIC_PAUSE_SECONDS);
    this.aimedDelay = -1;
    this.echoStart = 0;
    this.rawPredictor = new Predictor();
    this.rawEnergy = 0;
    this.rawRise = new Float32Array(3);
    this.refRise = new Float32Array(3);
    this.micRiseDecay = decay(0.008);
    this.refRiseDecay = decay(0.025);

    // The hit being described, and the recording being completed
    this.triggerFrame = -1;
    this.tapPause = Math.round((0.06 * rate) / AEC_BLOCK);
    this.openId = -1;
    this.openFrame = 0;
    this.bodyFrames = Math.round(BODY_SECONDS * rate);
    this.bodyEnergy = 0;
    this.bodyEcho = 0;
    this.nextId = 0;
    this.lastHitFrame = -1e9;
    this.loudest = NaN;

    this.attackFrames = Math.round(ATTACK_SECONDS * rate);
    this.pickFrames = Math.round(0.008 * rate);
    this.preRollFrames = Math.round(PRE_ROLL_SECONDS * rate);
    this.ringOutFrames = Math.round(RING_OUT_SECONDS * rate);
    this.scratch = new Float32Array(this.pickFrames + AEC_BLOCK * 4 + this.attackFrames * 4);
    this.attackFft = new Fft(1 << Math.ceil(Math.log2(0.005 * rate)));
    this.attackRe = new Float32Array(this.attackFft.size);
    this.attackIm = new Float32Array(this.attackFft.size);
    this.attackPower = new Float32Array(ATTACK_BANDS.length);
    this.beforePower = new Float32Array(ATTACK_BANDS.length);

    this.levelFrames = Math.round(LEVEL_INTERVAL_SECONDS * rate);
    this.sinceLevel = 0;
    this.peak = 0;

    this.hitMessage = {
      type: 'hit',
      id: 0,
      time: 0,
      velocity: 0,
      attack: new Float32Array(ATTACK_LENGTH),
    };
    this.audioMessage = {
      type: 'audio',
      id: 0,
      samples: new Float32Array(this.preRollFrames + this.ringOutFrames),
      length: 0,
      preRoll: this.preRollFrames / rate,
      sampleRate: rate,
      echo: 0,
    };
    this.levelMessage = { type: 'level', level: 0, echoDelay: -1 };

    this.stopped = false;
    this.port.onmessage = (event) => {
      const data = event.data;
      if (data.type === 'stop') {
        if (this.openId >= 0) this.postAudio(this.written);
        this.stopped = true;
      } else if (data.type === 'echoDelay') {
        this.delayFinder.suspect(Math.round((data.value * this.rate) / this.hop));
      } else if (data.type === 'sensitivity') {
        // 0.5 is neutral; each end moves the thresholds by 10 dB
        this.sensitivity = Math.pow(10, 1 - 2 * Math.min(1, Math.max(0, data.value)));
      }
    };
  }

  process(inputs) {
    if (this.stopped) return false;
    const mic = inputs[0] && inputs[0][0];
    if (!mic || mic.length === 0) return true;
    const frames = mic.length;
    if (this.firstFrame < 0) this.firstFrame = currentFrame;
    this.written = currentFrame;

    // Reference: mono mix, silence when nothing is connected
    const reference = inputs[1];
    const channels = reference ? reference.length : 0;
    const usual = frames === AEC_BLOCK;
    let clean = mic;
    if (usual) {
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) sum += reference[c][i];
        this.refMono[i] = channels > 1 ? sum / channels : sum;
      }
      this.canceller.process(mic, this.refMono, this.clean);
      clean = this.clean;
    }

    for (let i = 0; i < frames; i++) {
      const x = clean[i];
      this.ring[(currentFrame + i) & this.ringMask] = x;
      const size = x < 0 ? -x : x;
      if (size > this.peak) this.peak = size;

      this.surprises[(currentFrame + i) & this.ringMask] = this.micMeter.push(x);
      this.refMeter.push(usual ? this.refMono[i] : 0);
      this.leftInMeter.push(usual ? this.canceller.leftIn[i] : 0);
      const surprise = this.rawPredictor.surprise(mic[i]);
      this.rawEnergy += surprise * surprise;

      if (++this.hopFill === this.hop) {
        this.hopFill = 0;
        this.written = currentFrame + i + 1;
        this.endHop();
      }
    }
    this.written = currentFrame + frames;

    if (this.triggerFrame >= 0) this.finishHit();
    if (this.openId >= 0 && this.written >= this.openFrame + this.ringOutFrames) {
      this.postAudio(this.openFrame + this.ringOutFrames);
    }

    this.sinceLevel += frames;
    if (this.sinceLevel >= this.levelFrames) this.postLevel();
    return true;
  }

  /** Once per hop: update every level, then ask whether a tap has just begun */
  endHop() {
    this.micMeter.endHop();
    this.refMeter.endHop();
    this.leftInMeter.endHop();
    const energy = this.micMeter.energy;

    let total = 0;
    for (let b = 0; b < BANDS; b++) total += energy[b];
    // Some devices deliver pure zeros while the mic opens; that is not the room's noise
    if (total === 0 && this.hopsHeard === 0) return;
    this.hopsHeard++;
    this.hopsSinceHit++;

    this.trackEcho(energy);

    // Nobody plays 50 dB softer than their loud taps; that is the tail of something
    const quietest = Number.isNaN(this.loudest) ? 0 : Math.pow(10, (this.loudest - 50) / 10);
    const isEchoKnown = this.delayFinder.isSure;
    const isEchoSuspected = this.delayFinder.delay >= 0 && !isEchoKnown;
    const isMusic = this.unprompted > 1;
    const isLate = this.sinceLateAnswer < this.lateEchoHops;
    const mild = isLate ? this.echoOfLateAnswer : this.echoOfAnswers;
    const guessed = isMusic ? this.echoOfMusic : mild;
    const { predicted } = isEchoKnown ? this.echoDelayed : guessed;
    const overEcho = isEchoKnown || isMusic ? OVER_ECHO : OVER_GUESSED_ECHO;
    for (let b = 0; b < BANDS; b++) {
      const leftIn = this.leftInMeter.energy[b];
      this.leftInPeak[b] = Math.max(leftIn, this.leftInPeak[b] * this.fastMaskDecay);
    }
    if (this.openId >= 0 && this.written - this.openFrame < this.bodyFrames) {
      for (let b = 0; b < FILTERS; b++) {
        this.bodyEnergy += energy[b];
        // Between answered taps an unknown echo may well be none at all (headphones)
        const level = isEchoSuspected ? this.echoDelayed.predicted[b] : predicted[b];
        if (isEchoKnown || isMusic || isEchoSuspected) {
          this.bodyEcho += Math.min(energy[b], level);
        }
      }
    }
    let over = 0;
    let bands = 0;
    let agreeing = 0;
    for (let b = 0; b < BANDS; b++) {
      const e = energy[b];
      const slot = b * this.lookback + this.historyAt;
      const before = this.history[slot];
      this.history[slot] = e;
      this.mask[b] = Math.max(this.mask[b] * this.maskDecay, before);
      this.fastMask[b] = Math.max(this.fastMask[b] * this.fastMaskDecay, before);

      // When the canceller lets go, the echo returns as suddenly as a tap; it must not pass for one
      let echo = overEcho * this.expectedEcho(predicted, b);
      if (isEchoSuspected) {
        // No extra margin: if the suspicion is wrong, this costs real taps
        echo = Math.max(echo, this.expectedEcho(this.echoDelayed.predicted, b));
      }
      echo += overEcho * OVER_LEFT_IN * this.expectedEcho(this.leftInPeak, b);
      let threshold = OVER_NOISE * this.noise[b] * this.sensitivity;
      threshold = Math.max(threshold, echo, quietest, 1e-10);
      if (e > Math.max(threshold, OVER_RING * this.fastMask[b])) agreeing++;
      // Rings hardly show in the surprise band, so there the previous tap is soon forgotten
      const ring = b === FILTERS ? this.fastMask[b] : this.mask[b];
      threshold = Math.max(threshold, OVER_RING * ring);
      if (e > threshold) {
        bands++;
        over = Math.max(over, e / threshold);
      }
      this.trackNoise(b, e);
    }
    this.historyAt = (this.historyAt + 1) % this.lookback;

    if (this.hopsHeard < this.warmUpHops || this.triggerFrame >= 0) return;
    if (this.hopsSinceHit < this.refractoryHops) return;
    // Two modes of one ring can beat against each other, but only a tap lifts every band at once
    if (bands >= 2 || over > 3 || agreeing >= 4) {
      this.triggerFrame = this.written;
      this.hopsSinceHit = 0;
    }
  }

  /** Bands overlap: a loud echo in one is heard, 7 dB down, in the next, and 17 dB in the one after */
  expectedEcho(predicted, b) {
    let echo = predicted[b];
    if (b === FILTERS) {
      // A predictor tuned to the room's hiss is surprised by smooth sounds that the reference's
      // own predictor, coming out of silence, foresaw: allow for that at any pitch
      for (let i = 0; i < FILTERS; i++) echo = Math.max(echo, SURPRISE_SHARE * predicted[i]);
      return echo;
    }
    if (b > 0) echo = Math.max(echo, 0.2 * predicted[b - 1]);
    if (b > 1) echo = Math.max(echo, 0.02 * predicted[b - 2]);
    if (b < FILTERS - 1) echo = Math.max(echo, 0.2 * predicted[b + 1]);
    if (b < FILTERS - 2) echo = Math.max(echo, 0.02 * predicted[b + 2]);
    return echo;
  }

  /** The noise floor sits near the 70th percentile of each band's level between taps */
  trackNoise(b, e) {
    if (this.hopsHeard < this.warmUpHops) {
      this.noise[b] += (e - this.noise[b]) / Math.min(this.hopsHeard, 60);
      return;
    }
    if (e < this.noise[b]) {
      this.noise[b] *= 0.9965;
    } else if (this.hopsSinceHit * this.hop > 0.15 * this.rate) {
      this.noise[b] *= 1.0015;
    }
    if (this.noise[b] < 1e-11) this.noise[b] = 1e-11;
  }

  trackEcho(energy) {
    const ref = this.refMeter.energy;
    this.refAt = (this.refAt + 1) % this.refHops;

    for (let b = 0; b < BANDS; b++) {
      this.refHistory[b * this.refHops + this.refAt] = ref[b];
    }
    // The delay is learned from the untouched mic: the canceller would hide the echo
    const raw = this.rawEnergy / this.hop;
    this.rawEnergy = 0;
    const refRise = this.rise(this.refRise, ref[FILTERS], 1e-7, this.refRiseDecay);
    this.delayFinder.push(
      this.rise(this.rawRise, raw, this.noise[FILTERS] + 1e-11, this.micRiseDecay),
      refRise,
    );
    this.trackPrompting(ref, refRise);

    const delay = this.delayFinder.delay;
    const { isSure } = this.delayFinder;
    this.canceller.mustProve = !isSure;
    if (delay < 0) {
      this.canceller.offset = -1;
      this.aimedDelay = -1;
    } else if (delay !== this.aimedDelay) {
      if (this.aimedDelay < 0 || Math.abs(delay - this.aimedDelay) > 2) {
        this.canceller.aim(delay * this.hop);
        this.echoDelayed.forget();
        this.echoStart = Math.floor((this.canceller.offset * AEC_BLOCK) / this.hop) - 1;
      }
      this.aimedDelay = delay;
    }
    const earliest = Math.max(0, Math.min(delay - 3, this.echoStart));
    for (let b = 0; b < BANDS; b++) {
      if (!this.delayFinder.isSure) {
        this.echoOfAnswers.push(b, energy[b], ref[b], this.noise[b]);
        this.echoOfLateAnswer.push(b, energy[b], ref[b], this.noise[b]);
        this.echoOfMusic.push(b, energy[b], ref[b], this.noise[b]);
      }
      if (delay < 0) continue;
      let strongest = 0;
      for (let lag = earliest; lag <= delay + 4; lag++) {
        const i = this.refAt - lag;
        const e = this.refHistory[b * this.refHops + (i < 0 ? i + this.refHops : i)];
        if (e > strongest) strongest = e;
      }
      this.echoDelayed.push(b, energy[b], strongest, this.noise[b]);
    }
  }

  /** Is the app answering taps, or playing by itself? */
  trackPrompting(ref, refRise) {
    if (++this.owedHops > this.lateAnswerHops) this.owed = 0;
    this.sinceLateAnswer++;
    this.quietHops++;
    for (let b = 0; b < FILTERS; b++) if (ref[b] > MUSIC_FLOOR) this.quietHops = 0;
    if (this.quietHops > this.musicPauseHops) this.unprompted = 0;
    if (this.nextId === 0 && this.triggerFrame < 0) {
      // Nobody has tapped yet, so any sound at all is music
      if (this.quietHops === 0) this.unprompted = 4;
    } else if (refRise > 0) {
      let isAnswer = this.hopsSinceHit < this.answerHops;
      if (this.owed > 0) {
        this.owed--;
        if (!isAnswer) {
          this.sinceLateAnswer = 0;
          this.delayFinder.soundedAlone();
        }
        isAnswer = true;
      }
      this.unprompted = Math.min(4, Math.max(0, this.unprompted + (isAnswer ? -1 : 1)));
    }
  }

  /**
   * Octaves by which the level jumped above what was sounding just before; 0..3.
   * memory: [fading peak, previous level, hops until another attack counts]
   */
  rise(memory, level, floor, decay) {
    const before = memory[0] + floor;
    memory[0] = Math.max(memory[1], memory[0] * decay);
    memory[1] = level;
    // One attack counts once, however long it keeps rising
    if (memory[2] > 0) memory[2]--;
    if (level < 4 * before || memory[2] > 0) return 0;
    memory[2] = 12;
    return Math.min(3, Math.log2(level / before) - 1);
  }

  /** Once enough of the attack is in: place it exactly, describe it, and report it */
  finishHit() {
    const start = Math.max(
      this.firstFrame,
      this.triggerFrame - this.pickFrames,
      this.lastHitFrame + this.attackFrames,
    );
    const onset = this.pickOnset(start, this.written);
    if (this.written - onset < this.attackFrames) return;
    this.triggerFrame = -1;

    if (this.openId >= 0) this.postAudio(onset - Math.round(0.0005 * this.rate));

    let peak = 1e-6;
    // A fixed stretch, so that a sound's velocity does not depend on where the block ended
    for (let f = onset; f < onset + this.attackFrames; f++) {
      const x = this.ring[f & this.ringMask];
      if (x > peak) peak = x;
      else if (-x > peak) peak = -x;
    }

    const message = this.hitMessage;
    message.id = this.nextId++;
    message.time = onset / this.rate;
    message.velocity = this.velocityOf(20 * Math.log10(peak));
    this.describeAttack(onset, message.attack);
    this.port.postMessage(message);

    this.owed++;
    this.owedHops = 0;
    this.canceller.pause = this.tapPause;
    this.openId = message.id;
    this.openFrame = onset;
    this.bodyEnergy = 0;
    this.bodyEcho = 0;
    this.lastHitFrame = onset;
  }

  /**
   * The frame that best splits [start, end) into "before" and "after": the split under which
   * two separate noise levels explain the signal most cheaply (Akaike's criterion).
   */
  pickOnset(start, end) {
    const n = Math.min(end - start, this.scratch.length);
    const x = this.scratch;
    let mean = 0;
    for (let i = 0; i < n; i++) {
      x[i] = this.surprises[(start + i) & this.ringMask];
      mean += x[i] / n;
    }
    let after = 0;
    for (let i = 0; i < n; i++) {
      x[i] = (x[i] - mean) * (x[i] - mean) + 1e-12;
      after += x[i];
    }
    let before = 0;
    let best = Infinity;
    let split = 0;
    const margin = Math.max(4, this.hop >> 2);
    for (let i = 0; i < n - margin; i++) {
      if (i >= margin) {
        const cost = i * Math.log(before / i) + (n - i) * Math.log(after / (n - i));
        if (cost < best) {
          best = cost;
          split = i;
        }
      }
      before += x[i];
      after -= x[i];
    }
    return start + split;
  }

  /** Loudness relative to this player's own loud taps, so any mic gain gives useful dynamics */
  velocityOf(db) {
    if (Number.isNaN(this.loudest)) this.loudest = db + 3;
    else this.loudest += (db > this.loudest ? 0.7 : 0.04) * (db - this.loudest);
    return Math.min(1, Math.max(0.05, 0.9 * Math.pow(10, (db - this.loudest) / 40)));
  }

  /**
   * attack[0..11]: band levels, 1 = strongest band, 0 = 40 dB below it. A band in which the tap
   * does not stand out from what was already sounding is negated: "no more than this".
   * attack[12..13]: share of the energy in the 1st and 2nd third of the attack.
   */
  describeAttack(onset, attack) {
    const length = this.attackFrames;
    const { attackPower, beforePower } = this;
    this.bandPower(onset, length, attackPower);
    this.bandPower(onset - length - (this.hop >> 1), length, beforePower);
    let strongest = 1e-15;
    for (let b = 0; b < ATTACK_BANDS.length; b++) {
      const own = attackPower[b] - beforePower[b];
      if (own > strongest) strongest = own;
    }
    for (let b = 0; b < ATTACK_BANDS.length; b++) {
      const isBuried = attackPower[b] < 4 * beforePower[b];
      const own = isBuried ? attackPower[b] : attackPower[b] - beforePower[b];
      const db = 10 * Math.log10(own / strongest + 1e-9);
      const level = Math.min(1, Math.max(0, 1 + db / ATTACK_RANGE_DB));
      attack[b] = isBuried ? -level : level;
    }
    let first = 0;
    let second = 0;
    let total = 1e-15;
    for (let i = 0; i < length; i++) {
      const x = this.ring[(onset + i) & this.ringMask];
      total += x * x;
      if (i * 3 < length) first += x * x;
      else if (i * 3 < 2 * length) second += x * x;
    }
    attack[12] = first / total;
    attack[13] = second / total;
  }

  bandPower(start, length, power) {
    const re = this.attackRe;
    const im = this.attackIm;
    const n = this.attackFft.size;
    for (let i = 0; i < n; i++) {
      const fade = i < length ? 0.5 + 0.5 * Math.cos((Math.PI * i) / length) : 0;
      const frame = start + i;
      re[i] = frame >= this.firstFrame ? this.ring[frame & this.ringMask] * fade : 0;
      im[i] = 0;
    }
    this.attackFft.run(re, im, -1);
    const binHz = this.rate / n;
    for (let b = 0; b < power.length; b++) {
      const centre = ATTACK_BANDS[b];
      const low = b === 0 ? 0 : Math.sqrt(centre * ATTACK_BANDS[b - 1]);
      const high = b === power.length - 1 ? centre * 1.2 : Math.sqrt(centre * ATTACK_BANDS[b + 1]);
      // Read the smooth spectrum at three points, so the result does not depend on bin size
      let sum = 0;
      for (let k = 0; k < 3; k++) {
        const at = (low + ((high - low) * (k + 0.5)) / 3) / binHz;
        const i = Math.floor(at);
        if (i + 1 > n / 2) break;
        const t = at - i;
        const p0 = re[i] * re[i] + im[i] * im[i];
        const p1 = re[i + 1] * re[i + 1] + im[i + 1] * im[i + 1];
        sum += p0 + t * (p1 - p0);
      }
      power[b] = sum;
    }
  }

  postAudio(endFrame) {
    const message = this.audioMessage;
    const start = this.openFrame - this.preRollFrames;
    const length = Math.min(message.samples.length, endFrame - start);
    for (let i = 0; i < message.samples.length; i++) {
      const frame = start + i;
      const heard = i < length && frame >= this.firstFrame;
      message.samples[i] = heard ? this.ring[frame & this.ringMask] : 0;
    }
    message.id = this.openId;
    message.length = length;
    message.echo = this.bodyEnergy > 0 ? this.bodyEcho / this.bodyEnergy : 0;
    this.port.postMessage(message);
    this.openId = -1;
  }

  postLevel() {
    const db = 20 * Math.log10(this.peak + 1e-6);
    const loudest = Number.isNaN(this.loudest) ? -20 : this.loudest;
    const message = this.levelMessage;
    message.level = Math.min(1, 0.9 * Math.pow(10, (db - loudest) / 40));
    const { delay, isSure } = this.delayFinder;
    message.echoDelay = isSure ? (delay * this.hop) / this.rate : -1;
    this.port.postMessage(message);
    this.peak = 0;
    this.sinceLevel = 0;
  }
}

registerProcessor('tap-listener', TapListenerProcessor);
