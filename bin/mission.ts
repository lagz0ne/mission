#!/usr/bin/env bun
// mission: the command line of the mission tools. It runs the same core as the plugin.
// A command that only reads goes to the running plugin, which has the core loaded and a connection to the daemon.
// Each other command, and each command when no plugin answers, runs here.
import { loadConfig } from "../server/core/config.ts";
import { readsOnly, type SocketClient, socketPort } from "../server/socket.ts";

const env = process.env, argv = process.argv.slice(2);
let close = async (): Promise<void> => {};
let code = 1;
try {
  const cfg = loadConfig(env);
  // MISSION_NOW (seconds since 1970) fixes the clock. It is for tests. MISSION_SOCKET=off: do not ask the plugin.
  const fixed = env.MISSION_NOW ? Number(env.MISSION_NOW) * 1000 : 0;
  let plugin: SocketClient | null = null;
  const ask = async (): Promise<SocketClient | null> => {
    if (plugin || cfg.socket === "off") return plugin;
    try { plugin = await socketPort(cfg.socket); close = plugin.close; } catch { /* no plugin runs */ }
    return plugin;
  };
  let wrote = false, done = false;
  const out = (t: string): void => { wrote = true; process.stdout.write(t); }, err = (t: string): void => { wrote = true; process.stderr.write(t); };
  if (!fixed && readsOnly(argv) && (await ask())) {
    try { code = await plugin!.run({ argv, cfg, agentId: env.PASEO_AGENT_ID ?? "", taskActor: env.TASK_ACTOR ?? "" }, out, err); done = true; }
    catch (e) { if (wrote) throw e; /* the plugin did not take it and printed nothing: run it here */ }
  }
  if (!done) {
    const [{ runCli }, { runCheckProcess }] = await Promise.all([import("../server/core/cli.ts"), import("../server/core/check.ts")]);
    const r = await runCli(argv, {
      cfg, agentId: env.PASEO_AGENT_ID ?? "", taskActor: env.TASK_ACTOR ?? "", now: fixed ? () => fixed : undefined,
      check: runCheckProcess,
      // only a command that needs Paseo pays for a connection; the running plugin, when there is one, has it already
      paseo: async () => {
        const p = await ask();
        if (p) return p.port;
        const d = await (await import("../server/daemon-port.ts")).daemonPort(cfg, env); close = d.close; return d.port;
      },
      onOut: out, onErr: err,
    });
    code = r.code;
  }
} catch (e) {
  process.stderr.write(`mission: ${(e as Error).message}\n`);
}
await close();
process.exit(code);
