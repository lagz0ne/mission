#!/usr/bin/env bun
// mission: the command line of the mission tools. It runs the same core as the plugin.
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { loadConfig } from "../server/core/config.ts";

const env = process.env;
// MISSION_NOW (seconds since 1970) fixes the clock. It is for tests.
const fixed = env.MISSION_NOW ? Number(env.MISSION_NOW) * 1000 : 0;
let close = async (): Promise<void> => {};
let code = 1;
try {
  const cfg = loadConfig(env);
  const r = await runCli(process.argv.slice(2), {
    cfg, agentId: env.PASEO_AGENT_ID ?? "", taskActor: env.TASK_ACTOR ?? "", now: fixed ? () => fixed : undefined,
    check: runCheckProcess,
    // only a command that needs Paseo pays for the connection
    // and the running plugin, when there is one, has the connection already (MISSION_SOCKET=off: do not ask it)
    paseo: async () => {
      if (cfg.socket !== "off") {
        try { const s = await (await import("../server/socket.ts")).socketPort(cfg.socket); close = s.close; return s.port; } catch { /* no plugin runs: an own connection */ }
      }
      const d = await (await import("../server/daemon-port.ts")).daemonPort(cfg, env); close = d.close; return d.port;
    },
    onOut: (t) => process.stdout.write(t), onErr: (t) => process.stderr.write(t),
  });
  code = r.code;
} catch (err) {
  process.stderr.write(`mission: ${(err as Error).message}\n`);
}
await close();
process.exit(code);
