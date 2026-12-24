import { useEffect, useState } from 'react';

import { PlaybackEngine } from '@/audio/playback/PlaybackEngine';
import { useAutoSave } from '@/hooks/useAutoSave';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useQuantizedPlayback } from '@/hooks/useQuantizedPlayback';
import { useClusterStore } from '@/state/clusterStore';
import { hasSessionContent } from '@/state/persistence/SessionManager';
import { useQuantizationStore } from '@/state/quantizationStore';
import { useSessionStore } from '@/state/sessionStore';
import { useTimelineStore } from '@/state/timelineStore';

import { ExportModal } from './ExportModal';
import { QuantizationControls } from './QuantizationControls';
import { TimelineCanvas } from './TimelineCanvas';
import { TrackControls } from './TrackControls';
import { TrackHeaders } from './TrackHeaders';
import { TransportBar } from './TransportBar';

export function TimelineScreen() {
  const { isPlaying, isLooping, cursorTimeRef, play, pause, stop, toggleLoop } =
    useQuantizedPlayback();

  const masterVolume = useTimelineStore((s) => s.masterVolume);
  const setMasterVolume = useTimelineStore((s) => s.setMasterVolume);
  const undo = useTimelineStore((s) => s.undo);
  const redo = useTimelineStore((s) => s.redo);
  const undoStack = useTimelineStore((s) => s.undoStack);
  const redoStack = useTimelineStore((s) => s.redoStack);
  const initTracks = useTimelineStore((s) => s.initTracks);

  const [showVolumePanel] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);

  const sessionManager = useAutoSave();

  const handleSave = () => {
    if (hasSessionContent()) {
      void sessionManager.saveSession();
    }
  };

  useKeyboardShortcuts({
    isPlaying,
    isLooping,
    play,
    pause,
    stop,
    toggleLoop,
    onSave: handleSave,
    onExport: () => {
      setShowExportModal(true);
    },
  });

  useEffect(() => {
    const engine = PlaybackEngine.getInstance();
    void engine.init().then(() => {
      useQuantizationStore.getState().ensureQuantized();
    });
  }, []);

  // Initialize track configs when clusters/instruments change
  useEffect(() => {
    const syncTracks = () => {
      const { clusters, instrumentAssignments } = useClusterStore.getState();
      const ids = clusters
        .filter((c) => {
          const inst = instrumentAssignments[c.id];
          return inst !== undefined && inst !== 'skip';
        })
        .map((c) => c.id);

      // Same tracks as before: keep their mute, solo and volume settings
      const { trackConfigs } = useTimelineStore.getState();
      const unchanged =
        ids.length === trackConfigs.length && ids.every((id, i) => trackConfigs[i]?.trackId === id);

      if (ids.length > 0 && !unchanged) {
        initTracks(ids);
      }
    };

    syncTracks();
    return useClusterStore.subscribe(syncTracks);
  }, [initTracks]);

  const handleSessionNameChange = (name: string) => {
    useSessionStore.getState().setCurrentSessionName(name);
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
      }}
    >
      <QuantizationControls />
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <TrackHeaders />
        <TimelineCanvas cursorTimeRef={cursorTimeRef} />
      </div>
      {showVolumePanel && <TrackControls />}
      <TransportBar
        isPlaying={isPlaying}
        isLooping={isLooping}
        currentTime={cursorTimeRef.current}
        onPlay={play}
        onPause={pause}
        onStop={stop}
        onToggleLoop={toggleLoop}
        masterVolume={masterVolume}
        onMasterVolumeChange={setMasterVolume}
        onUndo={undo}
        onRedo={redo}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        onSave={handleSave}
        onExport={() => {
          setShowExportModal(true);
        }}
        onSessionNameChange={handleSessionNameChange}
      />
      <ExportModal
        isOpen={showExportModal}
        onClose={() => {
          setShowExportModal(false);
        }}
      />
    </div>
  );
}
