import { create } from 'zustand';

import { inferLoop, MEMORY_SECONDS } from '@/audio/groove/inferLoop';
import { detectBpm } from '@/audio/quantization/detectBpm';
import { quantizeHits } from '@/audio/quantization/quantizeHits';
import { useClusterStore } from '@/state/clusterStore';
import { useRecordingStore } from '@/state/recordingStore';
import type { BPMResult, GridResolution, PlaybackMode, QuantizedHit } from '@/types/quantization';

/** Cluster data that quantizedHits were computed from */
interface QuantizationSource {
  readonly assignments: number[];
  readonly instrumentAssignments: Record<number, string>;
}

/**
 * The tempo of the repeating rhythm, as Play hears it. detectBpm takes every tap for a beat, so it
 * reads eighth notes at double speed; it is only for recordings too short to hold a rhythm.
 */
function readTempo(): BPMResult {
  const { _onsets, _onsetTimestamps } = useRecordingStore.getState();
  const { assignments } = useClusterStore.getState();
  const end = _onsets[_onsets.length - 1]?.onset.timestamp ?? 0;
  const hits = _onsets
    .map(({ onset }, i) => ({
      time: onset.timestamp,
      velocity: Math.max(0, Math.min(1, onset.strength)),
      voiceId: assignments[i] ?? 0,
    }))
    .filter((hit) => end - hit.time < MEMORY_SECONDS);
  const found = inferLoop(hits);
  const counted = detectBpm(_onsetTimestamps);
  if (found === null) return counted;
  // A tenth matters: half a beat per minute is a whole grid line out after a minute
  const bpm = Math.max(40, Math.min(240, Math.round(found.loop.bpm * 10) / 10));
  const others = [counted.bpm, ...counted.alternatives];
  return {
    bpm,
    confidence: found.confidence,
    alternatives: others.filter((other) => Math.abs(other - bpm) > 2).slice(0, 3),
  };
}

function sameInstruments(a: Record<number, string>, b: Record<number, string>): boolean {
  const keys = Object.keys(a).map(Number);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

interface QuantizationStoreState {
  // State
  bpm: number;
  bpmManualOverride: boolean;
  bpmResult: BPMResult | null;
  gridResolution: GridResolution;
  strength: number;
  swingAmount: number;
  quantizedHits: QuantizedHit[];
  playbackMode: PlaybackMode;
  quantizedFrom: QuantizationSource | null;

  // Actions
  detectAndSetBpm: () => void;
  isQuantizationCurrent: () => boolean;
  ensureQuantized: () => void;
  setBpm: (bpm: number) => void;
  setGridResolution: (resolution: GridResolution) => void;
  setStrength: (strength: number) => void;
  setSwingAmount: (amount: number) => void;
  setPlaybackMode: (mode: PlaybackMode) => void;
  recomputeQuantization: () => void;

  // Direct mutation actions (for undo/redo and timeline editing)
  setQuantizedHits: (hits: QuantizedHit[]) => void;
  addHit: (hit: QuantizedHit) => void;
  removeHit: (hitIndex: number) => void;
  updateHitTime: (hitIndex: number, newTime: number) => void;

  reset: () => void;
}

const INITIAL_STATE = {
  bpm: 120,
  bpmManualOverride: false,
  bpmResult: null as BPMResult | null,
  gridResolution: '1/8' as GridResolution,
  strength: 75,
  swingAmount: 0.5,
  quantizedHits: [] as QuantizedHit[],
  playbackMode: 'quantized' as PlaybackMode,
  quantizedFrom: null as QuantizationSource | null,
};

export const useQuantizationStore = create<QuantizationStoreState>()((set, get) => ({
  ...INITIAL_STATE,

  detectAndSetBpm: () => {
    const bpmResult = readTempo();
    const state = get();

    if (state.bpmManualOverride) {
      set({ bpmResult });
    } else {
      set({ bpmResult, bpm: bpmResult.bpm });
    }

    get().recomputeQuantization();
  },

  isQuantizationCurrent: () => {
    const { quantizedFrom } = get();
    const { assignments, instrumentAssignments } = useClusterStore.getState();
    return (
      quantizedFrom !== null &&
      quantizedFrom.assignments === assignments &&
      sameInstruments(quantizedFrom.instrumentAssignments, instrumentAssignments)
    );
  },

  // Quantize only when the clusters changed, so hand-edited hits survive reopening the timeline
  ensureQuantized: () => {
    if (!get().isQuantizationCurrent()) {
      get().detectAndSetBpm();
    } else if (get().bpmResult === null) {
      set({ bpmResult: readTempo() });
    }
  },

  setBpm: (bpm) => {
    set({ bpm, bpmManualOverride: true });
    get().recomputeQuantization();
  },

  setGridResolution: (resolution) => {
    set({ gridResolution: resolution });
    get().recomputeQuantization();
  },

  setStrength: (strength) => {
    set({ strength });
    get().recomputeQuantization();
  },

  setSwingAmount: (amount) => {
    set({ swingAmount: amount });
    get().recomputeQuantization();
  },

  setPlaybackMode: (mode) => {
    set({ playbackMode: mode });
  },

  recomputeQuantization: () => {
    const { _onsets } = useRecordingStore.getState();
    const { clusters, assignments, instrumentAssignments } = useClusterStore.getState();
    const { bpm, gridResolution, strength, swingAmount } = get();
    const config = { bpm, gridResolution, strength, swingAmount };
    const quantizedHits = quantizeHits(
      _onsets,
      clusters,
      assignments,
      instrumentAssignments,
      config,
    );
    set({ quantizedHits, quantizedFrom: { assignments, instrumentAssignments } });
  },

  setQuantizedHits: (hits) => {
    set({ quantizedHits: hits });
  },

  addHit: (hit) => {
    const { quantizedHits } = get();
    const updated = [...quantizedHits, hit].sort((a, b) => a.quantizedTime - b.quantizedTime);
    set({ quantizedHits: updated });
  },

  removeHit: (hitIndex) => {
    set((s) => ({
      quantizedHits: s.quantizedHits.filter((_, i) => i !== hitIndex),
    }));
  },

  updateHitTime: (hitIndex, newTime) => {
    set((s) => {
      const updated = s.quantizedHits.map((hit, i) =>
        i === hitIndex
          ? { ...hit, quantizedTime: newTime, gridPosition: newTime * (s.bpm / 60) }
          : hit,
      );
      return { quantizedHits: updated.sort((a, b) => a.quantizedTime - b.quantizedTime) };
    });
  },

  reset: () => {
    set({ ...INITIAL_STATE });
  },
}));
