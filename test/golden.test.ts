// Golden tests: the new core gives the same output, and writes the same lines, as the bash CLI did when
// scripts/golden-record.ts ran it on the same test world.
import { describe, test } from "bun:test";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { allCases } from "./all-cases.ts";
import { fakePort } from "./fake-paseo.ts";
import { questioned } from "./golden-delta.ts";
import { checkCase } from "./golden-run.ts";
import { fixtures, ROOT, STATE, worldConfig } from "./world.ts";

describe("same output as the bash CLI", () => {
  for (const c of allCases(fixtures())) {
    test(c.name, () => checkCase(c, (st, now) => runCli(st.argv, {
      cfg: worldConfig(st.env), cwd: st.cwd ?? ROOT, agentId: st.agent ?? "", taskActor: st.env?.TASK_ACTOR ?? "", now: () => now, check: runCheckProcess,
      paseo: async () => fakePort(STATE, now),
    }), { delta: questioned }), 60_000);
  }
});
