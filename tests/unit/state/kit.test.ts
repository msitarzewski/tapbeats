import { beforeEach, describe, expect, it } from 'vitest';

import { useKitStore } from '@/state/kit';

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
  useKitStore.setState({ instruments: [] });
});

describe('the kit', () => {
  it.each([0, 1])('keeps instruments stored by version %i, without its switch', async (version) => {
    await open({ state: { instruments: [instrument], only: false }, version });
    expect(useKitStore.getState().instruments).toHaveLength(1);
    expect(useKitStore.getState()).not.toHaveProperty('only');
  });

  it('leaves out instruments with damaged noises', async () => {
    const damaged = { ...instrument, around: [null] };
    await open({ state: { instruments: [damaged] }, version: 1 });
    expect(useKitStore.getState().instruments).toHaveLength(0);
  });
});
