"""Measures sync in a finished file: python art/film/check_sync.py art/film/out/<file>.mp4

Sound: the sample where each hit's energy first rises. Picture: the first frame in which the
sand moves: over 25% above the calmest of the three frames before, and a fifth of the peak that follows. The
picture is only judged for the taps before the loop starts, when one thing moves at a time;
later the sand is always moving and this measure cannot separate the hits.
"""
import subprocess
import sys

import numpy as np

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import layout as lay

path = sys.argv[1]
ev = lay.events()
FPS, FS = 30, 48000
probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height", "-of", "csv=p=0", path],
                       capture_output=True, text=True).stdout.strip().split(",")
w, h = (int(v) // 2 for v in probe[:2])
raw = subprocess.run(["ffmpeg", "-v", "error", "-threads", "4", "-i", path, "-vf", f"scale={w}:{h}:flags=area", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
                     capture_output=True).stdout
video = np.frombuffer(raw, np.uint8).reshape(-1, h, w).astype(np.float32)
audio = np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(FS), "-f", "f32le", "-"],
                                     capture_output=True).stdout, np.float32)
# Share of the picture that changed clearly since the last frame: flying grains, not slow camera moves
moved = np.r_[0, [(np.abs(b - a) > 14).mean() for a, b in zip(video, video[1:])]]
high = np.abs(np.diff(audio, prepend=0))
env = np.convolve(high, np.ones(48) / 48, "same")
print(f"{len(video)} frames, {len(audio) / FS:.3f} s of sound")
rows = []
loop = 12 * 60 / 108 + 2 - 1e-3          # the loop enters on beat 12
for hit in ev["hits"]:
    t = hit["time"]
    k0 = int(np.floor(t * FPS + 1e-6))
    s = int(t * FS)
    before = env[s - 960:s - 240].max()
    after = env[s - 240:s + 1440]
    peak = after.max()
    over = np.flatnonzero(after > before + 0.25 * (peak - before))
    sound = (s - 240 + over[0]) / FS if peak > before * 1.3 else np.nan
    seen = None
    if t < loop:
        # A cut changes over 45% of the picture, a tap at most 35%
        calm = min(m for m in moved[k0 - 3:k0] if m < 0.4)
        peak = moved[k0:k0 + 4].max()
        rise = [k for k in range(k0 - 1, k0 + 4) if moved[k] < 0.4 and moved[k] > max(1.25 * calm, 0.2 * peak)]
        seen = rise[0] if rise else None
    rows.append((t, sound, seen, k0))
    print(f"hit {t:7.3f} s voice {hit['voice']}  sound at {sound:7.3f} ({(sound - t) * 1000:+5.1f} ms)  "
          + (f"picture frame {seen} (due {k0}, {seen - k0:+d})" if seen is not None else "picture not judged"))
ok = [r for r in rows if r[2] is not None]
print(f"\nsound: {sum(np.isfinite(r[1]) for r in rows)} of {len(rows)} hits measured, worst {np.nanmax([abs(r[1] - r[0]) for r in rows]) * 1000:.1f} ms")
solo = [r for r in rows if r[0] < loop]
print(f"picture: {len(ok)} of {len(solo)} solo taps judged, {sum(r[2] == r[3] for r in ok)} on the exact frame")
