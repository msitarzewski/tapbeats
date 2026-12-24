"""Runs the sand for every plate in the film and the end card. python art/film/simulate.py"""
import os
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(os.path.dirname(HERE), "brand")]
import layout as lay  # noqa: E402
from plate import disc_mode, square_modes  # noqa: E402
from sand import Plate, round_, simulate, square  # noqa: E402

ev = lay.events()
FRAMES = round(ev["length"] * lay.FPS) + 1
MARK = square_modes(16)[13][1]


def save(name, *args, **kw):
    if len(sys.argv) > 1 and name not in sys.argv[1:]:
        return
    t = time.time()
    a = simulate(*args, FRAMES, lay.FPS, **kw)
    np.save(f"{lay.CACHE}/sand-{name}.npy", a)
    print(f"{name}: {a.shape[1]} grains, {time.time() - t:.0f} s", flush=True)


def hits(voice):
    return [(h["time"], h["velocity"]) for h in ev["hits"] if h["voice"] == voice]


well = lambda r: np.interp(r, [0.80, 0.86, 0.905, 0.94], [0, 0.008, 0.028, 0.055])
save("table", Plate(MARK, square(0.88, 0.13), 0.88), hits(0), count=46000, radius=lay.GRAIN, seed=2, floor=lay.FLOOR, ring=0.2)
save("mug", Plate(disc_mode(3, 1)[1], round_(0.90), 0.90, well), hits(1), count=36000, radius=lay.GRAIN, seed=3, floor=lay.FLOOR, ring=0.2)
save("glass", Plate(disc_mode(2, 2)[1], round_(0.946), 0.946), hits(2), count=42000, radius=lay.GRAIN, seed=4, floor=lay.FLOOR, ring=0.3)
for i, d in enumerate(lay.band(ev)):
    save(d["name"], Plate(disc_mode(*d["mode"])[1], round_(0.946), 0.946), [(t, v) for t, v, _ in d["hits"]],
         count=int(24000 * d["scale"] ** 1.5), radius=lay.GRAIN / d["scale"], seed=10 + i, floor=-0.4, ring=0.26, width=0.026)
# End card: one blow, and the sand finds the mark
save("mark", Plate(MARK, square(0.94, 0.05), 0.94), [(ev["endAt"], 1.0)], count=130000, radius=0.0036, seed=5,
     floor=-0.62, ring=0.34, width=0.012, still=0.01, band=0.056)
