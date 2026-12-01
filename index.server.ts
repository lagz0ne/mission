// The server side of the plugin: the agent tools of the mission commands, for the agents of the projects in the config file.
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { runCheckProcess } from "./server/core/check.ts";
import { type Config, configPath, loadConfig } from "./server/core/config.ts";
import type { PaseoPort } from "./server/core/port.ts";
import { runTool, TOOLS } from "./server/tools.ts";

/** An agent belongs to the mission tools when its folder is a project of the config file, or inside one. */
export const inProject = (cfg: Config, cwd: string): boolean => Object.values(cfg.projects).some((d) => cwd === d || cwd.startsWith(d.endsWith("/") ? d : d + "/"));

export default function contribute(server: PluginServerContext) {
  const env = process.env;
  // read at each use: a change of the config file needs no reload of the plugin
  const config = (): Config => loadConfig(env);
  // The connection to the daemon, made at the first tool call that needs Paseo. Its code is large (the checks of each
  // message of the daemon), so it loads then, not when the plugin starts.
  let link: Promise<{ port: PaseoPort; close(): void | Promise<void> }> | null = null;
  const paseo = async (): Promise<PaseoPort> => {
    link ??= import("./server/daemon-port.ts").then((m) => m.daemonPort(config(), env));
    try { return (await link).port; } catch (err) { link = null; throw err; }
  };
  const drop = (): void => { const old = link; link = null; void old?.then((l) => l.close()).catch(() => {}); };

  const tools = TOOLS.map((spec) => defineAgentTool({
    name: spec.name, description: spec.description, input: spec.input,
    async execute(input, { agent }) {
      try { return await runTool(spec, input, agent.id, { cfg: config(), check: runCheckProcess, paseo }); }
      catch (err) {
        drop();  // the next call makes a new connection
        return { isError: true, text: `mission: ${(err as Error).message}\n` };
      }
    },
  }));

  // This hook waits: Paseo opens no agent until it returns. So it never throws, and an agent that is not in a
  // project of the config file passes through unchanged.
  const off = server.addHook("agent.open.before", async ({ request }) => {
    try {
      if (request.purpose !== "interactive" || !inProject(config(), request.cwd)) return;
      return { ...request, tools: [...request.tools, ...tools] };
    } catch (err) {
      console.error(`mission: agent.open.before left the agent unchanged: ${(err as Error).message}`);
      return;
    }
  });

  try {
    const n = Object.keys(config().projects).length;
    if (n === 0) console.warn(`mission: no project in the config file ${configPath(env)}: no agent gets the tools`);
    else console.log(`mission: ${TOOLS.length} tools for the agents of ${n} project${n === 1 ? "" : "s"}`);
  } catch (err) { console.error(`mission: ${(err as Error).message}`); }
  return () => { off(); drop(); };
}
