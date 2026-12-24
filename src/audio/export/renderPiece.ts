import { encodeWav } from './wavEncoder';

/** One sound at one moment. Buffers are mono, at the mix's sample rate, and may be shared. */
export interface MixEvent {
  /** Seconds from the start of the piece */
  readonly time: number;
  readonly buffer: Float32Array;
  readonly gain: number;
  /** -1 left .. 1 right */
  readonly pan: number;
}

export interface MixInput {
  readonly events: readonly MixEvent[];
  readonly sampleRate: number;
  /** Musical length in seconds, without tails */
  readonly duration: number;
  /**
   * true: exactly `duration` long, with every tail wrapped round to the start, so it repeats
   * for ever without a seam. false: plays once and rings out into silence.
   */
  readonly loop?: boolean;
  /** 0 dry .. 1 very wet. Default 0.18: the size of a desk in a room */
  readonly reverb?: number;
}

export interface StereoMix {
  readonly left: Float32Array;
  readonly right: Float32Array;
}

const CEILING = 0.97;
const DEFAULT_REVERB = 0.18;
/** Seconds for the room to fall by 60 dB */
const REVERB_TIME = 0.9;
const TARGET_RMS = 0.14;
const MAX_LIFT = 8;
/** Loudest peak handed to the limiter, so it only ever shaves about 3 dB */
const MAX_DRIVE = 1.4;

function layDown(events: readonly MixEvent[], length: number, sampleRate: number, isLoop: boolean) {
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  // Soften the cut if a buffer stops before it has died away
  const fade = Math.round(0.003 * sampleRate);
  for (const { time, buffer, gain, pan } of events) {
    if (!Number.isFinite(time) || !Number.isFinite(gain) || length === 0) continue;
    // Constant power, unity in the middle
    const angle = ((Math.min(1, Math.max(-1, Number.isFinite(pan) ? pan : 0)) + 1) * Math.PI) / 4;
    const toLeft = gain * Math.SQRT2 * Math.cos(angle);
    const toRight = gain * Math.SQRT2 * Math.sin(angle);
    const start = Math.round(time * sampleRate);
    for (let i = 0; i < buffer.length; i++) {
      let at = start + i;
      if (isLoop) at = ((at % length) + length) % length;
      else if (at < 0) continue;
      else if (at >= length) break;
      const remaining = buffer.length - i;
      const sample = (buffer[i] ?? 0) * (remaining < fade ? remaining / fade : 1);
      if (!Number.isFinite(sample)) continue;
      left[at] = (left[at] ?? 0) + sample * toLeft;
      right[at] = (right[at] ?? 0) + sample * toRight;
    }
  }
  return { left, right };
}

/** Mutually prime-ish delays in seconds: a small room with no single audible pitch */
const DELAYS = [0.0211, 0.0257, 0.0299, 0.0341, 0.0383, 0.0433, 0.0479, 0.0541];

/**
 * A small room: eight damped delay lines feeding one another through a Householder matrix.
 * `passes` runs the input round more than once and keeps the last lap, which is how a loop
 * gets the reverb of its own previous repeat.
 */
function addRoom(mix: StereoMix, sampleRate: number, amount: number, passes: number): void {
  const { left, right } = mix;
  const lines = DELAYS.map((seconds) => new Float32Array(Math.round(seconds * sampleRate)));
  const decays = lines.map((line) => Math.pow(10, (-3 * line.length) / (REVERB_TIME * sampleRate)));
  const heads = new Int32Array(lines.length);
  const damped = new Float32Array(lines.length);
  const taps = new Float32Array(lines.length);
  const damping = Math.exp((-2 * Math.PI * 5200) / sampleRate);
  // Keep bass out of the room so the low end stays firm
  const lowCut = Math.exp((-2 * Math.PI * 220) / sampleRate);
  let lowLeft = 0;
  let lowRight = 0;
  const count = left.length;
  const dryLeft = passes > 1 ? left.slice() : left;
  const dryRight = passes > 1 ? right.slice() : right;

  for (let pass = 1; pass <= passes; pass++) {
    for (let i = 0; i < count; i++) {
      const inLeft = dryLeft[i] ?? 0;
      const inRight = dryRight[i] ?? 0;
      lowLeft = inLeft + (lowLeft - inLeft) * lowCut;
      lowRight = inRight + (lowRight - inRight) * lowCut;
      const sendLeft = (inLeft - lowLeft) * 0.35;
      const sendRight = (inRight - lowRight) * 0.35;

      let sum = 0;
      for (let n = 0; n < lines.length; n++) {
        const out = lines[n]?.[heads[n] ?? 0] ?? 0;
        const smooth = out + ((damped[n] ?? 0) - out) * damping;
        damped[n] = smooth;
        taps[n] = smooth;
        sum += smooth;
      }
      let wetLeft = 0;
      let wetRight = 0;
      for (let n = 0; n < lines.length; n++) {
        const line = lines[n];
        if (line === undefined) continue;
        const tap = taps[n] ?? 0;
        const isLeft = n % 2 === 0;
        const head = heads[n] ?? 0;
        const send = isLeft ? sendLeft : sendRight;
        line[head] = send + (tap - (sum * 2) / lines.length) * (decays[n] ?? 0);
        heads[n] = head + 1 === line.length ? 0 : head + 1;
        const sign = n % 4 < 2 ? 1 : -1;
        if (isLeft) wetLeft += tap * sign;
        else wetRight += tap * sign;
      }
      if (pass === passes) {
        left[i] = inLeft + wetLeft * amount * 2;
        right[i] = inRight + wetRight * amount * 2;
      }
    }
  }
}

/** Gentle 2:1 glue above -15 dB with a soft knee; both sides share one gain so the image holds still */
function compress({ left, right }: StereoMix, sampleRate: number, passes: number): void {
  const attack = Math.exp(-1 / (0.012 * sampleRate));
  const release = Math.exp(-1 / (0.16 * sampleRate));
  const threshold = -15;
  const knee = 8;
  let envelope = 0;
  for (let pass = 1; pass <= passes; pass++) {
    for (let i = 0; i < left.length; i++) {
      const l = left[i] ?? 0;
      const r = right[i] ?? 0;
      const level = Math.max(Math.abs(l), Math.abs(r));
      envelope = level + (envelope - level) * (level > envelope ? attack : release);
      if (pass < passes) continue;
      const over = 20 * Math.log10(envelope + 1e-9) - threshold;
      let cut = 0;
      if (over >= knee / 2) cut = over / 2;
      else if (over > -knee / 2) cut = (over + knee / 2) ** 2 / (4 * knee);
      const gain = Math.pow(10, -cut / 20);
      left[i] = l * gain;
      right[i] = r * gain;
    }
  }
}

function measure({ left, right }: StereoMix): { peak: number; rms: number } {
  let peak = 0;
  let energy = 0;
  for (let i = 0; i < left.length; i++) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    peak = Math.max(peak, Math.abs(l), Math.abs(r));
    energy += (l * l + r * r) / 2;
  }
  return { peak, rms: Math.sqrt(energy / Math.max(1, left.length)) };
}

/** Bring every piece to a similar loudness, then catch what sticks out before it arrives */
function limit(mix: StereoMix, sampleRate: number, isLoop: boolean): void {
  const { left, right } = mix;
  const count = left.length;
  const { peak, rms } = measure(mix);
  if (count === 0 || peak < 1e-6) return;
  const lift = Math.min(TARGET_RMS / Math.max(rms, 1e-6), MAX_DRIVE / peak, MAX_LIFT);

  const reach = Math.max(1, Math.min(count, Math.round(0.003 * sampleRate)));
  const release = 1 - Math.exp(-1 / (0.08 * sampleRate));
  const needed = (index: number): number => {
    const i = isLoop ? index % count : index;
    if (i >= count) return 1;
    const level = Math.max(Math.abs(left[i] ?? 0), Math.abs(right[i] ?? 0)) * lift;
    return level > CEILING ? CEILING / level : 1;
  };

  // Lowest gain needed over the next `reach` samples, recovering slowly, then smoothed over the
  // same window: the average can never exceed what any sample inside it requires.
  const held = new Float32Array(count);
  const queue = new Int32Array(count * 2 + reach + 1);
  let gain = 1;
  let front = 0;
  let back = 0;
  let next = 0;
  const laps = isLoop ? 2 : 1;
  for (let i = 0; i < count * laps; i++) {
    for (; next <= i + reach; next++) {
      const value = needed(next);
      while (back > front && needed(queue[back - 1] ?? 0) >= value) back--;
      queue[back++] = next;
    }
    while ((queue[front] ?? 0) < i) front++;
    gain = Math.min(needed(queue[front] ?? 0), gain + (1 - gain) * release);
    held[i % count] = gain;
  }

  let total = 0;
  const heldAt = (i: number): number =>
    i >= 0 ? (held[i] ?? 1) : isLoop ? (held[i + count] ?? 1) : 1;
  for (let i = -reach + 1; i <= 0; i++) total += heldAt(i);
  for (let i = 0; i < count; i++) {
    if (i > 0) total += heldAt(i) - heldAt(i - reach);
    const amount = (total / reach) * lift;
    left[i] = Math.min(0.98, Math.max(-0.98, (left[i] ?? 0) * amount));
    right[i] = Math.min(0.98, Math.max(-0.98, (right[i] ?? 0) * amount));
  }
}

/** Mix a whole piece offline. Pure arithmetic: no AudioContext, same input, same samples. */
export function mixPiece(input: MixInput): StereoMix {
  const { events, sampleRate } = input;
  const isLoop = input.loop === true;
  const body = Math.max(0, Math.round(input.duration * sampleRate));
  const amount = Math.min(1, Math.max(0, input.reverb ?? DEFAULT_REVERB));
  const tail = amount > 0 ? Math.round(REVERB_TIME * sampleRate) : 0;
  let length = body;
  if (!isLoop) {
    for (const { time, buffer } of events) {
      if (Number.isFinite(time)) {
        length = Math.max(length, Math.round(time * sampleRate) + buffer.length);
      }
    }
    length += tail;
  }

  const mix = layDown(events, length, sampleRate, isLoop);
  // A loop is heard mid-flight, so let the room and the compressor settle before keeping a lap
  const settle = (seconds: number): number =>
    isLoop && length > 0 ? 1 + Math.ceil((seconds * sampleRate) / length) : 1;
  if (amount > 0) addRoom(mix, sampleRate, amount, settle(REVERB_TIME * 1.5));
  compress(mix, sampleRate, settle(1));
  limit(mix, sampleRate, isLoop);

  if (!isLoop) {
    const fade = Math.min(length, Math.round(0.03 * sampleRate));
    for (let i = 0; i < fade; i++) {
      const at = length - 1 - i;
      mix.left[at] = (mix.left[at] ?? 0) * (i / fade);
      mix.right[at] = (mix.right[at] ?? 0) * (i / fade);
    }
  }
  return mix;
}

/** Hand a finished mix to the app's WAV encoder */
export function mixToWav({ left, right }: StereoMix, sampleRate: number): Blob {
  return encodeWav({
    numberOfChannels: 2,
    sampleRate,
    length: left.length,
    getChannelData: (channel) => (channel === 0 ? left : right),
  });
}
