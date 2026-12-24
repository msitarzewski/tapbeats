import type { MaterialKind, Voice, VoiceRole } from '@/types/resonance';

/** Below this even the character is a guess, so the voice is described by pitch alone. */
const SURE = 0.5;

const ROLE: Record<VoiceRole, string> = {
  low: 'Low',
  mid: 'Mid',
  high: 'High',
  accent: 'Accent',
};

/** How it sounds, not what it is: a damped metal pot can ring just like wood. */
const CHARACTER: Record<MaterialKind, string> = {
  wood: 'woody',
  metal: 'metallic',
  glass: 'glassy',
  ceramic: 'ceramic',
  cardboard: 'papery',
  soft: 'soft',
};

export function voiceLabel(voice: Voice): string {
  const { kind, confidence } = voice.body.material;
  const role = ROLE[voice.role];
  return confidence >= SURE ? `${role}, ${CHARACTER[kind]}` : role;
}
