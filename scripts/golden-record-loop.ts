#!/usr/bin/env bun
// golden-record-loop: runs the cases of test/loop-cases.ts with the Tinker app and saves what it prints and writes, in
// test/golden-loop/. Steps marked bash: true also run with the bash CLI (MISSION_BASH_BIN, default ~/.local/bin; it takes
// mission.bash there when it exists); it stops when the two differ. Read each new golden file by hand before a commit.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { bashEnv, prepareBash } from "../test/bash-world.ts";
import { delta } from "../test/golden-delta.ts";
import { loopCases } from "../test/loop-cases.ts";
import { runApp } from "../test/tinker/run-app.ts";
import { buildWorld, changes, fixtures, GOLDEN_ROOT, NOW, ROOT, settle, snapshot, STATE } from "../test/world.ts";

export const GOLDEN_LOOP = join(import.meta.dir, "..", "test", "golden-loop");
const BIN = process.env.MISSION_BASH_BIN ?? join(homedir(), ".local", "bin");
const only = process.argv[2];

if (!only) rmSync(GOLDEN_LOOP, { recursive: true, force: true });
mkdirSync(GOLDEN_LOOP, { recursive: true });
let n = 0, bad = 0;
for (const c of loopCases(fixtures())) {
  if (only && !c.name.includes(only)) continue;
  buildWorld(); prepareBash(BIN);
  c.prep?.();
  if (c.setup) { const st = JSON.parse(readFileSync(STATE, "utf8")); c.setup(st); writeFileSync(STATE, JSON.stringify(st, null, 1)); }
  const before = snapshot(ROOT + "/ledgers");
  const steps = [];
  for (const st of c.steps) {
    const now = st.env?.FAKE_EPOCH ? Number(st.env.FAKE_EPOCH) * 1000 : NOW;
    const r = await runApp(st, now);
    settle(); n++;
    if (st.bash) {
      const env = bashEnv({ ...(st.agent ? { PASEO_AGENT_ID: st.agent } : {}), ...(st.env ?? {}) });
      const pre = snapshot(ROOT + "/ledgers");
      const q = spawnSync("bash", [join(ROOT, "bash", "mission"), ...st.argv], { env, encoding: "utf8", cwd: st.cwd ?? ROOT });
      settle();
      if (Object.keys(changes(pre, snapshot(ROOT + "/ledgers"))).length > 0) throw new Error(`${c.name}: mission ${st.argv.join(" ")}: bash wrote; a bash step may only read`);
      if (delta(q.stdout) !== r.stdout || q.status !== r.code) {
        bad++;
        console.log(`${c.name}: mission ${st.argv.join(" ")}: bash prints something else\n--- bash (${q.status})\n${q.stdout}${q.stderr}--- app (${r.code})\n${r.stdout}${r.stderr}`);
      }
    }
    steps.push({ ...st, stdout: r.stdout, stderr: r.stderr, code: r.code });
  }
  const out = { name: c.name, steps, wrote: changes(before, snapshot(ROOT + "/ledgers")), paseo: JSON.parse(readFileSync(STATE, "utf8")).calls };
  // the golden file holds the world's fixed path (GOLDEN_ROOT), not this run's
  writeFileSync(join(GOLDEN_LOOP, c.name.replace(/[^a-z0-9.-]+/gi, "_") + ".json"), (JSON.stringify(out, null, 1) + "\n").split(ROOT).join(GOLDEN_ROOT));
  console.log(`${c.name}: ${steps.length} steps`);
}
console.log(`recorded ${n} steps${bad ? `, ${bad} differ from bash` : ""}`);
if (bad) process.exit(1);
