import { MAX_MODES } from '@/types/resonance';
import type {
  BandPart,
  Body,
  LoopHit,
  MaterialKind,
  Mode,
  Piece,
  Voice,
  VoiceRole,
} from '@/types/resonance';

/**
 * A whole piece as a short string: the modes of the tapped object, the groove, and the band's
 * seed, each rounded to just below what an ear can tell apart, then packed bit by bit.
 *
 * Layout: version byte, packed body, CRC-16; the lot in base64url. The version byte comes first
 * and alone so any future layout can be recognised; versions we do not know decode to null.
 *
 * Decoding treats the string as hostile. Every field has a fixed width, so no value can fall
 * outside its range; counts are checked against the bytes actually present before looping.
 */
const VERSION = 1;

export const MAX_TITLE_LENGTH = 48;
export const MAX_VOICES = 12;
export const MAX_HITS = 256;
/** Longer than any piece this version can write */
const MAX_ENCODED_LENGTH = 4096;

const TICKS_PER_BEAT = 384; // divides by sixteenths and triplets alike; 1.3 ms at 120 bpm
const LOOP_BEATS = [2, 4, 8, 16] as const;
const ROLES = ['low', 'mid', 'high', 'accent'] as const satisfies readonly VoiceRole[];
const KINDS = [
  'wood',
  'metal',
  'glass',
  'ceramic',
  'cardboard',
  'soft',
] as const satisfies readonly MaterialKind[];
const PARTS = ['bass', 'chords', 'lead'] as const satisfies readonly BandPart[];

/** Maps a real number to an integer of `bits` bits and back */
interface Scale {
  readonly bits: number;
  readonly toCode: (value: number) => number;
  readonly fromCode: (code: number) => number;
}

function makeScale(
  bits: number,
  low: number,
  high: number,
  steps: number,
  bend: (value: number) => number,
  unbend: (value: number) => number,
): Scale {
  const from = bend(low);
  const span = bend(high) - from;
  return {
    bits,
    toCode: (value) => {
      const safe = Number.isNaN(value) ? low : Math.min(high, Math.max(low, value));
      return Math.round(((bend(safe) - from) / span) * steps);
    },
    fromCode: (code) => {
      if (code <= 0) return low;
      if (code >= steps) return high;
      return Math.min(high, Math.max(low, unbend(from + (code / steps) * span)));
    },
  };
}

const same = (value: number): number => value;
const linear = (bits: number, low: number, high: number, steps = 2 ** bits - 1): Scale =>
  makeScale(bits, low, high, steps, same, same);
const logarithmic = (bits: number, low: number, high: number): Scale =>
  makeScale(bits, low, high, 2 ** bits - 1, Math.log, Math.exp);

const FREQ = logarithmic(11, 20, 20480); // within 0.17 %, about 3 cents
const DECAY = logarithmic(7, 0.001, 10); // within 3.7 %
const PHASE = linear(5, -Math.PI, Math.PI, 32);
const NOISE_LEVEL = makeScale(7, 0, 3, 127, Math.sqrt, (value) => value * value); // within 0.12 dB at 1
const NOISE_DECAY = logarithmic(6, 0.0002, 0.5);
const CENTROID = logarithmic(6, 50, 20000);
const DAMPING = logarithmic(7, 0.0001, 1);
const CONFIDENCE = linear(5, 0, 1);
const VELOCITY = linear(6, 0, 1);
const BPM = linear(14, 30, 357.66, 16383); // steps of 0.02
const SWING = linear(8, 0.5, 0.75, 250); // steps of 0.001
const PERCENT = linear(7, 0, 1, 100);

const AMP_BITS = 7;
const AMP_CODES = 2 ** AMP_BITS;
/** Half-decibel steps down from full; the last code is silence */
const ampToCode = (amp: number): number =>
  amp > 0 ? Math.min(AMP_CODES - 1, Math.round(-40 * Math.log10(Math.min(1, amp)))) : AMP_CODES - 1;
const codeToAmp = (code: number): number => (code >= AMP_CODES - 1 ? 0 : Math.pow(10, -code / 40));

const MODE_BITS = FREQ.bits + DECAY.bits + AMP_BITS + PHASE.bits;
const GRID_OFFSET_BITS = 9;
const GRID_OFFSET_RANGE = 2 ** (GRID_OFFSET_BITS - 1) - 1;

class BitWriter {
  readonly bytes: number[] = [];
  private free = 0;

  write(value: number, bits: number): void {
    for (let bit = bits - 1; bit >= 0; bit--) {
      if (this.free === 0) {
        this.bytes.push(0);
        this.free = 8;
      }
      this.free--;
      const last = this.bytes.length - 1;
      const isSet = Math.floor(value / 2 ** bit) % 2 === 1;
      this.bytes[last] = (this.bytes[last] ?? 0) | (isSet ? 1 << this.free : 0);
    }
  }

  put(scale: Scale, value: number): void {
    this.write(scale.toCode(value), scale.bits);
  }
}

/** Reading past the end yields zeros and sets `isBroken`; it never throws */
class BitReader {
  isBroken = false;
  private position = 0;

  constructor(private readonly bytes: readonly number[]) {}

  get remaining(): number {
    return this.bytes.length * 8 - this.position;
  }

  read(bits: number): number {
    if (bits > this.remaining) {
      this.isBroken = true;
      return 0;
    }
    let value = 0;
    for (let i = 0; i < bits; i++, this.position++) {
      const byte = this.bytes[this.position >> 3] ?? 0;
      value = value * 2 + ((byte >> (7 - (this.position & 7))) & 1);
    }
    return value;
  }

  get(scale: Scale): number {
    return scale.fromCode(this.read(scale.bits));
  }
}

function checksum(bytes: readonly number[]): number {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return crc;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function toBase64Url(bytes: readonly number[]): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const present = Math.min(3, bytes.length - i);
    const group = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    for (let c = 0; c <= present; c++) text += ALPHABET.charAt((group >> (18 - 6 * c)) & 63);
  }
  return text;
}

function fromBase64Url(text: string): number[] | null {
  if (text.length % 4 === 1) return null;
  const bytes: number[] = [];
  let buffer = 0;
  let held = 0;
  for (let i = 0; i < text.length; i++) {
    const value = ALPHABET.indexOf(text.charAt(i));
    if (value < 0) return null;
    buffer = ((buffer << 6) | value) & 0xffff;
    held += 6;
    if (held >= 8) {
      held -= 8;
      bytes.push((buffer >> held) & 0xff);
    }
  }
  // One piece, one spelling: leftover bits must be empty
  return (buffer & ((1 << held) - 1)) === 0 ? bytes : null;
}

/**
 * Titles are plain text from strangers. Control and invisible direction-changing characters are
 * removed so a title can neither break a layout nor disguise itself. Show it with textContent.
 */
export function cleanTitle(title: string): string {
  const visible = title
    .slice(0, 1024)
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[\p{Cs}\p{Co}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  return Array.from(visible).slice(0, MAX_TITLE_LENGTH).join('').trim();
}

function readTitle(bytes: readonly number[]): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return null; // not UTF-8, so not a title we wrote
  }
}

/** Voice ids are kept when they are small and distinct, otherwise voices are renumbered in order */
function numberVoices(voices: readonly Voice[]): number[] {
  const ids = voices.map((voice) => voice.id);
  const isPlain = ids.every((id) => Number.isInteger(id) && id >= 0 && id < 64);
  return isPlain && new Set(ids).size === ids.length ? ids : ids.map((_, index) => index);
}

function writeBody(out: BitWriter, { modes, noise, material }: Body): void {
  out.write(KINDS.indexOf(material.kind), 3);
  out.put(CONFIDENCE, material.confidence);
  out.put(DAMPING, material.damping);
  out.put(NOISE_LEVEL, noise.level);
  out.put(NOISE_DECAY, noise.decay);
  out.put(CENTROID, noise.centroid);
  const kept = modes.slice(0, MAX_MODES);
  out.write(kept.length, 4);
  for (const { freq, decay, amp, phase } of kept) {
    out.put(FREQ, freq);
    out.put(DECAY, decay);
    out.write(ampToCode(amp), AMP_BITS);
    const turns = Number.isFinite(phase) ? phase / (2 * Math.PI) : 0;
    // 32 steps round the circle; both ends of the scale are the same angle
    out.write(PHASE.toCode((turns - Math.floor(turns + 0.5)) * 2 * Math.PI) % 32, PHASE.bits);
  }
}

function readBody(input: BitReader): Body | null {
  const kind = KINDS[input.read(3)];
  const confidence = input.get(CONFIDENCE);
  const damping = input.get(DAMPING);
  const noise = {
    level: input.get(NOISE_LEVEL),
    decay: input.get(NOISE_DECAY),
    centroid: input.get(CENTROID),
  };
  const count = input.read(4);
  if (kind === undefined || count > MAX_MODES || count * MODE_BITS > input.remaining) return null;
  const modes: Mode[] = [];
  for (let i = 0; i < count; i++) {
    const freq = input.get(FREQ);
    const decay = input.get(DECAY);
    const amp = codeToAmp(input.read(AMP_BITS));
    modes.push({ freq, decay, amp, phase: input.get(PHASE) });
  }
  return { modes, noise, material: { kind, confidence, damping } };
}

export function encodePiece(piece: Piece): string {
  const out = new BitWriter();
  out.write(VERSION, 8);

  const title = Array.from(new TextEncoder().encode(cleanTitle(piece.title)));
  out.write(title.length, 8);
  for (const byte of title) out.write(byte, 8);

  const { loop, band } = piece;
  const nearest = LOOP_BEATS.findIndex((beats) => loop.beats <= beats);
  const beatsCode = nearest < 0 ? LOOP_BEATS.length - 1 : nearest;
  const beats = LOOP_BEATS[beatsCode] ?? 16;
  const ticks = beats * TICKS_PER_BEAT;
  out.write(beatsCode, 2);
  out.put(BPM, loop.bpm);
  out.put(SWING, loop.swing);
  out.put(PERCENT, piece.tightness);
  for (const part of PARTS) out.write(band.parts.includes(part) ? 1 : 0, 1);
  out.write(band.seed >>> 0, 32);

  const voices = piece.voices.slice(0, MAX_VOICES);
  const ids = numberVoices(voices);
  out.write(voices.length, 4);
  voices.forEach((voice, index) => {
    out.write(ids[index] ?? index, 6);
    out.write(ROLES.indexOf(voice.role), 2);
    writeBody(out, voice.body);
  });

  const toTick = (beat: number): number =>
    Number.isFinite(beat) ? Math.round(beat * TICKS_PER_BEAT) : 0;
  const hits = loop.hits
    .map((hit) => ({
      // A hit that rounds up to the very end stays just inside the loop
      beat: Math.min(ticks - 1, Math.max(0, toTick(hit.beat))),
      grid: Math.min(ticks, Math.max(0, toTick(hit.grid))),
      voice: voices.findIndex((voice) => voice.id === hit.voiceId),
      velocity: hit.velocity,
    }))
    .filter((hit) => hit.voice >= 0)
    .slice(0, MAX_HITS)
    .sort((a, b) => a.beat - b.beat || a.voice - b.voice);
  const beatBits = Math.ceil(Math.log2(ticks));
  out.write(hits.length, 9);
  for (const hit of hits) {
    out.write(hit.beat, beatBits);
    const offset = hit.grid - hit.beat;
    const isNear = Math.abs(offset) <= GRID_OFFSET_RANGE;
    // A hit just before the loop point belongs to grid 0, far away in numbers
    out.write(isNear ? 1 : 0, 1);
    if (isNear) out.write(offset + GRID_OFFSET_RANGE, GRID_OFFSET_BITS);
    else out.write(hit.grid, beatBits + 1);
    out.write(hit.voice, 4);
    out.put(VELOCITY, hit.velocity);
  }

  const crc = checksum(out.bytes);
  return toBase64Url([...out.bytes, crc >> 8, crc & 0xff]);
}

export function decodePiece(text: string): Piece | null {
  if (typeof text !== 'string' || text.length < 8 || text.length > MAX_ENCODED_LENGTH) return null;
  const bytes = fromBase64Url(text);
  if (bytes?.[0] !== VERSION) return null;
  const packed = bytes.slice(0, -2);
  const [high = 0, low = 0] = bytes.slice(-2);
  if (checksum(packed) !== high * 256 + low) return null;

  const input = new BitReader(packed);
  input.read(8);
  const titleLength = input.read(8);
  if (titleLength * 8 > input.remaining) return null;
  const titleBytes: number[] = [];
  for (let i = 0; i < titleLength; i++) titleBytes.push(input.read(8));
  const title = readTitle(titleBytes);
  if (title === null) return null;

  const beats = LOOP_BEATS[input.read(2)] ?? 4;
  const ticks = beats * TICKS_PER_BEAT;
  const bpm = input.get(BPM);
  const swing = input.get(SWING);
  const tightness = input.get(PERCENT);
  const parts = PARTS.filter(() => input.read(1) === 1);
  const seed = input.read(32);

  const voiceCount = input.read(4);
  if (voiceCount > MAX_VOICES) return null;
  const voices: Voice[] = [];
  for (let i = 0; i < voiceCount; i++) {
    const id = input.read(6);
    const role = ROLES[input.read(2)];
    const body = readBody(input);
    if (role === undefined || body === null || voices.some((voice) => voice.id === id)) return null;
    voices.push({ id, role, body });
  }

  const beatBits = Math.ceil(Math.log2(ticks));
  const hitCount = input.read(9);
  const smallestHit = beatBits + 1 + GRID_OFFSET_BITS + 4 + VELOCITY.bits;
  if (hitCount > MAX_HITS || hitCount * smallestHit > input.remaining) return null;
  const hits: LoopHit[] = [];
  for (let i = 0; i < hitCount; i++) {
    const beat = input.read(beatBits);
    const isNear = input.read(1) === 1;
    const grid = isNear
      ? beat + input.read(GRID_OFFSET_BITS) - GRID_OFFSET_RANGE
      : input.read(beatBits + 1);
    const voice = voices[input.read(4)];
    const velocity = input.get(VELOCITY);
    if (voice === undefined || beat >= ticks || grid < 0 || grid > ticks) return null;
    hits.push({
      beat: beat / TICKS_PER_BEAT,
      grid: grid / TICKS_PER_BEAT,
      voiceId: voice.id,
      velocity,
    });
  }
  // Nothing may hide after the last hit
  if (input.isBroken || input.remaining >= 8 || input.read(input.remaining) !== 0) return null;

  return {
    title: cleanTitle(title),
    voices,
    loop: { bpm, beats, swing, hits },
    tightness,
    band: { parts, seed },
  };
}

/**
 * The piece exactly as a recipient will get it. Play and arrange from this, not from the raw
 * capture, and what the sender hears is what the link carries, down to the last note.
 */
export function canonicalPiece(piece: Piece): Piece {
  return decodePiece(encodePiece(piece)) ?? piece;
}
