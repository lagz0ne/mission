// The bash tools in the test world, for the scripts that record golden files: the bash CLI with the projects of the
// world, a "date" and a "jq" with a fixed clock, and the made-up Paseo. The bash tools are not in this repo.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prepareBashPaseo } from "./bash-paseo.ts";
import { NOW, PROJECTS, ROOT } from "./world.ts";

const DATE = `#!/bin/bash
# date with a fixed clock: FAKE_EPOCH. "-r <file>" still reads the file.
real=/usr/bin/date; off=0; a=()
for x in "$@"; do [ "$x" = "-r" ] && exec $real "$@"; done
while [ $# -gt 0 ]; do case "$1" in
  -d) n="\${2%% *}"; u="\${2#* }"; case "$u" in hour*) off=$((n * 3600)) ;; second*) off=$n ;; minute*) off=$((n * 60)) ;; day*) off=$((n * 86400)) ;; *) echo "date shim: $2" >&2; exit 2 ;; esac; shift 2 ;;
  *) a+=("$1"); shift ;; esac; done
exec $real -d "@$((FAKE_EPOCH + off))" "\${a[@]}"
`;
const JQ = `#!/bin/bash
# jq with a fixed clock: "now" is FAKE_EPOCH.
real=/usr/bin/jq; a=(); seen=0
while [ $# -gt 0 ]; do case "$1" in
  --arg|--argjson|--slurpfile|--rawfile) a+=("$1" "$2" "$3"); shift 3 ;;
  -*) a+=("$1"); shift ;;
  *) if [ $seen = 0 ]; then a+=("def now: $FAKE_EPOCH; $1"); seen=1; else a+=("$1"); fi; shift ;; esac; done
exec $real "\${a[@]}"
`;
/** Puts the bash tools of the folder "bin" into the world. Call it after buildWorld(). */
export function prepareBash(bin: string): void {
  // one line of the CLI is changed in the copy that runs: the list of projects, which the plugin reads from its config file.
  // After the switch to the binary, the bash CLI is kept as mission.bash.
  const src = readFileSync(join(bin, existsSync(join(bin, "mission.bash")) ? "mission.bash" : "mission"), "utf8");
  const patched = src.replace(/declare -A DIR=\([^)]*\)/, `declare -A DIR=(${PROJECTS.map((p) => `[${p}]="${ROOT}/proj/${p}"`).join(" ")})`);
  if (patched === src) throw new Error("the list of projects was not found in the bash CLI");
  const put = (f: string, text: string) => { mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, text); chmodSync(f, 0o755); };
  put(join(ROOT, "bash", "mission"), patched);
  put(join(ROOT, "shims", "date"), DATE);
  put(join(ROOT, "shims", "jq"), JQ);
  prepareBashPaseo(bin);
}
/** The environment the bash tools run with in the world. */
export const bashEnv = (more: Record<string, string> = {}): Record<string, string> => ({
  NODE_NO_WARNINGS: "1", HOME: join(ROOT, "home"), PATH: `${ROOT}/shims:/usr/local/bin:/usr/bin:/bin`, MISSION_LEDGER_DIR: join(ROOT, "ledgers"), FAKE_EPOCH: String(NOW / 1000), LC_ALL: "en_US.UTF-8", ...more,
});
