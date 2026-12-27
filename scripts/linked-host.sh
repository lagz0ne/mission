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
#   sh linked-host.sh undo-stopped <settings> <inside>=<outside>   the same for a container that stands, from its machine
#   sh linked-host.sh resume <settings>    goes on with an install that a reboot cut off, where there is no systemd
#   sh linked-host.sh worker <settings>    prints the start script that install would put in a container; changes nothing
#
# The settings file holds plain lines KEY=value; a path is full and has no blank in it. Links in it are followed, but not
# in NODE (a version manager's node is one):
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
#   KEEP_MIN=  the minutes install waits for "keep", 1 to 999 (15)
#   WORKER=    in a container whose start script watches the daemon: that script; empty or left out elsewhere
#
# An install in order: the binary, the server and the plugin are put beside the old ones and tried with a daemon of their
# own; then the old daemon and its controller stop, all is copied, the new parts take their place, the daemon starts and
# is checked. A step that fails, or no "keep" in time, takes everything back: by renames, so a full disk does not stop it.
# Two installs at once on one machine are not supported, also of two daemons: nothing here stops them. One, then the other.
# Agents that run on this daemon are stopped by it: see from home that none does. $BACKUP/state says how far it came: an
# install that is killed at any step goes on from there; the third time it does not come through, it goes back.
#
# What starts it again is a watcher beside it. With UNIT that is a service of the user's systemd, until the install is
# kept or back: it comes again when it is killed, and after a reboot (loginctl enable-linger, or that waits for a login).
# With no systemd the watcher and the install look after each other, and one of them may be killed. Both at once, or a
# reboot, is not seen by anything here: "resume" goes on, by hand or from what runs at a boot there. A step that was
# started again has PATH, but no other word of the terminal of the install (they may hold logins, so none is written).
#
# In a container (WORKER) the end of the daemon ends the container, and all that runs in it. So install changes nothing
# while it runs: it puts a start script for a linked host in WORKER and stops the old daemon. The container ends, its
# supervisor starts it again (it must: read its unit first), and the new start script copies, changes, starts, checks and
# waits for "keep". A container killed at any step goes on at its next start. It goes back when three starts did not come
# through, on a failed check, when the daemon ends while it waits, and with no "keep". The old start script then gets the
# environment that the container gave. A way back that fails three times leaves the container up with no daemon, for a human
# ("undo" tries again).
set -u
umask 077
here=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
say() { printf '%s\n' "$*"; }
stop() { say "stop: $*"; exit 1; }
usage() { sed -n '6,15p' "$here"; exit 2; }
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

step=${1:-}; settings=${2:-}
case $step:$# in look:2|install:2|keep:2|check:2|undo:2|resume:2|go:2|watch:2|nudge:2|boot:2|return:2|worker:2|undo-stopped:3) ;; *) usage ;; esac
[ -f "$settings" ] || stop "no settings file $settings"
settings=$(cd "$(dirname "$settings")" && pwd -P)/$(basename "$settings")
fits() { [ "$1" = ALSO ] || case $2 in *[!A-Za-z0-9/._+@:-]*) stop "$1 has a character this script does not take" ;; esac; }
readset() {
  KIT= BIN= CONFIG= DAEMON_HOME= SERVER= PLUGIN= LEDGERS= BACKUP= ALSO= NODE= UNIT= KEEP_MIN=15 WORKER=
  while IFS= read -r l || [ -n "$l" ]; do
    case $l in ''|'#'*) continue ;; esac
    k=${l%%=*}; v=${l#*=}
    case $k in KIT|BIN|CONFIG|DAEMON_HOME|SERVER|PLUGIN|LEDGERS|BACKUP|ALSO|NODE|UNIT|KEEP_MIN|WORKER) ;; *) stop "the settings file has a line that is not known: $k" ;; esac
    fits "$k" "$v"
    eval "$k=\$v"
  done < "$1"
  for k in KIT BIN CONFIG DAEMON_HOME SERVER PLUGIN LEDGERS BACKUP NODE ${WORKER:+WORKER} $(for x in $ALSO; do echo "=$x"; done); do
    case $k in =*) v=${k#=}; k=ALSO ;; *) eval "v=\$$k" ;; esac
    case $v in /*) ;; *) stop "$k is not a full path" ;; esac
  done
  # a path has one form from here on, so two of them can be compared as text
  for k in KIT BIN CONFIG DAEMON_HOME SERVER PLUGIN LEDGERS BACKUP NODE ${WORKER:+WORKER}; do
    eval "v=\$$k"
    if [ $k = NODE ] || [ $step = undo-stopped ]; then v=$(short "$v"); else v=$(plain "$v"); fi
    fits "$k" "$v"; [ "$v" != / ] || stop "$k is the root folder"
    eval "$k=\$v"
  done
  a=; for x in $ALSO; do a="$a $(plain "$x")"; done; ALSO=${a# }
  # a number with zeros in front is another one in some shells, or none
  case $KEEP_MIN in ''|*[!0-9]*) stop "KEEP_MIN is minutes, 1 to 999" ;; esac
  KEEP_MIN=$(printf '%s' "$KEEP_MIN" | sed 's/^0*//')
  case $KEEP_MIN in ''|????*) stop "KEEP_MIN is minutes, 1 to 999" ;; esac
}
# one slash, none at the end; plain also follows links, of what is there
short() { printf '%s\n' "$1" | sed -e 's#//*#/#g' -e 's#\(.\)/$#\1#'; }
plain() { realpath -m -- "$1" 2>/dev/null || short "$1"; }
readset "$settings"
# the settings of whoever runs this (a Paseo terminal, a lead) name another daemon than the settings file
for v in $(env | sed -n -e 's/^\(PASEO_[A-Za-z0-9_]*\)=.*/\1/p' -e 's/^\(MISSION_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
if [ $step = undo-stopped ]; then
  in=$(short "${3%%=*}"); out=$(short "${3#*=}")
  case ${3%%=*}:${3#*=} in /*:/*) ;; *) stop "say where the container's folder is on this machine: <path inside>=<path here>" ;; esac
  there() { case $2 in "$in"/*) printf '%s\n' "$out${2#"$in"}" ;; *) stop "$1 ($2) is not under $in" ;; esac; }
  # the paths as install read them inside, where links can be followed
  v=$(there BACKUP "$BACKUP") || { say "$v"; exit 1; }; [ ! -f "$v/settings" ] || readset "$v/settings"
  [ -n "$WORKER" ] || stop "no WORKER in the settings: this is for a container"
  for k in BIN CONFIG DAEMON_HOME BACKUP WORKER; do eval "v=\$$k"; v=$(there $k "$v") || { say "$v"; exit 1; }; eval "$k=\$v"; done
fi
export MISSION_CONFIG="$CONFIG" MISSION_TELEMETRY=off
PIN=$(cat "$KIT/PIN" 2>/dev/null); state=$BACKUP/state; log=$BACKUP.log
js() { "$NODE" -e "$@"; }
# the command of this daemon. It never holds a lock of this script (8, 9), as the daemon would then hold it for good
m() { "$BIN" "$@" 8>&- 9>&-; }
# the processes of this user that run this command with these words (after the swap its file reads as deleted)
runs() {
  for p in /proc/[0-9]*; do
    [ -O "$p" ] || continue
    case $(readlink "$p/exe" 2>/dev/null) in "$BIN"|"$BIN (deleted)") ;; *) continue ;; esac
    case $(tr '\0' ' ' 2>/dev/null < "$p/cmdline") in *" $1 "*) echo "${p#/proc/}" ;; esac
  done
}
controllers() { runs lead-mcp; }
# the daemon's pid, when that process is the daemon of this home: after a container's restart the number may be another's
pid_of() {
  q=$(js 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1] + "/paseo.pid", "utf8")).pid) } catch {}' "$1"); [ -n "$q" ] || return 1
  h=$(tr '\0' '\n' 2>/dev/null < "/proc/$q/environ" | sed -n 's/^PASEO_HOME=//p' | head -n 1)
  [ -n "$h" ] && [ "$(plain "$h")" = "$(plain "$1")" ] && echo "$q"
}
# a first process that does not reap leaves an ended daemon as a zombie: that one is not alive
alive() { [ -n "$1" ] && kill -0 "$1" 2>/dev/null && ! grep -q '^State:.*Z' "/proc/$1/status" 2>/dev/null; }
# names only, never a value: the relay, the plugins, and which accounts hold a login
config_says() {
  js 'const f = process.argv[1]; let c; try { c = JSON.parse(require("fs").readFileSync(f, "utf8")); } catch { console.log("does not read"); process.exit(); }
    const on = (e) => Object.entries(e ?? {}).filter(([k, v]) => /TOKEN|KEY|SECRET|PASSWORD/i.test(k) && v !== "").map(([k]) => k);
    const acc = Object.entries(c.agents?.providers ?? {}).map(([id, p]) => id + (on(p?.env).length ? " (holds " + on(p.env).join(", ") + ")" : ""));
    console.log("relay " + (c.daemon?.relay?.enabled ? "on" : "off") + "; plugins " + (Object.entries(c.plugins ?? {}).map(([id, p]) => id + (p.enabled ? "" : " (off)")).join(", ") || "none") + "; accounts " + (acc.join(", ") || "none"));' "$1"
}

# what is there of a path: itself, or the nearest folder; and the disk of it
near() { x=$1; while [ ! -e "$x" ]; do x=$(dirname "$x"); done; printf '%s\n' "$x"; }
dev() { stat -L -c %d "$(near "$1")"; }
size() { s=0; for x in "$@"; do [ ! -e "$x" ] || s=$((s + $(du -sk "$x" 2>/dev/null | cut -f1))); done; echo $s; }
# the room that an install takes, disk by disk, before anything is written: KB and path, one pair for each part of it
rooms() {
  # 1 GB for what the daemon writes until the install is kept, the kit's parts, and a trial daemon
  set -- 1000000 "$BACKUP" "$(size "$KIT/plugin")" "$PLUGIN" "$(size "$KIT/mission")" "$BIN" 100000 /tmp
  # an update: the copies, and as much as twice the old home again for what the daemon does with it (a database made anew)
  old=$(js 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).plugins.mission.path) } catch {}' "$DAEMON_HOME/config.json")
  set -- "$@" $(($(size "$DAEMON_HOME") * 3 + $(size "$BIN" "$CONFIG" ${old:+"$old"} $ALSO))) "$BACKUP"
  # Paseo server 0.22.3 took 683 MB, and npm's cache of it 438 MB more (12-26, Linux x64); the cache is beside it, see install
  [ -e "$SERVER" ] || set -- "$@" 750000 "$SERVER" 500000 "$SERVER"
  js 'const fs = require("fs"), up = (p) => (fs.existsSync(p) ? p : up(require("path").dirname(p))), disks = new Map(), mb = (kb) => Math.floor(kb / 1024);
    for (let a = process.argv.slice(1); a.length; a = a.slice(2)) { const at = up(a[1]), id = fs.statSync(at).dev, d = disks.get(id) ?? { at, need: 0 }; d.need += Number(a[0]); disks.set(id, d); }
    for (const { at, need } of disks.values()) {
      const f = fs.statfsSync(at), free = (f.bavail * f.bsize) / 1024, fits = free > need; if (!fits) process.exitCode = 1;
      console.log((fits ? "ok   " : "NO   too little ") + "room on the disk of " + at + ": an install needs " + mb(need) + " MB there, and " + mb(free) + " MB is free");
    }' "$@" || bad=1
}
# the word of the first process that is the start script, as it stands there
first() {
  tr '\0' '\n' 2>/dev/null < /proc/1/cmdline | while IFS= read -r x; do
    case $x in /*) y=$x ;; */*) y=$(readlink /proc/1/cwd)/$x ;; *) continue ;; esac
    [ "$(plain "$y")" != "$WORKER" ] || { printf '%s\n' "$x"; break; }
  done
}
# Paseo builds a plugin when it loads it. One that does not build is left out, and the daemon runs on with no Mission in it:
# the server's own builder is asked before anything is changed. It says why not, as the end of a sentence about the server. It took
# 22 to 37 s on a loaded machine; one that stands still ends after 120 s, with what it started
builds() {
  since=$(date +%s)
  o=$(timeout -k 5 120 "$NODE" --input-type=module -e 'const [server, plugin, version] = process.argv.slice(1);
    try { await (await import(server + "/node_modules/@getpaseo/server/dist/server/server/plugins/compiler-build.js")).compileDirectoryPlugin(plugin, version); process.exit(0); }
    catch (e) { console.log(String(e?.message ?? e).split("\n").filter(Boolean).slice(0, 3).join(" ")); process.exit(1); }' "$SERVER" "$KIT/plugin" "$PIN" 2>&1); r=$?
  # one that did not end by the signal was killed: 137 as well, but only after the 120 s
  [ $r != 137 ] || [ $(($(date +%s) - since)) -lt 120 ] || r=124
  case $r in
    0) ;;
    124) echo "did not say in 120 s if it builds the kit's plugin (it stands still, or this machine is too loaded: try again)" ;;
    *) echo "does not build the kit's plugin, and would run without it: ${o:-its builder ended with $r and no word}" ;;
  esac
  return $r
}
look() {
  bad=0
  no() { say "NO   $*"; bad=1; }
  "$NODE" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 16) ? 0 : 1)' 2>/dev/null && say "ok   node $("$NODE" --version)" || no "node at $NODE is missing or older than 22.16"
  npm=$(dirname "$NODE")/npm; [ -x "$npm" ] || npm=$(command -v npm) || npm=
  [ -n "$npm" ] && say "ok   npm" || no "npm is missing"
  for c in sha256sum tar cp mv du sed tr cut head stat realpath timeout sync ${WORKER:-flock}; do [ "$c" != "$WORKER" ] || continue; command -v "$c" >/dev/null 2>&1 || no "$c is missing"; done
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
  other=$(command -v mission 2>/dev/null) && [ "$(plain "$other")" != "$BIN" ] && say "info the mission on PATH ($other) is another one: it stays"
  if [ -e "$CONFIG" ]; then js 'const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); if (!c || typeof c !== "object" || Array.isArray(c)) throw 1;' "$CONFIG" 2>/dev/null && say "info $CONFIG is there: linkedHost and the daemon words are set in it, the rest stays" || no "$CONFIG is not a JSON object"; else say "info $CONFIG is new"; fi
  v=$(js 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).daemonHome ?? "") } catch {}' "$CONFIG"); case $v in /*) [ "$(plain "$v")" = "$DAEMON_HOME" ] || no "$CONFIG names another daemon home: $v" ;; esac
  if [ ! -e "$DAEMON_HOME" ]; then kind=new; say "info a new daemon home: Mission's own config, relay on, no account"
    # LEAD_PORT in server/host-list.ts, taken for a moment as a broker does. Two brokers on one machine need two ports
    p=$(js 'const end = (word) => { console.log(word); process.exit(0); }; require("net").createServer().on("error", (e) => end(e.code)).listen(47100, "127.0.0.1", () => end("free"))')
    case $p in
      free) ;;
      EADDRINUSE) say "info port 47100 is in use here (the broker of another Paseo that home links to?): give this host a \"port\" of its own in home's config before it is linked" ;;
      *) say "info port 47100 could not be tried here (${p:-node said nothing}): when another program holds it, give this host a \"port\" of its own in home's config before it is linked" ;;
    esac
  elif [ -e "$DAEMON_HOME/.mission-daemon" ]; then
    kind=update; p=$(pid_of "$DAEMON_HOME")
    say "info an update: Mission's daemon home is there, $(alive "$p" && echo "pid $p runs" || echo "nothing runs"), $(du -sh "$DAEMON_HOME" 2>/dev/null | cut -f1)"
    say "info its config stays: $(config_says "$DAEMON_HOME/config.json")"
    alive "$p" && [ ! -x "$BIN" ] && no "a daemon runs in $DAEMON_HOME and $BIN, which would stop it, is not there"
  else kind=; no "$DAEMON_HOME is there and is not Mission's"; fi
  if [ -e "$SERVER" ]; then
    [ "$(js 'try { console.log(require(process.argv[1] + "/node_modules/@getpaseo/server/package.json").version) } catch {}' "$SERVER")" = "$PIN" ] && say "ok   the Paseo server $PIN is in $SERVER" || no "$SERVER is there with another server: give a new folder"
    b=$(builds) && say "ok   that server builds the kit's plugin" || no "that server $b"
  else say "info the Paseo server $PIN is installed in $SERVER; then it is asked to build the kit's plugin"; fi
  # what an install that was killed left there, or somebody else put there: never used again, never taken away
  for x in "$SERVER".part*; do [ ! -e "$x" ] && [ ! -L "$x" ] || say "info $x is there, maybe of an install that was ended: it is not used and stays"; done
  rooms
  [ ! -e "$PLUGIN" ] || no "$PLUGIN is there already: give a new folder"
  [ ! -e "$BACKUP" ] || no "$BACKUP is there already (an earlier install): give a new folder"
  for x in $ALSO; do [ -e "$x" ] || no "ALSO names $x, which is not there"; done
  d=$(dev "$BACKUP"); for x in "$DAEMON_HOME" "$BIN" "$CONFIG"; do [ "$(dev "$x")" = "$d" ] || no "$BACKUP is on another disk than $x: the way back is a rename, which needs no room"; done
  c=$(controllers | tr '\n' ' '); say "info controllers of this command that run here: ${c:-none }(none after the install)"
  if [ -n "$WORKER" ]; then
    [ -z "$UNIT" ] || no "UNIT and WORKER do not go together"
    if [ -f "$WORKER" ]; then say "info the start script $WORKER ($(sum "$WORKER" | cut -c1-12)) is replaced, and kept in $BACKUP"; else no "there is no start script $WORKER"; fi
    [ -n "$(first)" ] && say "ok   the first process here is that script" || no "the first process here is not $WORKER: $(tr '\0' ' ' 2>/dev/null < /proc/1/cmdline | cut -c1-80)"
    command -v bash >/dev/null 2>&1 || no "bash is missing"
    # what the next container start needs is on the disk that lasts: the one of the start script
    d=$(dev "$WORKER")
    for x in "$KIT" "$BIN" "$CONFIG" "$DAEMON_HOME" "$SERVER" "$PLUGIN" "$BACKUP"; do
      [ "$(dev "$x")" = "$d" ] || no "$x is on another disk than $WORKER: it may be gone at the next container start"
    done
    say "info the change needs a supervisor that starts this container again when it ends with 1: that does not show from here"
  fi
  if [ -n "$UNIT" ]; then command -v systemd-run >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1 && say "ok   the user systemd answers" || no "no user systemd here: leave UNIT empty"
    [ "$(loginctl show-user "$(id -un)" -p Linger 2>/dev/null)" = Linger=yes ] && say "ok   after a reboot in the middle it goes on by itself (linger is on)" || say "info after a reboot in the middle it goes on only when this user logs in: loginctl enable-linger changes that"
  else [ -n "$WORKER" ] || say "info with no systemd, nothing here goes on by itself after a reboot in the middle: then run resume"
    say "info no systemd slice: the first process here is $(tr '\0' ' ' 2>/dev/null < /proc/1/cmdline | cut -c1-80)"; fi
  # an ended process whose parent is gone goes to the first process; one that leaves it makes every stop of a daemon slow
  o=$(sh -c 'sleep 0.1 >/dev/null 2>&1 & echo $!'); sleep 1
  grep -q '^State:.*Z' "/proc/$o/status" 2>/dev/null && say "info the first process here does not take in ended processes: each stop takes about 100 s and says that it timed out; that is known here"
  [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || say "info this shell has a CLAUDE_CODE_OAUTH_TOKEN: it does not go to the daemon"
  return $bad
}

# what runs now, read on this machine; what the home machine sees is read there. It starts nothing: a command that does
# not say that this is a linked host is never asked for a controller, as it would start one
check() {
  bad=0; no() { say "NO   $*"; bad=1; }
  s=$(timeout 60 "$BIN" daemon status 2>&1 8>&- 9>&-); r=$?
  p=$(pid_of "$DAEMON_HOME")
  [ $r = 0 ] && alive "$p" && say "ok   the daemon runs: pid $p" || no "the daemon does not run (exit $r): $s"
  case $s in
    *"controller: on the home machine"*) say "ok   the controller is on the home machine"
      timeout 20 "$BIN" lead-mcp >/dev/null 2>&1 8>&- 9>&-; [ $? = 3 ] && say "ok   a controller by hand is refused" || no "a controller by hand is not refused" ;;
    *) no "status does not say that the controller is on the home machine" ;;
  esac
  c=$(controllers | tr '\n' ' '); [ -z "$c" ] && say "ok   no controller runs here" || no "a controller runs here: $c"
  tr '\0' '\n' 2>/dev/null < "/proc/$p/environ" | grep -q '^CLAUDE_CODE_OAUTH_TOKEN=' && no "the shell's Claude login is in the daemon" || say "ok   no Claude login of a shell is in the daemon"
  v=$(js 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).daemonServer) } catch {}' "$CONFIG"); [ "$v" = "$SERVER" ] && say "ok   the Paseo server is $PIN" || no "the config names another server folder"
  say "info its config: $(config_says "$DAEMON_HOME/config.json")"
  if [ -f "$BACKUP/home/server-id" ]; then
    cmp -s "$BACKUP/home/server-id" "$DAEMON_HOME/server-id" && say "ok   the server id is the one from before" || no "the server id changed: the home machine does not know this host"
    js 'const r = (f) => JSON.parse(require("fs").readFileSync(f + "/config.json", "utf8")); const a = r(process.argv[1]), b = r(process.argv[2]); const s = (c) => JSON.stringify([c.daemon?.relay, Object.keys(c.agents?.providers ?? {}).sort()]);
      const names = (c) => Object.keys(c.agents?.providers ?? {}); process.exit(JSON.stringify(a.daemon?.relay) === JSON.stringify(b.daemon?.relay) && names(a).every((n) => names(b).includes(n)) ? 0 : 1)' "$BACKUP/home" "$DAEMON_HOME" && say "ok   the relay and the accounts from before are there" || no "the relay or an account from before is gone"
  fi
  [ -z "$WORKER" ] || { worker | cmp -s - "$WORKER" && say "ok   the start script is a linked host's" || no "the start script $WORKER is not a linked host's"; }
  return $bad
}

# a step that must outlive the terminal it was started from: this daemon owns that terminal. From the copy: the kit may go
loose() {
  js 'const { spawn } = require("node:child_process"), fd = require("node:fs").openSync(process.argv[1], "a", 0o600);
    spawn("/bin/sh", process.argv.slice(2), { detached: true, stdio: ["ignore", fd, fd], cwd: "/" }).unref();' "$log" "$BACKUP/linked-host.sh" "$1" "$BACKUP/settings" 8>&- 9>&-
}
now() { date -u +%H:%M:%S; }
# through to the disk: a file or a folder; and all of the disk of a path
sure() { sync "$1" 2>/dev/null || sync; }
disk() { for x in "$@"; do while [ ! -e "$x" ]; do x=$(dirname "$x"); done; sync -f "$x" 2>/dev/null || sync; done; }
# a small file, whole or as it was, also after a power cut. Its new text has a name of this process: an undo by hand and the
# container's own way back may write at once. By root for another (podman unshare): it stays readable for that one
put() { new=$1.$$.new; printf '%s\n' "$2" > "$new" && { [ "$(id -u)" != 0 ] || chown --reference="$BACKUP" "$new"; } && sure "$new" && mv "$new" "$1" && sure "$(dirname "$1")"; }
at() { put "$state" "$1"; }
gone() { for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do alive "$1" || return 0; sleep 1; done; return 1; }
# ends the daemon that is there with the command that is there, and every controller of that command
halt() {
  p=$(pid_of "$DAEMON_HOME"); [ -x "$BIN" ] && [ -e "$CONFIG" ] && m daemon stop
  alive "$p" && ! gone "$p" && return 1
  for c in $(controllers); do kill "$c" 2>/dev/null; gone "$c" || kill -9 "$c" 2>/dev/null; done
  return 0
}

# the files as they were, by renames: from any point, any number of times, and on a full disk. saved names what was there
# before; one that is no more in BACKUP is back in its place. What is there now goes to a new folder beside the copies
restore() {
  F=$BACKUP/failed; n=1; while [ -e "$F" ]; do n=$((n + 1)); F=$BACKUP/failed-$n; done; mkdir "$F" || stop "cannot make $F"
  for x in home mission config.json; do
    case $x in home) t=$DAEMON_HOME ;; mission) t=$BIN ;; *) t=$CONFIG ;; esac
    if [ ! -e "$BACKUP/$x" ] && grep -qx "$x" "$BACKUP/saved"; then continue; fi
    [ ! -e "$t" ] || mv "$t" "$F/$x" || stop "cannot move $t away"
    [ ! -e "$BACKUP/$x" ] || mv "$BACKUP/$x" "$t" || stop "cannot put $t back: it is in $BACKUP/$x"
  done
  disk "$DAEMON_HOME" "$BIN" "$CONFIG"
}
# room for the way back: what was kept free for it, and what a step left half done. Not the small files of put: one may be
# another process's, about to take its place
room() { rm -rf "$BACKUP/room" "$BACKUP"/*.part "$BIN.new" "$CONFIG.new" "$DAEMON_HOME/config.json.new"; [ -z "$WORKER" ] || rm -f "$WORKER.new"; }

TRIES=3; k=0
# one more try of this step; false: too many. k counts too, as a full disk may keep the file from being written
count() { t=$(cat "$BACKUP/tries" 2>/dev/null); case $t in ''|*[!0-9]*) t=0 ;; esac; k=$((k + 1)); put "$BACKUP/tries" $((t + 1)); [ "$t" -lt $TRIES ] && [ $k -le $TRIES ]; }
# back to the old files, and to the daemon that ran before; in a container to the old start script, which starts it (10).
# 3 when that failed too often
return_now() {
  k=0
  if [ "$(cat "$state")" != undoing ]; then
    put "$BACKUP/tries" 0 && at undoing || { room; put "$BACKUP/tries" 0; at undoing; } || say "the state cannot be written: it goes back all the same"
  fi
  while count; do
    say "$(now) taking it back"
    room
    if (halt || stop "the daemon does not stop"
      [ ! -e "$BACKUP/saved" ] || restore
      if [ -n "$WORKER" ]; then unplace || stop "cannot put $WORKER back"
      elif [ -e "$BACKUP/ran" ]; then m daemon start || stop "all is back in its place, and the old daemon does not start (above)"; fi); then
      at back || rm -f "$state"
      [ -z "$WORKER" ] || { say "$(now) back as before; the old start script goes on"; exit 10; }
      say "$(now) back as before. What the new daemon left is in $BACKUP/failed"; exit 0
    fi
    sleep 2
  done
  at stuck; say "the way back failed $TRIES times. By hand: undo${WORKER:+, or undo-stopped from the machine}"; exit 3
}
fail() { say "FAIL $*"; return_now; }

# the install, from wherever it stands, up to the wait for keep. A container calls it once at each of its starts
through() {
  s=$(cat "$state" 2>/dev/null)
  say "$(now) $1, the install is at: $s"
  case $s in undoing) return_now ;; stuck) exit 3 ;; esac
  if [ "$s" = waiting ]; then
    [ "$(date +%s)" -lt "$(cat "$BACKUP/until")" ] 2>/dev/null || fail "no keep in $KEEP_MIN min"
  else
    count || fail "$TRIES ${WORKER:+container }starts did not come through it"
  fi
  if [ -z "$WORKER" ]; then
    # a command of a try that was killed may still run
    for i in 1 2 3 4 5 6 7 8 9 10 11 12; do [ -n "$(runs 'daemon start'; runs 'daemon stop')" ] || break; sleep 10; done
    case $s in
      ready|copying) p=$(pid_of "$DAEMON_HOME"); if alive "$p"; then : > "$BACKUP/ran" && sure "$BACKUP" || fail "cannot write in $BACKUP"; fi; halt || fail "the old daemon does not stop" ;;
      changing) halt || fail "the daemon does not stop" ;;
    esac
  fi
  case $s in ready|copying) at copying || fail "cannot write in $BACKUP"; save; at changing || fail "cannot write in $BACKUP"; s=changing ;; esac
  case $s in changing) change; disk "$DAEMON_HOME" "$BIN" "$CONFIG"; at starting || fail "cannot write in $BACKUP" ;; esac
  m daemon start || fail "the new daemon does not start"
  check || fail "the check"
  [ "$s" = waiting ] || { put "$BACKUP/until" $(($(date +%s) + KEEP_MIN * 60)) && at waiting || fail "cannot write in $BACKUP"; }
  say "$(now) it runs. See it from home, then: keep. Without it, it is taken back in $KEEP_MIN min"
}
# a copy that was cut off is made again
copy() { [ ! -e "$1" ] || [ -e "$BACKUP/$2" ] || { rm -rf "$BACKUP/$2.part"; cp -a "$1" "$BACKUP/$2.part" && mv "$BACKUP/$2.part" "$BACKUP/$2"; } || fail "cannot copy $1"; }
save() {
  copy "$DAEMON_HOME" home; copy "$BIN" mission; copy "$CONFIG" config.json
  old=$(js 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).plugins.mission.path) } catch {}' "$DAEMON_HOME/config.json")
  [ -z "$old" ] || [ ! -d "$old" ] || copy "$old" plugin
  n=0; for x in $ALSO; do n=$((n + 1)); copy "$x" "also-$n"; done
  disk "$BACKUP"; put "$BACKUP/saved" "all$(for x in home mission config.json; do [ ! -e "$BACKUP/$x" ] || printf '\n%s' $x; done)" || fail "cannot write in $BACKUP"
  say "$(now) copied"
}

# ---- no container: who goes on when a process of the install is killed ----
# a lock, held by the process that does the step and by what it runs, so a copy that outlives it is waited for
held() { ! flock -n "$BACKUP/$1.lock" true; }
unit_dir=${XDG_CONFIG_HOME:-${HOME:-}/.config}/systemd/user; unit=$UNIT-install.service
watched() {
  [ -z "$UNIT" ] || { systemctl --user start "$unit" && return 0; say "the service does not start: a watcher with no systemd"; }
  loose watch
}
unwatched() {
  [ -n "$UNIT" ] && [ -e "$unit_dir/$unit" ] || return 0
  systemctl --user disable "$unit" 2>/dev/null; rm -f "$unit_dir/$unit"; systemctl --user daemon-reload
}
# the service ends well only when the install is over. Its end leaves alone what it started
service() {
  mkdir -p "$unit_dir" && cat > "$unit_dir/$unit" <<END
[Unit]
Description=Goes on with an install of Mission's daemon until it is kept or taken back (linked-host.sh)
StartLimitIntervalSec=0
[Service]
ExecStart=/bin/sh $BACKUP/linked-host.sh watch $BACKUP/settings
Restart=on-failure
RestartForceExitStatus=SIGTERM SIGINT SIGHUP
RestartSec=5
KillMode=process
[Install]
WantedBy=default.target
END
  sure "$unit_dir/$unit" && systemctl --user daemon-reload && systemctl --user enable "$unit" 2>/dev/null && disk "$unit_dir"
}
# the install and its watcher, from the state that is written down
begin() { if [ -n "$UNIT" ] && ! service; then say "no service: a watcher with no systemd"; UNIT=; fi; watched; loose go; }
over() { case $(cat "$state" 2>/dev/null) in kept|back|stuck|'') return 0 ;; esac; return 1; }
watch() {
  exec 8>> "$BACKUP/watch.lock"; flock -w 5 8 || exit 0
  while sleep 5 8>&-; do
    ! over || break
    held go || { say "$(now) nothing goes on with the install (at: $(cat "$state")): starting it again"; loose go; }
  done
  unwatched
}
go() {
  exec 9>> "$BACKUP/go.lock"; flock -w 5 9 || exit 0
  PATH=$(cat "$BACKUP/path"); export PATH
  over && exit 0
  held watch || watched
  through start
  while [ "$(cat "$state")" = waiting ]; do
    [ "$(date +%s)" -lt "$(cat "$BACKUP/until")" ] 2>/dev/null || fail "no keep in $KEEP_MIN min"
    held watch || watched
    sleep 5
  done
  [ "$(cat "$state")" != undoing ] || return_now
  say "$(now) $(cat "$state")"
}
change() {
  mkdir -p "$(dirname "$BIN")" "$(dirname "$CONFIG")" "$LEDGERS" || fail "cannot make the folders"
  js 'const fs = require("node:fs"), [f, home, server, node, unit, ledgers] = process.argv.slice(1); let c = { projects: {}, ledgerDir: ledgers }; try { c = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; }
    Object.assign(c, { ledgerDir: c.ledgerDir ?? ledgers, daemon: "own", daemonHome: home, daemonServer: server, daemonNode: node, daemonUnit: unit, linkedHost: true });
    fs.writeFileSync(f + ".new", JSON.stringify(c, null, 2) + "\n", { mode: 0o600 }); fs.renameSync(f + ".new", f);' "$CONFIG" "$DAEMON_HOME" "$SERVER" "$NODE" "$UNIT" "$LEDGERS" || fail "cannot write $CONFIG"
  cp "$KIT/mission" "$BIN.new" && chmod 755 "$BIN.new" && mv "$BIN.new" "$BIN" || fail "cannot put the command in $BIN"
  # a new home gets its config from its first start; the plugin goes in while the daemon stands
  if [ ! -e "$DAEMON_HOME/config.json" ]; then m daemon start && halt || fail "the first start"; fi
  js 'const fs = require("node:fs"), [f, path] = process.argv.slice(1), c = JSON.parse(fs.readFileSync(f, "utf8"));
    c.pluginsEnabled = true; c.plugins = { ...c.plugins, mission: { source: "directory", path, enabled: true } };
    fs.writeFileSync(f + ".new", JSON.stringify(c, null, 2) + "\n", { mode: 0o600 }); fs.renameSync(f + ".new", f);' "$DAEMON_HOME/config.json" "$PLUGIN" || fail "cannot name the plugin in the daemon config"
}

# ---- a container: the change at its start ----
# the start script of a linked host. It needs no controller file, and the config stays as it is
worker() {
  l=$(js 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).ledgerDir ?? "") } catch {}' "$CONFIG"); [ -n "$l" ] || l=$LEDGERS
  cat <<END
#!/usr/bin/env bash
# The start script of a container that is a linked host of Mission (scripts/linked-host.sh put it here): it starts
# Mission's daemon and watches that one process; the controller is on the home machine. While an install is under way,
# $BACKUP/state says how far it came, and this goes on with it or takes it back.
set -u
args=("\$@")
# this process keeps the environment that the container gave: the old start script gets it on the way back. Mission's
# commands run without the words that name another daemon
drop=(-u PASEO_HOME)
for v in \$(env | sed -n -e 's/^\(PASEO_[A-Za-z0-9_]*\)=.*/\1/p' -e 's/^\(MISSION_[A-Za-z0-9_]*\)=.*/\1/p'); do [ "\$v" = MISSION_TELEMETRY ] || drop+=(-u "\$v"); done
clean() { (umask 077; cd "\${HOME:-/}" || exit; exec env "\${drop[@]}" MISSION_CONFIG=$CONFIG "\$@"); }
state() { cat $BACKUP/state 2>/dev/null || echo none; }
rest() { sleep "\$1" & wait \$!; }
bye() { trap '' TERM INT; clean $BIN daemon stop; exit 0; }
trap bye TERM INT
old() {
  shopt -s execfail
  [ ! -x $WORKER ] || exec $WORKER "\${args[@]+"\${args[@]}"}"
  exec bash $WORKER "\${args[@]+"\${args[@]}"}"
}
# 0: the new daemon runs; 10: the old files are back, and the old start script with them; else: neither, a human is needed
work() {
  while :; do
    clean sh $BACKUP/linked-host.sh "\$1" $BACKUP/settings; r=\$?
    [ \$r != 0 ] || return 0
    [ \$r != 10 ] || old
    echo "start script: no daemon runs, and the way back failed: see $BACKUP.log. This container waits for a human"
    while [ "\$(state)" != undoing ]; do rest 10; done
    set -- return
  done
}
# a process number of the last container start may be another process now
for f in $DAEMON_HOME/paseo.pid $l/.lead-mcp.json; do [ ! -e "\$f" ] || mv "\$f" "\$f.previous"; done
case \$(state) in kept|back|none) clean $BIN daemon start || exit 1 ;; *) work boot ;; esac
daemon=\$(sed -n 's/.*"pid"[^0-9]*\([0-9][0-9]*\).*/\1/p' $DAEMON_HOME/paseo.pid | head -n 1)
while kill -0 "\$daemon" 2>/dev/null; do
  rest 5
  case \$(state) in
    waiting) [ "\$(date +%s)" -lt "\$(cat $BACKUP/until)" ] 2>/dev/null || work return ;;
    undoing) work return ;;
  esac
done
[ "\$(state)" != waiting ] || work return
echo "start script: the daemon ended"
exit 1
END
}
# puts the new start script in place whole; the running one keeps its old file
place() { cp "$1" "$WORKER.new" && chmod --reference="$BACKUP/start-worker" "$WORKER.new" && sure "$WORKER.new" && mv "$WORKER.new" "$WORKER" && sure "$(dirname "$WORKER")"; }
# and the old one again. It is back already when it is no more in BACKUP and what is there is not the one this install put
# there. The old one may be a linked host's too, from an install before this one, so its words do not tell. (No cmp: this
# also runs on the container's machine, with the few commands that undo-stopped looks for)
unplace() {
  if [ -e "$BACKUP/start-worker" ]; then sure "$BACKUP/start-worker" && mv "$BACKUP/start-worker" "$WORKER" && sure "$(dirname "$WORKER")"
  else ours=$(cat "$BACKUP/start-worker.linked") && [ -n "$ours" ] && is=$(cat "$WORKER") && [ -n "$is" ] && [ "$is" != "$ours" ]; fi
}

case $step in
  look) look; r=$?; [ $r = 0 ] && say "look passed: nothing changed" || say "look: not ready (above): nothing changed"; exit $r ;;
  check) check; exit ;;
  keep) [ "$(cat "$state" 2>/dev/null)" = waiting ] || stop "no install waits for it (it is at: $(cat "$state" 2>/dev/null || echo nothing))"; check || stop "not kept"; at kept; say "kept" ;;
  install)
    look || stop "not ready: nothing changed"
    if [ ! -e "$SERVER" ]; then
      say "installing the Paseo server $PIN (some minutes)"
      # the server and npm's cache are made in a new folder beside its place, so the room for them is where look counted it. Only that
      # folder is written in and taken away, with the folders above it that this step made when npm fails
      was=$(near "$SERVER") up=$(dirname "$SERVER") part=
      mkdir -p "$up" && part=$(mktemp -d "$SERVER.part.XXXXXX") && mkdir "$part/server" && (cd "$part/server" && PATH="$(dirname "$NODE"):$PATH" "$npm" install --cache "$part/npm-cache" --prefix "$part/server" --no-audit --no-fund "@getpaseo/server@$PIN" >/dev/null) && mv "$part/server" "$SERVER"; r=$?
      [ -z "$part" ] || rm -rf "$part" || say "info $part could not be taken away: it is of this install, and of no use"
      if [ $r != 0 ]; then
        while [ "$up" != "$was" ] && rmdir "$up" 2>/dev/null; do up=$(dirname "$up"); done
        [ -n "$part" ] && [ -e "$part" ] && stop "npm cannot install @getpaseo/server@$PIN: nothing changed but $part"
        stop "npm cannot install @getpaseo/server@$PIN: nothing changed"
      fi
      b=$(builds) || stop "the new server $b. Nothing changed but the new folder $SERVER"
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
    # both folders are of this step: gone again when it cannot fill them
    empty() { rm -rf "$BACKUP" "$PLUGIN"; stop "$*: nothing changed"; }
    cp -a "$KIT/plugin" "$PLUGIN" || empty "cannot copy the plugin"
    # for a full disk: what the way back writes fits in here (not zeros, as some disks keep those in no room)
    head -c 8388608 /dev/urandom > "$BACKUP/room" && cp "$here" "$BACKUP/linked-host.sh" && printf '%s\n' "$PATH" > "$BACKUP/path" &&
      for k in KIT BIN CONFIG DAEMON_HOME SERVER PLUGIN LEDGERS BACKUP ALSO NODE UNIT KEEP_MIN WORKER; do eval "printf '%s=%s\n' $k \"\$$k\""; done > "$BACKUP/settings" || empty "cannot write in $BACKUP"
    if [ -z "$WORKER" ]; then
      at ready || empty "cannot write in $BACKUP"
      begin; say "it goes on apart from this terminal, which may close now. Its lines: $log"; exit 0
    fi
    first > "$BACKUP/as"
    cp -a "$WORKER" "$BACKUP/start-worker" && worker > "$BACKUP/start-worker.linked" && disk "$BACKUP" && at ready || empty "cannot write in $BACKUP"
    place "$BACKUP/start-worker.linked" || stop "cannot put the start script in place: undo"
    say "the start script is in place. The old daemon stops now, the container ends, and its next start makes the change"
    loose nudge && say "it goes on apart from this terminal, which may close now. Its lines: $log" ;;
  nudge) say "$(now) stopping the old daemon, so that the container starts again"; halt || say "the old daemon does not stop. The change waits for the next start of the container" ;;
  go) go ;;
  watch) watch ;;
  resume) [ -z "$WORKER" ] || stop "a container goes on at its next start"
    over && stop "no install to go on with (it is at: $(cat "$state" 2>/dev/null || echo nothing))"
    begin; say "it goes on, or back, apart from this terminal. Its lines: $log" ;;
  worker) [ -n "$WORKER" ] || stop "no WORKER in the settings"; worker ;;
  boot) [ -n "$WORKER" ] || stop "no WORKER in the settings"; exec >> "$log" 2>&1; through "container start" ;;
  return) [ -n "$WORKER" ] || stop "no WORKER in the settings"; exec >> "$log" 2>&1; return_now ;;
  undo-stopped)
    for c in cp mv rm mkdir cat chown stat grep sed head tr id date sync; do command -v $c >/dev/null 2>&1 || stop "$c is missing here"; done
    s=$(cat "$state" 2>/dev/null) || stop "no install in $BACKUP, or it does not read as this user: try with podman unshare in front"
    [ "$s" != back ] || { say "it was taken back already"; exit 0; }
    # another container may have a start script at the same path inside: it is this one when its folder is ours, or does not read
    w=$(cat "$BACKUP/as" 2>/dev/null); inside=${WORKER#"$out"}; inside=$in$inside
    for p in /proc/[0-9]*; do
      case " $(tr '\0' ' ' 2>/dev/null < "$p/cmdline") " in *" $inside "*|*" ${w:-$inside} "*) ;; *) continue ;; esac
      [ -d "$p/root/" ] && ! [ "$p/root$(dirname "$inside")" -ef "$(dirname "$WORKER")" ] || stop "the container still runs (pid ${p#/proc/}): stop it first, by its unit"
    done
    [ "$(id -u)" = 0 ] || [ -O "$BACKUP/state" ] || stop "the files belong to another user here: the same command with podman unshare in front"
    room; [ ! -e "$BACKUP/saved" ] || { at undoing; restore; }
    unplace || stop "cannot put $WORKER back"
    at back; say "back as before, the start script too. Start the container by its unit" ;;
  undo) [ -f "$state" ] || stop "no install in $BACKUP"
    s=$(cat "$state")
    case $s in
      back) say "it was taken back already"; exit 0 ;;
      # the old start script is back, which is the last of it: only the word is not written. Some seconds for the step that may
      # be at it; when that one was cut off, nobody else writes it, as the old start script has no eye on this install.
      # At stuck the container may still wait for a human, with no daemon: the word undoing wakes it (it looks each 10 s,
      # so 15 here; also when the word is an undo's of a moment ago)
      undoing|stuck) if [ -n "$WORKER" ] && [ ! -e "$BACKUP/start-worker" ] && unplace; then
        i=15; [ "$s" != stuck ] || { put "$BACKUP/tries" 0; at undoing || stop "cannot write in $BACKUP"; }
        while [ $i -gt 0 ] && [ "$(cat "$state")" != back ]; do sleep 1; i=$((i - 1)); done
        [ "$(cat "$state")" = back ] || at back || stop "cannot write in $BACKUP"; say "it was taken back already"; exit 0; fi ;;
      ready) [ -z "$WORKER" ] || { unplace && at back && say "nothing was changed yet: the old start script is back" || stop "cannot put $WORKER back"; exit 0; } ;;
    esac
    case $s in ready|copying|changing|starting) [ -z "$WORKER" ] && ! held go || stop "the install is at work: wait until it waits for keep, or goes back by itself" ;; esac
    # the start script in place says whose it is. A newer install's does not look at this one: the word would stand here unseen,
    # and take this one back too when the newer one goes back
    top=; [ -z "$WORKER" ] || top=$(sed -n 's/^state() { cat \(.*\)\/state 2>.*/\1/p' "$WORKER" 2>/dev/null)
    [ -z "$top" ] || [ "$(plain "$top")" = "$BACKUP" ] || stop "a newer install stands on this one ($top): take that one back first. Nothing changed"
    put "$BACKUP/tries" 0; at undoing || stop "cannot write in $BACKUP"
    if [ -n "$WORKER" ]; then say "the start script takes it back within some seconds, and the link ends with the daemon. What ran since the install goes to $BACKUP/failed. Its lines: $log"; exit 0; fi
    say "this puts the daemon home back as it was at the install: what ran on it since is moved to $BACKUP/failed"
    begin; say "it goes on apart from this terminal, which may close now. Its lines: $log" ;;
esac
