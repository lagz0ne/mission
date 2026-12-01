#!/usr/bin/env bun
// golden-record: runs the cases with the bash CLI and saves what it prints and writes, in test/golden/.
// It needs the bash tools on this machine (MISSION_BASH_BIN, default ~/.local/bin). They are not in this repo.
// The bash CLI runs in the test world, with a fixed clock: "date" and "jq" on its PATH are small shims.
// One line of the CLI is changed in the copy that runs: the list of projects, which the plugin reads from its config file.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { allCases } from "../test/all-cases.ts";
import { buildWorld, changes, fixtures, GOLDEN, NOW, PROJECTS, ROOT, settle, snapshot, STATE } from "../test/world.ts";
import { prepareBashPaseo } from "../test/bash-paseo.ts";

const BIN = process.env.MISSION_BASH_BIN ?? join(homedir(), ".local", "bin");
const only = process.argv[2];
const src = readFileSync(join(BIN, "mission"), "utf8");
const patched = src.replace(/declare -A DIR=\([^)]*\)/, `declare -A DIR=(${PROJECTS.map((p) => `[${p}]="${ROOT}/proj/${p}"`).join(" ")})`);
if (patched === src) throw new Error("the list of projects was not found in the bash CLI");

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
function prepareBash(): void {
  const put = (f: string, text: string) => { mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, text); chmodSync(f, 0o755); };
  put(join(ROOT, "bash", "mission"), patched);
  put(join(ROOT, "shims", "date"), DATE);
  put(join(ROOT, "shims", "jq"), JQ);
  prepareBashPaseo(BIN);
}

if (!only) rmSync(GOLDEN, { recursive: true, force: true });
mkdirSync(GOLDEN, { recursive: true });
let n = 0;
for (const c of allCases(fixtures())) {
  if (only && !c.name.includes(only)) continue;
  buildWorld(); prepareBash();
  if (c.setup) { const st = JSON.parse(readFileSync(STATE, "utf8")); c.setup(st); writeFileSync(STATE, JSON.stringify(st, null, 1)); }
  const before = snapshot(ROOT + "/ledgers");
  const steps = c.steps.map((st) => {
    const env: Record<string, string> = {
      NODE_NO_WARNINGS: "1", HOME: join(ROOT, "home"), PATH: `${ROOT}/shims:/usr/local/bin:/usr/bin:/bin`, MISSION_LEDGER_DIR: join(ROOT, "ledgers"), FAKE_EPOCH: String(NOW / 1000), LC_ALL: "en_US.UTF-8",
      ...(st.agent ? { PASEO_AGENT_ID: st.agent } : {}), ...(st.env ?? {}),
    };
    const r = spawnSync("bash", [join(ROOT, "bash", "mission"), ...st.argv], { env, encoding: "utf8", cwd: ROOT });
    n++; settle();
    return { ...st, stdout: r.stdout, stderr: r.stderr, code: r.status };
  });
  const out = { name: c.name, steps, wrote: changes(before, snapshot(ROOT + "/ledgers")), paseo: readCalls() };
  writeFileSync(join(GOLDEN, c.name.replace(/[^a-z0-9.-]+/gi, "_") + ".json"), JSON.stringify(out, null, 1) + "\n");
  console.log(`${c.name}: ${steps.length} steps`);
}
function readCalls(): unknown[] { return JSON.parse(readFileSync(STATE, "utf8")).calls; }
console.log(`recorded ${n} steps`);
