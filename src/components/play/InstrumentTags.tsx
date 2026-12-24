import { useEffect, useRef } from 'react';

import type { Stage } from '@/stage/Stage';
import type { Voice } from '@/types/resonance';

import styles from './PlayScreen.module.css';
import { voiceLabel } from './voiceLabel';

import type { RefObject } from 'react';

interface InstrumentTagsProps {
  /** Null when there is no stage: the tags are then an ordinary row of buttons */
  stageRef: RefObject<Stage | null> | null;
  voices: readonly Voice[];
  nameOf: (voiceId: number) => string | undefined;
  hasRoom: boolean;
  /** With a voice to define that sound, with null to teach a new one */
  onOpen: (voiceId: number | null) => void;
}

/** A name at the foot of every object, and a place to add another. */
export function InstrumentTags({ stageRef, voices, nameOf, hasRoom, onOpen }: InstrumentTagsProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const stage = stageRef?.current ?? null;
    if (stage === null) return;
    // Moved by hand: the camera never rests, and React need not know
    stage.afterDraw = () => {
      for (const tag of listRef.current?.children ?? []) {
        if (!(tag instanceof HTMLElement)) continue;
        const { target } = tag.dataset;
        const at = stage.locate(target === 'corner' ? 'corner' : Number(target));
        tag.style.visibility = at === null ? 'hidden' : 'visible';
        if (at !== null) {
          tag.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -50%)`;
        }
      }
    };
    return () => {
      stage.afterDraw = null;
    };
  }, [stageRef]);

  return (
    <div
      ref={listRef}
      className={stageRef === null ? styles.row : styles.tags}
      role="group"
      aria-label="Your instruments"
    >
      {voices.map((voice) => {
        const name = nameOf(voice.id);
        return (
          <button
            key={voice.id}
            type="button"
            className={styles.tag}
            data-target={voice.id}
            data-named={name !== undefined}
            aria-label={
              name === undefined
                ? `Name this sound: ${voiceLabel(voice)}`
                : `Change the instrument ${name}`
            }
            onClick={() => {
              onOpen(voice.id);
            }}
          >
            <span>{name ?? 'Name it'}</span>
          </button>
        );
      })}
      {hasRoom && (
        <button
          type="button"
          className={styles.tag}
          data-target="corner"
          data-add
          aria-label="Add an instrument"
          onClick={() => {
            onOpen(null);
          }}
        >
          <span aria-hidden="true">+</span>
        </button>
      )}
    </div>
  );
}
