#!/bin/sh
# Run every account slice's tests, one file at a time.
# Print one line per file: "pass <file>" or "fail <file>".
# Exit 0 only when every file passes. Each run keeps its logs in its own new folder.
set -u

cd "$(dirname "$0")/.."

server="tests/account-book.test.ts tests/account-probe.test.ts tests/account-add.test.ts tests/harness.test.ts tests/accounts.test.ts"
browser="tests/browser/accounts-screen.test.tsx tests/browser/harnesses.test.tsx tests/browser/account-add.test.tsx tests/browser/new-agent.test.tsx"

logs="$(mktemp -d "${TMPDIR:-/tmp}/verify-accounts.XXXXXX")"
failed=0

run() {
  file="$1"
  shift
  log="$logs/$(echo "$file" | tr / _).log"
  if "$@" "$file" >"$log" 2>&1; then
    echo "pass $file"
  else
    echo "fail $file  (log: $log)"
    failed=1
  fi
}

# Same loopback guard as scripts/test.sh: Chromium needs its own lo when the host changes routes.
iso=0
if unshare --user --map-current-user --net --keep-caps ip link set lo up 2>/dev/null; then
  iso=1
fi

for f in $server; do
  run "$f" bun --bun vp test run --project server
done
for f in $browser; do
  if [ "$iso" -eq 1 ]; then
    run "$f" unshare --user --map-current-user --net --keep-caps sh -ec 'ip link set lo up; exec "$@"' sh node node_modules/.bin/vp test run --project browser
  else
    run "$f" node node_modules/.bin/vp test run --project browser
  fi
done

if [ "$failed" -eq 0 ]; then
  echo "verify-accounts: all pass"
else
  echo "verify-accounts: FAIL"
fi
exit "$failed"
