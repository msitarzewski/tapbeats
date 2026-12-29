import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import type { Take } from '@/audio/listen/TaughtSounds';
import type { Body, VoiceRole } from '@/types/resonance';

/** As many as fit on the plate */
export const MAX_KIT = 6;
export const MAX_TAKES = 16;
export const MAX_NAME_LENGTH = 24;

/** A sound the player taught, kept from one performance to the next */
export interface Instrument {
  readonly id: string;
  readonly name: string;
  readonly takes: readonly Take[];
  /** Noises that come with making it, to be ignored */
  readonly around?: readonly Take[];
  readonly body: Body;
  /** The drum it is made into; null leaves that to its pitch among the others */
  readonly role: VoiceRole | null;
}

interface KitState {
  readonly instruments: readonly Instrument[];
  /** Adds or replaces by id. Returns false when the kit is full. */
  keep: (instrument: Instrument) => boolean;
  remove: (id: string) => void;
}

const isTakes = (value: unknown): value is Take[] =>
  Array.isArray(value) &&
  value.every((t: Partial<Take> | null) => isNumbers(t?.attack) && isNumbers(t.body));

const isNumbers = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((n) => typeof n === 'number' && Number.isFinite(n));

function isInstrument(value: unknown): value is Instrument {
  if (typeof value !== 'object' || value === null) return false;
  const { id, name, takes, around, body } = value as Partial<Record<keyof Instrument, unknown>>;
  const isBody =
    typeof body === 'object' && body !== null && 'modes' in body && Array.isArray(body.modes);
  return (
    typeof id === 'string' &&
    typeof name === 'string' &&
    isBody &&
    isTakes(takes) &&
    (around === undefined || isTakes(around))
  );
}

/** Playing goes on when the browser will not store anything */
const storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
  getItem: (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Full or blocked: the kit lasts until the page is closed
    }
  },
  removeItem: (key) => {
    try {
      localStorage.removeItem(key);
    } catch {
      // Nothing was stored
    }
  },
};

export const useKitStore = create<KitState>()(
  persist(
    (set, get) => ({
      instruments: [],
      keep: (instrument) => {
        const { instruments } = get();
        const isKnown = instruments.some((i) => i.id === instrument.id);
        if (!isKnown && instruments.length >= MAX_KIT) return false;
        const kept = { ...instrument, takes: instrument.takes.slice(-MAX_TAKES) };
        set({
          instruments: isKnown
            ? instruments.map((i) => (i.id === kept.id ? kept : i))
            : [...instruments, kept],
        });
        return true;
      },
      remove: (id) => {
        set({ instruments: get().instruments.filter((i) => i.id !== id) });
      },
    }),
    {
      name: 'tapbeats-kit',
      version: 1,
      // Earlier versions also kept a switch for hearing untaught sounds; merge leaves it behind
      migrate: (stored) => stored,
      storage: createJSONStorage(() => storage),
      partialize: ({ instruments }) => ({ instruments }),
      merge: (stored, current) => {
        const { instruments } = (stored ?? {}) as Partial<KitState>;
        const usable = Array.isArray(instruments) ? instruments.filter(isInstrument) : [];
        return {
          ...current,
          instruments: usable.slice(0, MAX_KIT),
        };
      },
    },
  ),
);
