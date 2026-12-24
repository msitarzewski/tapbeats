import { describe, expect, it } from 'vitest';

import { DEMO_PIECES } from '@/audio/live/demoPieces';
import { assignRoles, rootMidi, VoiceBank } from '@/audio/live/VoiceBank';
import type { Body, Voice } from '@/types/resonance';

const voices = DEMO_PIECES[0]?.voices ?? [];
const bodies = (list: readonly Voice[]): Map<number, Body> =>
  new Map(list.map((v) => [v.id, v.body]));

describe('assignRoles', () => {
  it('casts by pitch, whatever order the sounds were found in', () => {
    const roles = assignRoles(bodies([...voices].reverse()));
    expect(voices.map((v) => roles.get(v.id))).toEqual(['low', 'mid', 'high']);
  });

  it('gives a lone deep thud the low part', () => {
    expect([...assignRoles(bodies(voices.slice(0, 1))).values()]).toEqual(['low']);
  });

  it('leaves the parts of a playing loop alone when a new sound turns up', () => {
    const cast = assignRoles(bodies(voices.slice(0, 2)));
    const roles = assignRoles(bodies(voices), cast);
    expect(voices.map((v) => roles.get(v.id))).toEqual(['low', 'mid', 'accent']);
  });
});

describe('rootMidi', () => {
  it('is a usable note, also with nothing to go on', () => {
    expect(rootMidi([])).toBe(57);
    expect(Number.isInteger(rootMidi(voices))).toBe(true);
  });
});

describe('VoiceBank', () => {
  const ctx = {
    sampleRate: 44100,
    createBuffer: (_: number, length: number) => {
      const data = new Float32Array(length);
      return { getChannelData: () => data };
    },
  } as unknown as BaseAudioContext;

  it('loads a piece with the parts it was made with', () => {
    const bank = new VoiceBank(ctx);
    const recast = voices.map(
      (v) => ({ ...v, role: v.role === 'mid' ? 'accent' : v.role }) as Voice,
    );
    bank.load(recast);
    expect(bank.voices().map((v) => v.role)).toEqual(['low', 'accent', 'high']);
    expect(bank.drum(voices[1]?.id ?? -1)).not.toBeNull();
    expect(bank.note('bass', 40, 0.8)).not.toBeNull();
  });
});
