# TapBeats Active Context

## Current State

**Phase**: Post-launch fixes
**Sprint**: Session persistence fix (complete, awaiting merge and deploy)
**Branch**: `fix/session-persistence` (from `main`)
**Last Updated**: 2026-12-23

---

## Active Work

- Milestones 1–9: **COMPLETE** (see `progress.md` for details)
- v1.0.0: **LIVE** at tapbeats.zerologic.com

### Navigation System (merged, PRs #4 and #5)
- **BottomNav**: Mobile tab bar (56px) + desktop side rail (64px), 4 tabs
- **RouteAnnouncer**: `aria-live="polite"` for screen reader route changes
- **AppShell**: Route-aware padding, desktop margin-left for side rail
- **Back buttons**: Hidden on desktop where side rail handles navigation
- **Timeline escape**: Home button in QuantizationControls (mobile only)
- **Z-index scale**: Formalized in theme.css tokens

### Session Persistence (`fix/session-persistence`)
- Fixed: recordings, timeline edits, mixer settings and names survive a reload
- `useAutoSave` runs on the Review and Timeline screens; `SessionManager.saveSession` creates the session ID
- Nothing is auto-saved until a finished recording has at least one hit
- See `tasks/2026-12/231226_session-persistence.md`

### Playback Fixes (merged, PR #5)
- **First hit plays**: Scheduler comparison changed `>` to `>=` (first hit at time 0 was skipped)
- **Hits start at beat 1**: quantizeHits normalizes times so first hit is at time 0

### Known Issues
- The service worker claims the page on first visit and `controllerchange` reloads it, which could interrupt a recording (`src/utils/serviceWorkerRegistration.ts`). Probably also happens after each deploy.
- Every save rewrites all session audio, so a last-second edit to a long recording may not finish saving while the page closes. Not tested with a 2-minute recording.
- `tests/e2e/` is empty: no Playwright tests exist

---

## Next Actions

1. **Push, merge and deploy** `fix/session-persistence`
2. **Check on real devices**: Safari, Firefox, a real microphone, a 2-minute recording
3. **Fix the service worker reload**

---

## Context Notes

- PlaybackEngine now initializes eagerly via `useSessionRestore` — no more lazy init on ClusterScreen/TimelineScreen
- `useSessionRestore` runs in `AppRoutes` component (inside BrowserRouter, before routes render)
- localStorage key `tapbeats-last-session` tracks current session ID for restore
- HomeScreen shows "New Session" button (resets all stores) when sessions exist, RecordButton when none
