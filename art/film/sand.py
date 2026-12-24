"""Sand on struck plates: a grain simulation sampled at film frames.

Between hits every grain rests. A hit throws them up; while the plate rings, a grain is kicked
again each time it lands, hard where the plate moves and not at all on a nodal line, so grains
walk to the lines and stay there. Gravity is about a sixth of the real value for a 24 cm
plate, so that a hop lasts long enough to be seen at 30 frames a second.

Positions are stored as uint16 (see unpack) because a long take has a lot of grains.
"""
import numpy as np
from scipy.ndimage import gaussian_filter

GRID = 512
SPAN = 1.1          # the field grid covers [-SPAN, SPAN]
GRAVITY = 14.0
JUMP = 2.5          # take-off speed of the liveliest grain at full velocity
STEP = 0.13         # farthest a grain walks along the plate in one hop
PILE = 0.045        # sand slides rather than heap higher than about this
Z0, Z1 = -1.2, 1.2


class Plate:
    def __init__(self, f, inside, half, rim=None):
        """f(x, y) is the mode on a plate of half-width 1; `half` scales it to the model."""
        g = np.linspace(-SPAN, SPAN, GRID)
        x, y = np.meshgrid(g, g, indexing="ij")
        self.f = f(np.clip(x / half, -1, 1), np.clip(y / half, -1, 1))
        gx, gy = np.gradient(self.f, g, g)
        slope = np.hypot(gx, gy) + 1e-4
        away = np.sign(self.f)
        self.ux, self.uy = -away * gx / slope, -away * gy / slope
        self.dist = np.minimum(np.abs(self.f) / slope, 0.6)
        self.inside, self.rim = inside, rim

    def cell(self, x, y):
        s = (GRID - 1) / (2 * SPAN)
        return (np.clip(((x + SPAN) * s).round().astype(np.int32), 0, GRID - 1),
                np.clip(((y + SPAN) * s).round().astype(np.int32), 0, GRID - 1))


def simulate(plate, hits, frames, fps, count, radius, seed=1, ring=0.24, floor=-0.62, settled=0.0,
             width=0.019, substeps=5, still=0.02, band=0.0):
    """hits: [(seconds, velocity 0..1)]. Returns uint16 [frames, count, 3].

    band > 0 lets grains settle anywhere within that distance of a line, for a broad even stroke.
    """
    rng = np.random.default_rng(seed)
    berth = rng.uniform(-band, band, count)

    def off(c, who):
        """How far each grain is from its resting place, and which way (+1 toward the line)."""
        d = plate.dist[c]
        if not band:
            return d, 1.0
        gap = np.sign(plate.f[c]) * d - berth[who]
        return np.abs(gap), np.sign(gap) * np.sign(plate.f[c])
    # A light, slightly uneven sprinkle
    pts = np.empty((0, 2))
    cloud = gaussian_filter(rng.standard_normal((GRID, GRID)), 22)
    cloud = 0.62 + 0.38 * np.clip(cloud / cloud.std() * 0.5 + 0.5, 0, 1)
    while len(pts) < count:
        p = rng.uniform(-1, 1, (count * 3, 2))
        p = p[plate.inside(p[:, 0], p[:, 1], 0.03)]
        p = p[rng.random(len(p)) < cloud[plate.cell(p[:, 0], p[:, 1])]]
        pts = np.vstack([pts, p])
    x, y = pts[:count, 0].copy(), pts[:count, 1].copy()
    if settled:      # begin with the figure already found
        for _ in range(60):
            c = plate.cell(x, y)
            d = plate.dist[c] * rng.random(count) * 0.8
            x += plate.ux[c] * d * settled
            y += plate.uy[c] * d * settled
        x += rng.normal(0, width, count)
        y += rng.normal(0, width, count)
    z = np.zeros(count)
    v = np.zeros((count, 3))
    air = np.zeros(count, bool)
    lost = ~plate.inside(x, y, 0)
    z[lost] = floor
    lift = rng.random(count)
    out = np.empty((frames, count, 3), np.uint16)
    dt = 1 / fps / substeps
    hits = sorted(hits)
    amp, nxt = 0.0, 0

    def throw(who, power, spread):
        """Launch grains with take-off speed `power`, aimed at the nearest line."""
        n = len(who)
        c = plate.cell(x[who], y[who])
        up = power * (0.35 + 0.65 * rng.random(n))
        time = 2 * up / GRAVITY
        far, way = off(c, who)
        go = way * np.minimum(far, STEP) * (0.35 + 0.75 * rng.random(n))
        v[who, 0] = (plate.ux[c] * go + rng.normal(0, 1, n) * spread) / np.maximum(time, 0.05)
        v[who, 1] = (plate.uy[c] * go + rng.normal(0, 1, n) * spread) / np.maximum(time, 0.05)
        v[who, 2] = up
        air[who] = True

    for k in range(frames):
        for s in range(substeps):
            t = (k + s / substeps) / fps
            amp *= np.exp(-dt / ring)
            while nxt < len(hits) and hits[nxt][0] <= t + 1e-9:
                power = hits[nxt][1]
                amp = max(amp, power)
                rest = np.flatnonzero(~air & ~lost)
                c = plate.cell(x[rest], y[rest])
                a = np.abs(plate.f[c])
                # The blow itself shakes the whole plate, nodal lines included
                throw(rest, JUMP * power * (0.42 + 0.58 * a**0.7), width * 1.7)
                nxt += 1
            if air.any():
                w = np.flatnonzero(air)
                v[w, 2] -= GRAVITY * dt
                x[w] += v[w, 0] * dt
                y[w] += v[w, 1] * dt
                z[w] += v[w, 2] * dt
                on = plate.inside(x[w], y[w], 0)
                land = w[on & (z[w] <= 0) & (z[w] > -0.12)]
                z[land] = 0
                air[land] = False
                ground = w[z[w] <= floor]
                z[ground] = floor
                air[ground] = False
                lost[ground] = True
            if amp > 0.03:
                rest = np.flatnonzero(~air & ~lost)
                c = plate.cell(x[rest], y[rest])
                a = (np.minimum(off(c, rest)[0] * 2.5, 1) if band else np.abs(plate.f[c])) * amp
                go = rest[(a > still) & (rng.random(len(rest)) < 60 * dt)]
                c = plate.cell(x[go], y[go])
                throw(go, JUMP * amp * (0.06 + 0.9 * np.abs(plate.f[c])), width * 0.5)
        # Resting grains lie on one another: heap height follows how many share the spot
        rest = ~air & ~lost
        cells = plate.cell(x, y)
        heap = np.zeros((GRID, GRID))
        np.add.at(heap, (cells[0][rest], cells[1][rest]), 1.0)
        area = (2 * SPAN / (GRID - 1)) ** 2
        heap = gaussian_filter(heap, 1.6) * (4 / 3 * np.pi * radius**3 / 0.6) / area
        heap = heap / (1 + heap / PILE)
        base = np.zeros(count) if plate.rim is None else plate.rim(np.hypot(x, y))
        zz = z + radius + base * (z > -0.2)
        zz[rest] += np.maximum(heap[cells][rest] - radius, 0) * lift[rest]
        p = np.stack([(x + 2) / 4, (y + 2) / 4, (zz - Z0) / (Z1 - Z0)], 1)
        out[k] = (np.clip(p, 0, 1) * 65535).astype(np.uint16)
    return out


def unpack(a):
    p = a.astype(np.float32) / 65535
    p[:, :2] = p[:, :2] * 4 - 2
    p[:, 2] = p[:, 2] * (Z1 - Z0) + Z0
    return p


def square(half, corner):
    def inside(x, y, margin):
        qx, qy = np.abs(x) - (half - corner), np.abs(y) - (half - corner)
        d = np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - corner
        return d < -margin
    return inside


def round_(r):
    return lambda x, y, margin: np.hypot(x, y) < r - margin
