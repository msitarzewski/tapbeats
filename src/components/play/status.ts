import type { LiveState } from '@/state/liveStore';

export interface StatusText {
  readonly headline: string;
  readonly detail: string;
  /** The stage already shows this, so it is only read aloud while the stage is visible. */
  readonly shownOnStage?: boolean;
}

/** A cough or two is no reason to speak up */
const STRANGE_HITS = 4;

/** The one line of guidance on the Play screen. */
export function statusText(
  s: Pick<
    LiveState,
    | 'phase'
    | 'micOpen'
    | 'unsure'
    | 'voices'
    | 'heard'
    | 'strange'
    | 'loop'
    | 'extraHits'
    | 'full'
    | 'source'
    | 'title'
    | 'error'
    | 'recording'
    | 'playable'
    | 'kit'
  >,
  nameOf: (voiceId: number) => string | undefined = () => undefined,
): StatusText {
  if (s.error === 'MIC_DENIED') {
    return {
      headline: 'The microphone is blocked',
      detail: 'Allow it in your browser’s site settings, then press Listen again.',
    };
  }
  if (s.error === 'MIC_MISSING') {
    return {
      headline: 'No microphone found',
      detail: 'Connect one and press Listen, or play one of our objects.',
    };
  }
  if (s.error === 'AUDIO_FAILED') {
    return { headline: 'Audio could not start', detail: 'Reload the page and try again.' };
  }
  if (s.phase === 'starting') {
    return { headline: 'Opening the microphone…', detail: 'Sound never leaves this device.' };
  }
  if (s.recording !== null) {
    const { voiceId, isFirst, taps } = s.recording;
    const name = nameOf(voiceId) ?? 'this one';
    if (isFirst && s.unsure) {
      return {
        headline: 'Once more?',
        detail: 'Play it again, a little longer, so I can find the beat.',
      };
    }
    if (isFirst) {
      return {
        headline: `Play ${name}.`,
        detail: 'Four times or more, as steady as you like. Stop, and it keeps going by itself.',
      };
    }
    return {
      headline: taps === 0 ? `Now play ${name}.` : 'Got it. Keep going, or stop.',
      detail: 'Only this instrument is listened to. When you stop, the loop takes it over.',
    };
  }
  if (s.phase === 'idle' && s.kit.size > 0) {
    return {
      headline: 'Build a loop.',
      detail: 'Press Loop it on an instrument, play it, and stop. It repeats. Then add the next.',
    };
  }
  if (s.phase === 'idle') {
    return {
      headline: 'Tap something.',
      detail: 'Your desk, a mug, the window. TapBeats learns how it rings and makes it a band.',
    };
  }
  if (s.phase === 'listening') {
    if (s.heard === 0 && s.strange >= STRANGE_HITS) {
      return {
        headline: 'I don’t know that sound.',
        detail: 'Press + to teach it to me, or let me hear new sounds too.',
      };
    }
    if (s.heard === 0 && s.kit.size > 0) {
      return { headline: 'Listening.', detail: 'Play your instruments together.' };
    }
    if (s.heard === 0) {
      return { headline: 'Listening.', detail: 'Tap or knock on anything near you.' };
    }
    if (s.heard < 6) {
      return {
        headline: 'Got it.',
        detail: 'Now play a rhythm. Try hitting it in different ways.',
      };
    }
    if (s.unsure) {
      return {
        headline: 'Once more?',
        detail: 'Play it again, a little longer, so I can find the beat.',
      };
    }
    if (s.voices.length > 2) {
      return {
        headline: 'Keep going.',
        detail: 'Two that should be one? Drag one onto the other.',
      };
    }
    return { headline: 'Keep going.', detail: 'Stop when you like it, and it will carry on.' };
  }
  if (s.full) {
    return {
      headline: 'That’s all it can hold.',
      detail: 'Your last taps were left out. Everything before them is still here.',
    };
  }
  if (s.extraHits > 0) {
    return { headline: 'Playing along.', detail: 'Keep what you just added?' };
  }
  if (s.micOpen) {
    return {
      headline: 'Tap along.',
      detail: 'Your taps play over the loop. Headphones keep the mic from hearing the band.',
    };
  }
  if (s.source === 'example') {
    return {
      headline: s.title,
      detail: 'An example, with sounds modelled from physics. Start over to use your own objects.',
    };
  }
  if (s.source === 'link') {
    return {
      headline: s.title,
      detail: 'Someone sent you this. The rhythm and every sound in it came inside the link.',
    };
  }
  return {
    headline: s.phase === 'playing' ? 'Your loop is playing.' : 'Your loop is paused.',
    detail: 'Add another instrument, bring in the band, or save it.',
    shownOnStage: true,
  };
}
