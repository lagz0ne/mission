#!/usr/bin/env bun
// mission: the command line of the mission tools. It runs the same core as the plugin.
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { loadConfig } from "../server/core/config.ts";

const env = process.env;
// MISSION_NOW (seconds since 1970) fixes the clock. It is for tests.
const fixed = env.MISSION_NOW ? Number(env.MISSION_NOW) * 1000 : 0;
const r = await runCli(process.argv.slice(2), {
  cfg: loadConfig(env), agentId: env.PASEO_AGENT_ID ?? "", taskActor: env.TASK_ACTOR ?? "", now: fixed ? () => fixed : undefined,
  check: runCheckProcess,
  paseo: async () => { throw new Error("no way to reach Paseo yet"); },
  onOut: (t) => process.stdout.write(t), onErr: (t) => process.stderr.write(t),
});
process.exitCode = r.code;
