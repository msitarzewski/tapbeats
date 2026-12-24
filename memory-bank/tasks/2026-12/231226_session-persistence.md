# 231226_session-persistence

## Objective
Make sessions survive a page reload.

## Root Causes
- **Restore never ran**: `useSessionRestore` refreshed the session list before reading the last session ID. The refresh fired the tracking listener with no open session, which removed the ID.
- **Empty sessions**: the timeline created a session ID on entry, so opening it with no recording saved an empty session. Restoring that set the recording to `complete`, which sent the record screen to an empty review.
- **Lost saves**: Review had no auto-save, leaving the timeline cancelled pending saves, renames were not watched, and changes made during a save were marked as saved.
- **Lost audio**: `useAudioCapture` disposed the ring buffer on unmount, before the session was saved.
- **Lost edits**: opening the timeline always reset the tracks and re-quantized the hits.
- **Sessions coming back**: a slow save set its session as current again after New Session, and deleting a session left its content loaded.

## Outcome
- Tests: 616 passing (+11); typecheck, lint and build clean
- Browser: synthetic taps recorded, edited and reloaded in Chromium on the dev and production builds
- Not tested: Safari, Firefox, a real microphone, a 2-minute recording

## Files Modified
- `src/hooks/useSessionRestore.ts` - react only when the session ID changes
- `src/hooks/useAutoSave.ts` - save on unmount and when the page is hidden
- `src/hooks/useAudioCapture.ts` - leave the ring buffer to `recordingStore`
- `src/state/persistence/SessionManager.ts` - save ordering, content check, `flush()`
- `src/state/persistence/db.ts` - `putSessionWithAudio()`
- `src/state/persistence/serialization.ts` - `resetWorkingStores()`, empty sessions restore as `idle`
- `src/state/quantizationStore.ts` - `ensureQuantized()`, `isQuantizationCurrent()`
- `src/types/session.ts` - optional `quantizationCurrent` (v1.0.0 sessions still load)
- `src/components/`: `TimelineScreen`, `ClusterScreen`, `HomeScreen`, `RecordButton`, `SettingsScreen`
- `tests/integration/session-persistence.test.ts` - new

## Lessons
- jsdom does not tear pages down, so a passing `pagehide` test does not prove a save finishes. Check in a real browser.
- React StrictMode double-mounts in dev and can hide save-on-exit bugs. Check a production build.

## Architectural Decisions
- `decisions.md#2026-12-23-save-sessions-in-one-eagerly-committed-transaction`
