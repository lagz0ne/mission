#!/bin/sh
# linked-host: puts Mission's own daemon on another machine (a linked host: README, "A linked host"), or updates the one
# that is there. The one controller stays on the home machine. It needs sh, node and npm on the host; no systemd, no
# python, no bun. Every machine fact is in a settings file, never here.
#
#   sh linked-host.sh kit <mission binary> <new folder>   on the home machine, in a checkout: what the host gets
#   sh linked-host.sh look <settings>      reads and tries; changes nothing outside a temporary folder
#   sh linked-host.sh install <settings>   a new daemon, or an update; it goes on by itself when the link is gone
#   sh linked-host.sh keep <settings>      say that the home machine sees the host: without it, install takes itself back
#   sh linked-host.sh check <settings>     reads what runs now
#   sh linked-host.sh undo <settings>      everything back as it was before install, also by hand on the machine itself
#
# The settings file holds plain lines KEY=value; a path is full and has no blank in it:
#   KIT=       the folder that "kit" made, copied here
#   BIN=       where the command goes. Never the place of the small script that calls home: that one stays
#   CONFIG=    the config file of this daemon (on an update: the one it has)
#   DAEMON_HOME=  the daemon's home (on an update: the one it has)
#   SERVER=    the folder of the new Paseo server; another one than the old server's
#   PLUGIN=    the folder of the Mission plugin; another one than the old plugin's
#   LEDGERS=   the ledger folder of a new config; it stays empty on a linked host
#   BACKUP=    a new folder: the old daemon home, command, config and plugin are copied there first
#   ALSO=      more to copy there, such as the seed of a container (blanks between two)
#   NODE=      node (22.16 or later), full path
#   UNIT=      the systemd slice, such as mission-daemon; empty where there is no user systemd
#   KEEP_MIN=  the minutes install waits for "keep" (15)
#
# An install in order: the binary, the server and the plugin are put beside the old ones and tried with a daemon of their
# own; then the old daemon and its controller stop, all is copied, the new parts take their place, the daemon starts and
# is checked. A step that fails, or no "keep" in time, takes everything back. Agents that run on this daemon are stopped
# by it: see from home that none does.
set -u
umask 077
here=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
say() { printf '%s\n' "$*"; }
stop() { say "stop: $*"; exit 1; }
usage() { sed -n '6,12p' "$here"; exit 2; }
sum() { sha256sum "$1" | cut -d' ' -f1; }

if [ "${1:-}" = kit ]; then
  [ $# = 3 ] || usage
  root=$(cd "$(dirname "$here")/.." && pwd); bin=$2; out=$3
  [ -f "$bin" ] || stop "no file $bin"
  [ ! -e "$out" ] || stop "$out is there already"
  [ -z "$(git -C "$root" status --porcelain --untracked-files=no)" ] || stop "the checkout has changes: the kit is of a commit"
  mkdir -p "$out/plugin" || stop "cannot make $out"
  cp "$bin" "$out/mission" && chmod 755 "$out/mission" || stop "cannot copy $bin"
  cp "$here" "$out/linked-host.sh" || stop "cannot copy this script"
  git -C "$root" archive HEAD -- package.json $(cd "$root" && node -p 'require("./package.json").files.filter((f) => fs.existsSync(f)).join(" ")') | tar -x -C "$out/plugin" || stop "cannot read the plugin of this commit"
  (cd "$out/plugin" && node -e '
    const { spawnSync } = require("node:child_process");
    for (const [c, ...a] of require("./paseo-plugin.json").build) { const r = spawnSync(c, a, { stdio: ["ignore", "ignore", "inherit"] }); if (r.status !== 0) process.exit(1); }') || stop "the plugin does not build"
  node -p 'require(process.argv[1]).dependencies["@getpaseo/client"]' "$out/plugin/package.json" > "$out/PIN" || stop "no Paseo version in package.json"
  git -C "$root" rev-parse HEAD > "$out/COMMIT"
  (cd "$out" && find mission linked-host.sh PIN COMMIT plugin -type f | LC_ALL=C sort | tr '\n' '\0' | xargs -0 sha256sum > SHA256SUMS) || stop "cannot write the sums"
  say "kit: $out · commit $(cut -c1-8 "$out/COMMIT") · Paseo $(cat "$out/PIN") · mission $(sum "$out/mission" | cut -c1-12) · sums $(sum "$out/SHA256SUMS" | cut -c1-12)"
  exit 0
fi

[ $# = 2 ] || usage
step=$1; settings=$2
case $step in look|install|keep|check|undo|go|back) ;; *) usage ;; esac
[ -f "$settings" ] || stop "no settings file $settings"
settings=$(cd "$(dirname "$settings")" && pwd)/$(basename "$settings")
KIT= BIN= CONFIG= DAEMON_HOME= SERVER= PLUGIN= LEDGERS= BACKUP= ALSO= NODE= UNIT= KEEP_MIN=15
while IFS= read -r l || [ -n "$l" ]; do
  case $l in ''|'#'*) continue ;; esac
  k=${l%%=*}; v=${l#*=}
  case $k in KIT|BIN|CONFIG|DAEMON_HOME|SERVER|PLUGIN|LEDGERS|BACKUP|ALSO|NODE|UNIT|KEEP_MIN) ;; *) stop "the settings file has a line that is not known: $k" ;; esac
  [ "$k" = ALSO ] || case $v in *[!A-Za-z0-9/._+@:-]*) stop "$k has a character this script does not take" ;; esac
  eval "$k=\$v"
done < "$settings"
for k in KIT BIN CONFIG DAEMON_HOME SERVER PLUGIN LEDGERS BACKUP NODE $(for x in $ALSO; do echo "=$x"; done); do
  case $k in =*) v=${k#=}; k=ALSO ;; *) eval "v=\$$k" ;; esac
  case $v in /*) ;; *) stop "$k is not a full path" ;; esac
done
case $KEEP_MIN in ''|*[!0-9]*) stop "KEEP_MIN is minutes" ;; esac
# the settings of whoever runs this (a Paseo terminal, a lead) name another daemon than the settings file
for v in $(env | sed -n -e 's/^\(PASEO_[A-Za-z0-9_]*\)=.*/\1/p' -e 's/^\(MISSION_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
export MISSION_CONFIG="$CONFIG" MISSION_TELEMETRY=off
PIN=$(cat "$KIT/PIN" 2>/dev/null); state=$BACKUP/state; log=$BACKUP.log
js() { "$NODE" -e "$@"; }
# the processes of this user that are a controller of this command (after the swap its file reads as deleted)
controllers() {
  for p in /proc/[0-9]*; do
    [ -O "$p" ] || continue
    case $(readlink "$p/exe" 2>/dev/null) in "$BIN"|"$BIN (deleted)") ;; *) continue ;; esac
    case $(tr '\0' ' ' < "$p/cmdline" 2>/dev/null) in *" lead-mcp "*) echo "${p#/proc/}" ;; esac
  done
}
# the daemon's pid, when that process is the daemon of this home: after a container's restart the number may be another's
pid_of() { q=$(pid_in "$1"); [ -n "$q" ] && tr '\0' '\n' < "/proc/$q/environ" 2>/dev/null | grep -qx "PASEO_HOME=$1" && echo "$q"; }
pid_in() { js 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1] + "/paseo.pid", "utf8")).pid) } catch {}' "$1"; }
# a first process that does not reap leaves an ended daemon as a zombie: that one is not alive
alive() { [ -n "$1" ] && kill -0 "$1" 2>/dev/null && ! grep -q '^State:.*Z' "/proc/$1/status" 2>/dev/null; }
# names only, never a value: the relay, the plugins, and which accounts hold a login
config_says() {
  js 'const f = process.argv[1]; let c; try { c = JSON.parse(require("fs").readFileSync(f, "utf8")); } catch { console.log("does not read"); process.exit(); }
    const on = (e) => Object.entries(e ?? {}).filter(([k, v]) => /TOKEN|KEY|SECRET|PASSWORD/i.test(k) && v !== "").map(([k]) => k);
    const acc = Object.entries(c.agents?.providers ?? {}).map(([id, p]) => id + (on(p?.env).length ? " (holds " + on(p.env).join(", ") + ")" : ""));
    console.log("relay " + (c.daemon?.relay?.enabled ? "on" : "off") + "; plugins " + (Object.entries(c.plugins ?? {}).map(([id, p]) => id + (p.enabled ? "" : " (off)")).join(", ") || "none") + "; accounts " + (acc.join(", ") || "none"));' "$1"
}

look() {
  bad=0
  no() { say "NO   $*"; bad=1; }
  "$NODE" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 16) ? 0 : 1)' 2>/dev/null && say "ok   node $("$NODE" --version)" || no "node at $NODE is missing or older than 22.16"
  npm=$(dirname "$NODE")/npm; [ -x "$npm" ] || npm=$(command -v npm) || npm=
  [ -n "$npm" ] && say "ok   npm" || no "npm is missing"
  for c in sha256sum tar cp mv df du sed tr cut; do command -v "$c" >/dev/null 2>&1 || no "$c is missing"; done
  if [ -n "$PIN" ] && (cd "$KIT" && sha256sum --quiet -c SHA256SUMS >/dev/null 2>&1); then say "ok   the kit is whole: commit $(cut -c1-8 "$KIT/COMMIT"), Paseo $PIN, mission $(sum "$KIT/mission" | cut -c1-12)"; else no "the kit in $KIT is not whole"; fi
  if [ -r /proc/cpuinfo ]; then f=" $(sed -n '/^flags/{p;q;}' /proc/cpuinfo) "; miss=; for x in avx2 bmi1 bmi2 fma; do case $f in *" $x "*) ;; *) miss="$miss $x" ;; esac; done; say "info the CPU $([ -n "$miss" ] && echo "has no$miss" || echo "has avx2, bmi and fma")"; fi
  # the binary is tried with a write and plain reads, in a folder of its own
  T=$(mktemp -d /tmp/mlh.XXXXXX) || stop "no temporary folder"
  mkdir "$T/p" "$T/l"; echo '{"projects":{"try":"'"$T"'/p"},"ledgerDir":"'"$T"'/l","paseoHome":"'"$T"'/h"}' > "$T/c.json"
  try() { (cd "$T/p" && MISSION_HUMAN=1 MISSION_CONFIG="$T/c.json" HOME="$T" "$KIT/mission" "$@" > "$T/out" 2>&1); }
  if try leg try/one a now "it runs here" && try road try/one && grep -q "it runs here" "$T/out" && try ledger try/one; then say "ok   the new command runs on this machine"; else no "the new command does not run here (exit $?): $(tail -2 "$T/out" 2>/dev/null)"; fi
  rm -r "$T"
  if [ -e "$BIN" ]; then
    if [ "$(head -c 4 "$BIN" | tr -d '\177')" = ELF ]; then say "info $BIN is there: mission $(sum "$BIN" | cut -c1-12); it is replaced"
    else no "$BIN is a script (the command that calls home?): it stays; give another path in BIN"; fi
  else say "info $BIN is new"; fi
  other=$(command -v mission 2>/dev/null) && [ "$other" != "$BIN" ] && say "info the mission on PATH ($other) is another one: it stays"
  if [ -e "$CONFIG" ]; then js 'const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); if (!c || typeof c !== "object" || Array.isArray(c)) throw 1;' "$CONFIG" 2>/dev/null && say "info $CONFIG is there: linkedHost and the daemon words are set in it, the rest stays" || no "$CONFIG is not a JSON object"; else say "info $CONFIG is new"; fi
  if [ ! -e "$DAEMON_HOME" ]; then kind=new; say "info a new daemon home: Mission's own config, relay on, no account"
  elif [ -e "$DAEMON_HOME/.mission-daemon" ]; then
    kind=update; p=$(pid_of "$DAEMON_HOME")
    say "info an update: Mission's daemon home is there, $(alive "$p" && echo "pid $p runs" || echo "nothing runs"), $(du -sh "$DAEMON_HOME" 2>/dev/null | cut -f1)"
    say "info its config stays: $(config_says "$DAEMON_HOME/config.json")"
    alive "$p" && [ ! -x "$BIN" ] && no "a daemon runs in $DAEMON_HOME and $BIN, which would stop it, is not there"
    need=$(du -sk "$DAEMON_HOME" | cut -f1); at=$BACKUP; while [ ! -d "$at" ]; do at=$(dirname "$at"); done
    free=$(df -Pk "$at" | sed -n '2s/  */ /gp' | cut -d' ' -f4)
    [ "$free" -gt $((need * 3 + 1000000)) ] && say "ok   room for the copy: $((free / 1048576)) GB free" || no "too little room for the copy in $at"
  else kind=; no "$DAEMON_HOME is there and is not Mission's"; fi
  if [ -e "$SERVER" ]; then
    [ "$(js 'try { console.log(require(process.argv[1] + "/node_modules/@getpaseo/server/package.json").version) } catch {}' "$SERVER")" = "$PIN" ] && say "ok   the Paseo server $PIN is in $SERVER" || no "$SERVER is there with another server: give a new folder"
  else say "info the Paseo server $PIN is installed in $SERVER"; fi
  [ ! -e "$PLUGIN" ] || no "$PLUGIN is there already: give a new folder"
  [ ! -e "$BACKUP" ] || no "$BACKUP is there already (an earlier install): give a new folder"
  for x in $ALSO; do [ -e "$x" ] || no "ALSO names $x, which is not there"; done
  c=$(controllers | tr '\n' ' '); say "info controllers of this command that run here: ${c:-none }(none after the install)"
  if [ -n "$UNIT" ]; then command -v systemd-run >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1 && say "ok   the user systemd answers" || no "no user systemd here: leave UNIT empty"
  else say "info no systemd slice: the first process here is $(tr '\0' ' ' < /proc/1/cmdline 2>/dev/null | cut -c1-80)"; fi
  # an ended process whose parent is gone goes to the first process; one that leaves it makes every stop of a daemon slow
  o=$(sh -c 'sleep 0.1 >/dev/null 2>&1 & echo $!'); sleep 1
  grep -q '^State:.*Z' "/proc/$o/status" 2>/dev/null && say "info the first process here does not take in ended processes: each stop takes about 100 s and says that it timed out; that is known here"
  [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || say "info this shell has a CLAUDE_CODE_OAUTH_TOKEN: it does not go to the daemon"
  return $bad
}

# what runs now, read on this machine; what the home machine sees is read there
check() {
  bad=0; no() { say "NO   $*"; bad=1; }
  s=$("$BIN" daemon status 2>&1); r=$?
  p=$(pid_of "$DAEMON_HOME")
  [ $r = 0 ] && alive "$p" && say "ok   the daemon runs: pid $p" || no "the daemon does not run (exit $r): $s"
  case $s in *"controller: on the home machine"*) say "ok   the controller is on the home machine" ;; *) no "status does not say that the controller is on the home machine" ;; esac
  c=$(controllers | tr '\n' ' '); [ -z "$c" ] && say "ok   no controller runs here" || no "a controller runs here: $c"
  "$BIN" lead-mcp >/dev/null 2>&1; [ $? = 3 ] && say "ok   a controller by hand is refused" || no "a controller by hand is not refused"
  tr '\0' '\n' < "/proc/$p/environ" 2>/dev/null | grep -q '^CLAUDE_CODE_OAUTH_TOKEN=' && no "the shell's Claude login is in the daemon" || say "ok   no Claude login of a shell is in the daemon"
  v=$(js 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).daemonServer) } catch {}' "$CONFIG"); [ "$v" = "$SERVER" ] && say "ok   the Paseo server is $PIN" || no "the config names another server folder"
  say "info its config: $(config_says "$DAEMON_HOME/config.json")"
  if [ -f "$BACKUP/home/server-id" ]; then
    cmp -s "$BACKUP/home/server-id" "$DAEMON_HOME/server-id" && say "ok   the server id is the one from before" || no "the server id changed: the home machine does not know this host"
    js 'const r = (f) => JSON.parse(require("fs").readFileSync(f + "/config.json", "utf8")); const a = r(process.argv[1]), b = r(process.argv[2]); const s = (c) => JSON.stringify([c.daemon?.relay, Object.keys(c.agents?.providers ?? {}).sort()]);
      const names = (c) => Object.keys(c.agents?.providers ?? {}); process.exit(JSON.stringify(a.daemon?.relay) === JSON.stringify(b.daemon?.relay) && names(a).every((n) => names(b).includes(n)) ? 0 : 1)' "$BACKUP/home" "$DAEMON_HOME" && say "ok   the relay and the accounts from before are there" || no "the relay or an account from before is gone"
  fi
  return $bad
}

# a step that must outlive the terminal it was started from: this daemon owns that terminal
apart() {
  js 'const { spawn } = require("node:child_process"), fd = require("node:fs").openSync(process.argv[1], "a", 0o600);
    spawn("/bin/sh", process.argv.slice(2), { detached: true, stdio: ["ignore", fd, fd], cwd: "/" }).unref();' "$log" "$here" "$1" "$settings" || stop "cannot start the work apart from this terminal"
  say "it goes on apart from this terminal, which may close now. Its lines: $log"
}
at() { printf '%s\n' "$1" > "$state.new" && mv "$state.new" "$state"; }
gone() { for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do alive "$1" || return 0; sleep 1; done; return 1; }
# ends the daemon that is there with the command that is there, and every controller of that command
halt() {
  p=$(pid_of "$DAEMON_HOME"); [ -x "$BIN" ] && [ -e "$CONFIG" ] && "$BIN" daemon stop
  alive "$p" && ! gone "$p" && return 1
  for c in $(controllers); do kill "$c" 2>/dev/null; gone "$c" || kill -9 "$c" 2>/dev/null; done
  return 0
}

# an install or an undo that changes things now; one that only waits for keep, or was told keep, may be undone
busy() {
  case $(cat "$state" 2>/dev/null) in copying|changing|undoing) ;; *) return 0 ;; esac
  g=$(cat "$BACKUP/pid" 2>/dev/null)
  [ "$g" != $$ ] && alive "$g" && tr '\0' ' ' < "/proc/$g/cmdline" | grep -Eq " (go|back) $settings " && stop "an install or an undo is at work (pid $g): wait for its end"
  return 0
}

back() {
  s=$(cat "$state" 2>/dev/null) || stop "no install to take back in $BACKUP"
  busy
  echo $$ > "$BACKUP/pid"
  say "$(date -u +%H:%M:%S) taking it back (it was at: $s)"
  case $s in back) say "it was taken back already"; return 0 ;; esac
  [ "$s" = copying ] || at undoing
  halt || stop "the daemon does not stop: nothing was put back"
  case $s in
    copying) ;;  # nothing was changed yet
    *)
      F=$BACKUP/failed; n=1; while [ -e "$F" ]; do n=$((n + 1)); F=$BACKUP/failed-$n; done; mkdir "$F"
      [ ! -e "$DAEMON_HOME" ] || mv "$DAEMON_HOME" "$F/home" || stop "cannot move the new home away"
      [ ! -e "$BACKUP/home" ] || cp -a "$BACKUP/home" "$DAEMON_HOME" || stop "cannot put the old home back: it is in $BACKUP/home"
      for x in mission config.json; do
        [ $x = mission ] && t=$BIN || t=$CONFIG
        [ ! -e "$t" ] || mv "$t" "$F/$x" || stop "cannot move $t away"
        [ ! -e "$BACKUP/$x" ] || cp -a "$BACKUP/$x" "$t" || stop "cannot put $t back: it is in $BACKUP/$x"
      done ;;
  esac
  if [ -e "$BACKUP/ran" ]; then "$BIN" daemon start || stop "all is back in its place, and the old daemon does not start (above): start it by hand, or undo again"; fi
  at back
  say "$(date -u +%H:%M:%S) back as before. What the new daemon left is in $BACKUP/failed"
}
fail() { say "FAIL $*"; back; exit 1; }

go() {
  say "$(date -u +%H:%M:%S) install: commit $(cut -c1-8 "$KIT/COMMIT"), Paseo $PIN"
  echo $$ > "$BACKUP/pid"; at copying
  p=$(pid_of "$DAEMON_HOME"); if alive "$p"; then : > "$BACKUP/ran"; fi
  halt || fail "the old daemon does not stop"
  [ ! -e "$DAEMON_HOME" ] || cp -a "$DAEMON_HOME" "$BACKUP/home" || fail "cannot copy the daemon home"
  [ ! -e "$BIN" ] || cp -a "$BIN" "$BACKUP/mission" || fail "cannot copy the command"
  [ ! -e "$CONFIG" ] || cp -a "$CONFIG" "$BACKUP/config.json" || fail "cannot copy the config"
  old=$(js 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).plugins.mission.path) } catch {}' "$DAEMON_HOME/config.json")
  [ -z "$old" ] || [ ! -d "$old" ] || cp -a "$old" "$BACKUP/plugin" || fail "cannot copy the old plugin"
  n=0; for x in $ALSO; do n=$((n + 1)); cp -a "$x" "$BACKUP/also-$n" || fail "cannot copy $x"; done
  say "$(date -u +%H:%M:%S) copied"
  at changing
  mkdir -p "$(dirname "$BIN")" "$(dirname "$CONFIG")" "$LEDGERS"
  js 'const fs = require("node:fs"), [f, home, server, node, unit, ledgers] = process.argv.slice(1); let c = { projects: {}, ledgerDir: ledgers }; try { c = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; }
    Object.assign(c, { ledgerDir: c.ledgerDir ?? ledgers, daemon: "own", daemonHome: home, daemonServer: server, daemonNode: node, daemonUnit: unit, linkedHost: true });
    fs.writeFileSync(f + ".new", JSON.stringify(c, null, 2) + "\n", { mode: 0o600 }); fs.renameSync(f + ".new", f);' "$CONFIG" "$DAEMON_HOME" "$SERVER" "$NODE" "$UNIT" "$LEDGERS" || fail "cannot write $CONFIG"
  cp "$KIT/mission" "$BIN.new" && chmod 755 "$BIN.new" && mv "$BIN.new" "$BIN" || fail "cannot put the command in $BIN"
  # a new home gets its config from its first start; the plugin goes in while the daemon stands
  if [ ! -e "$DAEMON_HOME/config.json" ]; then "$BIN" daemon start && halt || fail "the first start"; fi
  js 'const fs = require("node:fs"), [f, path] = process.argv.slice(1), c = JSON.parse(fs.readFileSync(f, "utf8"));
    c.pluginsEnabled = true; c.plugins = { ...c.plugins, mission: { source: "directory", path, enabled: true } };
    fs.writeFileSync(f + ".new", JSON.stringify(c, null, 2) + "\n", { mode: 0o600 }); fs.renameSync(f + ".new", f);' "$DAEMON_HOME/config.json" "$PLUGIN" || fail "cannot name the plugin in the daemon config"
  "$BIN" daemon start || fail "the new daemon does not start"
  check || fail "the check"
  at waiting
  say "$(date -u +%H:%M:%S) it runs. See it from home, then: keep. Without it, it is taken back in $KEEP_MIN min"
  i=0; while [ $i -lt $((KEEP_MIN * 12)) ]; do
    [ "$(cat "$state")" = waiting ] || { say "$(date -u +%H:%M:%S) $(cat "$state")"; return 0; }
    sleep 5; i=$((i + 1))
  done
  fail "no keep in $KEEP_MIN min"
}

case $step in
  look) look; r=$?; [ $r = 0 ] && say "look passed: nothing changed" || say "look: not ready (above): nothing changed"; exit $r ;;
  check) check; exit ;;
  keep) [ "$(cat "$state" 2>/dev/null)" = waiting ] || stop "no install waits for it (it is at: $(cat "$state" 2>/dev/null || echo nothing))"; check || stop "not kept"; at kept; say "kept" ;;
  install)
    look || stop "not ready: nothing changed"
    if [ ! -e "$SERVER" ]; then
      say "installing the Paseo server $PIN (some minutes)"
      mkdir -p "$SERVER.part" && (cd "$SERVER.part" && PATH="$(dirname "$NODE"):$PATH" "$npm" install --prefix "$SERVER.part" --no-audit --no-fund "@getpaseo/server@$PIN" >/dev/null) && mv "$SERVER.part" "$SERVER" || stop "npm cannot install @getpaseo/server@$PIN: nothing changed"
    fi
    # the new parts, tried together with a daemon of their own, its relay off; the old daemon still runs
    T=$(mktemp -d /tmp/mlh.XXXXXX) || stop "no temporary folder"; mkdir "$T/h"; : > "$T/h/.mission-daemon"
    echo '{"version":1,"daemon":{"listen":"unix://'"$T"'/h/paseo.sock","relay":{"enabled":false}},"agents":{"skills":{"selection":{"mode":"custom","skills":[]}}}}' > "$T/h/config.json"
    echo '{"projects":{},"ledgerDir":"'"$T"'/l","paseoHome":"'"$T"'/none","daemon":"own","daemonHome":"'"$T"'/h","daemonServer":"'"$SERVER"'","daemonNode":"'"$NODE"'","daemonUnit":"","linkedHost":true}' > "$T/c.json"
    t() { MISSION_CONFIG="$T/c.json" "$KIT/mission" daemon "$1" > "$T/out" 2>&1; }
    t start && t status; r=$?; [ $r = 0 ] || cat "$T/out"; p=$(pid_of "$T/h"); t stop || ! alive "$p" || { cat "$T/out"; stop "the daemon of the trial in $T does not stop"; }; rm -r "$T"
    [ $r = 0 ] || stop "the new server does not run here: nothing changed"
    say "ok   a trial daemon of the new server started and stopped"
    mkdir -p "$(dirname "$BACKUP")" "$(dirname "$PLUGIN")" && mkdir "$BACKUP" || stop "cannot make $BACKUP"
    cp -a "$KIT/plugin" "$PLUGIN" || { rmdir "$BACKUP"; stop "cannot copy the plugin"; }
    apart go ;;
  undo) [ -f "$state" ] || stop "no install in $BACKUP"; busy; say "this puts the daemon home back as it was at the install: what ran on it since is moved to $BACKUP/failed"; apart back ;;
  go) go ;;
  back) back ;;
esac
