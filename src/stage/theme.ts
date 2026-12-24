export type StageThemeName = 'dark' | 'light';

/** Colours and light levels per theme; backdrop matches --bg-primary so the canvas has no edge */
export interface StageTheme {
  readonly backdrop: string;
  readonly plinth: string;
  readonly floor: string;
  readonly room: string;
  readonly softbox: number;
  readonly environment: number;
  readonly key: number;
  readonly keyColor: string;
  readonly fill: number;
  readonly engraving: number;
  /** 0: accent is emitted light, 1: accent is pigment */
  readonly ink: number;
  /** Contrast of the stone's grain */
  readonly mottle: number;
  /** Darkness of the floor right beside the plinth */
  readonly contact: number;
  /** Colour of the band's quieter notes */
  readonly note: string;
  readonly accent: string;
  readonly sandAmbient: string;
}

export const THEMES: Record<StageThemeName, StageTheme> = {
  dark: {
    backdrop: '#121214',
    plinth: '#28292d',
    floor: '#17181c',
    room: '#0b0b0d',
    softbox: 1,
    environment: 0.75,
    key: 2.9,
    keyColor: '#fffaf4',
    fill: 0.4,
    engraving: 0.55,
    ink: 0,
    mottle: 1,
    contact: 0.75,
    note: '#ffeed4',
    accent: '#ff6b3d',
    sandAmbient: '#55555c',
  },
  light: {
    backdrop: '#f8f8fa',
    plinth: '#dcdcdd',
    floor: '#f4f4f5',
    room: '#8f8f94',
    softbox: 0.9,
    environment: 0.75,
    key: 2.6,
    keyColor: '#fffdf9',
    fill: 0.5,
    engraving: 0.38,
    ink: 1,
    mottle: 0.32,
    contact: 0.3,
    note: '#ff9d5c',
    accent: '#e05a30',
    sandAmbient: '#8a8a90',
  },
};
