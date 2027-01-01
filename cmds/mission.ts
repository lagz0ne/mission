#!/usr/bin/env -S bun --no-env-file
// mission: the command line of the mission tools. This file is the seam: it reads the environment, the arguments and
// the config file, gives the app its host and its way to Paseo, runs one command and exits with its code.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { loginsOf, rotationOf, workToolsOf } from "../server/core/config.ts";
import { cloudflareHost } from "../server/cloudflare-run.ts";
import { depLines, machineProbe, missingDeps } from "../server/deps-check.ts";
import { daemonClient, hostPort, portOn, hostLink, otherHomeOf, pastHomeOf, running } from "../server/daemon-port.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import { moveDoer } from "../server/move-doer.ts";
import { hostLeads, linkAgain, linkAlone, managedVerifier, moveOwner, termOpener } from "../server/host-start.ts";
import { senderTerm } from "../server/host-sender.ts";
import { liveLoads } from "../server/host-load.ts";
import { readyWords } from "../server/ready.ts";
import { controllerVersion } from "../server/lead-state.ts";
import { missionPort } from "../server/mission-port.ts";
import { remoteChecks } from "../server/remote-check.ts";
import { daemonTool, NODE_MIN, PIN } from "./daemon.ts";
import { mcpTool } from "./mcp.ts";
import { namesFileAt, portArgvOf } from "../server/names-file.ts";
import { layerFault } from "../shared/profile.ts";
import { doerOnlyFault, doerOnlyOf, reviewerOf } from "../shared/provider-mode.ts";
import { roleLocksOf, roleWordsOf } from "../shared/role-defaults.ts";
import { rotationStrategyOf } from "../shared/rotation-strategy.ts";
import { hostOf } from "../src/mission/deps.ts";
import { installedCommand } from "../shared/tool-session.ts";
import { mission } from "../src/mission/index.ts";
import type { Config, Host } from "../src/mission/types.ts";
import { spoolOf, type TeleConfig, telemetry } from "../src/telemetry/index.ts";
import { disk } from "../server/disk.ts";
import { daemonPids, procFs, providerCalls } from "../server/provider-call.ts";
import { quit } from "../server/quit.ts";
import { type Opener, paseoLink } from "./link.ts";
import { spoolDisk } from "./spool.ts";

const env = process.env, home = env.HOME || homedir();
const file = env.MISSION_CONFIG || join(env.XDG_CONFIG_HOME || join(home, ".config"), "mission", "config.json");
// The config file holds every machine fact. The MISSION_* variables of the bash CLI still win.
const raw: Record<string, unknown> = {};
let bad = "";
if (existsSync(file)) {
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (v !== null && typeof v === "object") for (const [k, x] of Object.entries(v)) raw[k] = x;
  } catch (e) { bad = `config file ${file} is not JSON: ${e instanceof Error ? e.message : String(e)}`; }
}
// "~" at the start of a path is the home folder
const tilde = /^~(?=\/|$)/;
const words: Record<string, string> = {};
for (const [k, v] of Object.entries(raw)) if (typeof v === "string" && v !== "") words[k] = v;
const projects: Record<string, string> = {};
if (raw.projects !== null && typeof raw.projects === "object") for (const [k, v] of Object.entries(raw.projects)) if (typeof v === "string") projects[k] = v.replace(tilde, home);
const ctxMax = Number(env.MISSION_CTX_MAX ?? raw.ctxMax ?? 400000);
// "doer": the doer's provider/model (left out: lead); "doerModes": the doer cap, the modes a lead may give a doer (left
// out: auto, acceptEdits, auto-review), as server/core/config.ts reads them; "reviewer": what a reviewer runs on (shared/provider-mode.ts)
let doerModes: string[] | null = Array.isArray(raw.doerModes) && raw.doerModes.length > 0 ? [] : null;
if (Array.isArray(raw.doerModes)) for (const x of raw.doerModes) if (doerModes !== null) doerModes = typeof x === "string" && x !== "" ? [...doerModes, x] : null;
// "worktrees": a list of project names, or { <project>: { "setup": "<command>" } } (as server/core/config.ts reads it)
const worktrees: Record<string, { setup: string }> = {}, mainOnly: string[] = [];
if (Array.isArray(raw.worktrees)) { for (const p of raw.worktrees) if (typeof p === "string" && p !== "") worktrees[p] = { setup: "" }; }
else if (raw.worktrees !== null && typeof raw.worktrees === "object") for (const [p, x] of Object.entries(raw.worktrees)) {
  if (x === false) { mainOnly.push(p); continue; }
  const s = x !== null && typeof x === "object" && "setup" in x ? x.setup : undefined;
  worktrees[p] = { setup: typeof s === "string" ? s : "" };
}
// The controller runs this command. The server saved with each chat uses the stable installed command.
const installed = installedCommand(home, env, words.self);
const named = env.MISSION_SELF || words.self, namedPath = named ? named.replace(tilde, home) : "", a1 = process.argv[1] ?? "";
const [selfArgv, selfWhy]: [string[], string] =
  // another daemon than the config names: no MCP server of ours goes to it
  env.PASEO_HOST ? [[], "remote"]
  // the path the config or MISSION_SELF names, when it is a full path that is there
  : named ? (isAbsolute(namedPath) && existsSync(namedPath) ? [[namedPath], ""] : [[], `self is "${named}": give the full path of the installed bin`])
  // the compiled bin
  : a1.startsWith("/$bunfs/") ? [[process.execPath], ""]
  // bun and the script
  : /\.[cm]?[jt]s$/.test(a1) ? [[process.execPath, resolve(a1)], ""]
  : [[], "set the config word self to the installed bin"];
// mission daemon: the Paseo daemon Mission owns, in its own home (cmds/daemon.ts). The config words daemonHome,
// daemonServer (the folder @getpaseo/server is installed in) and daemonNode; the defaults are under XDG_DATA_HOME.
const own = join(env.XDG_DATA_HOME || join(home, ".local", "share"), "mission-daemon");
const daemonHome = (env.MISSION_DAEMON_HOME || (words.daemonHome ?? join(own, "home"))).replace(tilde, home);
const daemonServer = (env.MISSION_DAEMON_SERVER || (words.daemonServer ?? join(own, "server"))).replace(tilde, home);
const daemonNode = (env.MISSION_DAEMON_NODE || (words.daemonNode ?? "node")).replace(tilde, home);
// "daemon": "own" points the command line at that daemon, also inside a lead whose env carries the PASEO_HOME of the
// daemon it runs on, so new missions start there; without it, PASEO_HOME, else paseoHome names the daemon (as before)
const daemonWord = env.MISSION_DAEMON || words.daemon || "";
if (bad === "" && daemonWord !== "" && daemonWord !== "own") bad = `config file ${file}: "daemon" is "own" or left out, not "${daemonWord}"`;
// "mediator": "off" (left out), "shadow" or "on" (docs/missions/mission-mediator.md): shadow writes the msg and delivered
// lines of each send, which still goes at once; on holds a lead's note for the mediator. "mediatorWindow": its minutes (10; steer-window 12-22, was 15)
const mediator = raw.mediator ?? "off", mediatorWindow = raw.mediatorWindow ?? 10;
if (bad === "" && mediator !== "off" && mediator !== "shadow" && mediator !== "on") bad = `config file ${file}: "mediator" is "off", "shadow", "on" or left out, not ${JSON.stringify(mediator)}`;
if (bad === "" && !(typeof mediatorWindow === "number" && Number.isFinite(mediatorWindow) && mediatorWindow > 0)) bad = `config file ${file}: "mediatorWindow" is minutes, more than 0, not ${JSON.stringify(mediatorWindow)}`;
// "doerOnly": a provider in it takes no lead, project chat, reviewer or rotation, and no doer that does not name it (shared/provider-mode.ts)
const misplaced = doerOnlyFault({ ...raw, ...(env.MISSION_LEAD ? { lead: env.MISSION_LEAD } : {}) });
if (bad === "" && misplaced !== "") bad = `config file ${file}: ${misplaced}`;
// a profile of the login layer takes its assigned doer only (shared/profile.ts)
const assigned = layerFault({ ...raw, ...(env.MISSION_LEAD ? { lead: env.MISSION_LEAD } : {}) });
if (bad === "" && assigned !== "") bad = `config file ${file}: ${assigned}`;
// the live daemon's home: the paseoHome word, not PASEO_HOME (in a lead on Mission's daemon that is this home)
const liveHome = (words.paseoHome ?? "~/.paseo").replace(tilde, home);
const base: Config = {
  projects,
  ledgerDir: (env.MISSION_LEDGER_DIR || (words.ledgerDir ?? "~/.local/share/mission")).replace(tilde, home),
  lead: env.MISSION_LEAD || (words.lead ?? "claude/claude-opus-5-6"),
  mode: env.MISSION_MODE || (words.mode ?? "auto"),
  thinking: env.MISSION_THINKING || (words.thinking ?? "high"),
  ...(words.doer !== undefined ? { doer: words.doer } : {}),
  ...(doerModes !== null ? { doerModes } : {}),
  ...(env.MISSION_LEAD ? { leadNamed: true as const } : {}),
  ...(env.MISSION_MODE ? { leadModeNamed: true as const } : {}),
  ...(env.MISSION_REPORTER_THINKING || words.reporterThinking ? { reporterThinkingNamed: true as const } : {}),
  ...reviewerOf(raw.reviewer),
  ...doerOnlyOf(raw.doerOnly),
  // "reporter", "reporterMode", "doerThinking", "doerMode": what a new project chat and a new doer run on
  ...roleWordsOf(raw), ...(raw.roleStarts ? { roleFile: file, ...roleLocksOf(env) } : {}), rowsFile: file,
  reporterThinking: env.MISSION_REPORTER_THINKING || (words.reporterThinking ?? "high"),
  ctxMax: Number.isFinite(ctxMax) ? ctxMax : 400000,
  checkTimeout: String(env.MISSION_CHECK_TIMEOUT || raw.checkTimeout || 30),
  checkTimeoutRun: String(env.MISSION_CHECK_TIMEOUT_RUN || raw.checkTimeoutRun || 90),
  home,
  paseoHome: daemonWord === "own" ? daemonHome : env.PASEO_HOME || liveHome,
  claudeHome: (words.claudeHome ?? "~/.claude").replace(tilde, home),
  cacheDir: (env.MISSION_CACHE_DIR || (words.cacheDir ?? join(env.XDG_CACHE_HOME || join(home, ".cache"), "mission"))).replace(tilde, home),
  worktrees,
  mainOnly,
  self: env.PASEO_HOST ? [] : isAbsolute(installed) && existsSync(installed) ? [installed] : !named && selfArgv.length === 2 ? selfArgv : [],
  selfWhy: selfWhy || `installed command missing at ${installed}, set the config word self`,
  configFile: file,
  mediator: mediator === "shadow" || mediator === "on" ? mediator : "off",
  mediatorWindow: typeof mediatorWindow === "number" ? mediatorWindow : 10,
  // the accounts a lead may run on (mission/account-auto-rotation); none: every lead on `lead`
  ...rotationOf(raw.rotation),
  ...rotationStrategyOf(raw.rotationStrategy),
  // "workTools" and "logins" (the human's 12-22 design through mission/app): read only; migrate's preflight uses them
  ...workToolsOf(raw.workTools),
  ...loginsOf(raw.logins),
};
// Both daemons, while the missions move over (server/both-port.ts): the other one is Mission's daemon, or the live one
// when the home is Mission's. Only when it runs (its paseo.pid names a live process); PASEO_HOST names one daemon. The
// agent files read its agents folder too (src/mission/ctx.ts agentFiles reads cfg.otherHome); once it stops, while its
// agents folder is there, as pastHome: the leads before the move wrote the ledgers, and retire reads their records.
const besideHome = otherHomeOf(base.paseoHome, liveHome, daemonHome);
const otherHome = env.PASEO_HOST || !running(besideHome) ? "" : besideHome;
const pastHome = pastHomeOf(besideHome, otherHome, env.PASEO_HOST);
const cfg: Config = { ...base, otherHome, pastHome };

// Telemetry is on when the config names a sink: "telemetry": { "logs": <url>, "metrics": <url>, "traces": <url> }.
const tr: Record<string, unknown> = {};
if (raw.telemetry !== null && typeof raw.telemetry === "object") for (const [k, v] of Object.entries(raw.telemetry)) tr[k] = v;
const argv = process.argv.slice(2);
const checkingMove = argv[0] === "move";
const readingRoles = argv[0] === "rules" && argv.includes("--roles");
const tele: TeleConfig | null = checkingMove || readingRoles || env.MISSION_TELEMETRY === "off" || !(tr.logs || tr.metrics || tr.traces) ? null : {
  spool: (typeof tr.spool === "string" && tr.spool !== "" ? tr.spool : join(env.XDG_STATE_HOME || join(home, ".local", "state"), "mission", "telemetry")).replace(tilde, home),
  logs: typeof tr.logs === "string" ? tr.logs : "", metrics: typeof tr.metrics === "string" ? tr.metrics : "", traces: typeof tr.traces === "string" ? tr.traces : "",
  service: typeof tr.service === "string" && /^[\w.-]+$/.test(tr.service) ? tr.service : "mission", keepDays: typeof tr.keepDays === "number" ? tr.keepDays : 7,
  projects: Object.keys(projects),
};
// "linkedHost": true: this machine is a host that a home machine links to. Its daemon runs with no controller (the one on
// the home machine serves it), start copies no Paseo config (the home machine sets this daemon's accounts through the
// link), and the shell's Claude login does not reach the daemon
if (bad === "" && raw.linkedHost !== undefined && typeof raw.linkedHost !== "boolean") bad = `config file ${file}: "linkedHost" is true, false or left out, not ${JSON.stringify(raw.linkedHost)}`;
const linkedHost = raw.linkedHost === true;
if (readingRoles) {
  cfg.linkedHost = linkedHost || Boolean(env.PASEO_HOST || env.MISSION_FAR_SENDER);
  cfg.commandSha = (await import("./revision.ts")).commandSha;
}
if (bad === "" && process.argv[2] === "daemon") {
  const w = {
    home: daemonHome,
    server: daemonServer,
    node: daemonNode,
    linked: linkedHost,
    // a list that is not one is refused as before
    dropEnv: !linkedHost ? raw.daemonDropEnv : raw.daemonDropEnv === undefined ? ["CLAUDE_CODE_OAUTH_TOKEN"] : Array.isArray(raw.daemonDropEnv) ? ["CLAUDE_CODE_OAUTH_TOKEN", ...raw.daemonDropEnv] : raw.daemonDropEnv,
    // never Paseo's own default home, nor the home folder; any other home needs the mark mission daemon writes
    notOurs: [join(home, ".paseo"), liveHome, home],
    // the live daemon whose config start carries over: the paseoHome word, not PASEO_HOME (in a lead on Mission's
    // daemon that is this home)
    from: liveHome,
    // the systemd slice start puts the daemon in (<daemonUnit>.slice, a new scope each start), so a stop of the unit it
    // was started from does not end it; "" for none. On Linux "mission-daemon" unless the config word daemonUnit says.
    unit: env.MISSION_DAEMON_UNIT ?? (typeof raw.daemonUnit === "string" ? raw.daemonUnit : process.platform === "linux" ? "mission-daemon" : ""),
  };
  // a scope of its own, before the app's: the daemon needs no app
  // the controller beside the daemon (server/controller.ts): stopped before it (its links use the daemon), started
  // after it, shown with it
  const dargv = process.argv.slice(3), op = dargv[0];
  const ok = op === "start" || op === "status" ? dargv.length === 1 : op === "stop" && (dargv.length === 1 || (dargv.length === 2 && dargv[1] === "--force"));
  // none when PASEO_HOST names another daemon (this program names no self then), and none on a linked host
  const controller = ok && !linkedHost && cfg.selfWhy !== "remote" ? (await import("../server/controller.ts")).controller : null;
  const at = { ledgerDir: cfg.ledgerDir, self: selfArgv, unit: w.unit, env }, force = dargv[1] === "--force";
  const before = controller && op === "stop" ? await controller("stop", at, process.stdout.write.bind(process.stdout), process.stderr.write.bind(process.stderr), undefined, force) : 0;
  const live = await createScope({ capsules: [daemonTool] }).ready;
  const code = await live.run(daemonTool.cmd, { input: { argv: dargv, where: w, env } });
  await live.close();
  // status keeps the daemon's code (an init script's); a start whose daemon failed starts no controller
  const after = controller && (op === "status" || (op === "start" && code === 0)) ? await controller(op, at, process.stdout.write.bind(process.stdout), process.stderr.write.bind(process.stderr), undefined, force) : 0;
  if (ok && linkedHost) {
    if (op === "status") process.stdout.write("controller: on the home machine (this machine is a linked host)\n");
    // one from before the word: two controllers would both act on this host
    const stray = (await import("../server/lead-state.ts")).readLeadState(cfg.ledgerDir);
    if (stray) process.stderr.write(`mission daemon: a controller still runs here (pid ${stray.pid}), and this machine is a linked host: end that process\n`);
  }
  await quit(op === "status" ? code : code || before || after);
}

// mission mcp: the mission tools as an MCP server on stdio (cmds/mcp.ts); each tool runs this program once
if (bad === "" && process.argv[2] === "mcp" && process.argv.length === 3) {
  const live = await createScope({ capsules: [mcpTool] }).ready;
  const code = await live.run(mcpTool.serve, { input: { signals: true } });
  await live.close();
  process.exit(code);
}

// mission lead-mcp: the mission tools over HTTP for leads on other hosts (server/lead-mcp.ts), on this machine's loopback,
// until a signal; port: a fixed one, else any free one (the line it prints names it)
if (bad === "" && process.argv[2] === "lead-mcp" && process.argv.length <= 4) {
  // 3, as when another one runs: systemd does not start it again
  if (linkedHost) { process.stderr.write(`mission lead-mcp: not started: ${file} says "linkedHost": true, so the controller is on the home machine\n`); process.exit(3); }
  const { runLeadMcp } = await import("../server/lead-mcp.ts");
  // the mediator finds a lead as mission send does (server/mission-port.ts): this config, and the daemon beside the home
  process.exit(await runLeadMcp(cfg.ledgerDir, cfg.configFile ?? "", Number(process.argv[3] ?? 0) || 0, process.stdout.write.bind(process.stdout), cfg.paseoHome, { cfg, besideHome, env }));
}

// mission sender: a token on another host that only sends, for a plain process there (server/host-sender.ts)
if (bad === "" && process.argv[2] === "sender") {
  const { senderCmd, senderTerm } = await import("../server/host-sender.ts");
  await quit(await senderCmd(process.argv.slice(3), { ledgerDir: cfg.ledgerDir, configFile: cfg.configFile ?? "", say: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr), term: senderTerm(cfg, env) }));
}

// the sender: this same program with MISSION_SHIP=1, started apart from the command; it ships the spool and ends
if (env.MISSION_SHIP === "1") {
  if (tele !== null) {
    const t = telemetry({ conf: tele, spoolHost: spoolOf({ backend: spoolDisk }) });
    const live = await createScope({ capsules: [t] }).ready;
    try { await live.run(t.ship, {}); } catch { /* the next round ships it */ }
    await live.close();
  }
  process.exit(0);
}

// the hosts whose link did not open for this command, in its reads or a check
const missed = new Set<string>(), unanswered = new Set<string>();
// The daemon, reached as the paseo CLI reaches it; the link opens it on the first call that needs Paseo. daemon-port.ts
// is small: the Paseo client it uses loads only when it opens.
const daemon = resource({
  label: "host.daemon",
  factory: (): Opener => ({
    open: async () => {
      // the home's daemon, and the other with it when it runs and connects (server/daemon-port.ts bothDaemons); a daemon
      // beside it that runs but does not answer: one line, as its leads are not in the reads. Then the hosts with a lead
      // now (or one a retire could not archive), and the host a start goes to (server/mission-port.ts; the mediator opens
      // the same port)
      // a command that makes or ends a lead, with the other daemon running but timed out: refused (server/both-port.ts)
      // the port reads the host of the mission the command runs on: the argv the command ran with (names.json, rename)
      const l = await missionPort(cfg, otherHome, env, { ledgerDir: cfg.ledgerDir, configFile: cfg.configFile ?? "", argv: portArgv, unanswered, say: process.stderr.write.bind(process.stderr) });
      if ("refused" in l) { process.stderr.write(`mission: ${l.refused}\n`); process.exit(1); }
      for (const sid of l.missed) missed.add(sid);
      for (const n of l.offline) process.stderr.write(`mission: host ${n} does not answer: its leads are not in the reads\n`);
      return { port: l.port, close: l.close };
    },
  }),
});

let code = 1, failed = false;
// names.json, read once (rename): the command and its port see the same names; the port gets the argv the command ran with
const namesFile = namesFileAt(cfg.ledgerDir);
let portArgv = argv;
// mission doctor: the dependencies first (server/deps-check.ts). One missing: its lines and exit 2, before the daemon is
// read; none: no line, and the doctor runs as before.
if (bad === "" && argv[0] === "doctor") {
  const where = { configFile: file, projects, own: daemonWord === "own", paseoHome: cfg.paseoHome, server: daemonServer, node: daemonNode, pin: PIN, nodeMin: NODE_MIN, remote: Boolean(env.PASEO_HOST) };
  const missing = missingDeps(where, machineProbe(env));
  // the Claude accounts here that have no hooks of ours (crew-door): a person runs mission-setup for them, no program does
  const { accountRows } = await import("../bin/setup-lib.ts");
  for (const line of accountRows({ paseoHomes: [cfg.paseoHome, liveHome, daemonHome], claudeHome: resolve(cfg.claudeHome), home, ledgerDir: cfg.ledgerDir })) process.stdout.write(line + "\n");
  if (missing.length > 0) { process.stdout.write(`${depLines(missing).join("\n")}\n`); await quit(2); }
}
if (bad !== "") process.stderr.write(readingRoles ? "mission: could not read the settings for role prompts\n" : checkingMove ? "The mission settings could not be read.\n" : `mission: ${bad}\n`);
else {
  // a lead on another host, as the lead MCP names it from its token (server/lead-mcp.ts): taken only when the tokens
  // file has that lead, so two words in the environment name no mission by themselves
  let remote: ReturnType<typeof import("../server/lead-mcp.ts").remoteCaller>;
  if (env.MISSION_FAR_MISSION && env.MISSION_FAR_HOST) {
    try { remote = (await import("../server/lead-mcp.ts")).remoteCaller(cfg.ledgerDir, env); }
    catch (err) {
      if (!checkingMove) throw err;
      process.stderr.write("The move check could not finish.\n");
      await quit(1);
    }
  }
  // the checks of a mission whose lead is on another host run there, whoever asks (ledger.checkRoute says where, from
  // the tokens file; server/remote-check.ts runs them); a host's link opens in time or not at all, and one that did not
  // answer lately is not asked again for a minute, unless the controller's tunnel to it is up (server/host-start.ts linkAlone); one that
  // missed in this command is not asked again by it
  const within = linkAlone(cfg, env, cfg.ledgerDir, missed);
  // a check's route cut mid-run is asked again on a new route, even for a host just marked down (b-cut)
  const withinAgain = linkAgain(cfg, env, cfg.ledgerDir);
  const backend = resource({
    label: "host.routed",
    depends: { b: disk },
    factory: ({ b }) => hostLeads(remoteChecks(b, within, remote ? env : {},
      { ms: 90_000, pauseMs: 1000, open: withinAgain }), cfg.ledgerDir, cfg.configFile ?? "", termOpener(cfg, env),
      // a retire's token files on a host go by a terminal there (server/host-sender.ts senderTerm)
      senderTerm(cfg, env), managedVerifier(cfg, env), missed, unanswered),
  });
  // f-place: a start with no pin picks the least-loaded host (src/mission/place.ts), read as server/host-load.ts does
  const placed = resource({
    label: "host.placed",
    depends: { b: backend },
    factory: ({ b }): Host => ({ ...b,
      ...(!env.PASEO_HOST && !remote && !env.MISSION_FAR_SENDER ? { cloudflare: cloudflareHost((words.appStateDir ?? "").replace(tilde, home), home, env, b) } : {}),
      // a move check looks at the lead and nothing else: no look at a machine (host-ready), no write
      ...(checkingMove ? { ...moveOwner(cfg.ledgerDir), ...moveDoer(cfg) } : { ready: readyWords({ cfg, env, ledgerDir: cfg.ledgerDir, configFile: cfg.configFile ?? "", verify: managedVerifier(cfg, env) }) }),
      ...liveLoads(cfg, env, cfg.ledgerDir, cfg.configFile ?? ""), controllerVersion: () => controllerVersion(cfg.ledgerDir) }),
  });
  // The joined port records offline marks. Open only the one route named by the active lead.
  const review = resource({ label: "host.move", config: {}, factory: (_, ctx) => ({ open: async () => {
    if (env.PASEO_HOST || linkedHost) throw new Error("not home");
    const client = await daemonClient({ ...cfg, socket: "" }, env, 5000);
    ctx.defer(() => client.close().catch(() => {}));
    return { ...portOn(client), host: async (id: string) => {
      const peer = await hostPort(client, id);
      ctx.defer(() => peer.close());
      return peer.port;
    } };
  } }) })({});
  const app = mission({ cfg, host: hostOf({ backend: placed }), paseo: checkingMove ? review : paseoLink({ opener: daemon }) });
  // with telemetry on, its capsule taps the spans of the scope; without it the scope makes none
  const t = tele === null || argv[0] === "cloudflare" ? null : telemetry({ conf: tele, spoolHost: spoolOf({ backend: spoolDisk }) });
  // MISSION_NOW (seconds since 1970) fixes the clock, for the tests that run this program
  const clock = env.MISSION_NOW ? makeTestClock({ now: Number(env.MISSION_NOW) * 1000 }) : undefined;
  const live = await createScope({ clock, capsules: t === null ? [app] : [t, app] }).ready;
  const farDoer = remote !== undefined && /^[A-Za-z0-9-]{1,80}$/.test(env.MISSION_FAR_DOER ?? "");
  // a call of the stdio mission tools (cmds/mcp.ts) that the agent's own provider process started under the daemon: the
  // tool path, as the plugin's tools (server/provider-call.ts); one under a shell stays a shell (roles-build.3)
  const viaTool = remote === undefined && env.MISSION_VIA === "mcp" && providerCalls({ self: process.pid, agentId: env.PASEO_AGENT_ID ?? "", daemons: daemonPids([...new Set([cfg.paseoHome, cfg.otherHome ?? "", daemonHome])]), proc: procFs,
    // this program: the server spawned this call with its own binary (and script), so it must be the same (codex round 2)
    me: { exe: procFs.exe(process.pid), script: a1 !== "" && !a1.startsWith("/$bunfs/") && /\.[cm]?[jt]s$/.test(a1) ? procFs.script(process.pid) : "" } });
  // a caller that gives keys, as src/mission/index.ts reads it: an agent, a far lead or doer, a sender, a tool call
  const keysOnly = env.MISSION_VIA === "mcp", keysCaller = Boolean((farDoer ? env.MISSION_FAR_DOER : env.PASEO_AGENT_ID) ?? "") || remote !== undefined || farDoer || viaTool || Boolean(env.MISSION_FAR_SENDER);
  portArgv = portArgvOf(argv, namesFile, cfg.ledgerDir, cfg.projects, { agent: keysCaller, keysOnly });
  try {
    code = await live.run(app.main, { input: { argv, namesFile,
      ...(checkingMove ? { bookFile: join(env.APP_STATE_DIR || words.appStateDir?.replace(tilde, home) || join(env.XDG_DATA_HOME || join(home, ".local/share"), "mission"), "account-book.json") } : {}), ...(keysOnly ? { keysOnly: true } : {}), agentId: (farDoer ? env.MISSION_FAR_DOER : env.PASEO_AGENT_ID) ?? "", taskActor: env.TASK_ACTOR ?? "", cwd: env.PWD ?? process.cwd(), ...(remote ? { remote } : {}), ...(farDoer ? { farDoer: true } : {}), ...(farDoer && env.MISSION_FAR_ROLE === "reviewer" ? { farReviewer: true } : {}), ...(viaTool ? { tool: true } : {}),
      // the guard of a doer on a provider for doers only names it here (server/pi-mission.ts): its checks run in the box. It takes no box away
      ...(env.MISSION_DOER_BOX ? { boxed: env.MISSION_DOER_BOX } : {}),
      // a sender's send (server/lead-mcp.ts asSender) has no agent id, yet it is not the human: it queues
      ...(env.MISSION_FAR_SENDER ? { sender: env.MISSION_FAR_SENDER } : {}),
      // only a real terminal is the human when no agent id is set (roles.md); a script, a pipe or a hook is not, unless
      // it says so with MISSION_HUMAN=1 (the human's own script, the tests); an agent has an id, so it never counts
      tty: process.stdin.isTTY === true || (env.MISSION_HUMAN === "1" && !env.PASEO_AGENT_ID && !remote) } });
  } catch (e) { failed = true; process.stderr.write(checkingMove ? "The move check could not finish.\n" : `mission: ${e instanceof Error ? e.message : String(e)}\n`); }
  // one line to the spool (ms: since this process started). Telemetry never fails a command.
  if (t !== null) {
    const ms = performance.now();
    // who ran a command of the notes, from the Paseo labels of the caller (the files the compact hook reads too): the
    // mission's own lead, a lead of another mission, a reporter, another agent, or none (a person or a script)
    // (a subagent of a lead has its PASEO_AGENT_ID, so it counts as that lead)
    const av = argv.includes("--all") ? argv.toSpliced(argv.indexOf("--all"), 1) : argv, key = av[0] === "leg" && av[1] === "show" ? av[2] : av[0] === "leg" || av[0] === "note" ? av[1] : undefined;
    const id = env.PASEO_AGENT_ID ?? "";
    let reader = key === undefined ? "" : id === "" || !/^[\w-]+$/.test(id) ? "none" : "agent";
    if (reader === "agent") {
      try {
        // the agents folder of the home, and of the other daemon while both run, or after it stopped (pastHome)
        const beside = otherHome || pastHome, roots = beside === "" ? [join(cfg.paseoHome, "agents")] : [join(cfg.paseoHome, "agents"), join(beside, "agents")], files: string[] = [];
        for (const r of roots) if (existsSync(r)) for (const d of readdirSync(r)) files.push(join(r, d, `${id}.json`));
        for (const f of files) {
          if (!existsSync(f)) continue;
          const v: unknown = JSON.parse(readFileSync(f, "utf8")), labels: unknown = v !== null && typeof v === "object" && "labels" in v ? v.labels : null;
          const lab: Record<string, unknown> = labels !== null && typeof labels === "object" ? Object.fromEntries(Object.entries(labels)) : {};
          const own = typeof lab.project === "string" && typeof lab.mission === "string" && lab.project !== "" && lab.mission !== "" ? `${lab.project}/${lab.mission}` : "";
          reader = lab.mission === "reporter" || lab.role === "reporter" ? "reporter" : lab.role !== "lead" || own === "" ? "agent" : own === key ? "own" : "other-lead";
          break;
        }
      } catch { /* no Paseo folder: an agent we cannot place */ }
    }
    try { await live.run(t.record, { input: { argv, code, ms, reader, via: env.MISSION_VIA ?? "" } }); } catch (e) { if (env.MISSION_DEBUG) process.stderr.write(`mission: telemetry: ${String(e)}\n`); }
  }
  await live.close();
  // a doctor that failed with its one line (a refused --fix) prints no readiness after it
  if (argv[0] === "doctor" && code !== 2 && !failed) {
    const { readinessAt } = await import("../server/host-ready.ts");
    for (const line of await readinessAt({ ...cfg, socket: "" }, env)) process.stdout.write(line + "\n");
  }
}
await quit(code);
