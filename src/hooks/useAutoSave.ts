import { useEffect, useRef } from 'react';

import { SessionManager } from '@/state/persistence/SessionManager';

/**
 * Hook that manages auto-save lifecycle.
 * Subscribes to store changes and debounces saves to IndexedDB. Pending changes
 * are saved right away when the screen unmounts or the page is hidden.
 */
export function useAutoSave(): SessionManager {
  const managerRef = useRef<SessionManager | null>(null);

  managerRef.current ??= new SessionManager();

  useEffect(() => {
    const manager = managerRef.current;
    if (manager === null) return;

    const flushIfHidden = () => {
      if (document.visibilityState === 'hidden') manager.flush();
    };
    const flush = () => {
      manager.flush();
    };

    manager.startAutoSave();
    document.addEventListener('visibilitychange', flushIfHidden);
    window.addEventListener('pagehide', flush);

    return () => {
      document.removeEventListener('visibilitychange', flushIfHidden);
      window.removeEventListener('pagehide', flush);
      manager.dispose();
    };
  }, []);

  return managerRef.current;
}
