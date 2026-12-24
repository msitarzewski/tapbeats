import type { BandPart, VoiceRole } from '@/types/resonance';

const PART_LEVEL: Record<BandPart, number> = { bass: 0.62, chords: 0.3, lead: 0.42 };
const PART_ROOM: Record<BandPart, number> = { bass: 0.04, chords: 0.35, lead: 0.3 };

export interface Placement {
  readonly gain: number;
  readonly pan: number;
}

/** Level and position in the mix, shared by live playback and the exported file. */
export function placeHit(role: VoiceRole, velocity: number): Placement {
  // Squared: what feels like a half-strength tap should sound clearly quieter
  const gain = 0.25 + 0.75 * velocity * velocity;
  return { gain, pan: role === 'high' ? 0.25 : role === 'accent' ? -0.3 : 0 };
}

export function placeNote(part: BandPart, velocity: number): Placement {
  const gain = PART_LEVEL[part] * (0.5 + 0.5 * velocity);
  return { gain, pan: part === 'lead' ? 0.22 : part === 'chords' ? -0.18 : 0 };
}

/** How fast a note dies once its written length is over, as a time constant */
export const NOTE_RELEASE = 0.07;

/** Short decaying noise, darker as it fades: a small wooden room, not a cathedral. */
function roomImpulse(ctx: BaseAudioContext, seconds = 0.9): AudioBuffer {
  const length = Math.floor(seconds * ctx.sampleRate);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  let seed = 7;
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    let low = 0;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      const t = i / length;
      const smoothing = 0.55 - 0.45 * t;
      low += (seed / 2147483648 - 1 - low) * smoothing;
      data[i] = low * Math.exp(-5.5 * t);
    }
  }
  return buffer;
}

/** Drums and band into one bus. `output` is also what the listener must learn to ignore. */
export class Mixer {
  readonly output: GainNode;
  private readonly dry: GainNode;
  private readonly room: ConvolverNode;
  private readonly live = new Set<AudioBufferSourceNode>();

  constructor(private readonly ctx: AudioContext) {
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -14;
    glue.ratio.value = 3;
    glue.attack.value = 0.006;
    glue.release.value = 0.16;

    this.output = ctx.createGain();
    this.output.gain.value = 0.85;
    this.dry = ctx.createGain();
    this.room = ctx.createConvolver();
    this.room.buffer = roomImpulse(ctx);

    this.dry.connect(glue);
    this.room.connect(glue);
    glue.connect(this.output);
    this.output.connect(ctx.destination);
  }

  hit(buffer: AudioBuffer, when: number, role: VoiceRole, velocity: number): void {
    this.play(buffer, when, placeHit(role, velocity), 0.1);
  }

  note(buffer: AudioBuffer, part: BandPart, when: number, velocity: number, seconds: number): void {
    this.play(buffer, when, placeNote(part, velocity), PART_ROOM[part], seconds);
  }

  /** Stop everything scheduled or sounding, with a fade too short to notice but not a click. */
  silence(): void {
    const now = this.ctx.currentTime;
    this.dry.gain.cancelScheduledValues(now);
    this.dry.gain.setTargetAtTime(0, now, 0.012);
    for (const source of this.live) source.stop(now + 0.08);
    this.live.clear();
    this.dry.gain.setTargetAtTime(1, now + 0.09, 0.002);
  }

  private play(
    buffer: AudioBuffer,
    when: number,
    { gain, pan }: Placement,
    roomSend: number,
    seconds?: number,
  ): void {
    const { ctx } = this;
    const at = Math.max(when, ctx.currentTime);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const level = ctx.createGain();
    level.gain.setValueAtTime(gain, at);
    source.start(at);
    if (seconds !== undefined && seconds < buffer.duration) {
      level.gain.setTargetAtTime(0, at + seconds, NOTE_RELEASE);
      source.stop(at + seconds + 0.5);
    }
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    const send = ctx.createGain();
    send.gain.value = roomSend;
    source.connect(level).connect(panner);
    panner.connect(this.dry);
    panner.connect(send).connect(this.room);
    this.live.add(source);
    source.onended = () => {
      this.live.delete(source);
      panner.disconnect();
      send.disconnect();
    };
  }
}
