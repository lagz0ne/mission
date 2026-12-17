#!/bin/sh
set -eu

# Keep Vitest's own file filters and options for targeted runs.
if [ "$#" -gt 0 ]; then
  exec bun --bun vp test "$@"
fi

# Server tests need Bun and the host environment.
bun --bun vp test run --project server

# Chromium cancels even localhost imports with ERR_NETWORK_CHANGED when the
# host changes routes. Give Vite and Chromium their own loopback interface
# where Linux allows it. Probe first so a test failure never triggers a retry.
set -- node node_modules/.bin/vp test run --project browser
if unshare --user --map-current-user --net --keep-caps ip link set lo up 2>/dev/null; then
  exec unshare --user --map-current-user --net --keep-caps sh -ec 'ip link set lo up; exec "$@"' sh "$@"
fi
exec "$@"
