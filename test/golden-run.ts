// Runs one golden case: each step through "exec", against what the bash CLI printed, wrote and asked of Paseo.
import { expect } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Case, Step } from "./cases.ts";
import { loadState } from "./fake-paseo.ts";
import { buildWorld, changes, GOLDEN, NOW, ROOT, settle, snapshot, STATE } from "./world.ts";

export interface Ran { stdout: string; stderr: string; code: number }

export async function checkCase(c: Case, exec: (st: Step, now: number) => Promise<Ran>): Promise<void> {
  const file = join(GOLDEN, c.name.replace(/[^a-z0-9.-]+/gi, "_") + ".json");
  expect(existsSync(file), `no golden file for "${c.name}": run bun scripts/golden-record.ts`).toBe(true);
  const gold = JSON.parse(readFileSync(file, "utf8"));
  buildWorld();
  c.prep?.();
  if (c.setup) { const st = loadState(STATE); c.setup(st); writeFileSync(STATE, JSON.stringify(st, null, 1)); }
  const before = snapshot(ROOT + "/ledgers");
  for (let i = 0; i < c.steps.length; i++) {
    const st = c.steps[i], g = gold.steps[i], now = st.env?.FAKE_EPOCH ? Number(st.env.FAKE_EPOCH) * 1000 : NOW;
    const r = await exec(st, now);
    settle();
    const what = `step ${i + 1}: mission ${st.argv.join(" ")}`;
    expect({ what, stdout: r.stdout }).toEqual({ what, stdout: g.stdout });
    // bash says a missing argument in its own words ("<file>: line 12: 2: give ..."); the new tools say it as "mission: give ..."
    // and "find" says that a project has no ledger folder yet; the new tools say nothing there
    const said = g.stderr.split("\n").filter((l: string) => !l.startsWith("find: ")).join("\n");
    if (!/\/bash\/mission: line \d+: /.test(g.stderr)) expect({ what, stderr: r.stderr }).toEqual({ what, stderr: said });
    expect({ what, code: r.code }).toEqual({ what, code: g.code });
  }
  expect(changes(before, snapshot(ROOT + "/ledgers"))).toEqual(gold.wrote);
  expect(loadState(STATE).calls).toEqual(gold.paseo);
}
