# TapBeats Active Context

## Current State

**Phase**: Resonance, the 2027 version
**Sprint**: Play screen, taught instruments and layered loops (built; not deployed)
**Branch**: `feature/resonance`, merged to `main` by pull request
**Last Updated**: 2026-12-23

---

## Active Work

- Milestones 1–9: **COMPLETE** (see `progress.md` for details)
- v1.0.0: **LIVE** at tapbeats.zerologic.com. Everything dated 2026-12-23 is not deployed yet

### Resonance (`feature/resonance`)
- `/` is now the Play screen; the record/review/timeline app is at `/studio`
- The player loves the 3D plate. Keep it: new features are added to it, not beside it
- Instruments are taught by repeating a sound (`src/audio/listen/findRepeated.ts`)
- Loops are layered one instrument at a time (`src/audio/live/layers.ts`)
- See `tasks/2026-12/231226_resonance.md`

### Navigation System (merged, PRs #4 and #5)
- **BottomNav**: Mobile tab bar (56px) + desktop side rail (64px), 4 tabs
- **RouteAnnouncer**: `aria-live="polite"` for screen reader route changes
- **AppShell**: Route-aware padding, desktop margin-left for side rail
- **Back buttons**: Hidden on desktop where side rail handles navigation
- **Timeline escape**: Home button in QuantizationControls (mobile only)
- **Z-index scale**: Formalized in theme.css tokens

### Session Persistence (part of `feature/resonance`)
- Fixed: recordings, timeline edits, mixer settings and names survive a reload
- `useAutoSave` runs on the Review and Timeline screens; `SessionManager.saveSession` creates the session ID
- Nothing is auto-saved until a finished recording has at least one hit
- See `tasks/2026-12/231226_session-persistence.md`

### Playback Fixes (merged, PR #5)
- **First hit plays**: Scheduler comparison changed `>` to `>=` (first hit at time 0 was skipped)
- **Hits start at beat 1**: quantizeHits normalizes times so first hit is at time 0

### Known Issues
- Every save rewrites all session audio, so a last-second edit to a long recording may not finish saving while the page closes. Not tested with a 2-minute recording.
- `tests/e2e/` is empty: no Playwright tests exist, so the E2E workflow on `main` has nothing to run
- Layers have not been tried with a real microphone and speakers
- The README still describes the first version of the app

---

## Next Actions

1. **Hear how layers feel** on the player's own microphone, early or late in particular
2. **Deploy** (needs approval)
3. **Check on real devices**: Safari, Firefox, phones, a 2-minute Studio recording
4. **Decide on the Studio**: it does not know the taught instruments

---

## Context Notes

- PlaybackEngine now initializes eagerly via `useSessionRestore` — no more lazy init on ClusterScreen/TimelineScreen
- `useSessionRestore` runs in `AppRoutes` component (inside BrowserRouter, before routes render)
- localStorage key `tapbeats-last-session` tracks current session ID for restore
- HomeScreen shows "New Session" button (resets all stores) when sessions exist, RecordButton when none
