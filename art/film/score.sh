#!/bin/sh
# Soundtrack: score.ts through the product's synth, then loudness for the web (-15 LUFS, -1 dBTP)
set -e
cd "$(dirname "$0")/../.."
C=${TAPBEATS_FILM_CACHE:-$HOME/.cache/tapbeats-film}
mkdir -p "$C"
node_modules/.bin/esbuild art/film/score.ts --bundle --platform=node --alias:@=./src --outfile="$C/score.cjs" --log-level=warning
node "$C/score.cjs" "$C"
# Limiter with its look-ahead delay compensated, so hits stay on their sample
ffmpeg -y -hide_banner -loglevel error -i "$C/score.wav" \
  -af "volume=${GAIN_DB:-4.5}dB,alimiter=limit=0.84:attack=2:release=60:level=0:latency=1" -ar 48000 -c:a pcm_s24le "$C/master.wav"
ffmpeg -hide_banner -nostats -i "$C/master.wav" -af ebur128=peak=true:framelog=quiet -f null - 2>&1 | grep -E "I:|Peak:"
