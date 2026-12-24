import { useEffect, useRef, useState } from 'react';

import type { LiveSession } from '@/audio/live/LiveSession';
import type { Stage } from '@/stage/Stage';

export type StageStatus = 'loading' | 'ready' | 'unavailable';

function currentTheme(): 'dark' | 'light' {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

/** Loads the 3D stage in its own chunk. Everything still plays when it cannot run. */
export function useStage(session: LiveSession | null) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const [status, setStatus] = useState<StageStatus>('loading');

  useEffect(() => {
    const canvas = canvasRef.current;
    if (session === null || canvas === null) return;
    let cancelled = false;
    // A function, because cleanup can run during either await
    const isCancelled = () => cancelled;
    let stage: Stage | null = null;

    const resize = new ResizeObserver(() => stage?.resize());
    const theme = new MutationObserver(() => stage?.setTheme(currentTheme()));

    const open = async () => {
      const { Stage: StageClass } = await import('@/stage/Stage');
      if (isCancelled()) return;
      stage = new StageClass(canvas, {
        clock: session.beat,
        reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        theme: currentTheme(),
      });
      await stage.load();
      if (isCancelled()) return;
      stageRef.current = stage;
      session.attachStage(stage);
      resize.observe(canvas);
      theme.observe(document.documentElement, { attributeFilter: ['data-theme'] });
      setStatus('ready');
    };
    open().catch(() => {
      if (!isCancelled()) setStatus('unavailable');
    });

    return () => {
      cancelled = true;
      resize.disconnect();
      theme.disconnect();
      session.attachStage(null);
      stageRef.current = null;
      stage?.dispose();
      stage = null;
    };
  }, [session]);

  return { canvasRef, stageRef, status };
}
