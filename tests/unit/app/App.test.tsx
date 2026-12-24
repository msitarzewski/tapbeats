import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect } from 'vitest';

import { App } from '@/components/app/App';

describe('App', () => {
  it('renders without crashing', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const root = createRoot(container);
    act(() => {
      root.render(<App />);
    });

    expect(container.innerHTML).not.toBe('');

    // Otherwise lazy screens and session restore finish after the test environment is gone
    act(() => {
      root.unmount();
    });

    document.body.removeChild(container);
  });
});
