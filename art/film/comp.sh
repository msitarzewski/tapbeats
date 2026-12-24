#!/bin/sh
# Assembles both cuts in EffectCraft and writes art/film/out/*.mp4
set -e
cd "$(dirname "$0")/../.."
C=${TAPBEATS_FILM_CACHE:-$HOME/.cache/tapbeats-film}
mkdir -p art/film/out
for f in ${1:-wide tall}; do
  D="$C/frames-$f"
  # The picture runs one frame ahead by design (see film.py): slip it back, and hold the settled end card.
  # Hard links: EffectCraft 0.26 takes a run of symbolic links for a single still
  rm -rf "$C/seq-$f"; mkdir "$C/seq-$f"
  for i in $(seq 0 779); do
    k=$((i > 0 ? i - 1 : 0)); [ $k -gt 712 ] && k=712
    ln "$D/$(printf %04d $k).png" "$C/seq-$f/$(printf %04d $i).png"
  done
  sed "s#@FORMAT@#$f#; s#@CACHE@#$C#" art/film/comp.jsx > "$C/comp-$f.jsx"
  rm -f "$C/film-$f.ecproj"
  effectcraft-cli script "$C/comp-$f.jsx" --empty --save-as "$C/film-$f.ecproj"
  [ -n "$PROJECT_ONLY" ] && continue
  # A visually lossless master from EffectCraft, then one web encode
  effectcraft-cli render --project "$C/film-$f.ecproj" --comp "TapBeats $f" --out "$C/master-$f.mov" --format prores --prores hq --audio on
  size=$([ "$f" = wide ] && echo 1920x1080 || echo 1080x1920)
  ffmpeg -y -hide_banner -loglevel error -i "$C/master-$f.mov" -i "$C/master.wav" -map 0:v -map 1:a -t 26 \
    -c:v libx264 -threads 8 -preset slow -crf 19 -maxrate 7000k -bufsize 12000k -pix_fmt yuv420p \
    -vf "scale=out_color_matrix=bt709:out_range=tv" -colorspace bt709 -color_primaries bt709 -color_trc bt709 -c:a aac -b:a 192k -movflags +faststart "art/film/out/tapbeats-launch-$size.mp4"
  ls -l "art/film/out/tapbeats-launch-$size.mp4"
done
