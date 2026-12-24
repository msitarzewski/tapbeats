"""The social image's photograph: the walnut table a moment after a tap, in Cycles.

    python art/brand/og_render.py sand            (writes the grains; numpy + scipy)
    blender -b --factory-startup -P art/brand/og_render.py -- [scale%] [samples]
"""
import importlib
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(os.path.dirname(HERE), "film")]
import numpy as np  # noqa: E402

import layout as lay  # noqa: E402

GRAINS = f"{lay.CACHE}/og-sand.npy"
OUT = f"{lay.CACHE}/og-render.png"

if "sand" in sys.argv:
    from plate import square_modes
    from sand import Plate, simulate, square, unpack
    p = Plate(square_modes(16)[13][1], square(0.88, 0.13), 0.88)
    a = simulate(p, [(0.1, 0.95), (0.9, 0.9), (1.8, 0.62)], 60, 30, 120000, 0.0023, seed=8, floor=lay.FLOOR, width=0.021)
    np.save(GRAINS, np.stack([unpack(a[k]) for k in (55, 56)]))
    sys.exit()

import bpy  # noqa: E402

st = importlib.import_module("set")
rest = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
folder = st.ensure_bakes(["wood"])
st.reset()
st.world()
st.backdrop()
stone = st.stone()
F = lay.FLOOR
wood = st.plate("wood", folder)
st.table_legs((0, 0), -0.115, F)
st.slab("plinth", -1.35, 1.35, -1.35, 1.35, -7, F, stone, 0.03)
grains = np.load(GRAINS)
sand = st.sand("sand", grains.shape[1], 0.0023, "#efe3cd")
st.place(sand, grains[1], (grains[1] - grains[0]) * 30)
warm = (1, 0.88, 0.74)
st.area("key", (-3.4, 4.2, 2.6), (0, 0, 0), 1.3, 620, warm)
st.area("edge", (4.6, 2.6, 2.0), (0, 0, 0), 1.0, 170, (0.84, 0.91, 1))
st.area("fill", (1.0, -6.0, 6.0), (0, 0, 0), 5, 300, (1, 0.95, 0.9))
cam = st.camera(70, 1.3)
cam.location = (-0.8, -6.5, 4.3)
st.look_at(cam, (-0.03, 0.0, -0.10))
cam.data.shift_x = -0.205             # the plate sits right of centre, the words go left
cam.data.dof.focus_distance = 7.6
scene = st.render_settings(2400, 1260, int(rest[1]) if len(rest) > 1 else 256)
scene.render.resolution_percentage = int(rest[0]) if rest else 100
scene.render.filepath = OUT
bpy.ops.render.render(write_still=True)
