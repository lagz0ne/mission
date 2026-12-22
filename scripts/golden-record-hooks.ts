#!/usr/bin/env bun
// golden-record-hooks: runs the cases of test/hook-cases.ts with the bash lead hooks (lead-budget.mjs, lead-ledger.sh,
// mission-guard.sh) and saves what they print, in test/golden-hooks.json.
// It needs the bash tools on this machine (MISSION_BASH_BIN, default ~/.local/bin). They are not in this repo.
// The hooks run in the test world: their home is the home of the world, and "mission" there is the bash CLI of the world.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { bashEnv, prepareBash } from "../test/bash-world.ts";
import { hookCases } from "../test/hook-cases.ts";
import { buildWorld, fixtures, GOLDEN_ROOT, ROOT } from "../test/world.ts";

const BIN = process.env.MISSION_BASH_BIN ?? join(homedir(), ".local", "bin");
const HOOKS_GOLDEN = join(import.meta.dir, "..", "test", "golden-hooks.json");
const LOG = join(ROOT, "home", ".cache", "lead-budget", "road-nudge.log");

buildWorld(); prepareBash(BIN);
const local = join(ROOT, "home", ".local");
writeFileSync(join(local, "bin", "mission"), `#!/bin/bash\nexec bash ${ROOT}/bash/mission "$@"\n`); chmodSync(join(local, "bin", "mission"), 0o755);
for (const f of ["lead-ledger.sh", "mission-guard.sh"]) { copyFileSync(join(BIN, f), join(local, "bin", f)); chmodSync(join(local, "bin", f), 0o755); }
// the Stop hook reads the ledgers from the home of the user
mkdirSync(join(local, "share"), { recursive: true });
symlinkSync(join(ROOT, "ledgers"), join(local, "share", "mission"));

const CMD: Record<string, string[]> = { stop: ["node", join(local, "bin", "lead-budget.mjs")], "session-start": ["bash", join(local, "bin", "lead-ledger.sh")], guard: ["bash", join(local, "bin", "mission-guard.sh")] };
const out = hookCases(fixtures()).map((c) => {
  rmSync(LOG, { force: true });
  const [cmd, ...args] = CMD[c.hook];
  const r = spawnSync(cmd, args, { input: c.stdin, encoding: "utf8", cwd: ROOT, env: bashEnv(c.agent ? { PASEO_AGENT_ID: c.agent } : {}) });
  // the line of the log starts with the time of the run: leave it out
  let log = "";
  try { log = readFileSync(LOG, "utf8").replace(/^\S+ /gm, ""); } catch { /* no nudge */ }
  console.log(`${c.name}: exit ${r.status}, ${r.stdout.length} chars`);
  return { ...c, stdout: r.stdout, code: r.status, ...(c.hook === "stop" ? { log } : {}) };
});
// the golden file holds the world's fixed path (GOLDEN_ROOT), not this run's
writeFileSync(HOOKS_GOLDEN, (JSON.stringify(out, null, 1) + "\n").split(ROOT).join(GOLDEN_ROOT));
console.log(`recorded ${out.length} cases`);
