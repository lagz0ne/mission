// The server side of the plugin: the agent tools of the mission commands, for the agents of the projects in the config file,
// the lead hooks that Paseo can run, the view of the tab, and the socket that gives the bin its Paseo data. The environment comes in from the outside, so a test can start it.
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { runCheckProcess } from "./core/check.ts";
import { runCli } from "./core/cli.ts";
import { type Config, configPath, loadConfig } from "./core/config.ts";
import type { PaseoPort } from "./core/port.ts";
import { type Entry, lastText, leadHere, leadPrompt, roadNudgeHook } from "./lead-hooks.ts";
import { projectOf } from "./scope.ts";
import { loginEnv } from "./shell-env.ts";
import { type Runner, serveSocket } from "./socket.ts";
import { runTool, TOOLS } from "./tools.ts";
import { view } from "./view.ts";
import { missionView } from "../shared/contracts.ts";

type Link = { port: PaseoPort; close: () => Promise<void>; alive: () => boolean };

export function startPlugin(server: Pick<PluginServerContext, "addHook" | "handle">, env: Record<string, string | undefined>): () => void {
  // read at each use: a change of the config file needs no reload of the plugin
  const config = (): Config => loadConfig(env);

  // The connection to the daemon, made at the first call that needs Paseo. Its code is large (the checks of each
  // message of the daemon), so it loads then, not when the plugin starts. A connection that the client gave up
  // (it does not come back by itself) is replaced at the next call.
  let link: Promise<Link> | null = null;
  const paseo = async (): Promise<PaseoPort> => {
    for (let fresh = false; ; fresh = true) {
      const mine = (link ??= import("./daemon-port.ts").then((m) => m.daemonPort(config(), env)));
      let l: Link;
      try { l = await mine; } catch (err) { if (link === mine) link = null; throw err; }
      if (l.alive() || fresh) return l.port;
      if (link === mine) link = null;
      void l.close();
    }
  };
  const drop = (): void => { const old = link; link = null; void old?.then((l) => l.close()).catch(() => {}); };

  const tools = TOOLS.map((spec) => defineAgentTool({
    name: spec.name, description: spec.description, input: spec.input,
    async execute(input, { agent }) {
      // a check is a command of the user: it gets the environment of the login shell, and the id of the agent as in its own shell
      const check: typeof runCheckProcess = (dir, cmd, seconds) => runCheckProcess(dir, cmd, seconds, { ...loginEnv(), PASEO_HOME: config().paseoHome, PASEO_AGENT_ID: agent.id });
      try { return await runTool(spec, input, agent.id, { cfg: config(), check, paseo }); }
      catch (err) { return { isError: true, text: `mission: ${(err as Error).message}\n` }; }
    },
  }));

  // This hook waits: Paseo opens no agent until it returns. So it never throws, and an agent that is not in a
  // project of the config file passes through unchanged. A lead also gets its rules, in its system prompt.
  const off = server.addHook("agent.open.before", async ({ request }) => {
    try {
      const cfg = config();
      if (request.purpose !== "interactive" || projectOf(cfg, request.cwd) === null) return;
      // a fault in the rules of a lead must not cost it its tools
      let rules: string[] = [];
      try { const lead = leadHere(cfg, request.labels, request.cwd); if (lead) rules = [leadPrompt(cfg, lead)]; }
      catch (err) { console.error(`mission: agent.open.before gave the lead no rules: ${(err as Error).message}`); }
      return { ...request, tools: [...request.tools, ...tools], ...(rules.length > 0 ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...rules] } : {}) };
    } catch (err) {
      console.error(`mission: agent.open.before left the agent unchanged: ${(err as Error).message}`);
      return;
    }
  });

  // The road nudge. This hook does not wait: the turn is over when it runs.
  const nudge = roadNudgeHook(config, (t) => console.warn(t));
  const offTurn = server.addHook("agent.turn.after", async (end, { paseo: api }) => nudge(end, {
    turn: async (id, turnId) => {
      // "projected": the rows as a reader sees them, each message of the agent whole, not in the pieces it came in
      const agent = api.agents.ref(id), page = await agent.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true, projection: "projected" });
      return { labels: (page.agent ?? (await agent.refresh())?.agent)?.labels ?? {}, text: lastText(page.entries as Entry[], turnId) };
    },
    // "steer": when the human started a new turn in the meantime, the words go into that turn; they never cut it off
    send: (id, text) => api.agents.ref(id).send(text, { activeTurnBehavior: "steer" }),
  }));

  // The tab asks for the board and a road. It reads only, with the config as it is now.
  server.handle(missionView, (input) => view(input, { cfg: config(), paseo }));

  // The bin asks this process for its Paseo data, and passes it the commands that only read: here the code is loaded
  // and the connection is open. Such a command runs with the config that the bin read, and runs no check.
  const run: Runner = async (req, onOut, onErr) => (await runCli(req.argv, {
    cfg: req.cfg, agentId: req.agentId, taskActor: req.taskActor, paseo, onOut, onErr,
    check: async () => { throw new Error("a command that the plugin runs for the bin runs no check"); },
  })).code;
  let gone = false, stopSocket = (): void => {};
  try {
    const path = config().socket;
    if (path !== "off") serveSocket(path, paseo, (t) => console.warn(t), run).then((stop) => { if (gone) stop(); else stopSocket = stop; }, (err) => console.error(`mission: no socket for the bin: ${(err as Error).message}`));
  } catch (err) { console.error(`mission: no socket for the bin: ${(err as Error).message}`); }

  try {
    const n = Object.keys(config().projects).length;
    if (n === 0) console.warn(`mission: no project in the config file ${configPath(env)}: no agent gets the tools`);
    else console.log(`mission: ${TOOLS.length} tools for the agents of ${n} project${n === 1 ? "" : "s"}`);
  } catch (err) { console.error(`mission: ${(err as Error).message}`); }
  return () => { gone = true; off(); offTurn(); stopSocket(); drop(); };
}
