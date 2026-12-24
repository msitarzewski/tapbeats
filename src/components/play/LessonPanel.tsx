import { useState } from 'react';

import type { LiveSession } from '@/audio/live/LiveSession';
import { Icon } from '@/components/shared/Icon';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { MAX_NAME_LENGTH, useKitStore } from '@/state/kit';
import type { LessonState, LiveState } from '@/state/liveStore';
import type { VoiceRole } from '@/types/resonance';

import styles from './PlayScreen.module.css';

import type { RefObject } from 'react';

const GOAL = 6;

const ROLES: readonly { role: VoiceRole | null; label: string }[] = [
  { role: null, label: 'Auto' },
  { role: 'low', label: 'Low' },
  { role: 'mid', label: 'Mid' },
  { role: 'high', label: 'High' },
  { role: 'accent', label: 'Accent' },
];

interface LessonPanelProps {
  /** Tells the camera what is covered */
  panelRef: RefObject<HTMLFormElement>;
  session: LiveSession;
  lesson: LessonState;
  /** The rest of the plate */
  others: readonly { id: number; label: string; isKit: boolean }[];
  micOpen: boolean;
  error: LiveState['error'];
}

function guidance({ takes, isReady, isSure }: LessonState): string {
  if (takes.length === 0) {
    return 'Make your sound again and again, the way you will play it, with a short pause between.';
  }
  if (!isReady) return 'Again. I keep what repeats and leave out the rest.';
  if (!isSure) return 'I nearly have it. A few more.';
  return 'Got it. Save it, or keep going, softer and harder.';
}

/** Teach a sound and say what it is, with the plate in view. */
export function LessonPanel({
  panelRef,
  session,
  lesson,
  others,
  micOpen,
  error,
}: LessonPanelProps) {
  const { instruments, only, setOnly } = useKitStore();
  const known = instruments.find((i) => i.id === lesson.instrumentId);
  const [name, setName] = useState(known?.name ?? '');
  const trapRef = useFocusTrap(true);
  const { takes, alike, isReady, ignored, hasOther } = lesson;
  // Instruments already have their own button while there are takes to give them
  const isOffered = known === undefined && takes.length > 0;
  const sameAs = others.filter((o) => !(o.isKit && isOffered));
  const empty = Math.max(0, GOAL - takes.length);

  // Keys and buttons click, and the microphone is open
  const ignorePress = () => {
    session.ignorePress();
  };

  return (
    <div
      className={styles.lesson}
      onPointerDownCapture={ignorePress}
      onKeyDownCapture={ignorePress}
      onKeyDown={(e) => {
        if (e.key === 'Escape') session.cancelLesson();
      }}
    >
      <form
        ref={panelRef}
        className={styles.sheet}
        onSubmit={(e) => {
          e.preventDefault();
          if (!isReady) return;
          const given = name.trim();
          session.keepLesson(given === '' ? `Instrument ${String(instruments.length + 1)}` : given);
        }}
      >
        <div
          ref={trapRef}
          className={styles.stack}
          role="dialog"
          aria-modal="true"
          aria-labelledby="lesson-title"
        >
          <div className={styles.item}>
            <h2 id="lesson-title">{known?.name ?? 'New instrument'}</h2>
            <button
              type="button"
              className={styles.link}
              onClick={() => {
                session.cancelLesson();
              }}
            >
              Cancel
            </button>
          </div>

          <p role="status">
            {error === null
              ? micOpen
                ? guidance(lesson)
                : 'Opening the microphone…'
              : 'The microphone could not be opened. Allow it in your browser’s site settings, then try again.'}
          </p>

          <div className={styles.takes} role="group" aria-label={`${String(takes.length)} takes`}>
            {takes.map((take, i) => (
              <button
                key={take.id}
                type="button"
                className={styles.take}
                aria-label={`Remove take ${String(i + 1)}`}
                onClick={() => {
                  session.removeTake(take.id);
                }}
              >
                <i style={{ transform: `scale(${(0.45 + 0.55 * take.velocity).toFixed(2)})` }} />
              </button>
            ))}
            {Array.from({ length: empty }, (_, i) => (
              <span key={`empty-${String(i)}`} className={styles.take} aria-hidden="true" />
            ))}
          </div>
          {takes.length > 0 && (
            <div className={styles.parts}>
              <button
                type="button"
                className={styles.chip}
                disabled={!isReady}
                onClick={() => {
                  session.hearLesson();
                }}
              >
                <Icon name="play" size={16} /> Hear it
              </button>
              {hasOther && (
                <button
                  type="button"
                  className={styles.chip}
                  onClick={() => {
                    session.pickOtherSound();
                  }}
                >
                  Not this one, the other
                </button>
              )}
              {ignored > 0 && (
                <small className={styles.ignored}>
                  Left out {ignored} other {ignored === 1 ? 'noise' : 'noises'}
                </small>
              )}
            </div>
          )}
          {alike !== null && <p>This is hard to tell from {alike}. TapBeats may mix the two up.</p>}

          {known === undefined && takes.length > 0 && instruments.length > 0 && (
            <div className={styles.parts} role="group" aria-label="It is one I already have">
              {instruments.map((i) => (
                <button
                  key={i.id}
                  type="button"
                  className={styles.chip}
                  onClick={() => {
                    session.joinLesson(i.id);
                  }}
                >
                  It’s {i.name}
                </button>
              ))}
            </div>
          )}

          {lesson.wasThere && sameAs.length > 0 && (
            <div className={styles.parts} role="group" aria-label="It is the same sound as">
              {sameAs.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  className={styles.chip}
                  onClick={() => {
                    session.cancelLesson();
                    session.join(lesson.voiceId, id);
                  }}
                >
                  Same as {label}
                </button>
              ))}
            </div>
          )}

          <input
            className={styles.title}
            value={name}
            maxLength={MAX_NAME_LENGTH}
            placeholder="Name, such as Mouth pop"
            aria-label="Name of the instrument"
            autoComplete="off"
            onChange={(e) => {
              setName(e.target.value);
            }}
          />

          <div className={styles.parts} role="group" aria-label="Drum it plays">
            {ROLES.map(({ role, label }) => (
              <button
                key={label}
                type="button"
                className={styles.chip}
                aria-pressed={lesson.role === role}
                disabled={takes.length === 0}
                onClick={() => {
                  session.setLessonRole(role);
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <label className={styles.only}>
            <input
              type="checkbox"
              checked={only ?? true}
              onChange={(e) => {
                setOnly(e.target.checked);
              }}
            />
            Hear only my instruments
          </label>

          <div className={styles.item}>
            <button type="submit" className={styles.main} disabled={!isReady}>
              Save
            </button>
            {known !== undefined && (
              <button
                type="button"
                className={styles.link}
                onClick={() => {
                  session.forgetLesson();
                }}
              >
                <Icon name="trash-2" size={18} /> Delete
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
