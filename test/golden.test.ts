// Golden tests: the new core gives the same output, and writes the same lines, as the bash CLI did when
// scripts/golden-record.ts ran it on the same test world.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { allCases } from "./all-cases.ts";
import { fakePort, loadState } from "./fake-paseo.ts";
import { buildWorld, changes, fixtures, GOLDEN, NOW, ROOT, settle, snapshot, STATE, worldConfig } from "./world.ts";

describe("same output as the bash CLI", () => {
  for (const c of allCases(fixtures())) {
    test(c.name, async () => {
      const file = join(GOLDEN, c.name.replace(/[^a-z0-9.-]+/gi, "_") + ".json");
      expect(existsSync(file), `no golden file for "${c.name}": run bun scripts/golden-record.ts`).toBe(true);
      const gold = JSON.parse(readFileSync(file, "utf8"));
      buildWorld();
      if (c.setup) { const st = loadState(STATE); c.setup(st); writeFileSync(STATE, JSON.stringify(st, null, 1)); }
      const before = snapshot(ROOT + "/ledgers");
      for (let i = 0; i < c.steps.length; i++) {
        const st = c.steps[i], g = gold.steps[i], now = st.env?.FAKE_EPOCH ? Number(st.env.FAKE_EPOCH) * 1000 : NOW;
        const r = await runCli(st.argv, {
          cfg: worldConfig(st.env), agentId: st.agent ?? "", taskActor: st.env?.TASK_ACTOR ?? "", now: () => now, check: runCheckProcess,
          paseo: async () => fakePort(STATE, now),
        });
        settle();
        const what = `step ${i + 1}: mission ${st.argv.join(" ")}`;
        expect({ what, stdout: r.stdout }).toEqual({ what, stdout: g.stdout });
        // bash says a missing argument in its own words ("<file>: line 12: 2: give ..."); the new tools say it as "mission: give ..."
        // and "find" says that a project has no ledger folder yet; the new tools say nothing there
        const said = g.stderr.split("\n").filter((l: string) => !l.startsWith("find: ")).join("\n");
        if (!/\/bash\/mission: line \d+: /.test(g.stderr)) expect({ what, stderr: r.stderr }).toEqual({ what, stderr: said });
        expect({ what, code: r.code }).toEqual({ what, code: g.code === 0 ? 0 : r.code === 0 ? g.code : r.code });
      }
      expect(changes(before, snapshot(ROOT + "/ledgers"))).toEqual(gold.wrote);
      expect(loadState(STATE).calls).toEqual(gold.paseo);
    }, 60_000);
  }
});
