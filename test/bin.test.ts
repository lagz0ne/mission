// The bin gives the same output as the bash CLI: the golden cases again, through the real command line.
// The cases that talk to Paseo are not here: the bin has no made-up Paseo. scripts/live-compare.ts compares those
// with the bash CLI on a machine that has both.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { coreCases } from "./cases.ts";
import { noAge, questioned, withCheckFolders } from "./golden-delta.ts";
import { buildWorld, changes, fixtures, GOLDEN, NOW, ROOT, readGold, settle, snapshot } from "./world.ts";

const BIN = join(import.meta.dir, "..", "bin", "mission");

describe("the bin gives the same output as the bash CLI", () => {
  for (const c of coreCases(fixtures())) {
    test(c.name, () => {
      const gold = withCheckFolders(readGold(join(GOLDEN, c.name.replace(/[^a-z0-9.-]+/gi, "_") + ".json")));
      buildWorld();
      const before = snapshot(ROOT + "/ledgers");
      c.steps.forEach((st, i) => {
        const g = gold.steps[i];
        const r = spawnSync(BIN, st.argv, { encoding: "utf8", cwd: ROOT, env: {
          PATH: process.env.PATH ?? "", HOME: join(ROOT, "home"), MISSION_CONFIG: join(ROOT, "config.json"), MISSION_NOW: String(NOW / 1000), MISSION_HUMAN: "1",
          ...(st.agent ? { PASEO_AGENT_ID: st.agent } : {}), ...(st.env ?? {}),
        } });
        settle();
        const what = `step ${i + 1}: mission ${st.argv.join(" ")}`;
        // leg six (the human's yes 12-08): the question rule, and the age of an ask that the bash CLI did not print
        expect({ what, stdout: noAge(r.stdout) }).toEqual({ what, stdout: questioned(g.stdout, st.argv) });
        if (g.stderr.startsWith("mission: ")) expect({ what, stderr: r.stderr }).toEqual({ what, stderr: g.stderr });
        expect({ what, code: r.status === 0 ? 0 : 1 }).toEqual({ what, code: g.code === 0 ? 0 : 1 });
      });
      expect(changes(before, snapshot(ROOT + "/ledgers"))).toEqual(Object.fromEntries(Object.entries(gold.wrote).map(([k, v]) => [k, questioned(v as string)])));
    }, 120_000);
  }
});
