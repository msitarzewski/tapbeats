import { useLocation } from 'react-router-dom';

import { BottomNav } from '@/components/navigation/BottomNav';
import { RouteAnnouncer } from '@/components/navigation/RouteAnnouncer';

import styles from './AppShell.module.css';

import type { ReactNode } from 'react';

interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const { pathname } = useLocation();
  const isPlay = pathname === '/';
  const route = isPlay ? 'play' : pathname === '/timeline' ? 'timeline' : undefined;

  return (
    <div className={styles.shell} data-route={route}>
      <a href="#main-content" className={styles.skipLink}>
        Skip to content
      </a>
      {!isPlay && <BottomNav />}
      <main id="main-content" className={styles.main}>
        {children}
      </main>
      <RouteAnnouncer />
    </div>
  );
}
