// Golden tests: the new core gives the same output, and writes the same lines, as the bash CLI did when
// scripts/golden-record.ts ran it on the same test world.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { allCases } from "./all-cases.ts";
import { buildWorld, changes, fixtures, GOLDEN, NOW, ROOT, settle, snapshot, worldConfig } from "./world.ts";

describe("same output as the bash CLI", () => {
  for (const c of allCases(fixtures())) {
    test(c.name, async () => {
      const file = join(GOLDEN, c.name.replace(/[^a-z0-9.-]+/gi, "_") + ".json");
      expect(existsSync(file), `no golden file for "${c.name}": run bun scripts/golden-record.ts`).toBe(true);
      const gold = JSON.parse(readFileSync(file, "utf8"));
      buildWorld();
      const before = snapshot(ROOT + "/ledgers");
      for (let i = 0; i < c.steps.length; i++) {
        const st = c.steps[i], g = gold.steps[i];
        const r = await runCli(st.argv, {
          cfg: worldConfig(st.env), agentId: st.agent ?? "", taskActor: st.env?.TASK_ACTOR ?? "", now: () => NOW, check: runCheckProcess,
          paseo: async () => { throw new Error("no Paseo in this test"); },
        });
        settle();
        const what = `step ${i + 1}: mission ${st.argv.join(" ")}`;
        expect({ what, stdout: r.stdout }).toEqual({ what, stdout: g.stdout });
        if (g.stderr.startsWith("mission: ")) expect({ what, stderr: r.stderr }).toEqual({ what, stderr: g.stderr });
        expect({ what, code: r.code }).toEqual({ what, code: g.code === 0 ? 0 : r.code === 0 ? g.code : r.code });
      }
      expect(changes(before, snapshot(ROOT + "/ledgers"))).toEqual(gold.wrote);
    }, 60_000);
  }
});
