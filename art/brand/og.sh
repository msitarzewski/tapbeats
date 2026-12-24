#!/bin/sh
# Finishes the social image in PhotoCraft: grade, words, mark, 1200x630. Run og_render.py first.
set -e
cd "$(dirname "$0")/../.."
C=${TAPBEATS_FILM_CACHE:-$HOME/.cache/tapbeats-film}
OUT=${1:-public/og-image.png}
photocraft-cli run "$C/og-render.png" \
  --cmd layer.newAdjustmentLayer.curves --params '{"points":[[0,0],[58,60],[150,170],[222,240],[255,255]],"name":"Print curve"}' \
  --cmd type.create --params '{"x":136,"y":596,"text":"Tap\nsomething.","font":"Inter","fontStyle":"SemiBold","size":148,"leading":152,"tracking":-36,"color":"#f1ece4","name":"Line"}' \
  --cmd type.create --params '{"x":282,"y":1120,"text":"TapBeats","font":"Inter","fontStyle":"Medium","size":54,"tracking":-12,"color":"#f1ece4","name":"Name"}' \
  --cmd file.placeEmbedded --params "{\"path\":\"$PWD/art/brand/mark.svg\",\"scale\":10.2,\"center\":[196,1101],\"smartObject\":true}" \
  --out "$C/og-image.psd" > "$C/og-photocraft.log"
photocraft-cli run "$C/og-image.psd" \
  --cmd image.imageSize --params '{"width":1200,"height":630,"resample":"bicubicSharper"}' \
  --cmd image.mode.bits8 \
  --out "$OUT" >> "$C/og-photocraft.log"
oxipng -q -o 4 --strip safe "$OUT"   # lossless
ls -l "$OUT"
