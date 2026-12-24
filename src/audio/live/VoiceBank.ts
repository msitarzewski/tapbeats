import { mergeBodies } from '@/audio/resonance/modal';
import { bodyPitch } from '@/audio/resonance/pitch';
import { renderDrum, renderPitched } from '@/audio/resonance/synth';
import type { BandPart, Body, Mode, Voice, VoiceRole } from '@/types/resonance';

/** Enough takes to average out a bad tap without letting old ones dominate */
const MAX_TAKES = 6;

const NOTE_SECONDS: Record<BandPart, number> = { bass: 1.1, chords: 1.8, lead: 1.4 };

interface Entry {
  takes: Body[];
  body: Body;
}

function loudestFreq(body: Body): number {
  // Amplitude-weighted log centre: one stray high mode should not make a palm hit "high"
  let sum = 0;
  let weight = 0;
  for (const m of body.modes) {
    sum += Math.log2(Math.max(20, m.freq)) * m.amp;
    weight += m.amp;
  }
  return weight > 0 ? 2 ** (sum / weight) : body.noise.centroid;
}

/**
 * Give each voice a job by comparing it with the others, lowest first. Voices in `cast` keep
 * the job they have: a loop that is playing must not change because someone tapped a glass.
 */
export function assignRoles(
  bodies: ReadonlyMap<number, Body>,
  cast: ReadonlyMap<number, VoiceRole> = new Map(),
): Map<number, VoiceRole> {
  if (cast.size > 0) {
    return new Map([...bodies.keys()].map((id) => [id, cast.get(id) ?? 'accent']));
  }
  const sorted = [...bodies].sort((a, b) => loudestFreq(a[1]) - loudestFreq(b[1]));
  const roles = new Map<number, VoiceRole>();
  sorted.forEach(([id, body], i) => {
    const alone = sorted.length === 1;
    if (alone) roles.set(id, loudestFreq(body) < 350 ? 'low' : 'mid');
    else if (i === 0) roles.set(id, 'low');
    else if (i === 1) roles.set(id, 'mid');
    else if (i === sorted.length - 1) roles.set(id, 'high');
    else roles.set(id, 'accent');
  });
  return roles;
}

function rings(mode: Mode): number {
  return mode.amp * mode.decay;
}

/** What the band is made of: whatever the player found that rings most. */
function mostResonant(bodies: Iterable<Body>): Body | null {
  let best: Body | null = null;
  let bestRing = -1;
  for (const body of bodies) {
    const ring = body.modes.reduce((sum, m) => sum + rings(m), 0);
    if (ring > bestRing) {
      best = body;
      bestRing = ring;
    }
  }
  return best;
}

const DEFAULT_ROOT = 57;

/** Key of the piece: the pitch of that object, or A when nothing really rings. */
export function rootMidi(voices: readonly Voice[]): number {
  const body = mostResonant(voices.map((v) => v.body));
  if (body === null) return DEFAULT_ROOT;
  const { midi, confidence } = bodyPitch(body);
  return confidence > 0.2 ? Math.round(midi) : DEFAULT_ROOT;
}

function isSameSet(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

/** The player's sounds: analysed bodies and the audio made from them. */
export class VoiceBank {
  private readonly entries = new Map<number, Entry>();
  /** The voices in use; the others wait in case the player divides their sounds differently */
  private used: ReadonlySet<number> = new Set();
  private roles = new Map<number, VoiceRole>();
  /** Jobs as cast, before the player's own choices */
  private cast = new Map<number, VoiceRole>();
  /** Jobs the player chose */
  private readonly chosen = new Map<number, VoiceRole>();
  /** In use but not part of the music: heard when struck, but the band is not made of them */
  private idle: ReadonlySet<number> = new Set();
  private readonly drums = new Map<number, AudioBuffer>();
  private readonly notes = new Map<string, AudioBuffer>();
  private bandBody: Body | null = null;
  /** While a loop plays, its voices and band keep their sound */
  private held = false;

  constructor(private readonly ctx: BaseAudioContext) {}

  /** Add one analysed tap to a voice. Returns true when the bank did not know it. */
  addTake(voiceId: number, take: Body): boolean {
    const entry = this.entries.get(voiceId);
    if (entry === undefined) {
      this.entries.set(voiceId, { takes: [take], body: take });
    } else {
      entry.takes = [...entry.takes, take].slice(-MAX_TAKES);
      entry.body = mergeBodies(entry.takes);
    }
    if (this.used.has(voiceId)) this.refresh([voiceId]);
    else this.drums.delete(voiceId);
    return entry === undefined;
  }

  /** Give a voice exactly this body and job, e.g. one that was taught */
  set(voiceId: number, body: Body, role: VoiceRole | null): void {
    const isSame = this.entries.get(voiceId)?.body === body;
    if (isSame && (this.chosen.get(voiceId) ?? null) === role) return;
    this.entries.set(voiceId, { takes: [body], body });
    if (role === null) this.chosen.delete(voiceId);
    else this.chosen.set(voiceId, role);
    if (this.used.has(voiceId)) this.refresh([voiceId]);
    else this.drums.delete(voiceId);
  }

  body(voiceId: number): Body | null {
    return this.entries.get(voiceId)?.body ?? null;
  }

  hold(held: boolean): void {
    this.held = held;
  }

  has(voiceId: number): boolean {
    return this.entries.has(voiceId);
  }

  load(voices: readonly Voice[]): void {
    this.clear();
    for (const v of voices) this.entries.set(v.id, { takes: [v.body], body: v.body });
    this.used = new Set(this.entries.keys());
    // The parts it was made with, which may not be what casting from scratch would give
    this.cast = new Map(voices.map((v) => [v.id, v.role]));
    const { held } = this;
    this.held = true;
    this.refresh(voices.map((v) => v.id));
    this.held = held;
  }

  /** Choose the voices that sound. The rest are kept, silent. */
  use(voiceIds: ReadonlySet<number>, idle: ReadonlySet<number> = new Set()): void {
    const known = new Set([...this.entries.keys()].filter((id) => voiceIds.has(id)));
    const resting = new Set([...known].filter((id) => idle.has(id)));
    if (isSameSet(known, this.used) && isSameSet(resting, this.idle)) return;
    this.used = known;
    this.idle = resting;
    this.refresh([]);
  }

  clear(): void {
    this.entries.clear();
    this.used = new Set();
    this.idle = new Set();
    this.chosen.clear();
    this.roles.clear();
    this.cast.clear();
    this.drums.clear();
    this.notes.clear();
    this.bandBody = null;
  }

  voices(): Voice[] {
    return this.sounding().map(([id, body]) => ({
      id,
      role: this.roles.get(id) ?? 'mid',
      body,
    }));
  }

  role(voiceId: number): VoiceRole {
    return this.roles.get(voiceId) ?? 'mid';
  }

  drum(voiceId: number): AudioBuffer | null {
    return this.drums.get(voiceId) ?? null;
  }

  note(part: BandPart, midi: number, velocity: number): AudioBuffer | null {
    if (this.bandBody === null) return null;
    // Velocity changes the tone, not just the level, but a few steps are enough to hear it
    const step = Math.max(1, Math.round(velocity * 4));
    const key = `${part}:${String(midi)}:${String(step)}`;
    const cached = this.notes.get(key);
    if (cached !== undefined) return cached;
    const buffer = this.toBuffer(
      renderPitched(this.bandBody, {
        sampleRate: this.ctx.sampleRate,
        midi,
        velocity: step / 4,
        seconds: NOTE_SECONDS[part],
        sustain: part === 'lead' ? 0.35 : 0.6,
      }),
    );
    this.notes.set(key, buffer);
    return buffer;
  }

  private sounding(): [number, Body][] {
    return [...this.entries].flatMap(([id, { body }]) => (this.used.has(id) ? [[id, body]] : []));
  }

  private refresh(changed: readonly number[]): void {
    const bodies = new Map(this.sounding());
    const before = this.roles;
    this.cast = assignRoles(bodies, this.held ? this.cast : undefined);
    this.roles = new Map(this.cast);
    for (const [id, role] of this.chosen) if (bodies.has(id)) this.roles.set(id, role);
    for (const [id, body] of bodies) {
      const role = this.roles.get(id) ?? 'mid';
      const isCurrent = !changed.includes(id) && before.get(id) === role;
      if (isCurrent && this.drums.has(id)) continue;
      const samples = renderDrum(body, role, { sampleRate: this.ctx.sampleRate, velocity: 1 });
      this.drums.set(id, this.toBuffer(samples));
    }

    if (this.held && this.bandBody !== null) return;
    const playing = [...bodies].flatMap(([id, body]) => (this.idle.has(id) ? [] : [body]));
    const best = mostResonant(playing.length > 0 ? playing : bodies.values());
    if (best !== this.bandBody) {
      this.bandBody = best;
      this.notes.clear();
    }
  }

  private toBuffer(samples: Float32Array): AudioBuffer {
    const buffer = this.ctx.createBuffer(1, Math.max(1, samples.length), this.ctx.sampleRate);
    buffer.getChannelData(0).set(samples);
    return buffer;
  }
}
