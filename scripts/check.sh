#!/bin/bash
# Everything that must be true before a change is done. CI and the Stop hook
# both run this. Needs Node 22 and Chrome or Chromium, nothing to install.
# Runs every check even if one fails, then exits 1 if any did.
cd "$(dirname "$0")/.." || exit 1
failed=0
check() { # name, command...
  local name=$1; shift
  echo "== $name"
  if "$@"; then echo "ok: $name"; else echo "FAILED: $name"; failed=1; fi
}

# This repo is public and git keeps history, so a committed clip or a real
# jump's keypoints can't be taken back. Allowed by exact name: the drawn test
# clips (tools/make-fixtures.sh) and the mannequin's keypoints.
no_personal_data() {
  local bad allowed
  allowed='samples/README.md
tests/fixtures/h264-240fps-bframes.mp4
tests/fixtures/h264-240fps.mov
tests/fixtures/h264-2997fps.mp4
tests/fixtures/h264-30fps.mp4
tests/fixtures/h264-60fps-offset.mp4
tests/fixtures/h264-vfr.mp4
tests/fixtures/vp9-240fps.mp4
tests/fixtures/synth-240-movenet.json
tests/fixtures/synth-240-movenet-flatfoot.json'
  bad=$( {
    git ls-files | grep -iE '\.(mp4|mov|m4v|webm|avi|mkv|hevc|3gp)$|_keypoints\.json$|^data/|^samples/'
    git grep -lE '"format": ?"vertical-tracker/keypoints"' -- '*.json'
  } | grep -vxF "$allowed" | sort -u)
  [ -z "$bad" ] || { echo "Video or personal data in git:"; echo "$bad"; return 1; }
}

check "no video or personal data in git" no_personal_data
check "unit tests" node --test --test-reporter=dot tests/*.test.mjs
# Agreed before the code: enforced as soon as Phase 2's module exists.
if [ -f js/core/metrics/approach.js ]; then
  check "Phase 2 acceptance tests" node --test --test-reporter=dot tests/acceptance/*.test.mjs
else
  echo "== Phase 2 acceptance tests: not enforced, js/core/metrics/approach.js doesn't exist yet"
fi
check "the page works in a browser" node scripts/smoke.mjs

[ $failed = 0 ] && echo "All checks passed"
exit $failed
