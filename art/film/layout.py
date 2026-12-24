"""Who stands where, which figure each plate shows and when it is struck. Plain numpy, no Blender."""
import json
import os

CACHE = os.environ.get("TAPBEATS_FILM_CACHE") or os.path.expanduser("~/.cache/tapbeats-film")
FPS = 30
FLOOR = -0.62       # plinth top below the plates' top faces
GRAIN = 0.0031      # grain radius in the world

# Free-disc modes (nodal diameters, circles) in order of rising frequency, one per band pitch
LADDER = [(2, 0), (0, 1), (3, 0), (1, 1), (4, 0), (5, 0), (2, 1), (0, 2), (6, 0), (3, 1), (1, 2)]

# x, y of the struck plates, and rows for the band's discs, for a wide and a tall frame
WIDE = {"table": (-2.45, 0), "mug": (0, 0), "glass": (2.45, 0)}
TALL = {"table": (0, -1.2), "mug": (-1.2, 1.35), "glass": (1.2, 1.35)}


def events():
    return json.load(open(os.path.join(CACHE, "events.json")))


def band(ev, tall=False):
    """One small glass disc per pitch the band plays: bass in front, then chords, then lead."""
    rows = {"bass": [], "chords": [], "lead": []}
    for n in ev["notes"]:
        if n["midi"] not in rows[n["part"]]:
            rows[n["part"]].append(n["midi"])
    out, rung = [], 0
    if tall:
        place = {"bass": (3.55, 0.25, 0.54, 1.22), "chords": (4.75, 0.75, 0.44, 1.12), "lead": (5.75, 1.2, 0.36, 0.98)}
    else:
        place = {"bass": (2.85, 0.35, 0.60, 1.62), "chords": (4.15, 0.95, 0.46, 1.30), "lead": (5.25, 1.50, 0.40, 1.16)}
    for part, midis in rows.items():
        y, z, scale, gap = place[part]
        midis.sort()
        for i, m in enumerate(midis):
            out.append({"name": f"{part}{m}", "part": part, "midi": m, "scale": scale, "mode": LADDER[rung % len(LADDER)],
                        "at": ((i - (len(midis) - 1) / 2) * gap, y, z),
                        "hits": [(n["time"], 0.55 + 0.45 * n["velocity"], n["seconds"])
                                 for n in ev["notes"] if n["part"] == part and n["midi"] == m]})
            rung += 1
    return out
