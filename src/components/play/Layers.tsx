import type { LiveSession } from '@/audio/live/LiveSession';
import { Icon } from '@/components/shared/Icon';
import type { LiveState } from '@/state/liveStore';

import styles from './PlayScreen.module.css';
import { voiceLabel } from './voiceLabel';

interface LayersProps {
  readonly session: LiveSession | null;
  readonly live: LiveState;
  readonly nameOf: (voiceId: number) => string | undefined;
}

/** The loop, one instrument at a time: play each into it, silence it, play it anew or take it out */
export function Layers({ session, live, nameOf }: LayersProps) {
  const { voices, loop, recording, playable, muted } = live;
  const isIn = (id: number) => loop?.hits.some((h) => h.voiceId === id) === true;
  const parts = voices.filter((v) => isIn(v.id)).length;

  return (
    <div className={styles.layers} role="group" aria-label="Your instruments in the loop">
      {voices.map((voice, i) => {
        const { id } = voice;
        const name = nameOf(id) ?? voiceLabel(voice);
        const isRecording = recording?.voiceId === id;
        const isMuted = muted.has(id);
        const record = () => {
          if (isRecording) session?.stopRecording();
          else void session?.record(id);
        };
        return (
          <div
            key={id}
            className={styles.layer}
            data-recording={isRecording}
            data-muted={isMuted}
            data-in={isIn(id)}
          >
            <button
              type="button"
              className={styles.layerName}
              aria-label={`Play ${name}`}
              aria-keyshortcuts={String(i + 1)}
              onPointerDown={() => void session?.tapVoice(id)}
              onClick={(e) => {
                // detail 0 = keyboard or assistive tech; pointers already played on press
                if (e.detail === 0) void session?.tapVoice(id);
              }}
            >
              {name}
            </button>
            {isRecording ? (
              <button type="button" className={styles.layerMain} onClick={record}>
                <Icon name="square" size={12} /> Done
              </button>
            ) : (
              <>
                {isIn(id) && (
                  <button
                    type="button"
                    className={styles.layerTool}
                    aria-pressed={isMuted}
                    aria-label={`Mute ${name}`}
                    title={isMuted ? 'Unmute' : 'Mute'}
                    onClick={() => session?.setMuted(id, !isMuted)}
                  >
                    <Icon name={isMuted ? 'volume-x' : 'volume-2'} size={18} />
                  </button>
                )}
                {isMuted && parts > 1 ? (
                  <button
                    type="button"
                    className={styles.layerTool}
                    aria-label={`Take ${name} out of the loop`}
                    title="Take it out of the loop"
                    onClick={() => session?.removePart(id)}
                  >
                    <Icon name="trash-2" size={18} />
                  </button>
                ) : isIn(id) ? (
                  playable.has(id) && (
                    <button
                      type="button"
                      className={styles.layerTool}
                      aria-label={`Play ${name} into the loop again`}
                      title="Play it again"
                      onClick={record}
                    >
                      <Icon name="redo" size={17} />
                    </button>
                  )
                ) : (
                  playable.has(id) && (
                    <button
                      type="button"
                      className={styles.layerMain}
                      aria-label={`Loop ${name}`}
                      onClick={record}
                    >
                      <Icon name="repeat" size={15} /> Loop it
                    </button>
                  )
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
