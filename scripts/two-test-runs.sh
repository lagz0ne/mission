#!/bin/bash
# Two bun test runs at once (golden-tmp): each must pass, each in a world of its own. Before golden-tmp they shared
# /tmp/mission-golden and one waited on the other's lock. Each run writes the world it took (MISSION_TEST_ROOT_REPORT,
# test/world.ts); two worlds that are the same, or none, fail. Usage: bash scripts/two-test-runs.sh [test files...]
# (none: the whole suite; give at least one file that builds the world, such as test/golden.test.ts)
set -u
cd "$(dirname "$0")/.." || exit 2
T=$(mktemp -d) || exit 2
MISSION_TEST_ROOT_REPORT="$T/a.root" bun test "$@" > "$T/a.log" 2>&1 & A=$!
MISSION_TEST_ROOT_REPORT="$T/b.root" bun test "$@" > "$T/b.log" 2>&1 & B=$!
wait "$A"; RA=$?; wait "$B"; RB=$?
for x in a b; do echo "run $x: $(grep -E '^ *[0-9]+ (pass|fail)$' "$T/$x.log" | tr '\n' ' ')world $(sort -u "$T/$x.root" 2>/dev/null | tr '\n' ' ')"; done
echo "rc: $RA $RB"
WA=$(sort -u "$T/a.root" 2>/dev/null); WB=$(sort -u "$T/b.root" 2>/dev/null)
BAD=""
[ "$RA" = 0 ] && [ "$RB" = 0 ] || BAD="a run failed"
[ -n "$WA" ] && [ -n "$WB" ] || BAD="$BAD; a run built no world"
[ "$WA" != "$WB" ] || BAD="$BAD; both runs used the world $WA"
[ "$(printf '%s\n' "$WA" | wc -l)" = 1 ] && [ "$(printf '%s\n' "$WB" | wc -l)" = 1 ] || BAD="$BAD; a run used more than one world"
if [ -n "$BAD" ]; then echo "fail: ${BAD#; }"; grep -hE '^\(fail\)' "$T/a.log" "$T/b.log" | head -20; rm -rf "$T"; exit 1; fi
rm -rf "$T"
