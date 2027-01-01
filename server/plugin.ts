// The server side of the plugin: the agent tools of the mission commands, for the agents of the projects in the config file,
// the lead hooks that Paseo can run, the view of the tab, and the socket that gives the bin its Paseo data. The environment comes in from the outside, so a test can start it.
import { readFileSync } from "node:fs";
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { defineRpc } from "@getpaseo/plugin";
import { kitDigest, launchState, peerReport } from "./managed-peer.ts";
import { runCheckProcess } from "./core/check.ts";
import { runCli } from "./core/cli.ts";
import { type Config, configPath, loadConfig } from "./core/config.ts";
import type { PaseoPort } from "./core/port.ts";
import { type Entry, lastText, leadHere, leadPrompt, roadNudgeHook } from "./lead-hooks.ts";
import { type Lead, leadOf } from "./core/hooks.ts";
import { projectOf } from "./scope.ts";
import { loginEnv } from "./shell-env.ts";
import { isolatedOpen, needsClaudeExclusions } from "./isolated.ts";
import { type Runner, serveSocket } from "./socket.ts";
import { halfWrite, LEAD_WORDS } from "./both-port.ts";
import { besideHomes } from "./daemon-port.ts";
import { farLeadIdOf } from "./lead-tokens.ts";
import { controllerVersion } from "./lead-state.ts";
import { runTool, TOOLS } from "./tools.ts";
import { view } from "./view.ts";
import { z } from "zod";
import { LINK_TOOLS, ownBoard } from "../shared/lead-tools.ts";
import { linkedLeadSkill } from "../shared/mission-skill.ts";
import { pluginChecks } from "./plugin-check.ts";
import { pluginShim } from "./plugin-shim.ts";
import { answers, checks, events, registerLink } from "./mission-link.ts";
import { frames } from "./linked-mcp.ts";
import { homeGrants, pluginMcp } from "./plugin-mcp.ts";
import { callLog } from "./mcp-route.ts";
import { readinessAt } from "./host-ready.ts";
import { missionView, panelAnswer, panelAsks } from "../shared/contracts.ts";
import { isLayer, onlyAssigned } from "../shared/profile.ts";
import { assignedTo, rowsNow } from "mission-core/profile.ts";
import { profileDoerAt, writeProfileDoer } from "./profile-doers.ts";
import { type DoerOnly, doerOnlyOf } from "../shared/provider-mode.ts";
import { panelInspect, panelSocketPath } from "./inspect.ts";

type Link = { port: PaseoPort; close: () => Promise<void>; alive: () => boolean; double: boolean };
/** How the plugin opens its link: server/daemon-port.ts bothDaemons (a test gives its own). */
type Open = (cfg: Config, otherHome: string, env: Record<string, string | undefined>, open?: undefined, say?: (line: string) => void) => Promise<Link>;
/** The link held: the other home it was opened for ("" for none), when, the calls on it that have not ended, when the
 *  last one started or ended, and when it was replaced (retired), with the timer that closes it then. */
type Held = { l: Link; port: PaseoPort; wanted: string; slow: boolean; at: number; calls: number; last: number; retired: number; closed: boolean; timer?: ReturnType<typeof setTimeout> };
/** retryMs: a daemon beside that runs but did not connect is tried again after this long, not at each call. A replaced
 *  link closes once it has been idle for idleMs (a command holds the port across its calls, as a pool keeps a
 *  connection), and at the latest capMs after it was replaced (a call that never ends does not keep it). */
export interface LinkTimes { retryMs: number; idleMs: number; capMs: number }
const TIMES: LinkTimes = { retryMs: 30_000, idleMs: 60_000, capMs: 600_000 };

/** Is this agent the doer that Mission started on this profile, and does its mission still have that assignment? One that
 *  --model named has no row: it keeps it while no row names another. */
function assignedDoer(c: Config, agentId: string, provider: string): boolean {
  const doer = profileDoerAt(c.ledgerDir, agentId);
  if (doer?.profile !== provider) return false;
  const now = assignedTo(rowsNow(c, (path) => readFileSync(path, "utf8")) ?? c, doer.key);
  return now === provider || (now === "" && !doer.byRow);
}
/** An agent of a profile that opens on another provider was moved off it: it does not go back. */
function leftProfile(ledgerDir: string, agentId: string): void {
  const doer = ledgerDir === "" ? null : profileDoerAt(ledgerDir, agentId);
  if (doer && doer.profile !== "") writeProfileDoer(ledgerDir, agentId, { ...doer, profile: "" });
}

export function startPlugin(server: Pick<PluginServerContext, "addHook" | "handle">, env: Record<string, string | undefined>, openLink?: Open, times: LinkTimes = TIMES): () => void {
  // read at each use: a change of the config file needs no reload of the plugin. otherHome: the daemon beside this one
  // while it runs, so who.ts finds the record of an agent of either daemon (the go-live blocker, 12-22)
  const config = (): Config => { const c = loadConfig(env); return { ...c, ...besideHomes(env, c.paseoHome) }; };
  /** "" when the config does not load: then no open on a profile passes, and there is no registration to end */
  const ledgerHere = (): string => { try { return config().ledgerDir; } catch { return ""; } };

  // Who is for doers only. Only a config that is there and reads may take a provider off this list: one that is gone, or has a fault, adds what it says and forgets nothing
  let onlyDoers: Record<string, DoerOnly> = {};
  const forDoers = (): Record<string, DoerOnly> => {
    try { const file = configPath(env), text = readFileSync(file, "utf8"); onlyDoers = { ...onlyDoers, ...doerOnlyOf(JSON.parse(text).doerOnly).doerOnly }; onlyDoers = loadConfig(env, file, text).doerOnly ?? {}; } catch { /* as it was */ }
    return onlyDoers;
  };
  forDoers();

  // The connection to the daemon, made at the first call that needs Paseo. Its code is large (the checks of each
  // message of the daemon), so it loads then, not when the plugin starts. A connection that the client gave up
  // (it does not come back by itself) is replaced at the next call. While Mission's daemon runs beside the one this plugin
  // is in, the link holds both (server/both-port.ts); else the one daemon, as before. A link whose other daemon started
  // or stopped since it opened is replaced too. (The plugin's own reads of the agent files, in server/core, read both homes
  // then: config's otherHome.)
  let link: Promise<Held> | null = null;
  const besideNow = async (): Promise<string> => {
    return config().otherHome ?? "";
  };
  // the replaced links that are not closed yet: the plugin's stop closes them too
  const retired = new Set<Held>();  const shut = (h: Held): void => {
    clearTimeout(h.timer);
    retired.delete(h);
    if (!h.closed) { h.closed = true; void h.l.close().catch(() => {}); }
  };
  // a replaced link closes when it has been idle for idleMs, or capMs after it was replaced: a command of the socket
  // (server/socket.ts) or a tool may still run on it, with awaits between its calls (server/core/cli.ts)
  const arm = (h: Held): void => {
    clearTimeout(h.timer);
    if (h.closed) return;
    const now = Date.now(), cap = h.retired + times.capMs - now, idle = h.calls === 0 ? h.last + times.idleMs - now : Infinity;
    if (Math.min(cap, idle) <= 0) { shut(h); return; }
    h.timer = setTimeout(() => arm(h), Math.min(cap, idle));
    const timer: unknown = h.timer;
    // Node gives an object: unref'd, the timer keeps no process alive
    if (timer !== null && typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") timer.unref();
  };
  const retire = (h: Held): void => { h.retired = Date.now(); retired.add(h); arm(h); };
  const counted = (h: Held, p: PaseoPort): PaseoPort => {
    const w = <A extends unknown[], T>(f: (...a: A) => Promise<T>) => async (...a: A): Promise<T> => {
      h.calls++; h.last = Date.now();
      try { return await f(...a); } finally { h.calls--; h.last = Date.now(); if (h.retired > 0) arm(h); }
    };
    return {
      localAgent: w(async (id: string) => p.localAgent ? p.localAgent(id) : true),
      agentProviderBases: w(async (id: string) => p.agentProviderBases ? p.agentProviderBases(id) : await p.providerBases?.() ?? {}),
      // by the workspace when one is said, as providerBases: a caller over the socket has no port of its daemon
      ...(p.providers ? { providers: w(async (workspace?: string) => {
        const target = workspace && p.workspacePort ? await p.workspacePort(workspace) : p;
        return target.providers!();
      }) } : {}),
      ...(p.providerModels ? { providerModels: w(async (provider: string, cwd: string, workspace?: string) => {
        const target = workspace && p.workspacePort ? await p.workspacePort(workspace) : p;
        return target.providerModels!(provider, cwd);
      }) } : {}),
      providerBases: w(async (workspace?: string) => {
        const target = workspace && p.workspacePort ? await p.workspacePort(workspace) : p;
        return await target.providerBases?.() ?? {};
      }),
      ...(p.providerEntries ? { providerEntries: w(p.providerEntries) } : {}), ...(p.patchProviders ? { patchProviders: w(p.patchProviders) } : {}),
      agents: w(p.agents), workspaces: w(p.workspaces), run: w(p.run), ...(p.creation ? { creation: w(p.creation) } : {}), send: w(p.send), ...(p.messageSeen ? { messageSeen: w(p.messageSeen) } : {}), updateAgent: w(p.updateAgent), setAgentMetadata: w(p.setAgentMetadata),
      archiveAgent: w(p.archiveAgent), ...(p.cancelAgent ? { cancelAgent: w(p.cancelAgent) } : {}), ...(p.setAgent ? { setAgent: w(p.setAgent) } : {}), ...(p.answerAgent ? { answerAgent: w(p.answerAgent) } : {}), createWorkspace: w(p.createWorkspace), setWorkspaceMetadata: w(p.setWorkspaceMetadata), setWorkspaceTitle: w(p.setWorkspaceTitle),
      archiveWorkspace: w(p.archiveWorkspace), createWorktree: w(p.createWorktree), schedules: w(p.schedules), pauseSchedule: w(p.pauseSchedule),
      ...(p.startsOnce ? { startsOnce: w(p.startsOnce) } : {}), ...(p.silent ? { silent: w(p.silent) } : {}), ...(p.workspacePort ? { workspacePort: w(async (id: string) => counted(h, await p.workspacePort!(id))) } : {}),
      ...(p.openTerminal ? { openTerminal: w(p.openTerminal) } : {}), ...(p.followTerminal ? { followTerminal: w(p.followTerminal) } : {}), ...(p.killTerminal ? { killTerminal: w(p.killTerminal) } : {}), ...(p.listTerminals ? { listTerminals: w(p.listTerminals) } : {}), ...(p.captureTerminal ? { captureTerminal: w(p.captureTerminal) } : {}), ...(p.typeTerminal ? { typeTerminal: w(p.typeTerminal) } : {}),
    };
  };
  const open = async (): Promise<Held> => {
    // slow: the daemon beside runs but did not connect in time (bothDaemons says so); the lead tools wait then
    let slow = false;
    const wanted = await besideNow(), l = await (openLink ?? (await import("./daemon-port.ts")).bothDaemons)(config(), wanted, env, undefined, () => { slow = true; });
    const h: Held = { l, port: l.port, wanted, slow, at: Date.now(), calls: 0, last: Date.now(), retired: 0, closed: false };
    h.port = counted(h, l.port);
    return h;
  };
  // kept while it is alive and opened for the daemon beside as it is now; one whose other did not connect, for retryMs
  const good = async (h: Held): Promise<boolean> => h.l.alive() && h.wanted === (await besideNow()) && (h.l.double || h.wanted === "" || Date.now() - h.at < times.retryMs);
  const held = async (): Promise<Held> => {
    for (let fresh = false; ; fresh = true) {
      const mine = (link ??= open());
      let h: Held;
      try { h = await mine; } catch (err) { if (link === mine) link = null; throw err; }
      if (fresh || ((await good(h)) && h.retired === 0)) return h;
      if (link === mine) link = null;
      // a dead link of one daemon goes at once, as before; a live one, or one of two, when it is idle
      if (!h.l.alive() && !h.l.double) shut(h); else retire(h);
    }
  };
  const paseo = async (): Promise<PaseoPort> => (await held()).port;
  // a tool that makes or ends a lead: the link it runs on, refused when the daemon beside runs but timed out
  // (server/both-port.ts; on the link the command uses, at its first Paseo call, as the command line's opener does)
  const guarded = (word: string) => async (): Promise<PaseoPort> => {
    const h = await held(), half = halfWrite(word, h.slow ? h.wanted : "", h.l.double);
    if (half !== "") throw new Error(half);
    return h.port;
  };
  const drop = (): void => { const old = link; link = null; void old?.then(shut).catch(() => {}); for (const h of [...retired]) shut(h); };

  const linked = registerLink(server);
  const mcp = pluginMcp(linked.call);
  const grantsFor = (agent: string, delivery?: Parameters<typeof mcp.open>[3]) => mcp.open(agent, undefined, undefined, delivery).catch(() => {
    console.warn("mission: linked MCP discovery failed");
    return {};
  });
  server.handle(frames, mcp.receive);
  const local = pluginChecks();
  const call: typeof linked.call = (id, tool, input) => linked.call(id, tool, input, local.forCall(id, tool, input));
  const shim = pluginShim(call, linked.connected, !!env.MISSION_ISOLATED_ROOT);
  // The mission a lead holds, in its shell, so a call needs no key.
  const withMission = (base: Record<string, string> = {}, lead: Lead | null): Record<string, string> =>
    lead ? { ...base, MISSION_KEY: lead.project + "/" + lead.mission } : base;
  const withCommand = (base: Record<string, string> = {}, dir: string) => ({
    ...base, PATH: [dir, base.PATH || env.PATH].filter(Boolean).join(":"),
  });
  const hooks: string[] = [];
  const addHook: PluginServerContext["addHook"] = (name, handler) => {
    const remove = server.addHook(name, handler);
    hooks.push(name);
    return remove;
  };
  const offArchive = addHook("agent.archive.after", async ({ agent }) => { local.archive(agent.id); shim.archive(agent.id); mcp.archive(agent.id); });
  const offTerminal = addHook("terminal.create.before", async ({ request }) => {
    const dir = shim.workspace(request.workspaceId);
    if (dir) return { ...request, env: withCommand(request.env, dir) };
  });
  // Only leads explicitly launched for the home link use it. Never fall back to the host ledger.
  const linkedTools = LINK_TOOLS.map(spec => defineAgentTool({
    name: "mission_" + spec.name,
    // ACP receives tool descriptions even when the harness has no system prompt.
    description: spec.name === "rules" ? spec.description + "\n\n" + linkedLeadSkill : spec.description,
    input: z.object(Object.fromEntries(Object.entries(spec.props).map(([key, p]) => {
      const field = p.type === "boolean" ? z.boolean() : p.type === "array" ? z.array(z.string()) : p.enum ? z.enum(p.enum) : z.string();
      return [key, (spec.required.includes(key) ? field : field.optional()).describe(p.description)];
    }))).strict(),
    async execute(input, { agent }) {
      const { text, isError } = await call(agent.id, "mission_" + spec.name, input);
      return { text, isError };
    },
  }));

  const localTools = (isolatedEnv?: Record<string, string | undefined>) => TOOLS.map((spec) => defineAgentTool({
    name: spec.name, description: spec.description, input: spec.input,
    async execute(input, { agent }) {
      // Isolated checks use the provider's environment without loading the personal login shell.
      const check: typeof runCheckProcess = (dir, cmd, seconds) => runCheckProcess(dir, cmd, seconds, {
        ...(isolatedEnv ? { ...isolatedEnv, MISSION_IN_CHECK: "1" } : { ...loginEnv(), PASEO_HOME: config().paseoHome }), PASEO_AGENT_ID: agent.id,
      });
      try {
        const cfg = config();
        const result = await runTool(spec, input, agent.id, { cfg, check, ...(cfg.doerOnly?.[agent.provider] ? { boxed: agent.provider } : {}), paseo: LEAD_WORDS.includes(spec.command) ? guarded(spec.command) : paseo, farLeadOf: farLeadIdOf(cfg.ledgerDir) });
        // an agent's fix is refused (the human's only): no readiness lines after that line
        const fixAsked = typeof input === "object" && input !== null && "fix" in input && input.fix === true;
        if (spec.command === "doctor" && !fixAsked) result.text += (await readinessAt(cfg, env)).join("\n") + "\n";
        return result;
      }
      catch (err) { return { isError: true, text: `mission: ${(err as Error).message}\n` }; }
    },
  }));

  const tools = localTools();

  // A Claude lead in a private home has no personal settings, so no mission-hook guard: Mission writes its own there,
  // run by the plugin's runtime (the clean PATH need not hold bun or node; Bun must not load a .env from the checkout).
  const leadGuard = [process.execPath, ...(process.versions.bun ? ["--no-env-file"] : [])];

  // Keep isolation errors outside the normal best-effort fallback. A failed
  // isolated open must never retry with the original personal context.
  const off = addHook("agent.open.before", async ({ request }, context) => {
    // a provider for doers only opens for no one else, whoever asks Paseo for it: a lead, the project chat, a reviewer, Paseo's own titles
    const closed = forDoers()[request.provider];
    // and for a doer only when Mission started it there: its birth tag says so, which one that was moved by hand does not have
    if (closed && request.labels.role !== "doer") throw new Error(`mission: ${request.provider} is for doers only (config doerOnly)`);
    const born: unknown = closed ? request.metadata?.mission : null;
    if (closed && (born === null || typeof born !== "object" || Reflect.get(born, "runs") !== request.provider)) throw new Error(`mission: ${request.provider} takes only a doer that mission doer start put there (config doerOnly)`);
    // a profile of the login layer opens for its assigned doer only: the agent id that Mission registered when it started that
    // doer (labels and a birth tag can be copied to another agent), while its mission still has that assignment. A move off a
    // profile by a person stays open, and ends the registration: it does not go back
    if (request.provider && isLayer(request.provider)) {
      if (request.labels.role !== "doer" || !assignedDoer(config(), request.agentId, request.provider))
        throw new Error(`mission: ${onlyAssigned(request.provider, request.labels.role === "doer" ? "other doer" : request.labels.role || "other agent")}`);
    } else if (request.provider) leftProfile(ledgerHere(), request.agentId);
    const saved = request.labels.missionTools === "mcp";
    const delivery = !saved && request.capabilities?.tools === false && request.capabilities.mcpServers
      ? { call, disabled: request.capabilities.disabledTools } : undefined;
    const root = env.MISSION_ISOLATED_ROOT;
    if (root && (request.labels.role !== "lead" || request.purpose !== "history")) mcp.archive(request.agentId);
    if (root && request.labels.role !== "lead") shim.archive(request.agentId);
    if (root && request.labels.role === "lead") {
      const prepare = async (dir?: string, lead: Lead | null = leadOf(request.labels)) =>
        isolatedOpen(request, root, dir, await needsClaudeExclusions(request.provider, context.paseo), withMission({}, lead), leadGuard);
      if (request.labels.missionLink === "home") {
        if (request.purpose === "history") return prepare();
        try {
          const linkedLead = leadOf(request.labels);
          const dir = await shim.open(request.agentId, request.workspaceId, undefined,
            linkedLead?.mission === "reporter" ? linkedLead.project : undefined);
          const clean = await prepare(dir);
          // Use the same clean environment for the lead and its checks. Only home
          // supplies grants, and only Mission supplies the linked lead skill.
          const mcpServers = await grantsFor(request.agentId, delivery);
          local.bind(request.agentId, request.cwd, clean.env ?? {});
          return { ...clean, tools: saved || delivery ? [] : linkedTools, mcpServers, appendSystemPrompt: [linkedLeadSkill] };
        } catch (err) {
          local.archive(request.agentId);
          shim.archive(request.agentId);
          mcp.archive(request.agentId);
          throw err;
        }
      }
      const cfg = config();
      const lead = leadHere(cfg, request.labels, request.cwd);
      if (!lead) {
        shim.archive(request.agentId);
        mcp.archive(request.agentId);
        throw new Error("Mission isolation could not verify the lead's project for this checkout");
      }
      // Reading history can resume a provider process, even without a turn.
      if (request.purpose === "history") return prepare();
      // Bind the shell to the verified lead. Keep config in the plugin and
      // give checks only the environment that the provider receives.
      const mission = lead.project + "/" + lead.mission;
      let clean: ReturnType<typeof isolatedOpen>;
      const dispatch: typeof call = async (agentId, tool, input) => {
        const spec = TOOLS.find(t => t.name === tool);
        const current = config();
        const allowed = spec?.command === "board" ? ownBoard(mission, input)
          : input.mission === mission && spec && ["road", "rules", "ledger", "open", "log", "close"].includes(spec.command);
        if (!spec || !allowed || !leadHere(current, request.labels, request.cwd)) {
          return { text: "mission: command or mission outside this isolated shell\n", isError: true };
        }
        // The shell's ledger command is read-only, including during a check.
        const schema = spec.command === "road" ? spec.input.extend({ all: z.boolean().optional() })
          : spec.command === "ledger" ? spec.input.omit({ verify: true }) : spec.input;
        const args = schema.safeParse(input);
        if (!args.success) return { text: "mission: invalid command arguments\n", isError: true };
        const argv = [spec.command, ...spec.argv(args.data)];
        if (spec.command === "road" && input.all) argv.push("--all");
        const result = await runCli(argv, {
          cfg: current, agentId, cwd: request.cwd, paseo, farLeadOf: farLeadIdOf(current.ledgerDir), controllerVersion: () => controllerVersion(current.ledgerDir),
          check: (dir, cmd, seconds) => runCheckProcess(dir, cmd, seconds, { ...clean.env, MISSION_IN_CHECK: "1" }),
        });
        return { text: result.stdout + result.stderr, isError: result.code !== 0,
          run: { exit: result.code, out: result.stdout, err: result.stderr } };
      };
      const key = JSON.stringify([mission, request.cwd, request.provider]);
      const dir = await shim.open(request.agentId, null, { key, call: dispatch }, lead.mission === "reporter" ? lead.project : undefined);
      try {
        clean = await prepare(dir, lead);
        const grants = homeGrants(configPath(env), mission, () => {
          const now = leadHere(config(), request.labels, request.cwd);
          return !!now && now.project + "/" + now.mission === mission;
        });
        const mcpServers = await mcp.open(request.agentId, grants, (server, tools) => {
          const at = new Date().toISOString();
          try { callLog(cfg.ledgerDir)(tools.map((tool) => ({ at, mission, lead: request.agentId, host: "home", server, tool }))); }
          catch (e) { console.error(`mission: the MCP call log failed: ${e instanceof Error ? e.message : String(e)}`); }
        });
        return { ...clean, tools: saved ? [] : localTools(clean.env ?? {}), mcpServers, appendSystemPrompt: [leadPrompt(cfg, lead)] };
      } catch (err) {
        shim.archive(request.agentId);
        mcp.archive(request.agentId);
        throw err;
      }
    }
    try {
      if (request.purpose === "interactive" && request.labels.role === "lead" && request.labels.missionLink === "home") {
        const tools = saved || delivery ? request.tools : [...request.tools, ...linkedTools];
        // hostStart already supplies the checkout-specific rules. Never read the host's local ledger here.
        const prior = request.appendSystemPrompt ?? [];
        const appendSystemPrompt = prior.includes(linkedLeadSkill) ? prior : [...prior, linkedLeadSkill];
        const grants = await grantsFor(request.agentId, delivery);
        const mcpServers = { ...request.mcpServers, ...grants };
        try {
          const dir = await shim.open(request.agentId, request.workspaceId);
          const shell = loginEnv();
          const path = [dir, request.env?.PATH, env.PATH, shell.PATH].filter(Boolean).join(":");
          local.bind(request.agentId, request.cwd, { ...shell, PATH: path, PASEO_HOME: env.PASEO_HOME });
          return { ...request, tools, mcpServers, appendSystemPrompt, env: withMission(withCommand(request.env, dir), leadOf(request.labels)) };
        } catch (err) {
          console.warn("mission: shell command unavailable", err);
          const lead = leadOf(request.labels);
          return { ...request, tools, mcpServers, appendSystemPrompt, ...(lead ? { env: withMission(request.env, lead) } : {}) };
        }
      }
      const cfg = config();
      if (request.purpose !== "interactive" || projectOf(cfg, request.cwd) === null) return;
      // a fault in the rules of a lead must not cost it its tools
      let rules: string[] = [];
      let lead: Lead | null = null;
      try { lead = leadHere(cfg, request.labels, request.cwd); if (lead) rules = [leadPrompt(cfg, lead)]; }
      catch (err) { console.error(`mission: agent.open.before gave the lead no rules: ${(err as Error).message}`); }
      return { ...request, tools: saved || (closed && request.provider === "pi") ? request.tools : [...request.tools, ...tools], ...(rules.length > 0 ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...rules] } : {}),
        ...(lead ? { env: withMission(request.env, lead) } : {}) };
    } catch (err) {
      console.error(`mission: agent.open.before left the agent unchanged: ${(err as Error).message}`);
      return;
    }
  });

  // The road nudge. This hook does not wait: the turn is over when it runs.
  const nudge = roadNudgeHook(config, (t) => console.warn(t));
  const offTurn = addHook("agent.turn.after", async (end, { paseo: api }) => nudge(end, {
    labels: async (id) => (await api.agents.ref(id).refresh())?.agent.labels,
    turn: async (id, turnId) => {
      // "projected": the rows as a reader sees them, each message of the agent whole, not in the pieces it came in
      const agent = api.agents.ref(id), page = await agent.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true, projection: "projected" });
      return { labels: page.agent ? page.agent.labels ?? {} : undefined, text: lastText(page.entries as Entry[], turnId) };
    },
    // "steer": when the human started a new turn in the meantime, the words go into that turn; they never cut it off
    send: (id, text) => api.agents.ref(id).send(text, { activeTurnBehavior: "steer" }),
  }));

  const kit = kitDigest(linkedLeadSkill, linkedTools.map(tool => tool.name), hooks,
    [events.name, answers.name, checks.name, frames.name]);
  server.handle(defineRpc({ name: "mission.peer", input: z.object({}), output: peerReport }),
    () => ({ version: 1, launch: launchState(env.PASEO_HOME), kit }));

  // The tab asks for the board and a road. It reads only, with the config as it is now.
  server.handle(missionView, async (input) => {
    const cfg = config();
    const [content, hosts] = await Promise.all([view(input, { cfg, paseo }), readinessAt(cfg, env)]);
    return { ...content, hosts };
  });

  let gone = false, stopSocket = (): void => {};
  // Reverse inspection of the panel: each open panel takes the asks for it and answers once (server/inspect.ts). The
  // operator asks through a socket of this user only.
  const inspect = panelInspect();
  server.handle(panelAsks, (input, ctx) => inspect.subscribe(input.panel, (ask) => ctx.push(ask), ctx.signal));
  server.handle(panelAnswer, (input) => inspect.answer(input));
  let stopInspect = (): void => {};
  const inspectAt = panelSocketPath(env);
  if (inspectAt !== "") {
    inspect.serve(inspectAt).then((stop) => { if (gone) stop(); else stopInspect = stop; },
      (err) => console.error(`mission: no inspection socket: ${(err as Error).message}`));
  }

  // The bin asks this process for its Paseo data, and passes it the commands that only read: here the code is loaded
  // and the connection is open. Such a command runs with the config that the bin read, and runs no check.
  const run: Runner = async (req, onOut, onErr) => (await runCli(req.argv, {
    cfg: req.cfg, agentId: req.agentId, taskActor: req.taskActor, paseo, onOut, onErr, farLeadOf: farLeadIdOf(req.cfg.ledgerDir), controllerVersion: () => controllerVersion(req.cfg.ledgerDir),
    check: async () => { throw new Error("a command that the plugin runs for the bin runs no check"); },
  })).code;
  stopSocket = (): void => {};
  try {
    const path = config().socket;
    if (path !== "off") serveSocket(path, paseo, (t) => console.warn(t), run).then((stop) => { if (gone) stop(); else stopSocket = stop; }, (err) => console.error(`mission: no socket for the bin: ${(err as Error).message}`));
  } catch (err) { console.error(`mission: no socket for the bin: ${(err as Error).message}`); }

  try {
    const n = Object.keys(config().projects).length;
    if (n === 0) console.warn(`mission: no project in the config file ${configPath(env)}: no agent gets the tools`);
    else console.log(`mission: ${TOOLS.length} tools for the agents of ${n} project${n === 1 ? "" : "s"}`);
  } catch (err) { console.error(`mission: ${(err as Error).message}`); }
  return () => { gone = true; off(); offTurn(); offTerminal(); offArchive(); mcp.close(); shim.close(); stopSocket(); stopInspect(); drop(); };
}
