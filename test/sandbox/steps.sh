#!/usr/bin/env bash
# The README steps of a new machine, one by one, in the sandbox (test/sandbox/Containerfile). Each step prints
# "== <step>", its output, then "-> exit <code>"; a failed step does not stop the run. scripts/sandbox.ts reads it.
set -u
cd "$HOME/mission" || exit 99
# the server version README.md pins: the client's (test/readme.test.ts holds the README to it)
PIN="$(sed -n 's/.*"@getpaseo\/client": "\([^"]*\)".*/\1/p' package.json)"
step() { local name="$1"; shift; echo "== $name"; timeout 900 "$@" 2>&1; echo "-> exit $?"; }

echo "== tools"; for t in git bash timeout bun node npm systemd-run; do printf '%s: ' "$t"; command -v "$t" || echo missing; done
node --version 2>/dev/null; bun --version 2>/dev/null; echo "-> exit 0"

step checkout bash -c 'git init -q && git add -A && git -c user.email=sandbox@example.invalid -c user.name=sandbox commit -qm sandbox && git log --oneline -1'
# README "Set up a new machine"
step bun-install bun install
step build bun run build
step setup bun bin/mission-setup.ts
step cp-bin cp dist/mission "$HOME/.local/bin/mission"
step doctor-gap-no-config mission doctor
step project bash -c 'mkdir -p ~/demo && cd ~/demo && git init -q && echo demo && pwd'
step config bash -c 'mkdir -p ~/.config/mission && printf "%s\n" "{" "  \"projects\": { \"demo\": \"~/demo\" }" "}" > ~/.config/mission/config.json && cat ~/.config/mission/config.json'
step doctor-gap-no-daemon mission doctor
step status-gap-no-daemon mission status
# README "Mission's own daemon", first with the steps a reader may get wrong: the gaps the doctor should name
own() { printf '{ "projects": { "demo": "~/demo" }, "daemon": "own", "self": "~/.local/bin/mission"%s }\n' "$1" > ~/.config/mission/config.json; }
step config-gap-own-only bash -c "$(declare -f own); own ''; cat ~/.config/mission/config.json"
step doctor-gap-no-server mission doctor
step start-gap-no-server mission daemon start
step server-install npm install --prefix "$HOME/.local/share/mission-daemon/server" "@getpaseo/server@$PIN"
step doctor-gap-not-started mission doctor
step start-gap-no-systemd mission daemon start
step stop-gap-after mission daemon stop
step config-own bash -c 'printf "%s\n" "{" "  \"projects\": { \"demo\": \"~/demo\" }," "  \"daemon\": \"own\"," "  \"daemonUnit\": \"\"," "  \"self\": \"~/.local/bin/mission\"" "}" > ~/.config/mission/config.json && cat ~/.config/mission/config.json'
step daemon-start mission daemon start
step daemon-status mission daemon status
step doctor mission doctor
step status mission status
step daemon-stop mission daemon stop
echo "== end"
