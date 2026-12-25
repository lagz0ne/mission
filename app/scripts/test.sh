#!/bin/sh
set -eu

# Keep Vitest's own file filters and options for targeted runs.
if [ "$#" -gt 0 ]; then
  exec bun --bun vp test "$@"
fi

# The full check in parts: each part ran on its own, with TINKER_EXITS, TINKER_EFFECTS and TINKER_READS set to
# exits.tsv, effects.tsv and reads.tsv of this folder, and .tinker/exits was moved there as pages. tinker check asks
# for the tests' lines: give it these, and run nothing again. A missing part fails here.
if [ -n "${CHECK_PARTS:-}" ]; then
  mkdir -p .tinker/exits
  cp "$CHECK_PARTS"/pages/*.json .tinker/exits/
  cp "$CHECK_PARTS/exits.tsv" "$TINKER_EXITS"
  cp "$CHECK_PARTS/effects.tsv" "$TINKER_EFFECTS"
  cp "$CHECK_PARTS/reads.tsv" "$TINKER_READS"
  exit
fi

# Server tests need Bun and the host environment.
bun --bun vp test run --project server

# Chromium cancels even localhost imports with ERR_NETWORK_CHANGED when the
# host changes routes. Give Vite and Chromium their own loopback interface
# where Linux allows it. Probe first so a test failure never triggers a retry.
if unshare --user --map-current-user --net --keep-caps ip link set lo up 2>/dev/null; then
  set -- unshare --user --map-current-user --net --keep-caps sh -ec 'ip link set lo up; exec "$@"' sh
fi

# Release Chromium's shared memory between groups on the 8 GiB runner.
for shard in 1 2 3 4 5 6 7 8; do
  "$@" node node_modules/.bin/vp test run --project browser --shard="$shard/8"
done
