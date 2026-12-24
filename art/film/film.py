"""Renders the film's shots.

    blender -b --factory-startup -t 8 -P art/film/film.py -- --shots all --format wide
        [--frames 60,93] [--every 10] [--samples 48] [--scale 50] [--out DIR]

A shot is a span of the soundtrack, a set of visible things and a camera move. Every hit moves
the sand on the film frame during which it sounds.
"""
import argparse
import importlib
import math
import os
import sys
import time

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Vector  # noqa: E402

import layout as lay  # noqa: E402

st = importlib.import_module("set")

ap = argparse.ArgumentParser()
ap.add_argument("--shots", default="all")
ap.add_argument("--format", default="wide", choices=("wide", "tall"))
ap.add_argument("--frames")
ap.add_argument("--every", type=int, default=1)
ap.add_argument("--samples", type=int, default=48)
ap.add_argument("--scale", type=int, default=100)
ap.add_argument("--out")
arg = ap.parse_args(sys.argv[sys.argv.index("--") + 1:])
TALL = arg.format == "tall"
OUT = arg.out or f"{lay.CACHE}/frames-{arg.format}"
os.makedirs(OUT, exist_ok=True)

ev = lay.events()
BEAT, T0 = ev["beat"], ev["t0"]
at = lambda b: T0 + b * BEAT
SPOT = lay.TALL if TALL else lay.WIDE
T, M, G = (Vector((*SPOT[k], 0)) for k in ("table", "mug", "glass"))
V = Vector
LEAD = 3.5 / lay.FPS


def shot(name, start, end, show, eye, aim, lens, fstop, focus=None):
    """eye, aim: (from, to); focus: a point, or the aim. A cut on a beat comes LEAD early: rest, then motion."""
    start, end = (t - LEAD if 0 < t < ev["length"] else t for t in (start, end))
    return dict(name=name, a=math.ceil(start * lay.FPS - 1e-6), b=math.ceil(end * lay.FPS - 1e-6), show=show,
                eye=eye, aim=aim, lens=lens, fstop=fstop, focus=focus)


if TALL:
    SHOTS = [
        shot("s1", 0, at(2), "table", (T + V((-0.6, -7.6, 3.4)), T + V((-0.35, -7.0, 3.3))), (T + V((0, 0, 0.05)),) * 2, 74, 4),
        shot("s2", at(2), at(4), "table", (T + V((-0.8, -3.1, 1.5)), T + V((-0.6, -3.0, 1.55))), (T + V((0.0, 0.0, 0.12)),) * 2, 62, 5, T + V((0.0, -0.45, 0))),
        shot("s3", at(4), at(5.4), "table", (T + V((0.0, -2.2, 6.6)), T + V((0.0, -2.0, 6.9))), (T,) * 2, 66, 5),
        shot("s4", at(5.4), at(8.3), "mug", (M + V((1.5, -6.6, 2.7)), M + V((1.2, -6.4, 2.9))), (M + V((0, 0.35, 0.15)),) * 2, 76, 3.2, M + V((0, -0.2, 0))),
        shot("s5", at(8.3), at(12), "glass", (G + V((-1.4, -6.4, 2.5)), G + V((-0.9, -6.3, 2.9))), (G + V((0, 0.35, 0.15)),) * 2, 76, 3.2, G + V((0, -0.2, 0))),
        shot("s6", at(12), at(16), "trio", (V((-0.9, -9.8, 8.6)), V((-0.3, -9.3, 9.2))), (V((0, 0.35, 0)),) * 2, 60, 6),
        shot("s7", at(16), at(20), "trio", (V((0, 0.4, 16.6)), V((0, 0.4, 15.9))), (V((0, 0.42, 0)),) * 2, 66, 8),
        shot("s8", at(20), at(28), "all", (V((-0.8, -10.0, 7.2)), V((0.5, -10.8, 9.4))), (V((0, 1.3, 0.1)), V((0, 1.9, 0.2))), 50, 6, V((0, 1.5, 0.2))),
        shot("s9", at(28), at(30), "all", (V((-1.6, 0.0, 2.6)), V((-1.2, 0.0, 2.6))), (V((-0.25, 3.7, 0.3)), V((0.15, 3.7, 0.3))), 50, 2.8, V((-0.3, 3.5, 0.3))),
        shot("s10", at(30), at(32), "all", (V((1.5, 2.6, 3.0)), V((1.1, 2.6, 3.0))), (V((0.2, 5.5, 1.1)), V((-0.1, 5.5, 1.1))), 52, 2.8, V((0.0, 5.5, 1.15))),
        shot("s11", at(32), at(36), "all", (V((0.5, -10.9, 9.6)), V((0.0, -9.9, 10.0))), (V((0, 1.9, 0.2)),) * 2, 50, 6, V((0, 1.5, 0.2))),
        shot("s12", at(36), ev["length"], "mark", None, None, 0, None),
    ]
else:
    SHOTS = [
        shot("s1", 0, at(2), "table", (T + V((-0.9, -6.5, 2.75)), T + V((-0.65, -5.9, 2.7))), (T + V((0, 0, -0.06)),) * 2, 68, 3.5),
        shot("s2", at(2), at(4), "table", (T + V((-0.55, -2.9, 0.75)), T + V((-0.4, -2.8, 0.78))), (T + V((0.0, 0.0, -0.02)),) * 2, 58, 5, T + V((0.0, -0.45, 0))),
        shot("s3", at(4), at(5.4), "table", (T + V((0.0, -2.9, 5.1)), T + V((0.0, -2.7, 5.3))), (T,) * 2, 66, 5),
        shot("s4", at(5.4), at(8.3), "mug", (M + V((1.7, -5.3, 1.95)), M + V((1.35, -5.2, 2.1))), (M + V((0, 0.4, 0.05)),) * 2, 62, 5, M + V((0, -0.2, 0))),
        shot("s5", at(8.3), at(12), "glass", (G + V((-1.7, -5.2, 1.8)), G + V((-1.1, -5.2, 2.15))), (G + V((0, 0.4, 0.05)),) * 2, 62, 5, G + V((0, -0.2, 0))),
        shot("s6", at(12), at(16), "trio", (V((-1.6, -11.8, 5.0)), V((-0.5, -11.2, 5.5))), (V((0, 0.35, 0.0)),) * 2, 60, 6),
        shot("s7", at(16), at(20), "trio", (V((0, 0.5, 14.6)), V((0, 0.5, 14.0))), (V((0, 0.52, 0)),) * 2, 62, 8),
        shot("s8", at(20), at(28), "all", (V((-1.2, -11.2, 4.2)), V((0.9, -12.0, 6.6))), (V((0, 1.5, 0.35)), V((0, 1.7, 0.25))), 54, 6, V((0, 0.8, 0.1))),
        shot("s9", at(28), at(30), "all", (V((-3.0, 0.1, 1.75)), V((-2.5, 0.1, 1.75))), (V((-0.5, 3.1, 0.3)), V((0.0, 3.1, 0.3))), 48, 4, V((-0.5, 2.9, 0.35))),
        shot("s10", at(30), at(32), "all", (V((2.4, 2.35, 2.5)), V((1.9, 2.35, 2.5))), (V((0.3, 5.0, 1.35)), V((-0.1, 5.0, 1.35))), 48, 4, V((0.2, 4.95, 1.45))),
        shot("s11", at(32), at(36), "all", (V((1.6, -12.4, 6.4)), V((0.0, -11.4, 6.9))), (V((0, 1.75, 0.2)),) * 2, 54, 6, V((0, 0.8, 0.1))),
        shot("s12", at(36), ev["length"], "mark", None, None, 0, None),
    ]


def flinch(hits, t):
    """How a struck plate gives: a quick dip that rings out. Returns (drop, tilt)."""
    drop = tilt = 0.0
    for i, (when, v) in enumerate(hits):
        u = t - when
        if 0 <= u < 1.2:
            e = v * math.exp(-u / 0.09) * math.cos(2 * math.pi * 7.5 * u)
            drop -= 0.035 * e
            tilt += 0.012 * e * (1 if i % 2 else -1)
    return drop, tilt


class Struck:
    """A plate, its sand and whatever moves with them."""

    def __init__(self, name, where, scale, hits, parts, group, local_hits=None):
        self.name, self.hits, self.parts, self.group = name, hits, parts, group
        self.home, self.scale = V(where), scale
        self.grains = np.load(f"{lay.CACHE}/sand-{name}.npy", mmap_mode="r")
        radius = 0.0036 if name == "mark" else lay.GRAIN / scale
        colour = "#ff6b3d" if name == "mark" else "#e6d8c0"
        self.sand = st.sand("sand-" + name, self.grains.shape[1], radius, colour, seed=len(name))
        self.sand.scale = (scale,) * 3
        self.root = bpy.data.objects.new("root-" + name, None)
        bpy.context.collection.objects.link(self.root)
        self.root.location = self.home
        for o in [*parts, self.sand]:
            o.parent = self.root
        for o in parts:
            o.location = (0, 0, 0)

    def pose(self, k):
        # Frame k is shown one frame later (comp.sh slips the picture), because grains[k + 1] is
        # where the sand is at the end of film frame k + 1
        t = (k + 1.5) / lay.FPS          # the middle of that frame, so a hit inside it already shows
        drop, tilt = flinch(self.hits, t)
        self.root.location = self.home + V((0, 0, drop * self.scale))
        self.root.rotation_euler = (tilt, tilt * 0.7, 0)
        n = len(self.grains)
        k1 = min(k + 1, n - 1)
        now, before = (unpack(self.grains[i]) for i in (k1, max(k1 - 1, 0)))
        st.place(self.sand, now, (now - before) * lay.FPS)


def unpack(a):
    p = a.astype(np.float32) / 65535
    p[:, :2] = p[:, :2] * 4 - 2
    p[:, 2] = p[:, 2] * 2.4 - 1.2
    return p


def build():
    folder = st.ensure_bakes(["wood", "ceramic"])
    st.reset()
    st.world()
    stone = st.stone()
    F = lay.FLOOR
    groups = {k: [] for k in ("table", "mug", "glass", "band", "mark", "main")}
    struck = []
    hits = lambda v: [(h["time"], h["velocity"]) for h in ev["hits"] if h["voice"] == v]

    x, y, _ = T
    wood = st.plate("wood", folder)
    legs = st.table_legs((0, 0), -0.115, F + 0.0)
    groups["table"] += [wood, *legs, st.slab("plinth-t", x - 1.2, x + 1.2, y - 1.2, y + 2.05, -7, F - 0.012, stone, 0.03)]
    struck.append(Struck("table", T, 1, hits(0), [wood], "table"))
    for l in legs:
        l.location = T
    for key, kind, voice, spot in (("mug", "ceramic", 1, M), ("glass", "glass", 2, G)):
        x, y, _ = spot
        p = st.plate(kind, folder)
        # The object itself stands behind its plate, on the same plinth
        side = -0.45 if key == "mug" else 0.45
        thing = st.mug(folder, (x + side, y + 1.5, F)) if key == "mug" else st.tumbler((x + side, y + 1.5, F))
        thing.rotation_euler[2] = math.radians(205)
        pst = st.post((x, y), -0.10 if key == "glass" else -0.125, F, 0.07 if key == "glass" else 0.10)
        groups[key] += [p, thing, *thing.children, pst,
                        st.slab("plinth-" + key, x - 1.2, x + 1.2, y - 1.2, y + 2.05, -7, F, stone, 0.03)]
        struck.append(Struck(key, spot, 1, hits(voice), [p], key))

    discs = lay.band(ev, TALL)
    lamps = []
    for d in discs:
        p = st.plate("glass", folder)
        p.name = d["name"]
        p.scale = (d["scale"],) * 3
        x, y, z = d["at"]
        base = z - 0.30
        lamp, strength = st.lamp(d["name"], 0.84 * d["scale"])
        lamp.location = (x, y, base)
        groups["band"] += [p, lamp, st.post((x, y), z - 0.10 * d["scale"], base, 0.03)]
        s = Struck(d["name"], d["at"], d["scale"], [(t, v * 0.8) for t, v, _ in d["hits"]], [p], "band")
        struck.append(s)
        lamps.append((strength, d["hits"]))
    for part in ("bass", "chords", "lead"):
        row = [d for d in discs if d["part"] == part]
        x0, x1 = (f(d["at"][0] for d in row) for f in (min, max))
        r, (_, y, z) = row[0]["scale"] + 0.14, row[0]["at"]
        groups["band"].append(st.slab("step-" + part, x0 - r, x1 + r, y - r, y + r, -7, z - 0.30, stone, 0.025))

    # The end card lives far away, seen straight down
    tile, _ = st.principled("tile", (0.0032, 0.0027, 0.0022), 0.8, Specular_IOR_Level=0.1)
    groups["mark"].append(st.slab("tile", 32, 48, -8, 8, -0.1, 0, tile, 0))
    struck.append(Struck("mark", (40, 0, 0), 1, [], [], "mark"))

    for s in struck:
        groups[s.group].append(s.sand)
    lights()
    st.backdrop()
    return groups, struck, lamps


def lights():
    warm, cool = (1, 0.88, 0.74), (0.84, 0.91, 1)
    # Raking key from behind left, so every grain throws a shadow
    st.area("key", (-5.2, 6.4, 5.0), (0, 0, 0), 2.2, 1450, warm)
    st.area("edge", (6.6, 4.6, 3.2), (0.4, 0, 0), 1.6, 420, cool)
    st.area("fill", (1.5, -8.5, 8.5), (0, 1.5, 0), 6, 620, (1, 0.95, 0.9))
    st.area("back", (0, 11, 7.0), (0, 4.4, 0.8), 3, 560, warm, mirrored=False)
    st.area("tile-key", (37.2, 2.6, 2.4), (40, 0, 0), 1.4, 330, (1, 0.93, 0.86))
    st.area("tile-fill", (41.5, -3, 4), (40, 0, 0), 3, 260, (1, 0.95, 0.9))


SHOW = {"table": {"table"}, "mug": {"mug"}, "glass": {"glass"}, "trio": {"table", "mug", "glass"},
        "all": {"table", "mug", "glass", "band"}, "mark": {"mark"}}
width, height = (1080, 1920) if TALL else (1920, 1080)
groups, struck, lamps = build()
scene = st.render_settings(width, height, arg.samples)
scene.render.resolution_percentage = arg.scale
cam = st.camera(60, 4, 5)
ease = lambda u: u * u * (3 - 2 * u)
only = {int(f) for f in arg.frames.split(",")} if arg.frames else None
wanted = None if arg.shots == "all" else set(arg.shots.split(","))
began, done = time.time(), 0

for s in SHOTS:
    if wanted and s["name"] not in wanted:
        continue
    frames = [k for k in range(s["a"], s["b"]) if (k in only if only else (k - s["a"]) % arg.every == 0)]
    if not frames:
        continue
    show = SHOW[s["show"]]
    for g, objs in groups.items():
        for o in objs:
            o.hide_render = g not in show
    for name in ("tile-key", "tile-fill"):
        bpy.data.objects[name].hide_render = s["show"] != "mark"
    # The mark has to come out in the brand's own orange, so its card is not tone-mapped like film
    scene.view_settings.view_transform = "Standard" if s["show"] == "mark" else "AgX"
    scene.view_settings.look = "None" if s["show"] == "mark" else "AgX - Medium High Contrast"
    for k in frames:
        path = f"{OUT}/{k:04d}.png"
        u = (k - s["a"]) / max(1, s["b"] - 1 - s["a"])
        if s["show"] == "mark":
            cam.data.type = "ORTHO"
            # Frame the plate so the mark's size and height match end_card() in comp.py
            cam.data.ortho_scale = 7.0 if TALL else 7.4
            cam.location = (40, -0.55 if TALL else -0.62, 6)
            cam.rotation_euler = (0, 0, 0)
            cam.data.dof.use_dof = False
        else:
            cam.data.type, cam.data.lens = "PERSP", s["lens"]
            cam.data.dof.use_dof, cam.data.dof.aperture_fstop = True, s["fstop"] / 10
            e = u if s["b"] - s["a"] < 90 else ease(u)
            cam.location = s["eye"][0].lerp(s["eye"][1], e)
            aim = s["aim"][0].lerp(s["aim"][1], e)
            st.look_at(cam, aim)
            f = V(s["focus"]) if s["focus"] is not None else aim
            cam.data.dof.focus_distance = (f - cam.location).length
        t = (k + 1.5) / lay.FPS
        for item in struck:
            if item.group in show:
                item.pose(k)
        for strength, hits in lamps:
            glow = 0.0
            for when, v, hold in hits:
                age = t - when
                if age >= 0:
                    glow = max(glow, v * (math.exp(-age / 0.9) if age < hold else math.exp(-hold / 0.9 - (age - hold) / 0.16)))
            strength.default_value = 3.4 * glow
        scene.render.filepath = path
        bpy.ops.render.render(write_still=True)
        done += 1
print(f"FILM {arg.format}: {done} frames in {time.time() - began:.0f} s, {(time.time() - began) / max(done, 1):.2f} s each")
