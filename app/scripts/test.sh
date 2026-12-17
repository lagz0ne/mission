#!/bin/sh
set -eu

# Keep Vitest's own file filters and options for targeted runs.
if [ "$#" -gt 0 ]; then
  exec bun --bun vp test "$@"
fi

# Server tests use Bun APIs. Serve Chromium's modules from Node in a separate
# run so the browser does not lose imports during the full check.
bun --bun vp test run --project server
exec node node_modules/.bin/vp test run --project browser
