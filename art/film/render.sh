#!/bin/sh
# Final frames for both cuts: one Blender at a time, 8 threads, GPU. usage: render.sh [wide|tall]
# The tall cut is rendered at 80% and enlarged in the edit to keep the whole job near half an hour.
cd "$(dirname "$0")/../.."
C=${TAPBEATS_FILM_CACHE:-$HOME/.cache/tapbeats-film}
HOLD=712   # the sand has settled by here: the end card holds this frame
for f in ${1:-wide tall}; do
  [ "$f" = wide ] && q="--samples 14" || q="--samples 10 --scale 80"
  blender -b --factory-startup -t 8 --python-exit-code 1 -P art/film/film.py -- --format "$f" $q --frames "$(seq -s, 0 $HOLD | sed 's/,$//')" \
    > "$C/render-$f.log" 2>&1 || exit 1
  grep FILM "$C/render-$f.log"
done
