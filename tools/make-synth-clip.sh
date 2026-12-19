#!/usr/bin/env bash
# Renders the synthetic jump (tools/synth_jump.py) to an MP4.
# Usage: tools/make-synth-clip.sh OUT.mp4 [fps] [codec: vp9|h264]
set -euo pipefail
out=${1:?output file}; fps=${2:-240}; codec=${3:-vp9}
if [ "$codec" = h264 ]; then enc=(-c:v libx264 -bf 2 -crf 20); else enc=(-c:v libvpx-vp9 -deadline realtime -cpu-used 8 -b:v 4M); fi
python3 "$(dirname "$0")/synth_jump.py" "$fps" | ffmpeg -v error -y -f rawvideo -pix_fmt rgb24 -s 960x540 -r "$fps" -i - "${enc[@]}" -pix_fmt yuv420p "$out"
echo "$out"
