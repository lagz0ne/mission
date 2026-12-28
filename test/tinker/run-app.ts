// Runs one step of a golden case through a real scope of the Tinker app, as cmds/mission.ts runs a command: a test
// clock, the disk of the test world and the made-up Paseo. Used by the golden tests and the recorder of new commands.
import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock, preset } from "@tinkered/core/testing";

import { disk } from "../../server/disk.ts";
import { commandSha } from "../../cmds/revision.ts";
import { type Opener, paseoLink } from "../../cmds/link.ts";
import { hostOf, ids } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host, PaseoPort } from "../../src/mission/types.ts";
import type { Step } from "../cases.ts";
import { fakePort } from "../fake-paseo.ts";
import type { Ran } from "../golden-run.ts";
import { ROOT, STATE, worldConfig } from "../world.ts";

/** opts.tty: the terminal as cmds/mission.ts gives it (false: no terminal and no MISSION_HUMAN); left out, none is given.
 *  opts.far: the mission of the token that a call from another host came with; doer: the call is a doer's there. */
export async function runApp(st: Step, now: number, opts: { tty?: boolean; far?: { mission: string; doer?: boolean } } = {}): Promise<Ran> {
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (l) => { said.out += l + "\n"; }, err: (t) => { said.err += t; } }) });
  const port: PaseoPort = fakePort(STATE, now);
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
  // the bin names itself and its config for a lead's MCP server (cmds/mission.ts); a test says it in MISSION_SELF
  const self = st.env?.MISSION_SELF ? { self: [st.env.MISSION_SELF], configFile: `${ROOT}/config.json` } : st.env?.SELF_WHY ? { self: [], selfWhy: st.env.SELF_WHY } : {};
  const app = mission({ cfg: { ...worldConfig(st.env), ...(st.argv.includes("--roles") ? { commandSha: commandSha() } : {}), cacheDir: `${ROOT}/cache`, ...(st.env?.PAST_HOME ? { pastHome: st.env.PAST_HOME } : {}), ...self }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  // a note's id from the step itself (its words, its agent, its time, the count in the step): the same each run
  let k = 0;
  const seed = [now, st.agent ?? "", ...st.argv].join("\u{0}"), step = (): string => { let h = 0; for (const ch of seed) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0; return `note-${h.toString(16)}-${k++}`; };
  const live = await createScope({ clock: makeTestClock({ now }), capsules: [exits({ file: process.env.TINKER_EXITS }), app], presets: [preset(ids, () => ({ next: step }))] }).ready;
  // tool: a step runs as the plugin's mission tool runs it (server/send-app.ts), as the bash CLI had no shell gate; the
  // gate of an agent's shell has its own test (test/tinker/levels.test.ts)
  const code = await live.run(app.main, { input: { argv: st.argv, agentId: st.agent ?? "", taskActor: st.env?.TASK_ACTOR ?? "", cwd: st.cwd ?? ROOT, tool: true, ...(opts.tty !== undefined ? { tty: opts.tty } : {}), ...(opts.far ? { remote: { mission: opts.far.mission, host: "far", name: "far" }, ...(opts.far.doer ? { farDoer: true } : {}) } : {}) } });
  await live.close();
  return { stdout: said.out, stderr: said.err, code };
}
