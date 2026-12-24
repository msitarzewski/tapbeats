import { useEffect, useRef } from 'react';

import type { Stage } from '@/stage/Stage';

import type { RefObject } from 'react';

const WIDE = 900;
const HEADER = 64;

/** Keeps the objects clear of the words and controls by telling the camera what is covered. */
export function useStageInsets(
  stageRef: RefObject<Stage | null>,
  ready: boolean,
  quiet: boolean,
  teaching: boolean,
) {
  const panelRef = useRef<HTMLFormElement>(null);
  const wordsRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const words = wordsRef.current;
    const dock = dockRef.current;
    if (!ready || words === null || dock === null) return;

    const measure = () => {
      const { innerWidth: width, innerHeight: height } = window;
      const wide = width >= WIDE;
      const panel = panelRef.current?.getBoundingClientRect();
      if (panel !== undefined) {
        // Teaching: the panel is all there is, on the right or at the bottom
        const isBelow = panel.width > width / 2;
        stageRef.current?.setInsets({
          top: HEADER / height,
          bottom: isBelow ? (height - panel.top) / height : 0,
          left: 0,
          right: isBelow ? 0 : (width - panel.left) / width,
        });
        return;
      }
      const box = words.getBoundingClientRect();
      const beside = wide && !quiet;
      // Beside the big headline on a wide window, below the words on a phone
      stageRef.current?.setInsets({
        top: (wide ? HEADER : box.bottom) / height,
        bottom: beside ? 0 : (height - dock.getBoundingClientRect().top) / height,
        left: beside ? (box.right / width) * 0.8 : 0,
        right: 0,
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(words);
    observer.observe(dock);
    observer.observe(document.documentElement);
    if (panelRef.current !== null) observer.observe(panelRef.current);
    return () => {
      observer.disconnect();
    };
  }, [stageRef, ready, quiet, teaching]);

  return { wordsRef, dockRef, panelRef };
}
