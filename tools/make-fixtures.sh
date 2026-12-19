#!/usr/bin/env bash
# Builds the tiny test clips in tests/fixtures and their expected frame times
# (from ffprobe). Needs ffmpeg. Run from the repo root: tools/make-fixtures.sh
set -euo pipefail
out=tests/fixtures
mkdir -p "$out"
src="testsrc2=size=64x48"

# 240 fps H.264 with B-frames (ctts + edit list), like a phone slow-motion original.
ffmpeg -v error -y -f lavfi -i "$src:rate=240" -t 0.5 -c:v libx264 -bf 2 -pix_fmt yuv420p "$out/h264-240fps-bframes.mp4"
# Same as a QuickTime MOV, as an iPhone writes.
ffmpeg -v error -y -f lavfi -i "$src:rate=240" -t 0.5 -c:v libx264 -bf 2 -pix_fmt yuv420p "$out/h264-240fps.mov"
# Ordinary 30 fps, no B-frames.
ffmpeg -v error -y -f lavfi -i "$src:rate=30" -t 1 -c:v libx264 -bf 0 -pix_fmt yuv420p "$out/h264-30fps.mp4"
# 29.97 fps (NTSC timing), as many phones record.
ffmpeg -v error -y -f lavfi -i "$src:rate=30000/1001" -t 1 -c:v libx264 -pix_fmt yuv420p "$out/h264-2997fps.mp4"
# Variable frame rate: 120 fps then 30 fps.
ffmpeg -v error -y -f lavfi -i "$src:rate=120" -t 1 \
  -vf "select='lt(t,0.5)+not(mod(n\,4))'" -fps_mode vfr -c:v libx264 -bf 0 -pix_fmt yuv420p "$out/h264-vfr.mp4"
# VP9 in MP4 (the headless test browser has no H.264 decoder).
ffmpeg -v error -y -f lavfi -i "$src:rate=240" -t 0.5 -c:v libvpx-vp9 -deadline realtime -pix_fmt yuv420p "$out/vp9-240fps.mp4"
# Starts 0.25 s late (empty edit at the start).
ffmpeg -v error -y -f lavfi -i "$src:rate=60" -t 0.5 -c:v libx264 -bf 0 -pix_fmt yuv420p -output_ts_offset 0.25 "$out/h264-60fps-offset.mp4"

# Expected presentation times, as ffprobe reports them.
for f in "$out"/*.mp4 "$out"/*.mov; do
  ffprobe -v error -select_streams v:0 -show_entries frame=pts_time -of csv=p=0 "$f" | tr -d "," | grep -v "^$" \
    | awk 'BEGIN{printf "["} NR>1{printf ","} {printf "%s", $1} END{print "]"}' > "${f%.*}.${f##*.}.times.json"
done
ls -la "$out"
