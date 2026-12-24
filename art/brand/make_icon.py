"""Draws the TapBeats mark in VectorCraft and exports every icon size.

    python art/brand/make_icon.py         (needs numpy, scipy, contourpy and vectorcraft-cli)

The mark is the 14th flexing mode of a square plate with free edges: the lines where sand comes
to rest. They are four closed loops, one per quadrant, that touch their neighbours. Each is
traced from the plate solution and fitted with Bezier curves, nothing is drawn by eye.
"""
import json
import os
import subprocess
import sys
import tempfile

import contourpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from plate import square_modes  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(os.path.dirname(os.path.dirname(HERE)), "public")
INK, SAND = "#141210", "#ff6b3d"
MODE = 13
ANCHORS = 16


def loop():
    """One nodal loop (x, y > 0) as evenly spaced smooth anchors with Bezier handles."""
    _, f = square_modes(16)[MODE]
    g = np.linspace(-1, 1, 2401)
    x, y = np.meshgrid(g, g)
    line = next(l for l in contourpy.contour_generator(x, y, f(x, y)).lines(0) if l.min() > 0)
    # Start on the diagonal so the anchors share the figure's symmetry
    line = line[:-1]
    line = np.roll(line, -np.argmax(line.sum(1)), axis=0)
    line = np.vstack([line, line[:1]])
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(line, axis=0).T))]
    at = lambda d: np.array([np.interp(d % s[-1], s, line[:, i]) for i in (0, 1)]).T
    d = np.arange(ANCHORS) * s[-1] / ANCHORS
    step = s[-1] / ANCHORS
    p, h = at(d), step / 60
    t = (at(d + h) - at(d - h)) / (2 * h)
    # Least squares for the handle lengths of each span
    k = np.linspace(0, 1, 40)[1:-1, None]
    spans = []
    for i in range(ANCHORS):
        a, b, ta, tb = p[i], p[(i + 1) % ANCHORS], t[i], t[(i + 1) % ANCHORS]
        base = a * ((1 - k) ** 3 + 3 * (1 - k) ** 2 * k) + b * (3 * (1 - k) * k**2 + k**3)
        goal = at(d[i] + step * k[:, 0]) - base
        m = np.stack([(3 * (1 - k) ** 2 * k * ta).ravel(), (-3 * (1 - k) * k**2 * tb).ravel()], 1)
        spans.append(np.linalg.lstsq(m, goal.ravel(), rcond=None)[0])
    return p, t, np.array(spans)


P, T, H = loop()
REACH = np.hypot(*P.T).max()


def loops(size, half, onto=0.0):
    """path.create parameters for the four loops, `half` px from centre to the plate's edge."""
    c = size / 2 + onto
    for sx, sy in ((1, 1), (-1, 1), (-1, -1), (1, -1)):
        m = np.array([sx, sy]) * half
        yield {"closed": True, "anchors": [
            {"x": round(c + p[0] * m[0], 3), "y": round(c + p[1] * m[1], 3),
             "in": [round(v, 3) for v in c + (p - T[i] * H[i - 1][1]) * m],
             "out": [round(v, 3) for v in c + (p + T[i] * H[i][0]) * m]}
            for i, p in enumerate(P)]}


def draw(size, half, weight, tile, exports, ink=SAND):
    """tile: corner radius of the ground in px, or None for no ground."""
    steps = [{"command": "file.new", "params": {"name": "TapBeats", "width": size, "height": size, "units": "Pixels",
                                                "backgroundContents": "transparent"}}]
    if tile is not None:
        steps += [
            {"command": "shape.rectangle", "params": {"x": 0, "y": 0, "width": size, "height": size, "radius": tile}},
            {"command": "paint.setFill", "params": {"color": INK}},
            {"command": "paint.setStroke", "params": {"none": True}},
        ]
    for params in loops(size, half):
        steps += [
            {"command": "path.create", "params": params},
            {"command": "paint.setFill", "params": {"none": True}},
            {"command": "paint.setStroke", "params": {"color": ink}},
            {"command": "stroke.set", "params": {"weight": weight, "join": "round"}},
        ]
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
        json.dump(steps, fh)
    for path, width in exports:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        r = subprocess.run(["vectorcraft-cli", "run", "--commands", fh.name, "--export", path,
                            "--width", str(width), "--background", "transparent"], capture_output=True, text=True)
        if r.returncode:
            raise SystemExit(r.stdout[-2000:] + r.stderr[-2000:])
        print(path, os.path.getsize(path), "bytes")
    os.unlink(fh.name)


if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else None
    pub = out or PUBLIC
    brand = out or HERE
    draw(512, 200, 26, 112, [(f"{brand}/icon.svg", 512), (f"{pub}/icons/icon-512.png", 512),
                             (f"{pub}/icons/icon-192.png", 192)])
    # Maskable: everything inside the central 80% circle, ground to the edge
    draw(512, (0.4 * 512 - 12) / REACH, 22, 0, [(f"{pub}/icons/icon-maskable-512.png", 512),
                                                (f"{pub}/icons/icon-maskable-192.png", 192)])
    # Tab size: fewer pixels to spend, so a heavier line and less margin
    draw(32, 14.4, 2.6, 6, [(f"{pub}/favicon.svg", 32)])
    draw(1024, 540, 64, None, [(f"{brand}/mark.svg", 1024), (f"{brand}/mark.png", 1024)])
