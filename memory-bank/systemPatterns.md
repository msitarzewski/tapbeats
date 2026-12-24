# System Patterns

## Architecture Overview

TapBeats is a **client-only SPA** with no backend. All audio processing, analysis, and playback run entirely in-browser via Web Audio API and standard Web Platform APIs. The system follows a **unidirectional data pipeline** with a reactive state layer (Zustand).

Six primary subsystems: UI Layer (React + Canvas), State Manager (Zustand), Storage (IndexedDB), Audio Capture, Audio Analysis/Clustering, and Playback Engine.

## Audio Pipeline Pattern

End-to-end data flow from mic to speakers:

```
Microphone (MediaStream, mono, 44.1kHz preferred)
  -> AudioContext
  -> AudioWorkletNode ("tap-processor")
     - Ring buffer (Float32Array, circular, last 10s)
     - FFT (radix-2 Cooley-Tukey, Hann window)
     - Spectral flux onset detection
     - Posts onset events + audio snippets via MessagePort (Transferable)
  -> Main Thread: onset collection, feature extraction
  -> Clustering (k-means++ with auto-K via silhouette)
  -> User maps clusters to instrument samples
  -> Quantization (BPM detection + grid snap)
  -> Playback Engine (lookahead-scheduled AudioBufferSourceNodes)
  -> AudioDestinationNode (speakers)
```

## Threading Model

| Thread | Responsibilities |
|--------|-----------------|
| **Main Thread** | React UI, Canvas timeline (60fps), state management, clustering, quantization, playback scheduling |
| **AudioWorklet Thread** | Real-time PCM capture, ring buffer writes, FFT, spectral flux onset detection, hit event posting |

No Web Worker needed for v1 -- clustering is fast enough on main thread (<200ms for 500 hits).

## Communication Patterns

- **AudioWorklet <-> Main**: `MessagePort` with `Transferable` objects (ArrayBuffer transfer, zero-copy)
- **SharedArrayBuffer**: Available for ring buffers (requires COOP/COEP headers); `MessagePort` is the primary channel
- **Microphone constraints**: `echoCancellation: false`, `noiseSuppression: false`, `autoGainControl: false` -- preserves raw signal for DSP

## State Management Pattern

Seven independent **Zustand store slices**, each created with `create()`. No combined global store; cross-store reads via direct imports.

| Store | Purpose | Key State |
|-------|---------|-----------|
| `appStore` | Navigation, permissions, errors | `currentScreen`, `micPermission`, `audioContextResumed` |
| `recordingStore` | Active recording lifecycle | `status` (idle/countdown/recording/processing), `onsets[]`, `elapsedSeconds` |
| `clusterStore` | Cluster results and assignments | `result: ClusterResult`, `sampleAssignments`, `clusterLabels` |
| `quantizationStore` | BPM, grid, quantized hits | `bpm`, `gridResolution`, `strength`, `swingAmount`, `quantizedHits[]`, write-back actions |
| `timelineStore` | Track controls, zoom/scroll, undo/redo | `trackConfigs[]`, `masterVolume`, `pixelsPerSecond`, `scrollOffsetSeconds`, `undoStack`, `redoStack` |
| `sessionStore` | Saved sessions, active session | `sessions[]`, `currentSessionId`, `saveStatus`, `storageUsed/Quota` |
| `settingsStore` | User preferences (localStorage) | `theme`, `defaultBpm`, `defaultGridResolution`, `defaultSensitivity` |

**Middleware**: `persist` (localStorage via `createJSONStorage` for settings only), `devtoolsMiddleware` (Redux DevTools integration). Subscriptions with selectors prevent unnecessary re-renders during high-frequency audio updates.

## Audio Processing Patterns

### Onset Detection (implemented in M3)
- **Method**: Spectral flux with adaptive threshold + RMS energy gate (dual gating)
- **FFT**: 1024-point with 256-sample hop (~5.8ms resolution at 44.1kHz), Hann window
- **Gating** (all must be true):
  1. `flux > adaptiveThreshold` (running median of last N flux values × multiplier)
  2. `flux > 0.5` (absolute flux floor — ambient noise regularly produces 0.3-0.7)
  3. `rmsEnergy > 0.01` (amplitude energy gate — rejects quiet ambient noise)
  4. `timeSinceLastOnset >= minInterOnsetMs` (cooldown)
- **Sensitivity presets**: high (window=8, mult=1.2, gap=30ms), medium (window=10, mult=1.5, gap=50ms), low (window=15, mult=2.0, gap=80ms)
- **Output**: `OnsetEvent { timestamp, strength (flux/threshold), snippetBuffer (Transferable Float32Array) }`
- **Worklet**: `tap-processor.js` — all detection runs on audio thread, posts onset + buffer + amplitude messages
- **Key learning**: Spectral flux alone is insufficient — ambient mic noise has high spectral variation between frames. RMS energy gate is essential for noise rejection.

### Feature Extraction (implemented in M3)
- **Per-hit vector** (12 dimensions): RMS, spectral centroid, spectral rolloff, spectral flatness, ZCR, attack time, decay time, MFCC[0..4]
- **Normalization**: Z-score (mean/stddev per dimension across session) applied post-recording
- **Snippet window**: 10ms pre-onset + 200ms post-onset (441 + 8820 = 9,261 samples at 44.1kHz)
- **Processing**: Synchronous in useEffect when status='processing', wrapped in try/catch for reliability
- **BPM estimation**: Median of inter-onset intervals from last 16 onsets, outlier rejection (>2× median), clamped to [40, 240]

### Clustering (implemented in M4)
- **Algorithm**: K-means++ initialization, Lloyd's iteration (max 100 iters, tolerance 1e-6)
- **Dead centroid handling**: Reinitialize to farthest point from nearest centroid
- **Normalization**: Min-max to [0,1] on full 12-dim vectors (complements Z-score from M3)
- **Auto-K**: Test k=2..min(8, floor(n/3)) with 3 restarts each; select k with best silhouette score
- **Fallback**: If best silhouette < 0.25, return k=1 (single sound type)
- **Edge cases**: ≤1 hits → k=1 trivially, <5 hits → cap maxK=2, variance < 0.01 → k=1, >500 hits → subsample 200 for k-selection, >12 clusters → auto-merge closest centroids
- **Distance**: Euclidean on min-max normalized vectors
- **Split/merge operations**: Split runs k=2 on cluster's points (with min-max renormalization), merge reassigns all points, both remap to contiguous IDs
- **Architecture**: All clustering functions are pure (no store access, no side effects). Accept optional `rng: () => number` for deterministic testing.
- **Pipeline entry**: `runClustering(hits: DetectedHit[]) → ClusteringOutput` called from `useProcessing.ts` after feature extraction
- **Store**: `clusterStore` (Zustand) — `setClustering`, `splitCluster`, `mergeClusters`, `reset`. Split/merge actions read hits from `recordingStore` for representative hit selection.

### Instrument Assignment (implemented in M5)
- **Sample manifest**: Compile-time constant `SAMPLE_MANIFEST` (18 instruments, 5 categories) — no JSON fetch
- **PlaybackEngine**: Singleton class, lazy AudioContext init on first user gesture, fetches/decodes all WAV samples from `public/samples/{category}/{id}.wav`
- **Smart defaults**: Pure function `suggestInstruments(clusters)` — weighted Euclidean distance from cluster centroids (first 7 features) to idealized profiles (kick, snare, hihat, tom, percussion)
  - Weights: centroid=3, rms=2, zcr=2, attack=1.5, others=1
  - Greedy assignment: best cluster-category pair first, no duplicate categories for ≤5 clusters, allow duplicates for >5
  - Edge cases: 0→empty, 1→kick, 2→lowest centroid=kick/highest=hihat
- **State**: `instrumentAssignments: Record<number, string>` in clusterStore — values are instrument IDs or `'skip'`
- **Split/merge behavior**: Clears all assignments (IDs remap to contiguous), UI re-triggers `setDefaultSuggestions`
- **UI**: InstrumentChips (quick-pick radiogroup) + SampleBrowser (modal, grouped by category, 3-col grid)
- **Color switching**: When instrument assigned, ClusterCard's `--cluster-color` switches from cluster-based to instrument-based via `getInstrumentColor()`

### Quantization
- **BPM detection**: IOI histogram with subdivision voting (n=1..4), weighted by 1/n
- **Grid snap**: `quantizedTime = original + (nearestGrid - original) * strength`
- **Collision resolution**: Same grid point + same cluster -> keep louder hit
- **Swing**: Delays odd-indexed subdivisions by `gridInterval * swingAmount`
- **Humanization**: Gaussian timing/velocity jitter (Box-Muller transform)

## Playback Pattern

**Lookahead scheduling** (Chris Wilson pattern):
- `setInterval(25ms)` timer checks for upcoming hits
- Pre-schedules `AudioBufferSourceNode.start(when)` for hits within next 100ms
- Provides 75ms safety margin (3 ticks) against main thread jank
- 50ms head start on play to ensure first notes are pre-scheduled
- Velocity mapped via quadratic curve: `gain = velocity^2`

**Audio graph** (implemented in M7): `AudioBufferSourceNode -> GainNode(velocity) -> GainNode(trackVolume) -> GainNode(masterVolume) -> AudioDestination`. Track gain nodes created on play start, gain values adjusted in real-time via timelineStore subscription. No teardown/recreate during playback.

**Sample loading**: WAV samples bundled in `public/samples/`. PlaybackEngine singleton fetches all on init, decodes to `AudioBuffer` cache. OGG/MP3 format detection stub ready for real samples.

## Rendering Pattern

**Timeline**: Canvas 2D at 60fps via `requestAnimationFrame`. Grid lines + hit markers drawn on quantized positions. Zoom (`pixelsPerSecond`) and scroll (`scrollOffsetSeconds`) controlled by `timelineStore`. Time-to-pixel mapping: `timeToX(t) = (t - scrollOffset) * pixelsPerSecond`. Beat/bar ruler at top (24px). Muted tracks render at 30% opacity. Viewport culling skips offscreen hits. Track headers are DOM elements (not canvas) for accessibility — flex layout alongside canvas.

**Hit Editing**: Hit-testing uses same `timeToX()` mapping as rendering (12px threshold). Drag preview stored in ref (not state) for 60fps. Grid snap via `nearestGridPoint()`. All edits push undo before mutation.

## Storage Pattern (implemented in M8)

**IndexedDB** (`tapbeats` database, version 1) with two object stores:
- `sessions`: Full `SerializedSession` objects (keyPath `id`, index `by-updated` on `metadata.updatedAt` for sorted listing)
- `audioBlobs`: Binary audio data as `AudioBlobEntry` objects (keyPath `key` format: `{sessionId}:{type}:{subId}`, index `by-session` on `sessionId`)

**Serialization strategy**: All 4 data stores (recording, cluster, quantization, timeline) serialized to a single `SerializedSession` JSON object. Audio data (raw recording + per-hit snippets) stored as separate `AudioBlobEntry` objects with `ArrayBuffer` data. This separation keeps session listing fast (no binary deserialization) while supporting efficient bulk audio storage.

**Restore order**: Reset all stores → recording (onsets + ring buffer from blobs) → cluster (setClustering + assignments) → quantization (hits + config) → timeline (track configs + volume). Order matters because `setClustering` clears `instrumentAssignments`.

**SessionManager**: Orchestrates save/load/delete/rename operations. Auto-save via store subscriptions (cluster, quantization, timeline, session name) with 2s debounce; new recordings save at once, and pending changes save when the screen unmounts or the page is hidden. Session and audio are written in one eagerly committed transaction (`putSessionWithAudio`). `quantizationCurrent` records whether saved hits match the clusters, so reopening the timeline re-quantizes only when needed. Manages session list refresh and storage quota tracking.

**Settings persistence**: `settingsStore` uses Zustand `persist` middleware with `createJSONStorage(() => localStorage)`. Separate from IndexedDB — simple key-value settings don't warrant async storage.

**What's NOT persisted**: Undo/redo stacks (not useful across sessions), `pixelsPerSecond`/`scrollOffsetSeconds` (UI-only zoom/scroll state), `selectedTrackIndex` (reset on load), raw amplitude arrays.

## Undo/Redo Pattern (implemented in M7)

**Snapshot-based** with max depth of 50, managed by `timelineStore`:
- Before each destructive edit: `structuredClone` of `quantizedHits` + `trackConfigs` pushed to undo stack
- `structuredClone` is fast for flat QuantizedHit objects (~0.1ms for 500 hits)
- New action clears redo stack
- `undo()`: push current state to redo, restore snapshot, write hits back via `quantizationStore.setQuantizedHits()`
- `redo()`: push current state to undo, restore snapshot, write hits back
- Cross-store write-back: timelineStore owns undo stack, writes back to quantizationStore on restore
- Audio snippets NOT copied (immutable after creation)

## WAV Export Pattern (implemented in M8)

**Pipeline**: `renderMix()` → `encodeWav()` → `triggerDownload()`

1. **renderMix()**: Creates `OfflineAudioContext` (stereo, 44.1kHz). Mirrors PlaybackEngine's gain chain: `AudioBufferSourceNode → GainNode(velocity) → GainNode(trackVolume) → GainNode(masterVolume) → destination`. Respects mute/solo (same logic as real-time playback). Schedules all active `quantizedHits` at their quantized times. Adds 2s tail for sample decay.
2. **encodeWav()**: Encodes `AudioBuffer` as stereo 16-bit PCM WAV (RIFF format). Mono input duplicated to both channels. Float-to-int16 clamping.
3. **triggerDownload()**: Creates blob URL, programmatic `<a>` click, cleanup with setTimeout.

**Progress reporting**: Callback at key stages (rendering 0-80%, encoding 85-95%, complete 100%). UI shows progress bar in ExportModal.

**Filename**: `tapbeats-{sanitized-name}-{bpm}bpm.wav`

## PWA Pattern (implemented in M9)

**Service Worker** (`public/sw.js`): Precache strategy with versioned cache (`tapbeats-v1`). Cache-first for precached assets, network fallback for navigation. Skip-waiting message for immediate update. Precache manifest injected at build time by Vite plugin (`swManifestPlugin`).

**Registration** (`src/utils/serviceWorkerRegistration.ts`): Registers on page load (production only). Detects updates via `updatefound`. Auto-reloads on `controllerchange`. `skipWaiting()` sends message to waiting SW.

**Install prompt**: `useInstallPrompt` hook intercepts `beforeinstallprompt`, tracks state via `appStore.installState`. `InstallBanner` surfaces install option. Detects already-installed via `(display-mode: standalone)` media query.

**Offline-first**: All app assets + samples + worklets + fonts precached. IndexedDB data is local (no SW interception needed). Settings in localStorage.

## Code Splitting Pattern (implemented in M9)

Routes lazy-loaded via `React.lazy()` + `Suspense`:
```
HomeScreen — eager (main chunk, ~72KB)
RecordingScreen — lazy (~24KB)
ClusterScreen — lazy (~13KB)
TimelineScreen — lazy (~30KB)
SettingsScreen — lazy (~5KB)
vendor — separate (~143KB, React + ReactDOM + Zustand)
```

Named exports require `.then(m => ({ default: m.NamedExport }))` wrapper for `React.lazy()`.

## Accessibility Patterns (implemented in M9)

- **Skip link**: `<a href="#main-content">Skip to content</a>` in AppShell, visually hidden until focused
- **Focus trap**: `useFocusTrap(isOpen)` hook — finds all focusable elements, wraps Tab/Shift+Tab, restores previous focus on cleanup. Used by Modal.
- **Modal**: `role="dialog"`, `aria-modal="true"`, `aria-labelledby` via `useId()`, Escape to close
- **Canvas accessibility**: `role="application"`, `aria-label`, keyboard arrow navigation, paired with hidden `TimelineSRTable` for screen reader data
- **Toast/alerts**: `role="status"` + `aria-live="polite"` for non-critical, `role="alert"` for errors
- **Reduced motion**: Global `@media (prefers-reduced-motion: reduce)` sets all animations to 0.01ms. Confetti component checks `useReducedMotion()` hook.

## Cross-Browser Pattern (implemented in M9)

- **Feature detection**: `isBrowserSupported()` checks AudioContext + mediaDevices + IndexedDB. `UnsupportedBrowser` component shown if unsupported.
- **iOS Safari AudioContext**: `PlaybackEngine.warmUp()` called in RecordButton click handler (synchronous within user gesture). Locks to 44100Hz.
- **Background tab**: `PlaybackEngine.setupVisibilityHandler()` resumes AudioContext on `visibilitychange` → visible.
- **Touch events**: `useTimelineEditing` provides `handleTouchStart/Move/End` mirroring mouse handlers with grid snap.

## Navigation Pattern (implemented post-launch)

**BottomNav** (`src/components/navigation/BottomNav.tsx`): Single responsive component — bottom tab bar on mobile (< 1024px), left side rail on desktop (≥ 1024px).

- 4 tabs: Home (`/`), Record (`/record`), Review (`/review`), Timeline (`/timeline`)
- Uses `NavLink` from react-router-dom for automatic active state
- Hides on `/timeline` mobile via `data-hidden` attribute (transport bar owns bottom space)
- Desktop side rail always visible (64px, icon-only)
- Active state: `var(--accent-primary)` color + pill indicator (20×3px)
- Glassmorphism: `color-mix(in srgb, var(--bg-secondary) 85%, transparent)` + `backdrop-filter: blur(12px)`

**AppShell integration**: `data-route="timeline"` attribute on shell div toggles bottom padding. Desktop uses `margin-left: var(--nav-rail-width)`.

**Timeline escape hatch**: Home button in QuantizationControls header (hidden on desktop where side rail is visible).

**RouteAnnouncer** (`src/components/navigation/RouteAnnouncer.tsx`): `aria-live="polite"` region announces route changes for screen readers.

**Z-index scale** (in `theme.css`): `--z-sticky: 10`, `--z-nav: 100`, `--z-transport: 100`, `--z-dropdown: 200`, `--z-overlay: 300`, `--z-modal: 400`, `--z-toast: 500`.

## Live Playing Pattern (Resonance, 2026-12-23)

The Play screen does not use the recording pipeline above. One `LiveSession` per screen owns everything:

```
listener.js (worklet) -> 'hit' in 3-6 ms -> VoiceClassifier.classify -> VoiceBank drum -> Mixer
                      -> 'audio' ~0.2 s later -> learn() may correct the voice -> TapAnalyzer (worker)
hits -> inferLoop -> LoopClock -> schedule: loop hits + band notes
```

- **Answer at once, correct later**: the first answer uses 12 attack bands; the recording has the last word
- **Voices are finer than sounds**: `divide()` groups them, so the slider, joins and undo apply to earlier taps too
- **The interface reads `liveStore` and calls `LiveSession`**. It never touches audio. The 3D stage is optional (`StageLink`)
- **Teaching**: `Lesson` keeps everything heard; `findRepeated` works out the takes, the noise around them and rivals anew after each hit
- **Layers**: a `Track` holds taps in unwrapped beats; `addLayer` folds them into the loop without that instrument. The loop is always rebuilt from the taps, never patched
- **What the app plays reaches the mic**: echo canceller, `mayBeAnswer`/`isOwnEcho`, and closing the mic once a loop runs
- **Kit** in localStorage `tapbeats-kit` (versioned, with `migrate`); a piece carries sounds as bodies, not names

## App State Machine

```
EMPTY -> [new/load session] -> READY -> [start recording] -> RECORDING
  -> [stop] -> ANALYZING (feature extraction + clustering, <2s)
  -> [complete] -> MAPPING (assign instruments)
  -> [done/skip] -> EDITING (timeline, quantization, playback)
  -> [close/new] -> EMPTY
```
