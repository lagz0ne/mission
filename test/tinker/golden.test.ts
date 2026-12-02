// Golden tests of the Tinker app: each case runs through a real scope, as cmds/mission.ts runs a command, with a test
// clock, the disk of the test world and the made-up Paseo. The output and the writes must be those of the bash CLI.
import { describe, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { disk } from "../../cmds/host.ts";
import { type Opener, paseoLink } from "../../cmds/link.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host, PaseoPort } from "../../src/mission/types.ts";
import { allCases } from "../all-cases.ts";
import { fakePort } from "../fake-paseo.ts";
import { checkCase } from "../golden-run.ts";
import { fixtures, ROOT, STATE, worldConfig } from "../world.ts";

const only = process.env.GOLDEN_ONLY;
describe("the Tinker app gives the output of the bash CLI", () => {
  for (const c of allCases(fixtures())) {
    if (only && !c.name.includes(only)) continue;
    test(c.name, () => checkCase(c, async (st, now) => {
      const said = { out: "", err: "" };
      const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (l) => { said.out += l + "\n"; }, err: (t) => { said.err += t; } }) });
      const port: PaseoPort = fakePort(STATE, now);
      const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
      const app = mission({ cfg: { ...worldConfig(st.env), cacheDir: `${ROOT}/cache` }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
      const live = await createScope({ clock: makeTestClock({ now }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
      const code = await live.run(app.main, { input: { argv: st.argv, agentId: st.agent ?? "", taskActor: st.env?.TASK_ACTOR ?? "", cwd: st.cwd ?? ROOT } });
      await live.close();
      return { stdout: said.out, stderr: said.err, code };
    }), 60_000);
  }
});
