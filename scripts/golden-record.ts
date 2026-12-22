#!/usr/bin/env bun
// golden-record: runs the cases with the bash CLI and saves what it prints and writes, in test/golden/.
// It needs the bash tools on this machine (MISSION_BASH_BIN, default ~/.local/bin). They are not in this repo.
// The bash CLI runs in the test world, with a fixed clock: "date" and "jq" on its PATH are small shims.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { allCases } from "../test/all-cases.ts";
import { bashEnv, prepareBash } from "../test/bash-world.ts";
import { buildWorld, changes, fixtures, GOLDEN, GOLDEN_ROOT, ROOT, settle, snapshot, STATE } from "../test/world.ts";

const BIN = process.env.MISSION_BASH_BIN ?? join(homedir(), ".local", "bin");
const only = process.argv[2];


if (!only) rmSync(GOLDEN, { recursive: true, force: true });
mkdirSync(GOLDEN, { recursive: true });
let n = 0;
for (const c of allCases(fixtures())) {
  if (only && !c.name.includes(only)) continue;
  buildWorld(); prepareBash(BIN);
  c.prep?.();
  if (c.setup) { const st = JSON.parse(readFileSync(STATE, "utf8")); c.setup(st); writeFileSync(STATE, JSON.stringify(st, null, 1)); }
  const before = snapshot(ROOT + "/ledgers");
  const steps = c.steps.map((st) => {
    const env = bashEnv({ ...(st.agent ? { PASEO_AGENT_ID: st.agent } : {}), ...(st.env ?? {}) });
    const r = spawnSync("bash", [join(ROOT, "bash", "mission"), ...st.argv], { env, encoding: "utf8", cwd: st.cwd ?? ROOT });
    n++; settle();
    return { ...st, stdout: r.stdout, stderr: r.stderr, code: r.status };
  });
  const out = { name: c.name, steps, wrote: changes(before, snapshot(ROOT + "/ledgers")), paseo: readCalls() };
  // the golden file holds the world's fixed path (GOLDEN_ROOT), not this run's
  writeFileSync(join(GOLDEN, c.name.replace(/[^a-z0-9.-]+/gi, "_") + ".json"), (JSON.stringify(out, null, 1) + "\n").split(ROOT).join(GOLDEN_ROOT));
  console.log(`${c.name}: ${steps.length} steps`);
}
function readCalls(): unknown[] { return JSON.parse(readFileSync(STATE, "utf8")).calls; }
console.log(`recorded ${n} steps`);
