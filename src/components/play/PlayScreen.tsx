import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { Icon } from '@/components/shared/Icon';
import { hearsOnlyKit, useKitStore } from '@/state/kit';
import { useLiveStore } from '@/state/liveStore';
import { useSettingsStore } from '@/state/settingsStore';
import { shelveDraft, writeDraft } from '@/state/shelf';
import type { BandPart } from '@/types/resonance';

import { CopyMeasurements } from './CopyMeasurements';
import { InstrumentTags } from './InstrumentTags';
import { Layers } from './Layers';
import { LessonPanel } from './LessonPanel';
import styles from './PlayScreen.module.css';
import { SharePanel } from './SharePanel';
import { ShelfPanel } from './ShelfPanel';
import { statusText } from './status';
import { forgetLink, loadDemo, useLiveSession } from './useLiveSession';
import { useStage } from './useStage';
import { useStageInsets } from './useStageInsets';
import { voiceLabel } from './voiceLabel';

import type { PointerEvent } from 'react';

const PARTS: readonly { part: BandPart; label: string }[] = [
  { part: 'bass', label: 'Bass' },
  { part: 'chords', label: 'Chords' },
  { part: 'lead', label: 'Lead' },
];

/** Less than this is an unsteady press */
const DRAG_PIXELS = 10;

type Sheet = 'share' | 'shelf' | null;

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest('input, textarea, select') !== null;
}

export function PlayScreen() {
  const session = useLiveSession();
  const { canvasRef, stageRef, status } = useStage(session);
  const live = useLiveStore();
  const soundDetail = useSettingsStore((s) => s.soundDetail);
  const instruments = useKitStore((s) => s.instruments);
  const onlyKit = useKitStore(hearsOnlyKit);
  const setOnly = useKitStore((s) => s.setOnly);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [demo, setDemo] = useState(0);

  const { loop, phase, voices, parts } = live;
  // Words shrink to make room for the stage; without a stage they keep the room
  const quiet = status !== 'unavailable' && (loop !== null || voices.length > 0);
  const { wordsRef, dockRef, panelRef } = useStageInsets(
    stageRef,
    status === 'ready',
    quiet,
    live.lesson !== null,
  );
  const words = statusText(live, (id) => instruments.find((i) => i.id === live.kit.get(id))?.name);
  const playing = phase === 'playing';

  const togglePlay = useCallback(() => {
    if (session === null) return;
    if (useLiveStore.getState().phase === 'playing') session.pause();
    else void session.play();
  }, [session]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useLiveStore.getState().lesson !== null) return;
      if (session === null || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (e.key === 'Escape') {
        setSheet(null);
        return;
      }
      // Space on a focused button must press that button
      if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        togglePlay();
        return;
      }
      const voice = useLiveStore.getState().voices[Number(e.key) - 1];
      if (!e.repeat && voice !== undefined) void session.tapVoice(voice.id);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [session, togglePlay]);

  // Press an object to play it, drag it onto another to make the two one sound
  const held = useRef<{ id: number; x: number; y: number; over: number | null } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const pressStage = (e: PointerEvent<HTMLCanvasElement>) => {
    if (held.current !== null) return;
    const box = e.currentTarget.getBoundingClientRect();
    const id = stageRef.current?.pick(e.clientX - box.left, e.clientY - box.top) ?? null;
    if (id === null) return;
    void session?.tapVoice(id);
    held.current = { id, x: e.clientX, y: e.clientY, over: null };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const dragStage = (e: PointerEvent<HTMLCanvasElement>) => {
    const { current } = held;
    if (current === null) return;
    const isMoved = Math.hypot(e.clientX - current.x, e.clientY - current.y) > DRAG_PIXELS;
    if (!isDragging && !isMoved) return;
    setIsDragging(true);
    const box = e.currentTarget.getBoundingClientRect();
    current.over =
      stageRef.current?.carry(current.id, e.clientX - box.left, e.clientY - box.top) ?? null;
  };

  const releaseStage = (isDropped: boolean) => {
    const { current } = held;
    held.current = null;
    if (!isDragging) return;
    setIsDragging(false);
    stageRef.current?.putDown();
    // The mouse button clicks as it is let go
    session?.ignorePress();
    if (isDropped && current !== null && current.over !== null) {
      session?.join(current.id, current.over);
    }
  };

  const togglePart = (part: BandPart) => {
    session?.setParts(parts.includes(part) ? parts.filter((p) => p !== part) : [...parts, part]);
  };

  const listen = () => {
    void session?.listen();
  };

  const startOver = () => {
    // Someone else's piece was on screen: the player's own draft is not what they are discarding
    if (live.source === null) writeDraft(null);
    session?.startOver();
    forgetLink();
  };

  const nameOf = (voiceId: number) => instruments.find((i) => i.id === live.kit.get(voiceId))?.name;

  const teach = (voiceId: number | null) => {
    setSheet(null);
    void session?.teach(voiceId);
  };

  const tags = (
    <InstrumentTags
      stageRef={status === 'ready' ? stageRef : null}
      voices={voices}
      nameOf={nameOf}
      hasRoom={live.hasRoom}
      onOpen={teach}
    />
  );

  const playDemo = () => {
    if (session === null) return;
    loadDemo(session, demo);
    setDemo(demo + 1);
    void session.play();
  };

  return (
    <div className={styles.screen} data-stage={status} data-teaching={live.lesson !== null}>
      <canvas
        ref={canvasRef}
        className={styles.canvas}
        hidden={status === 'unavailable'}
        data-dragging={isDragging}
        onPointerDown={pressStage}
        onPointerMove={dragStage}
        onPointerUp={() => {
          releaseStage(true);
        }}
        onPointerCancel={() => {
          releaseStage(false);
        }}
        role="img"
        aria-label="Your sounds as vibrating objects, with the loop running around them"
      />

      {status === 'ready' && tags}

      <header className={styles.top}>
        <span className={styles.mark}>TapBeats</span>
        <div className={styles.links}>
          {__DEV__ && session !== null && <CopyMeasurements session={session} />}
          <button
            type="button"
            className={styles.link}
            aria-expanded={sheet === 'shelf'}
            onClick={() => {
              setSheet(sheet === 'shelf' ? null : 'shelf');
            }}
          >
            Saved
          </button>
          <Link className={styles.link} to="/studio">
            Studio
          </Link>
          <Link className={styles.link} to="/settings">
            Settings
          </Link>
        </div>
      </header>

      <div
        ref={wordsRef}
        className={styles.words}
        data-quiet={quiet}
        data-spoken-only={status === 'ready' && words.shownOnStage === true}
        role="status"
        aria-live="polite"
      >
        <h1 className={styles.headline}>{words.headline}</h1>
        {words.detail !== '' && <p className={styles.detail}>{words.detail}</p>}
      </div>

      {session !== null && sheet === 'share' && (
        <SharePanel
          session={session}
          onClose={() => {
            setSheet(null);
          }}
        />
      )}
      {session !== null && sheet === 'shelf' && (
        <ShelfPanel
          onOpen={(piece) => {
            shelveDraft(Date.now());
            session.load(piece, null);
            setSheet(null);
          }}
        />
      )}

      {session !== null && live.lesson !== null && (
        <LessonPanel
          key={live.lesson.voiceId}
          panelRef={panelRef}
          session={session}
          lesson={live.lesson}
          others={voices
            .filter((v) => v.id !== live.lesson?.voiceId)
            .map((v) => ({
              id: v.id,
              label: nameOf(v.id) ?? voiceLabel(v),
              isKit: live.kit.has(v.id),
            }))}
          micOpen={live.micOpen}
          error={live.error}
        />
      )}

      <div ref={dockRef} className={styles.dock} data-quiet={quiet}>
        {status === 'unavailable' && tags}
        {voices.length > 0 && <Layers session={session} live={live} nameOf={nameOf} />}

        {live.divisible && (
          <label className={`${styles.feel ?? ''} ${styles.detailRange ?? ''}`}>
            <span>Fewer sounds</span>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(soundDetail * 100)}
              aria-label="How different two taps must be to count as separate sounds"
              aria-valuetext={`${String(voices.length)} ${voices.length === 1 ? 'sound' : 'sounds'}`}
              onChange={(e) => session?.setSoundDetail(Number(e.target.value) / 100)}
            />
            <span>More sounds</span>
          </label>
        )}

        {live.canUndoJoin && (
          <div className={styles.row} role="status">
            <button type="button" className={styles.quiet} onClick={() => session?.undoJoin()}>
              Now one sound. Undo
            </button>
          </div>
        )}

        {live.canUndoLayer && live.recording === null && (
          <div className={styles.row}>
            <button type="button" className={styles.quiet} onClick={() => session?.undoLayer()}>
              <Icon name="undo" size={16} /> Undo
            </button>
          </div>
        )}

        {live.extraHits > 0 && loop !== null && (
          <div className={styles.row}>
            <button type="button" className={styles.quiet} onClick={() => session?.keepExtras()}>
              <Icon name="check" size={18} /> Keep it
            </button>
            <button type="button" className={styles.quiet} onClick={() => session?.dropExtras()}>
              Let it go
            </button>
          </div>
        )}

        {loop === null ? (
          <div className={styles.row}>
            {!live.micOpen && live.recording === null && (
              <>
                <button
                  type="button"
                  className={styles.main}
                  disabled={session === null || phase === 'starting'}
                  onClick={listen}
                >
                  <Icon name="mic" size={20} /> Listen
                </button>
                <button
                  type="button"
                  className={styles.quiet}
                  disabled={session === null}
                  onClick={playDemo}
                >
                  Hear an example
                </button>
              </>
            )}
            {live.micOpen && live.recording === null && (
              <button type="button" className={styles.quiet} onClick={() => session?.closeMic()}>
                <Icon name="mic-off" size={18} /> Stop listening
              </button>
            )}
            {instruments.length > 0 && live.recording === null && (
              <button
                type="button"
                className={styles.chip}
                aria-pressed={!onlyKit}
                onClick={() => {
                  setOnly(!onlyKit);
                }}
              >
                Hear new sounds
              </button>
            )}
          </div>
        ) : (
          <div className={styles.panel}>
            <button
              type="button"
              className={styles.play}
              onClick={togglePlay}
              aria-label={playing ? 'Pause' : 'Play'}
            >
              <Icon name={playing ? 'pause' : 'play'} size={22} />
            </button>
            <label className={styles.feel}>
              <span>As played</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(live.tightness * 100)}
                aria-label="Timing, from as played to exactly on the beat"
                onChange={(e) => session?.setTightness(Number(e.target.value) / 100)}
              />
              <span>On the beat</span>
            </label>
            <TempoField bpm={loop.bpm} onChange={(bpm) => session?.setBpm(bpm)} />
            <div className={styles.parts}>
              {PARTS.map(({ part, label }) => (
                <button
                  key={part}
                  type="button"
                  className={styles.chip}
                  aria-pressed={parts.includes(part)}
                  onClick={() => {
                    togglePart(part);
                  }}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                className={styles.chip}
                disabled={parts.length === 0}
                onClick={() => session?.newIdea()}
              >
                New idea
              </button>
              <span className={styles.spacer} />
              <button
                type="button"
                className={styles.quiet}
                disabled={live.recording !== null}
                onClick={() => {
                  if (live.micOpen) session?.closeMic();
                  else listen();
                }}
              >
                <Icon name={live.micOpen ? 'mic-off' : 'mic'} size={18} />
                {live.micOpen ? 'Mic off' : 'Tap along'}
              </button>
              <button type="button" className={styles.quiet} onClick={startOver}>
                Start over
              </button>
              <button
                type="button"
                className={styles.quiet}
                aria-expanded={sheet === 'share'}
                onClick={() => {
                  setSheet(sheet === 'share' ? null : 'share');
                }}
              >
                Save or share
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Applies on Enter or blur, so typing "120" does not pass through 1 and 12 bpm. */
function TempoField({ bpm, onChange }: { bpm: number; onChange: (bpm: number) => void }) {
  const shown = String(Math.round(bpm));
  const [draft, setDraft] = useState<string | null>(null);

  const apply = () => {
    const value = Number(draft);
    if (draft !== null && draft !== shown && Number.isFinite(value) && value > 0) onChange(value);
    setDraft(null);
  };

  return (
    <label className={styles.tempo}>
      <input
        type="number"
        inputMode="numeric"
        min={50}
        max={200}
        value={draft ?? shown}
        aria-label="Tempo in beats per minute"
        onChange={(e) => {
          setDraft(e.target.value);
        }}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === 'Enter') apply();
        }}
      />
      bpm
    </label>
  );
}
