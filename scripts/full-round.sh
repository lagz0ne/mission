#!/bin/bash
# The full round of one commit, in parts. Each part takes the machine's heavy lock itself and frees
# it at its end, so the others get their turn. Run "fast" before a commit goes to a reviewer or a round.
#
#   bash scripts/full-round.sh <worktree> <sha> <out dir> [part ...]
#
# <out dir>/holds.log: one line for each hold (asked, taken, held). GATE=<file>: once it is there, no
# new lock is asked. Parts, in the default order: fast app-parts root
#   fast        both typechecks, the stamp, test/client-imports.test.ts and the tests changed since
#               origin/main; when it fails the round stops here
#   app-parts   tinker check with the browser tests, in parts: server tests, browser shards, then
#               tinker check on their lines; at the end, every listed test file ran once
#   root        the root tests file by file, as many as fit in one hold of HOLD seconds
# by name only:
#   app-proof   the end check of app-parts again, on the files kept in <out dir>; takes no lock
#   app-check   the app check whole, in one hold
#   app-server  the app's server tests alone
#   types       both typechecks and the stamp
#   quick       types and app-server, in one hold, each reported by itself
set -u
export W=$1 SHA=$2 O=$3
shift 3
PARTS=${*:-fast app-parts root}
export HOLD=${HOLD:-240} LOCK=$HOME/.local/share/mission/heavy.lock
export TIMES=$HOME/.cache/m-full-round.times
mkdir -p "$O/root"
: >> "$TIMES"

free_gb() { awk '/MemAvailable/{print int($2/1048576)}' /proc/meminfo; }
same_tree() {
  [ "$(git -C "$W" rev-parse HEAD)" = "$SHA" ] && [ -z "$(git -C "$W" status --porcelain)" ] && return 0
  echo "STOP: $W is not a clean tree at $SHA"; exit 2
}
# one hold of the lock: wait for 12 GB free before it, then run one part under the memory cap
hold() {
  until [ "$(free_gb)" -ge 12 ]; do sleep 30; done
  same_tree
  # GATE: a file that, once there, ends the round before any new lock request (the install goes first)
  [ -n "${GATE:-}" ] && [ -e "$GATE" ] && { echo "STOP: $GATE is there: no new lock request"; exit 3; }
  ASKED=$(date -u +%T) NAME=$2 flock -o "$LOCK" systemd-run --user --scope -q -p MemoryMax=16G -p MemorySwapMax=0 bash -c '
    taken=$(date -u +%T) from=$(date +%s); bash -c "$1"; rc=$?
    echo "hold $NAME: asked $ASKED, taken $taken, held $(($(date +%s) - from)) s, exit $rc" | tee -a "$O/holds.log"
    exit $rc' hold "$1"
}

export part_types part_app_server part_fast
part_fast='cd "$W" && from=$(date +%s) bad=0
echo "fast: lock taken $(date -u +%T)"
bun run typecheck > "$O/root-tc.log" 2>&1; rc=$?; echo "root typecheck exit $rc"; [ $rc = 0 ] || bad=1
bun scripts/stamp.ts --check > "$O/stamp.log" 2>&1; rc=$?; echo "stamp exit $rc"; [ $rc = 0 ] || bad=1
(cd app && bun run typecheck > "$O/app-tc.log" 2>&1); rc=$?; echo "app typecheck exit $rc"; [ $rc = 0 ] || bad=1
root=$( { echo test/client-imports.test.ts; git diff --name-only --diff-filter=d origin/main "$SHA" -- test; } | grep -E "\.test\.tsx?$" | sort -u | sed "s|^|./|")
timeout 900 bun test $root > "$O/touched-root.log" 2>&1; rc=$?; echo "client-imports and touched root tests exit $rc"; [ $rc = 0 ] || bad=1
app=$(git diff --name-only --diff-filter=d origin/main "$SHA" -- app/tests | grep -E "\.test\.tsx?$" | sed "s|^app/||")
if [ -n "$app" ]; then
  (cd app && flock -w 3600 "$HOME/.cache/m-browser.lock" timeout 900 bun --bun vp test run $app > "$O/touched-app.log" 2>&1); rc=$?; echo "touched app tests exit $rc"; [ $rc = 0 ] || bad=1
fi
echo "fast: held $(($(date +%s) - from)) s"; exit $bad'
part_types='cd "$W" && from=$(date +%s) bad=0
echo "types: lock taken $(date -u +%T)"
bun run typecheck > "$O/root-tc.log" 2>&1; rc=$?; echo "root typecheck exit $rc"; [ $rc = 0 ] || bad=1
bun scripts/stamp.ts --check > "$O/stamp.log" 2>&1; rc=$?; echo "stamp exit $rc"; [ $rc = 0 ] || bad=1
(cd app && bun run typecheck > "$O/app-tc.log" 2>&1); rc=$?; echo "app typecheck exit $rc"; [ $rc = 0 ] || bad=1
echo "types: held $(($(date +%s) - from)) s"; exit $bad'

part_app_server='cd "$W/app" && from=$(date +%s)
echo "app-server: lock taken $(date -u +%T)"
bun scripts/embed-client.ts > "$O/embed.log" 2>&1 || echo "embed failed"
bun --bun vp test run --project server > "$O/app-server.log" 2>&1; rc=$?; echo "app server tests exit $rc"
grep -E "Test Files |Tests  " "$O/app-server.log" | tail -2
echo "app-server: held $(($(date +%s) - from)) s"; exit $rc'

part_app_check='cd "$W/app" && from=$(date +%s)
echo "app-check: lock taken $(date -u +%T)"
bun scripts/embed-client.ts > "$O/app-check.log" 2>&1 || echo "embed failed"
asked=$(date +%s)
flock -w 3600 "$HOME/.cache/m-browser.lock" bash -c "echo \"app-check: waited \$((\$(date +%s) - $asked)) s for the browser lock\" | tee -a \"\$O/holds.log\"; exec bunx --no-install tinker check >> \"\$O/app-check.log\" 2>&1"; rc=$?; echo "tinker check exit $rc"
tail -1 "$O/app-check.log"
echo "app-check: held $(($(date +%s) - from)) s"; exit $rc'

# runs the files of $O/root/left in order until the next one would pass HOLD (its last time, else 60 s)
part_root='cd "$W" && from=$(date +%s) n=0
while read -r f <&3; do
  spent=$(($(date +%s) - from))
  want=$(awk -v f="$f" "\$2==f{t=\$1}END{print (t==\"\"?60:t)}" "$TIMES")
  [ "$n" -gt 0 ] && [ $((spent + want)) -gt "$HOLD" ] && break
  log="$O/root/$(echo "$f" | tr / _).log" at=$(date +%s)
  timeout 900 bun test "./$f" > "$log" 2>&1
  rc=$?
  echo "$(($(date +%s) - at)) $f" >> "$TIMES"
  echo "$rc $K $f" >> "$O/root/done"
  n=$((n + 1))
done 3< "$O/root/left"
echo "root: $n files, held $(($(date +%s) - from)) s"'

run_root() {
  same_tree
  # every test file bun test finds under test/
  (cd "$W" && find test -type f -not -path '*/node_modules/*' | grep -E '(\.|_)(test|spec)\.[cm]?[jt]sx?$' | LC_ALL=C sort) > "$O/root/all"
  : > "$O/root/done"
  rm -f "$O"/root/*.log
  K=0
  while :; do
    awk 'FILENAME==ARGV[1]{d[$NF]=1;next} !d[$0]' "$O/root/done" "$O/root/all" > "$O/root/left"
    [ -s "$O/root/left" ] || break
    had=$(wc -l < "$O/root/done")
    K=$((K + 1)); export K
    hold "$part_root" "root-$K"
    [ "$(wc -l < "$O/root/done")" -gt "$had" ] || { echo "STOP: a hold ran no file"; exit 2; }
    sleep 20
  done
  echo "root: files found $(wc -l < "$O/root/all"), run $(wc -l < "$O/root/done")"
  local ok=0
  if cut -d' ' -f3- "$O/root/done" | LC_ALL=C sort | diff - "$O/root/all"; then echo "root: the $K parts together are all test files, each once"; else ok=1; fi
  awk '$1!=0{print "root: FAILED (exit " $1 ") " $3; bad++} END{print "root: files that failed " bad+0; exit bad>0}' "$O/root/done" || ok=1
  cat "$O"/root/*.log | awk '/^ *[0-9]+ pass$/{p+=$1} /^ *[0-9]+ fail$/{f+=$1} /^ *[0-9]+ skip$/{s+=$1} /^ *[0-9]+ todo$/{t+=$1} /^Ran [0-9]+ tests? across/{r+=$2} END{print "root: " r " tests, " p+0 " pass, " f+0 " fail, " s+0 " skip, " t+0 " todo"}'
  return "$ok"
}

# app-parts: the app check in parts, each its own hold of at most AHOLD seconds. app/scripts/test.sh takes the lines of
# tests that ran apart (CHECK_PARTS), so tinker check runs no test again. The parts mirror that script: server, then the
# browser shards under its own loopback. TEST_SH is the script these parts were written against.
export AHOLD=${AHOLD:-240} SHARDS=8 TEST_SH=app/scripts/test.sh
TEST_SH_SHA=240f9442dae7165ed5f197a09481af7c428d60dd17cd4aeb1fe582ad54f8607b

part_aserver='cd "$W/app" && from=$(date +%s) P="$O/app-parts"
echo "app-parts server: lock taken $(date -u +%T)"
bun scripts/embed-client.ts > "$O/embed.log" 2>&1 || echo "embed failed"
TINKER_EXITS="$P/server/exits.tsv" TINKER_EFFECTS="$P/server/effects.tsv" TINKER_READS="$P/server/reads.tsv" bun --bun vp test run --project server --reporter=default --reporter=json --outputFile.json="$P/server/run.json" > "$P/server/log" 2>&1; rc=$?
echo "app-parts server: exit $rc, $(($(date +%s) - from)) s"; exit $rc'

# runs the shards of $O/app-parts/left in order until the next one would pass AHOLD (its last time, else 90 s)
part_abrowser='cd "$W/app" && from=$(date +%s) P="$O/app-parts" n=0 bad=0
echo "app-parts browser: lock taken $(date -u +%T)"
set --
if unshare --user --map-current-user --net --keep-caps ip link set lo up 2>/dev/null; then
  set -- unshare --user --map-current-user --net --keep-caps sh -ec "ip link set lo up; exec \"\$@\"" sh
fi
exec 4>"$HOME/.cache/m-browser.lock"; flock -w 3600 4 || exit 2
while read -r i <&3; do
  spent=$(($(date +%s) - from))
  want=$(awk -v f="app-shard-$i" "\$2==f{t=\$1}END{print (t==\"\"?90:t)}" "$TIMES")
  [ "$n" -gt 0 ] && [ $((spent + want)) -gt "$AHOLD" ] && break
  D="$P/shard-$i"; mkdir -p "$D"; rm -rf .tinker/exits; at=$(date +%s)
  TINKER_EXITS="$D/exits.tsv" TINKER_EFFECTS="$D/effects.tsv" TINKER_READS="$D/reads.tsv" "$@" node node_modules/.bin/vp test run --project browser --shard="$i/$SHARDS" --reporter=default --reporter=json --outputFile.json="$D/run.json" > "$D/log" 2>&1 4>&-
  rc=$?
  [ ! -d .tinker/exits ] || find .tinker/exits -name "*.json" -exec mv -t "$P/pages" {} +
  echo "$(($(date +%s) - at)) app-shard-$i" >> "$TIMES"
  echo "app-parts shard $i: exit $rc, $(($(date +%s) - at)) s"
  echo "$rc $i" >> "$P/done"; [ $rc = 0 ] || bad=1
  n=$((n + 1))
done 3< "$P/left"
echo "app-parts browser: $n shards, held $(($(date +%s) - from)) s"; exit $bad'

part_averdict='cd "$W/app" && from=$(date +%s) P="$O/app-parts"
echo "app-parts verdict: lock taken $(date -u +%T)"
for f in exits effects reads; do cat "$P"/server/$f.tsv "$P"/shard-*/$f.tsv > "$P/$f.tsv" 2>/dev/null; done
CHECK_PARTS="$P" bunx --no-install tinker check > "$O/app-check.log" 2>&1; rc=$?
echo "tinker check exit $rc, $(($(date +%s) - from)) s"; tail -1 "$O/app-check.log"; exit $rc'

# every test file vitest listed ($P/all) ran in one part, once
app_proof() {
  local P="$O/app-parts"
  cat "$P"/server/run.json "$P"/shard-*/run.json | jq -r '.testResults[].name' | sed "s|^$W/app/||" | LC_ALL=C sort > "$P/ran"
  echo "app-parts: files listed $(wc -l < "$P/all"), run $(wc -l < "$P/ran")"
  [ -s "$P/all" ] && diff "$P/ran" "$P/all" || return 1
  cat "$P"/server/run.json "$P"/shard-*/run.json | jq -s -r '"app-parts: \(map(.numTotalTests)|add) tests, \(map(.numPassedTests)|add) pass, \(map(.numFailedTests)|add) fail, \(map(.numPendingTests)|add) skip"'
  echo "app-parts: the parts together are all test files, each once"
}

run_app_parts() {
  same_tree
  [ "$(sha256sum < "$W/$TEST_SH" | cut -c1-64)" = "$TEST_SH_SHA" ] || { echo "STOP: $TEST_SH changed: write the app parts anew"; return 1; }
  local P="$O/app-parts" ok=0 had
  rm -rf "$P"; mkdir -p "$P/server" "$P/pages"; : > "$P/done"
  hold "$part_aserver" app-server-part || ok=1
  sleep 20
  while :; do
    seq 1 "$SHARDS" | awk 'FILENAME!="-"{d[$2]=1;next} !d[$0]' "$P/done" - > "$P/left"
    [ -s "$P/left" ] || break
    had=$(wc -l < "$P/done")
    hold "$part_abrowser" "app-browser-$had" || ok=1
    [ "$(wc -l < "$P/done")" -gt "$had" ] || { echo "STOP: a hold ran no shard"; exit 2; }
    sleep 20
  done
  hold "$part_averdict" app-verdict || ok=1
  (cd "$W/app" && timeout 300 bun --bun vp test list --filesOnly 2>/dev/null) | grep -oE "tests/[^ ]+\.test\.tsx?$" | LC_ALL=C sort > "$P/all"
  app_proof || ok=1
  return "$ok"
}

echo "full round of $SHA from $(date -u +%T), parts: $PARTS"
bad=
for p in $PARTS; do
  case $p in
    fast) hold "$part_fast" fast || { echo "full round stopped: the fast set failed"; exit 1; } ;;
    quick) hold "bash -c \"\$part_types\"; a=\$?; bash -c \"\$part_app_server\"; b=\$?; [ \$a = 0 ] && [ \$b = 0 ]" quick || bad="$bad $p" ;;
    types) hold "$part_types" types || bad="$bad $p" ;;
    app-server) hold "$part_app_server" app-server || bad="$bad $p" ;;
    app-check) hold "$part_app_check" app-check || bad="$bad $p" ;;
    app-parts) run_app_parts || bad="$bad $p" ;;
    app-proof) app_proof || bad="$bad $p" ;;
    root) run_root || bad="$bad $p" ;;
    *) echo "no such part: $p"; exit 2 ;;
  esac
done
same_tree
echo "full round ended $(date -u +%T), failed parts:${bad:- none}"
[ -z "$bad" ]
