import { beforeEach, describe, expect, it } from 'vitest';

import { hearsOnlyKit, useKitStore } from '@/state/kit';

const instrument = {
  id: 'a',
  name: 'Pop',
  takes: [{ attack: [1], body: [1] }],
  body: { modes: [] },
  role: null,
};

async function open(stored: unknown): Promise<void> {
  localStorage.setItem('tapbeats-kit', JSON.stringify(stored));
  await useKitStore.persist.rehydrate();
}

beforeEach(() => {
  useKitStore.setState({ instruments: [], only: null });
});

describe('the kit', () => {
  it('keeps the instruments of an earlier version, whose switch was off unasked', async () => {
    await open({ state: { instruments: [instrument], only: false }, version: 0 });
    expect(useKitStore.getState().instruments).toHaveLength(1);
    expect(hearsOnlyKit(useKitStore.getState())).toBe(true);
  });

  it('remembers what the player chose', async () => {
    await open({ state: { instruments: [instrument], only: false }, version: 1 });
    expect(hearsOnlyKit(useKitStore.getState())).toBe(false);
  });

  it('hears everything again when the last instrument goes', async () => {
    await open({ state: { instruments: [instrument], only: true }, version: 1 });
    useKitStore.getState().remove('a');
    expect(hearsOnlyKit(useKitStore.getState())).toBe(false);
    expect(useKitStore.getState().only).toBeNull();
  });

  it('leaves out instruments with damaged noises', async () => {
    const damaged = { ...instrument, around: [null] };
    await open({ state: { instruments: [damaged], only: null }, version: 1 });
    expect(useKitStore.getState().instruments).toHaveLength(0);
  });
});
