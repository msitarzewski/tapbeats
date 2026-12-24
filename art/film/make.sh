#!/bin/sh
# Rebuilds everything in art/brand and art/film from nothing (about 45 minutes, 6 GB of cache).
# Needs: blender 5.3, ffmpeg, oxipng, node_modules, vectorcraft-cli, photocraft-cli, effectcraft-cli,
# and PYTHON with numpy, scipy, contourpy. TAPBEATS_FILM_CACHE moves the cache.
set -e
cd "$(dirname "$0")/../.."
PYTHON=${PYTHON:-python3}
$PYTHON art/brand/make_icon.py
art/film/score.sh                    # sound first: the picture is timed from events.json
$PYTHON art/film/simulate.py
$PYTHON art/brand/og_render.py sand
blender -b --factory-startup -t 8 -P art/brand/og_render.py -- 100 256
art/brand/og.sh
art/film/render.sh
art/film/comp.sh
for f in art/film/out/*.mp4; do $PYTHON art/film/check_sync.py "$f"; done
