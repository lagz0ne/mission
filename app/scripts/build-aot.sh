#!/usr/bin/env bash
# The server as a Bun AOT binary (leg aot-stable). The human, 12-16: "yes please" to AOT on a canary Bun; 12-19:
# "let's update to 1.5, the aot is the main story of 1.5". Run from app/ after `bun run build`: it compiles dist/host.js
# and its telemetry worker, with dist/client as an asset, into dist/server.aot; probes it alone (no telemetry env:
# health, and the page's first script); then puts it in place of the launcher, which stays as dist/server.bundle.
# AOT_BUN names the Bun that compiles (default: the bun on PATH; CANARY, the old name, still works). It must have
# --aot: Bun 1.5.0 or later. Way back: run the release before, or `mv dist/server.bundle dist/server` and restart.
# Usage: [AOT_BUN=<bun>] [PROBE_PORT=38997] bash scripts/build-aot.sh
set -euo pipefail
cd "$(dirname "$0")/.."
here=$PWD

aot=${AOT_BUN:-${CANARY:-$(command -v bun || true)}}
if [ -z "$aot" ]; then
  echo "no bun on PATH: set AOT_BUN to a Bun 1.5.0 or later" >&2
  exit 1
fi
help=$("$aot" build --help 2>&1 || true)
if ! grep -q -- '--aot' <<<"$help"; then
  echo "$aot (Bun $("$aot" --version)) has no --aot: AOT needs Bun 1.5.0 or later" >&2
  exit 1
fi
echo "aot bun $("$aot" --revision)"

test -f dist/host.js && test -f dist/telemetry-worker.js && test -d dist/client
(cd dist && "$aot" build --compile --aot host.js telemetry-worker.js --asset=client --outfile server.aot 2>&1 |
  grep -v TS1000 | tail -5)
file -b dist/server.aot | grep -q ELF

# the probe: the binary alone, from an empty folder, with no telemetry env
port=${PROBE_PORT:-38997}
probe=$(mktemp -d)
(cd "$probe" && exec env -u OTEL_SERVICE_NAME -u VICTORIA_TRACES_URL -u VICTORIA_LOGS_URL PORT="$port" \
  HOST=127.0.0.1 APP_GATE=off "$here/dist/server.aot" >"$probe/probe.log" 2>&1) &
pid=$!
set +e
for _ in $(seq 1 150); do curl -s -o /dev/null "http://127.0.0.1:$port/api/health" && break; sleep 0.2; done
health=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/api/health")
script=$(curl -s --compressed "http://127.0.0.1:$port/" | grep -o 'src="[^"]*\.js"' | head -1 | cut -d'"' -f2)
first=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port$script")
kill "$pid" 2>/dev/null
wait "$pid" 2>/dev/null
set -e
echo "probe: health $health, first script $script $first"
if [ "$health" != 200 ] || [ "$first" != 200 ]; then
  head -c 800 "$probe/probe.log"
  exit 1
fi

mv dist/server dist/server.bundle
mv dist/server.aot dist/server
echo "dist/server is the AOT binary ($(du -h dist/server | cut -f1)); the launcher is dist/server.bundle"
