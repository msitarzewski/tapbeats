# 231226_resonance

## Objective
Reimagine TapBeats for 2027: tap anything and it answers in its own sound, finds your loop and plays on with a band. The record/review/timeline app stays, as the Studio.

## What was built
- **Play screen (`/`)**: a 3D plate on which every sound becomes an object. Sand on it draws Chladni figures computed from the measured resonances.
- **Listening**: `public/worklets/listener.js` reports a tap 3-6 ms after its attack, with an echo canceller for the app's own playing.
- **Resonance**: each tap is analysed into modes (`src/audio/resonance/`) and answered with a drum made from its own body.
- **Groove**: `inferLoop.ts` finds tempo, swing and loop length in free playing, with no click.
- **Band**: bass, chords and lead, composed around the player's rhythm (`src/audio/band/arrange.ts`), repeatable from a seed.
- **Sharing**: a whole piece fits in a link (`src/share/codec.ts`); nothing is uploaded. Also a shelf, a draft that survives reloads, and WAV export.
- **Instruments**: up to 6, taught by the player and kept in localStorage (`src/state/kit.ts`).
- **Layers**: the loop is built one instrument at a time, with redo, mute, remove and undo.
- **Art**: brand mark, icons, share image and launch film, all made with scripts in `art/`.
- **Studio**: better tempo reading, the last tap is no longer cut off, a new recording saves the old one, and updates no longer reload the page by themselves.

## How training got here
The player's feedback drove three rounds:
1. Every new noise became an object. A mouth click and a controller button made 4 or 5. → New sounds must earn their place (3 taps), after-clicks fold into the hit, objects can be dragged together.
2. A pasted report of 240 real taps (measurements, no audio) showed a taught sound claiming too much, and the app hearing its own answers. → Tighter limits; own echo rejected. Kept as `tests/fixtures/real-taps.txt`.
3. Fingers rubbing on the way to a sound were still heard as instruments. → A different approach, below.

**Training now** (`src/audio/listen/findRepeated.ts`, `src/audio/live/Lesson.ts`): the player repeats a sound; what stands out in each attempt *and* keeps coming back is the instrument. What is heard around it is kept as "not this" and ignored afterwards. Once an instrument exists, only instruments are heard unless the player asks for new sounds.

Simulated rubbing before every hit: noises taken for the instrument fell from 486 to 11 of 710; hits known 281 of 288 (was 276). The player reports it is "much, much more reliable".

## Layers
`src/audio/live/layers.ts` turns taps over the loop into a part: several passes become one, a figure shorter than the loop fills it, and a longer one makes the loop longer (up to 16 beats). `LiveSession.record()` listens to one instrument only and stops after a bar of silence.

## Outcome
- Unit and integration tests, types, lint, formatting and production build pass
- Tried in Chromium with a simulated microphone, with and without speaker leakage, wide and phone layouts
- Tried by the player on a real microphone: listening, training. Not yet: layers
- Not tested: Safari, Firefox, real phones

## Known limits
- Undo of a layer goes back one step
- Mutes are not saved, and a link still carries muted parts (WAV export leaves them out)
- Instrument names are not in links
- Rhythms played only once are misread about 1 time in 8 in simulation
- A soft tap 0.1-0.35 s after a loud one may get no answering sound, though it counts
- The Studio does not know the taught instruments

## Not in the repository
The rendered films (39 MB) are in `art/film/out/` on the author's Mac. `art/film/make.sh` makes them again, with Blender and EffectCraft.

## Decisions
See `decisions.md`, entries dated 2026-12-23.
