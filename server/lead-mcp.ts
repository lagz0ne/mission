import { writeWatchedConfig } from "./config-write.ts";
import { REFUSED_WEEK_MS } from "../shared/beat-pace.ts";
import { ROLE_DEFAULTS } from "../shared/role-defaults.ts";
import { STRATEGY } from "../shared/rotation-strategy.ts";
import { accountMemory, memoryFile } from "./account-memory.ts";
import { moveFiles } from "./interrupt.ts";
import { moveHolds } from "./move-holds.ts";
import { roomFile } from "./token-room.ts";
import { farAgents, toolsWatch } from "./tools-came.ts";
import { MISSING_FILE } from "../shared/tools-missing.ts";
import { doerAccess } from "./remote-doer.ts";
// The mission tools over HTTP for leads on other machines (docs/research/hosts.md, Ledger and Trust): MCP's Streamable
// HTTP transport with JSON answers (no stream from the server), on this machine's loopback only; a lead on another
// machine reaches it through Paseo's host link and a broker there (server/host-broker.ts). Each request carries a
// lead's token, and the token, never the caller, says who asks: its mission, its agent id and the host it runs on. The
// tools and their text are those of mission mcp (cmds/mcp.ts). A remote lead writes only its own mission; send goes to any lead, as itself. Its checks run
// on its own host, in a terminal there (server/remote-check.ts), never on this machine.
// The tools run "this program" (cmds/mcp.ts runner): serve this only from the mission program itself.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";

import { createScope } from "@tinkered/core";

import { mcpTool, type Msg, toolList, VERSIONS } from "../cmds/mcp.ts";
import { watchLinkedLeads } from "./linked-leads.ts";
import { callStore } from "./link-calls.ts";
import { linkedMcp, type Deliver } from "./linked-mcp.ts";
import type { Call } from "./mission-link.ts";
import { changes, ownBoard, SHELL_TOOLS, TOOLS } from "../shared/lead-tools.ts";
import { COMMAND_VERSION } from "../shared/first-doer.ts";
import { keepHost } from "./host-broker.ts";

import type { missionPort } from "./mission-port.ts";
import { brokerHosts, findHost, hostWordsOf, joinHosts, type PaseoHost, paseoHosts } from "./host-list.ts";
import { grantedTo, grantOf, type McpList, type McpServer, mcpServersOf } from "./mcp-list.ts";
import { bridgePort, bridgeSpec, type BridgeStart, hostBridgeStart, keepBridge, startHomeBridge } from "./mcp-bridge.ts";
import { callLog, controllerDial, type McpBridgeOf, mcpRoute } from "./mcp-route.ts";
import { openTunnel } from "./tunnel-client.ts";
import { sayChanged } from "./profile-usage.ts";
import { factsOf, holdReason, type TurnFacts } from "./core/hooks.ts";

export { type Lead, leadTokensFile, type Tokens, tokenStore } from "./lead-tokens.ts";
import { type Lead, leadTokensFile, type Tokens, tokenStore } from "./lead-tokens.ts";
export { type BridgeRow, leadStateFile, type LeadState, readLeadState, type TunnelState } from "./lead-state.ts";
import { type BridgeRow, leadStateFile, type LeadState, readLeadState, type TunnelState } from "./lead-state.ts";

type Scope = Awaited<ReturnType<typeof createScope>["ready"]>;
export interface LeadMcpOptions {
  doers?: ReturnType<typeof doerAccess>;
  tokens: Tokens;
  /** 0: any free port */
  port?: number;
  /** for the tests: a scope of mcpTool with its runner swapped */
  scope?: Scope;
  /** the MCP servers of Mission's config (server/mcp-list.ts), asked at each call to /s/<name>; none: no servers */
  mcp?: () => McpList;
  /** carries a granted call to its server (b-mcp-route); none: the call is answered 501
   *  (the request comes with no authorization or cookie: the lead's token is home's only; still() asks again whether the
   *  token and the grant hold, for a call or a stream that goes on) */
  route?: (server: McpServer, lead: Lead, req: IncomingMessage, res: ServerResponse, still: () => boolean) => void | Promise<void>;
  /** the Stop hook of a lead on another host (docs/research/mediator-2/far-hold.md): what to tell the lead from the facts
   *  of its turn, or null; none: "mission/hold" is a method this server does not have, and the hook there says nothing */
  hold?: (lead: Lead, facts: TurnFacts) => Promise<string | null>;
  /** a session of this lead, or of a doer with its own credential, asked for its tools, as each does at its start (server/tools-came.ts) */
  listed?: (agentId: string, serverId: string) => void;
  /** a call of the mission command of a doer on its lead's token went well: it has no session with home that would show it. at: when the call came */
  called?: (agentId: string, serverId: string, at: number) => void;
}
export interface LeadMcp {
  port: number;
  linked(lead: Pick<Lead, "agentId" | "serverId" | "mission">, call: Call, deliver?: Deliver): Promise<{ text: string; isError: boolean; run?: { out: string; err: string; exit: number | null } }>;
  close(): Promise<void>;
}

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
/** The version of the mission command on other hosts this server speaks (server/lead-shim.ts sends it). */
const SHIM_VERSION = "1";
/** A doer's call (server/lead-shim.ts DOER_VERSION): version 1 with the doer word; the doer word needs it. */
const DOER_SHIM_VERSION = "2";
const MAX_BODY = 1 << 20;
const MAX_BATCH = 16;
/** The reads of one lead that may run at once (writes run one at a time). */
const MAX_READS = 4;
/** The tools a doer of a far lead calls (server/lead-shim.ts DOER_WRITES and READS): its mission's ledger, read and written. */
export const DOER_TOOLS = ["road", "ledger", "rules", "leg", "open", "log", "close", "note"];
const DOER_ID = /^[A-Za-z0-9-]{1,80}$/;

/** Where a stdio server's bridge runs: null for home, else a host's serverId and the folder of its terminal. */
export type BridgeAt = { serverId: string; cwd: string } | null;

/** The lead MCP and a broker kept on each host Paseo links; the state file follows each change. */
/** How often the controller asks Paseo for its hosts again (a host linked or dropped, a config change). */
const HOSTS_MS = 60_000;

export async function startLeadMcp(o: { doers?: LeadMcpOptions["doers"]; ledgerDir: string; configFile: string; port?: number; scope?: Scope; daemon?: () => Promise<{ c: any; close: () => Promise<void> }>; say?: (line: string) => void; keep?: typeof keepHost; hostsMs?: number; lookMs?: number; bridge?: (server: McpServer, at: BridgeAt) => BridgeStart; hold?: LeadMcpOptions["hold"]; listed?: LeadMcpOptions["listed"]; called?: LeadMcpOptions["called"]; /** the first doer requests this controller starts (server/first-doer.ts), for its state file */ firstDoer?: number }): Promise<{ port: number; state: () => LeadState; close: () => Promise<void>; look: () => Promise<void>; bridges: () => Promise<void> }> {
  const file = leadStateFile(o.ledgerDir);
  // one at a time across processes: two starts at once would both find no other (a folder is the lock, as the tokens),
  // held until the state file is written; one older than a minute was left by a start that died (Fable 12-15)
  const lock = `${file}.lock`;
  const take = (): boolean => { try { mkdirSync(lock); return true; } catch { return false; } };
  const free = (): void => { try { rmdirSync(lock); } catch { /* gone */ } };
  // a new home has no ledger folder yet: without it the lock never comes, and reads as another start
  mkdirSync(o.ledgerDir, { recursive: true });
  if (!take()) {
    let old = false;
    try { old = Date.now() - statSync(lock).mtimeMs > 60_000; } catch { /* gone: take it */ old = true; }
    if (old) free();
    if (!old || !take()) throw new Error(`a lead MCP is starting for this ledger dir (${lock}: a lock left by one that died goes after a minute)`);
  }
  let s: LeadMcp;
  // a granted MCP call goes to its host: home's here, another's through a tunnel to it (server/mcp-route.ts), the host
  // found by name in Paseo's rows of the last look joined with the config
  const routes = controllerDial({
    serverOf: (name) => {
      const h = findHost(joinHosts(hostWordsOf(o.configFile), paseo ?? []), name, paseo !== undefined);
      if (!h.listed || !h.online) throw new Error(`host ${h.name} is not linked now`);
      return h.serverId;
    },
    open: async (serverId) => {
      if (!o.daemon) throw new Error("no Paseo daemon here to reach other hosts");
      const d = await o.daemon();
      try { const t = await openTunnel(d.c, serverId); void t.closed.then(() => d.close()); return t; }
      catch (e) { await d.close(); throw e; }
    },
  });
  // the MCP list is read at each call, so a change of the config counts at once; what it leaves out is said once
  let told = "";
  const mcp = (): McpList => {
    const l = mcpServersOf(o.configFile), now = l.errors.join("; ");
    if (now !== told) { told = now; if (now !== "") o.say?.(`mcp: left out: ${now}`); }
    return l;
  };
  // the bridge of each stdio server, by its name (server/mcp-bridge.ts): one keeper each, kept while the server's words
  // and the place it runs stay; key: the words, then a line for the place
  const bridges = new Map<string, { key: string; host: string; port: number; up: boolean; error: string; close: () => Promise<void> }>();
  const wordsOf = (sv: McpServer): string => JSON.stringify([sv.host, bridgeSpec(sv)]);
  const bridgeOf: McpBridgeOf = (sv) => {
    const b = bridges.get(sv.name);
    if (!b || b.key.split("\n")[0] !== wordsOf(sv)) return { why: "the controller has not started it yet (it looks again within a minute)" };
    return b.up ? { port: b.port } : { why: b.error || "it is starting" };
  };
  try {
    const other = readLeadState(o.ledgerDir);
    if (other && other.pid !== process.pid) throw new Error(`a lead MCP already runs for this ledger dir (pid ${other.pid})`);
    s = await serveLeadMcp({ doers: o.doers, tokens: tokenStore(leadTokensFile(o.ledgerDir)), port: o.port ?? 0, mcp, route: mcpRoute({ dial: routes.dial, bridge: bridgeOf, record: callLog(o.ledgerDir), ...(o.say ? { say: o.say } : {}) }), ...(o.scope ? { scope: o.scope } : {}), ...(o.hold ? { hold: o.hold } : {}), ...(o.listed ? { listed: o.listed } : {}), ...(o.called ? { called: o.called } : {}) });
  } catch (e) { free(); throw e; }
  let hosts: TunnelState = {};
  let linked: string[] = [];
  let stopLinks: (() => Promise<void>) | undefined;
  let paseo: PaseoHost[] | undefined;
  let closed = false;
  const rows = (): Record<string, BridgeRow> => Object.fromEntries([...bridges].map(([n, b]) => [n, { host: b.host, port: b.port, up: b.up }]));
  const save = (): void => {
    if (closed) return;
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ pid: process.pid, port: s.port, hosts, ...(o.firstDoer !== undefined ? { firstDoer: o.firstDoer } : {}), rotationStrategy: STRATEGY, roleDefaults: [...ROLE_DEFAULTS, "roleStarts"], ...(o.daemon ? { linked } : {}), ...(paseo ? { paseo } : {}), ...(bridges.size > 0 ? { bridges: rows() } : {}) }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  };
  // where a stdio server's bridge runs: home here; another host by Paseo's rows of the last look and the config (its
  // terminal lives in a project's folder there); a string says why it cannot run now
  const placeOf = (sv: McpServer): BridgeAt | string => {
    if (sv.host === "home") return null;
    if (!o.daemon) return `no Paseo daemon here to reach host ${sv.host}`;
    if (paseo === undefined) return "the controller has not listed Paseo's hosts yet";
    let h;
    try { h = findHost(joinHosts(hostWordsOf(o.configFile), paseo), sv.host); } catch (e) { return e instanceof Error ? e.message : String(e); }
    if (!h.listed || !h.online) return `host ${h.name} is not linked now`;
    const cwd = Object.values(h.projects)[0];
    if (cwd === undefined) return `host ${h.name} has no project in Mission's config (the bridge's terminal needs a folder there)`;
    return { serverId: h.serverId, cwd };
  };
  // the owner of this controller's bridge terminals on the hosts: a stable id of its ledger dir (no path goes there)
  const owner = createHash("sha256").update(resolve(o.ledgerDir)).digest("hex").slice(0, 8);
  const startOf = (sv: McpServer, at: BridgeAt): BridgeStart => {
    if (o.bridge) return o.bridge(sv, at);
    const spec = bridgeSpec(sv);
    if (at === null) return (signal) => startHomeBridge(spec, { signal, ...(o.say ? { say: o.say } : {}) });
    const origin = o.daemon;
    if (!origin) throw new Error("no Paseo daemon here");
    return hostBridgeStart({ origin, serverId: at.serverId, cwd: at.cwd, spec, owner });
  };
  // the bridges as the config and the hosts say now: a keeper for each new one, the old one closed when its server goes
  // or its words or place change
  const syncOnce = async (): Promise<void> => {
    if (closed) return;
    const next = new Map<string, { sv: McpServer; at: BridgeAt | string; key: string }>();
    for (const sv of mcp().servers) {
      if (sv.reach.kind !== "stdio") continue;
      const at = placeOf(sv);
      next.set(sv.name, { sv, at, key: wordsOf(sv) + "\n" + (at === null ? "home" : typeof at === "string" ? "none " + at : at.serverId + " " + at.cwd) });
    }
    const gone: Promise<void>[] = [];
    for (const [name, b] of bridges) { if (next.get(name)?.key === b.key) continue; bridges.delete(name); gone.push(b.close()); }
    await Promise.all(gone);
    for (const [name, n] of next) {
      if (bridges.has(name) || closed) continue;
      const port = bridgePort(n.sv);
      const live = { key: n.key, host: n.sv.host, port, up: false, error: typeof n.at === "string" ? n.at : "it is starting", close: async (): Promise<void> => {} };
      bridges.set(name, live);
      if (typeof n.at === "string") continue;
      try {
        live.close = keepBridge({ start: startOf(n.sv, n.at), port, say: (l) => o.say?.(`mcp ${name}: ${l}`), onState: (st) => { if (bridges.get(name) !== live) return; live.up = st.up; live.port = st.port; live.error = st.error; save(); } }).close;
      } catch (e) { live.error = e instanceof Error ? e.message : String(e); }
    }
    save();
  };
  let syncing: Promise<void> = Promise.resolve();
  const syncBridges = (): Promise<void> => (syncing = syncing.then(syncOnce).catch((e) => { o.say?.(`mcp bridges: ${e instanceof Error ? e.message : String(e)}`); }));
  let bridgeTimer: ReturnType<typeof setInterval> | undefined;
  // no bridge after a close, or after a start that failed: the round that runs ends first, then each keeper (which
  // aborts and waits for its own start)
  const shutBridges = async (): Promise<void> => {
    closed = true;
    clearInterval(bridgeTimer);
    await syncing;
    await Promise.all([...bridges.values()].map((b) => b.close()));
    bridges.clear();
  };
  // the file goes first, so nothing reads ports that are about to close; only our own file
  const drop = (): void => { if (readLeadState(o.ledgerDir)?.pid === process.pid) rmSync(file, { force: true }); };
  // each host through Paseo's link and a broker there, kept by keepHost
  const viaBroker: TunnelState = {};
  const merge = (): void => { hosts = { ...viaBroker }; save(); };
  // the broker hosts, as Paseo lists them joined with the config (server/host-list.ts), looked at again every minute:
  // a keeper for each new one, the old keeper closed when its host goes or its words change
  const keepers = new Map<string, { key: string; close: () => Promise<void> }>();
  let looking: Promise<void> | null = null, timer: ReturnType<typeof setInterval> | undefined, round = 0;
  const LOOK_MS = o.lookMs ?? 30_000;
  const lookOnce = async (mine: number): Promise<void> => {
    if (!o.daemon || closed) return;
    let rows: PaseoHost[];
    try {
      const d = await o.daemon();
      try { rows = await paseoHosts(d.c); } finally { void Promise.resolve().then(() => d.close()).catch(() => {}); }
    } catch (e) { o.say?.(`hosts: cannot list Paseo's hosts: ${e instanceof Error ? e.message : String(e)}`); return; }
    // a look that came back after its deadline (a newer one runs), or after close: its rows go
    if (closed || mine !== round) return;
    paseo = rows;
    const want = brokerHosts(joinHosts(hostWordsOf(o.configFile), rows));
    const gone: Promise<void>[] = [];
    for (const [name, k] of keepers) {
      const h = want.find((x) => x.name === name);
      if (h && k.key === `${h.serverId}:${h.port}`) continue;
      keepers.delete(name); delete viaBroker[name]; gone.push(k.close());
    }
    await Promise.all(gone);
    for (const h of want) {
      if (keepers.has(h.name) || closed) continue;
      // in the map before the keeper starts: a keeper may say its state at once
      const live = { key: `${h.serverId}:${h.port}`, close: async (): Promise<void> => {} };
      keepers.set(h.name, live);
      try {
        live.close = (o.keep ?? keepHost)({
          origin: o.daemon, serverId: h.serverId, leadPort: h.port, leadMcpPort: () => s.port, cwd: h.cwd, say: o.say,
          onState: (st) => { if (keepers.get(h.name) !== live) return; if (st.up) viaBroker[h.name] = { serverId: h.serverId, remotePort: h.port }; else delete viaBroker[h.name]; merge(); },
        }).close;
      } catch (e) { keepers.delete(h.name); delete viaBroker[h.name]; o.say?.(`host ${h.name}: no keeper: ${e instanceof Error ? e.message : String(e)}`); }
    }
    merge();
    // a host listed or gone moves the bridges on it
    void syncBridges();
  };
  // one look at a time, each under a deadline: a call over a dead link may never settle, and the next look goes on
  const look = (): Promise<void> => (looking ??= (async () => {
    const mine = ++round;
    let t: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([lookOnce(mine), new Promise<void>((done) => { t = setTimeout(() => { round++; o.say?.(`hosts: a look took over ${LOOK_MS / 1000} s; again at the next`); done(); }, LOOK_MS); })])
      .catch((e) => { o.say?.(`hosts: ${e instanceof Error ? e.message : String(e)}`); })
      .finally(() => clearTimeout(t));
  })().finally(() => { looking = null; }));
  const keep = (): void => {
    if (!o.daemon) return;
    void look();
    const t: any = setInterval(() => { void look(); }, o.hostsMs ?? HOSTS_MS);
    t.unref?.();
    timer = t;
  };
  try {
    // the bridges of the stdio servers: home's now, the other hosts' at each look; the config again every round
    void syncBridges();
    const bt: any = setInterval(() => { void syncBridges(); }, o.hostsMs ?? HOSTS_MS);
    bt.unref?.();
    bridgeTimer = bt;
    merge();
    // the broker hosts only once the rest is up: a failed start leaves no keeper running
    keep();
    if (o.daemon) stopLinks = watchLinkedLeads(leadTokensFile(o.ledgerDir), o.daemon, s, ids => { linked = ids; save(); }, o.say, undefined,
      callStore(resolve(o.ledgerDir, ".link-calls.jsonl")));
  } catch (e) {
    // a failed start leaves no state file, no timer and no keeper
    closed = true;
    clearInterval(timer);
    clearInterval(bridgeTimer);
    drop();
    await Promise.all([...[...keepers.values()].map((k) => Promise.resolve().then(() => k.close()).catch(() => {})), shutBridges()]);
    keepers.clear();
    routes.close();
    await s.close();
    throw e;
  } finally { free(); }
  return {
    port: s.port,
    state: () => ({ pid: process.pid, port: s.port, hosts, ...(bridges.size > 0 ? { bridges: rows() } : {}) }),
    look,
    bridges: syncBridges,
    close: async () => { closed = true; clearInterval(timer); drop(); routes.close(); await stopLinks?.(); await Promise.all([...[...keepers.values()].map((k) => k.close()), shutBridges()]); keepers.clear(); await s.close(); },
  };
}

/** The hold of a far lead's turn at home: its mission's road in the ledger here, the doers and workers in this
 *  machine's live Paseo homes (as bin/mission-hook gives them), and the road nudge unless its host loads the mission
 *  plugin (a token with a plugin: that plugin sends the nudge). The config is read at each call. */
export function holdAtHome(env: Record<string, string | undefined>, configFile?: string): (lead: Lead, facts: TurnFacts) => Promise<string | null> {
  return async (lead, facts) => {
    const at = lead.mission.indexOf("/");
    if (at <= 0) return null;
    const [{ loadConfig }, d] = await Promise.all([import("./core/config.ts"), import("./daemon-port.ts")]);
    const cfg = loadConfig(env, configFile), { live, own } = d.daemonHomes(env), other = d.otherHomeOf(cfg.paseoHome, live, own);
    return holdReason(cfg, { project: lead.mission.slice(0, at), mission: lead.mission.slice(at + 1) }, facts, lead.agentId,
      { homes: other === "" ? [cfg.paseoHome] : [cfg.paseoHome, other], live: d.running, holdOnly: Boolean(lead.plugin) });
  };
}

/** mission lead-mcp: serve on loopback, with a broker on each linked host, until a signal; says the port it took. The exit code. */
export async function runLeadMcp(ledgerDir: string, configFile: string, port: number, say: (line: string) => void, paseoHome?: string, mail?: MailWhere): Promise<number> {
  // Mission's daemon, for the hosts (a fresh client for each round of a host)
  const daemon = async (): Promise<{ c: any; close: () => Promise<void> }> => {
    const [{ loadConfig }, { daemonClient }] = await Promise.all([import("./core/config.ts"), import("./daemon-port.ts")]);
    // the home the mission command resolved ("daemon": "own" names Mission's daemon; loadConfig reads only paseoHome)
    const c = await daemonClient({ ...loadConfig(process.env, configFile), ...(paseoHome ? { paseoHome } : {}) }, process.env, 10_000);
    return { c, close: async () => { await Promise.resolve().then(() => c.close()).catch(() => {}); } };
  };
  const tools = toolsWatch({
    file: resolve(ledgerDir, MISSING_FILE), far: () => farAgents(ledgerDir), say: (l) => say("lead-mcp: " + l + "\n"),
  });
  // when the last call home that went well came, of a doer on its lead's token, for the proof of its move (server/move-keeper.ts)
  const calls = new Map<string, number>();
  let s: Awaited<ReturnType<typeof startLeadMcp>>;
  try { s = await startLeadMcp({ ledgerDir, configFile, port, daemon, listed: tools.came, called: (agent, host, at) => { calls.set(host + "\n" + agent, at); }, doers: mail ? homeDoers(mail,ledgerDir,configFile) : undefined, say: (l) => say("lead-mcp: " + l + "\n"), hold: holdAtHome(process.env, configFile), firstDoer: COMMAND_VERSION }); }
  catch (e) {
    // another one runs: its own code (3), so systemd does not start this one again and again (server/controller.ts)
    if (e instanceof Error && /already runs/.test(e.message)) { say(`lead-mcp: ${e.message}\n`); return 3; }
    throw e;
  }
  say(`lead-mcp: listening on 127.0.0.1:${s.port}\n`);
  // the rotation keeper (server/rotation.ts): moves a lead whose account is out; nothing without "rotation" in the config
  // Mission's daemon and each online host linked to it: the leads run on the hosts, with the hosts' own accounts
  const [{ keepAccounts }, { keepCompacts }, { keepMail }, { loadConfig, watchedAccounts }, { besideHomes, portOn, hostPort }, { keepHeartbeats, controllerId }, { hostRead, probeBook }, { keepFirstDoers }, { keepCrew }, { termOpener }, { keepMoves }, { bookFile, reviewAgain }] = await Promise.all([import("./rotation.ts"), import("./compact.ts"), import("./mediator.ts"), import("./core/config.ts"), import("./daemon-port.ts"), import("./heartbeat.ts"), import("./probe.ts"), import("./first-doer.ts"), import("./crew-see.ts"), import("./host-start.ts"), import("./move-keeper.ts"), import("./move-look.ts")]);
  // the ports open anew at each look: one line for each daemon, said again when it changes or after an hour
  const unread = sayChanged((l) => say("lead-mcp: " + l + "\n"));
  const ports = async () => {
    const d = await daemon();
    let listed = true;
    const rows = await paseoHosts(d.c).catch(() => { listed = false; return [] as PaseoHost[]; });
    // a route that does not open is said by the keeper, by host
    // a route has 20 s to open: a slow one is said by the keeper (and closed when it does open), the others go on, so
    // the heartbeat of a host that answers is not held past its cache
    const bounded = (serverId: string, name: string) => {
      const open = hostPort(d.c, serverId, false, (l) => unread(serverId, `accounts: ${name}: ${l}`));
      let late: ReturnType<typeof setTimeout> | undefined;
      const slow = new Promise<never>((_, fail) => { late = setTimeout(() => {
        fail(new Error("no answer in 20 s"));
        void open.then((l) => l.close()).catch(() => {});
      }, 20_000); });
      return Promise.race([open, slow]).finally(() => clearTimeout(late));
    };
    const far = await Promise.all(rows.filter((h) => h.online).map((h) => bounded(h.serverId, h.label || h.serverId).then(
      (l) => ({ name: h.label || h.serverId, id: h.serverId, ...l }),
      (e: unknown) => ({ name: h.label || h.serverId, error: `its route did not open: ${e instanceof Error ? e.message : String(e)}` }),
    )));
    const linked = far.flatMap((l) => ("port" in l ? [l] : []));
    return {
      // Missing host inventory must not look like a single-daemon doer roster.
      listed,
      // also of one that is offline
      names: Object.fromEntries(rows.map((h) => [h.serverId, h.label || h.serverId])),
      ports: [{ name: "home", id: "home", port: portOn(d.c, true, (l) => unread("home", `accounts: home: ${l}`)) }, ...far.map((l) => ("port" in l ? { name: l.name, id: l.id, port: l.port } : l))],
      close: async () => { await Promise.all(linked.map((l) => l.close().catch(() => {}))); await d.close(); },
    };
  };
  const waitFile = resolve(ledgerDir, ".account-waits.json");
  // each host's account probes (server/probe.ts), by its id, for Engines to show; a host keeps its last probes until its
  // next usage read, also across a restart (a file that does not read starts empty)
  const probeFile = resolve(ledgerDir, ".account-probes.json");
  // the file: each host's usage read and heartbeats (kept apart: server/probe.ts probeBook) and what to show from them
  const probes = probeBook((() => {
    try {
      const kept: unknown = JSON.parse(readFileSync(probeFile, "utf8"));
      return kept && typeof kept === "object" && !Array.isArray(kept) ? Object.fromEntries(Object.entries(kept).map(([h, v]) => [h, hostRead(v)])) : {};
    } catch { return {}; }
  })(), (host) => memory.refused(host).map((r) => r.id), (all) => {
    const tmp = probeFile + "." + process.pid;
    writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
    renameSync(tmp, probeFile);
  }, (host) => memory.refused(host).filter((r) => Date.now() - r.at >= REFUSED_WEEK_MS).map((r) => r.id));
  // the accounts the Codex watch may move work to: probed as the rotation's are, so no move is blind
  const also = (): Record<string, string[]> => { try { return watchedAccounts(loadConfig(process.env, configFile).codexWatch); } catch { return {}; } };
  // the rotation and the Codex watch move the same leads: one memory, so that a lead is switched once
  // kept in a file, so that a restart of the controller neither moves a lead again nor forgets an account that is out
  // a person's own moves hold both back (docs/research/move-account.md)
  const holds = moveHolds(ledgerDir);
  const memory = accountMemory(Date.now, memoryFile(resolve(ledgerDir, ".account-memory.json")), (l) => say("lead-mcp: " + l + "\n"), holds);
  const moves = moveFiles(ledgerDir, (f) => say(`lead-mcp: accounts: ${f} does not read: the agent of that move may be stopped\n`));
  const accounts = keepAccounts({
    // the same daemon as above, with its config as it is then
    term: (...at) => termOpener({ ...loadConfig(process.env, configFile), cacheDir: "", ...(paseoHome ? { paseoHome } : {}) })(...at),
    also,
    tools,
    memory,
    moves,
    probeFile: roomFile(process.env),
    waits(snapshot) {
      const data = JSON.stringify(snapshot);
      if (statSync(waitFile, { throwIfNoEntry: false })?.isFile() && readFileSync(waitFile, "utf8") === data) return;
      if (!Object.keys(snapshot).length) { rmSync(waitFile, { force: true }); return; }
      const tmp = waitFile + "." + process.pid;
      writeFileSync(tmp, data, { mode: 0o600 });
      renameSync(tmp, waitFile);
    },
    probes: (host, list) => probes.put(host, list, true),
    // a heartbeat's failed turn puts its account out, for a while from that turn (shared/beat-pace.ts)
    outs: probes.outs,
    beats: probes.beats,
    cfg: () => ({ ...loadConfig(process.env, configFile), cacheDir: "" }),
    ports,
    // a lead of a mission with no ledger here is another controller's
    ours: (a) => statSync(`${ledgerDir}/${a.labels.project ?? ""}/${a.labels.mission ?? ""}.jsonl`, { throwIfNoEntry: false })?.isFile() === true,
    say: (l) => say("lead-mcp: " + l + "\n"),
  });
  // the heartbeat (server/heartbeat.ts): a background chat for each rotation account that reads no usage (a long-term
  // token), one short prompt each beat; a write of its probes that fails is said, and it beats on
  const beats = keepHeartbeats({
    also,
    refused: memory.refused,
    owner: controllerId(resolve(ledgerDir, ".controller-id")),
    cfg: () => ({ ...loadConfig(process.env, configFile), cacheDir: "" }),
    ports,
    probes: (host, list) => { try { probes.put(host, list, false); } catch (e) { say("lead-mcp: accounts: heartbeat probes were not kept: " + (e instanceof Error ? e.message : String(e)) + "\n"); } },
    say: (l) => say("lead-mcp: " + l + "\n"),
  });
  // the compaction keeper (server/compact.ts): "/compact" to an idle Claude agent before its prompt cache expires, on the
  // same daemons; nothing without "compact" in the config
  // only the leads this controller holds (as rotation), not a mission that is done or parked (its ledger, read for a lead
  // that is due only)
  const ledgerOf = (a: { labels: Record<string, string> }): string => `${ledgerDir}/${a.labels.project ?? ""}/${a.labels.mission ?? ""}.jsonl`;
  const compacts = keepCompacts({
    held: holds.agent,
    cfg: () => ({ ...loadConfig(process.env, configFile), cacheDir: "" }),
    ports,
    // a label that is no path (a NUL in it) throws: that lead is not ours, the others go on
    ours: (a) => { try { return statSync(ledgerOf(a), { throwIfNoEntry: false })?.isFile() === true; } catch { return false; } },
    ledger: (a) => {
      let text = "";
      try { text = readFileSync(ledgerOf(a), "utf8"); } catch { return null; }
      return text.split("\n").flatMap((l) => { try { const v: unknown = JSON.parse(l); return v !== null && typeof v === "object" && !Array.isArray(v) ? [Object.fromEntries(Object.entries(v))] : []; } catch { return []; } });
    },
    say: (l) => say("lead-mcp: " + l + "\n"),
  });
  // the first doer of a new mission (server/first-doer.ts): started once and its lead told once, on the same daemons;
  // nothing while no request is open
  const firstDoers = keepFirstDoers({ cfg: () => ({ ...loadConfig(process.env, configFile), ...(paseoHome ? { paseoHome } : {}), ledgerDir, cacheDir: "" }), ports, models: memory.models, full: (host, usage, asked) => memory.full(host, usage, 100, false, asked), say: (l) => say("lead-mcp: " + l + "\n") });
  // the agents of each mission that hold no place (server/crew-see.ts): a file for status and road, and one word to the lead
  const crew = keepCrew({ cfg: () => ({ ...loadConfig(process.env, configFile), ledgerDir, cacheDir: "" }), ports, say: (l) => say("lead-mcp: " + l + "\n") });
  // the mediator (server/mediator.ts): held notes go as one block per receiver a window; the config is read each look,
  // so "mediator": "off" sends what is held at the next look (the kill switch). It finds a lead as mission send does, on
  // the port the mission command gives (server/mission-port.ts); with none given, no mediator
  // the Codex usage watch (server/codex-watch.ts): at the word's switch point, the config's Codex lead and the Codex
  // leads and running agents of the same daemons move to Claude; nothing without "codexWatch" in the config. Its state
  // and the config file before its one write sit beside the ledgers (machine facts stay out of the repo)
  const { keepCodexWatch, usageReportsOf } = await import("./codex-watch.ts");
  const watchFile = resolve(ledgerDir, ".codex-watch.json");
  const put = (path: string, text: string): void => {
    const tmp = path + "." + process.pid;
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, path);
  };
  const codexWatch = keepCodexWatch({
    word: () => loadConfig(process.env, configFile).codexWatch,
    reports: async () => {
      const d = await daemon();
      try { return usageReportsOf((await d.c.listUsageReports({ forceRefresh: true })).reports); } finally { await d.close(); }
    },
    ports,
    memory,
    probes: probes.shown,
    probeFile: roomFile(process.env),
    config: { read: () => readFileSync(configFile, "utf8"), write: (text, was) => writeWatchedConfig(configFile, was, text), keep: (name, text) => put(resolve(ledgerDir, ".codex-watch-" + name + ".json"), text) },
    state: {
      read: () => {
        try {
          const v: unknown = JSON.parse(readFileSync(watchFile, "utf8"));
          if (!v || typeof v !== "object") return null;
          const reset: unknown = Reflect.get(v, "reset"), pending: unknown = Reflect.get(v, "pending");
          if (typeof reset !== "string" || !pending || typeof pending !== "object") return null;
          return { reset, changed: Reflect.get(v, "changed") === true, pending: Object.fromEntries(Object.entries(pending).filter((e): e is [string, number] => typeof e[1] === "number")) };
        } catch { return null; }
      },
      write: (state) => put(watchFile, JSON.stringify(state)),
    },
    say: (l) => say("lead-mcp: " + l + "\n"),
  });
  const mailer = mail ? keepMail({ ledgerDir, cfg: () => loadConfig(process.env, configFile), port: (also, remembered) => mailPort(mail, ledgerDir, configFile, also, remembered), say: (l) => say("lead-mcp: " + l + "\n") }) : null;
  // the moves that a person asked for (server/move-keeper.ts); with no such request it only looks for files. It needs no word in the config
  const moveCfg = () => { const c = loadConfig(process.env, configFile), home = paseoHome ?? c.paseoHome; return { ...c, configFile, ledgerDir, cacheDir: "", paseoHome: home, ...besideHomes(process.env, home) }; };
  const people = keepMoves({
    ledgerDir, ports,
    review: async (s, gate) => {
      if (gate) return reviewAgain({ cfg: moveCfg(), book: bookFile(process.env, configFile), ...gate }, s);
      const d = await daemon(), peers: { close: () => Promise<void> }[] = [];
      try {
        const home = { ...portOn(d.c), host: async (id: string) => { const peer = await hostPort(d.c, id); peers.push(peer); return peer.port; } };
        return await reviewAgain({ cfg: moveCfg(), home, book: bookFile(process.env, configFile) }, s);
      } finally { await Promise.all(peers.map((p) => p.close().catch(() => {}))); await d.close(); }
    },
    other: memory.recent,
    sent: (s) => memory.person(s.place, { id: s.agentId, updatedAt: s.seen }, s.from, s.to, s.requestId),
    mail: memory,
    back: async (s, port) => { memory.personStays(s.place, s.agentId); await memory.behind(s.place, s.agentId, port.letGo, s.requestId); },
    called: (place, id) => calls.get(place + "\n" + id) ?? 0,
    say: (l) => say("lead-mcp: " + l + "\n"),
  });
  const sigs = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  await new Promise<void>((done) => { for (const sig of sigs) process.once(sig, () => done()); });
  // a second signal while closing: exit now
  for (const sig of sigs) process.once(sig, () => process.exit(1));
  accounts.close();
  beats.close();
  await compacts.close();
  await firstDoers.close();
  await crew.close();
  await codexWatch.close();
  await people.close();
  mailer?.close();
  await s.close();
  return 0;
}

/** What the mediator needs to find a lead as mission send does: the mission command's config and the daemon beside the
 *  home (cmds/mission.ts). */
export interface MailWhere { cfg: Parameters<typeof missionPort>[0]; besideHome: string; env: Record<string, string | undefined> }
/** The mediator's port (server/mission-port.ts), opened at each look: a daemon beside the home that started since is in;
 *  one that runs but does not answer stops the look, as a lead there would not be seen. */
async function mailPort(w: MailWhere, ledgerDir: string, configFile: string, also: string[], remembered: string[] = []): Promise<import("./mission-port.ts").MissionPort> {
  const [{ missionPort: open }, { running }] = await Promise.all([import("./mission-port.ts"), import("./daemon-port.ts")]);
  const other = w.env.PASEO_HOST || !running(w.besideHome) ? "" : w.besideHome;
  const l = await open(w.cfg, other, w.env, { ledgerDir, configFile, argv: [], strict: true, also, remembered });
  if ("refused" in l) throw new Error(l.refused);
  return l;
}

function homeDoers(w: MailWhere, ledgerDir: string, configFile: string) {
  return doerAccess({ ...w.cfg, socket: "" }, async hosts => {
    const port = await mailPort(w, ledgerDir, configFile, hosts);
    try {
      if (port.offline.length) throw new Error("offline");
      const ids = new Set(["home", ...hosts, ...port.hosts.map(h => h.serverId)]);
      if (port.at("beside")) ids.add("beside");
      return (await Promise.all([...ids].map(async host => {
        if (!host) throw new Error("missing server id");
        const p = port.at(host);
        if (!p) throw new Error("host unavailable");
        return (await p.agents("all")).map(a => ({ ...a, host }));
      }))).flat();
    } finally { await port.close(); }
  });
}

/** The lead on another host that the environment names (MISSION_FAR_MISSION, MISSION_FAR_HOST, PASEO_AGENT_ID), when the
 *  tokens file has that lead; else none: the two words name no mission by themselves. MISSION_FAR_DOER (a doer of that
 *  lead, x-mission-doer) changes only who the command says wrote (cmds/mission.ts), never the mission; MISSION_FAR_ROLE (reviewer,
 *  x-mission-role) only narrows that one to the reviewer's rules. */
export function remoteCaller(ledgerDir: string, env: Record<string, string | undefined>) {
  const mission = env.MISSION_FAR_MISSION ?? "", host = env.MISSION_FAR_HOST ?? "", id = env.PASEO_AGENT_ID ?? "";
  if (mission === "" || host === "" || id === "") return undefined;
  // a sender (a plain process on a host) is never a lead here
  const l = tokenStore(leadTokensFile(ledgerDir)).has((x) => x.kind !== "sender" && x.mission === mission && x.serverId === host && x.agentId === id);
  return l ? { mission: l.mission, host: l.serverId, name: l.name ?? l.serverId.slice(0, 8), checkout: l.checkout } : undefined;
}

/** A sender's call (a plain process on a host, server/lead-tokens.ts kind "sender") as it runs: its text says who sent
 *  it, and it goes with no agent id (never as a lead); MISSION_FAR_SENDER lets mission mcp run that send. */
export function asSender(lead: Lead, m: Msg): { m: Msg; env: Record<string, string> } {
  const name = lead.agentId.replace(/^sender-/, ""), host = lead.name ?? lead.serverId.slice(0, 8);
  const a = m.params?.arguments;
  const args = a !== null && typeof a === "object" && !Array.isArray(a) && typeof (a as Record<string, unknown>).text === "string"
    ? { ...a, text: `From ${name} on host ${host}: ${(a as Record<string, unknown>).text as string}` } : a;
  return { m: { ...m, params: { ...m.params, arguments: args } }, env: { PASEO_AGENT_ID: "", MISSION_FAR_MISSION: "", MISSION_FAR_HOST: "", MISSION_FAR_SENDER: name } };
}

/** Serves until close. */
export async function serveLeadMcp(o: LeadMcpOptions): Promise<LeadMcp> {
  // the runner runs this program again with the lead's words: it must be the mission program, not a host of this module
  const self = process.argv[1] ?? "";
  if (!o.scope && !(self.startsWith("/$bunfs/") || /\/cmds\/mission\.ts$/.test(self))) throw new Error("serve the lead MCP from the mission program (mission ...), not from another program");
  const scope = o.scope ?? (await createScope({ capsules: [mcpTool] }).ready);
  // the runner reads this program's path when it is built: build it now, at start, before any go-live swap can replace
  // the file (the first request may come after one; cmds/mcp.ts runner)
  await scope.resolve(mcpTool.runner);
  /** each lead's calls, one at a time, in the order they came (as mission mcp on stdio) */
  const chains = new Map<string, Promise<unknown>>();
  const inTurn = <T>(who: string, f: () => Promise<T>): Promise<T> => {
    const next = (chains.get(who) ?? Promise.resolve()).then(f, f);
    chains.set(who, next.then(() => {}, () => {}));
    return next;
  };
  /** the reads of each lead that run at once, at most MAX_READS: each runs a mission process here */
  const reads = new Map<string, { n: number; wait: (() => void)[] }>();
  const reading = async <T>(who: string, f: () => Promise<T>): Promise<T> => {
    const s = reads.get(who) ?? { n: 0, wait: [] };
    reads.set(who, s);
    while (s.n >= MAX_READS) await new Promise<void>((go) => { s.wait.push(go); });
    s.n++;
    try { return await f(); } finally { s.n--; s.wait.shift()?.(); if (s.n === 0 && s.wait.length === 0) reads.delete(who); }
  };
  /** the calls that run, by the token's hash and the request id: a cancel of that lead ends its call */
  const running = new Map<string, AbortController>();
  /** still: the token still names this lead (a call that waited in the queue may find it taken back) */
  const answer = async (lead: Lead, who: string, m: unknown, still: () => boolean, linked = false, doer = "", role = ""): Promise<object | null> => {
    if (m === null || typeof m !== "object" || Array.isArray(m)) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } };
    const x = m as Msg;
    // an answer from the client (no method) is taken and not answered
    if (typeof x.method !== "string") return null;
    if (x.id === undefined) {
      if (x.method === "notifications/cancelled") {
        const rid = x.params?.requestId;
        if (typeof rid === "string" || typeof rid === "number") running.get(`${who} ${JSON.stringify(rid)}`)?.abort();
      }
      return null;
    }
    // the Stop hook of a far lead: the facts of its turn in, what to tell it out. The mission is the token's; a sender has
    // no road. A read: it waits for no write of that lead.
    if (x.method === "mission/hold") {
      if (!o.hold) return { jsonrpc: "2.0", id: x.id, error: { code: -32601, message: "no method mission/hold here" } };
      // a reporter has no road of its own and shows a board: no hold, and no nudge to write a road (as home's hook)
      // a doer's turn is not the lead's: no hold of it
      if (lead.kind === "sender" || doer !== "" || lead.mission.endsWith("/reporter")) return { jsonrpc: "2.0", id: x.id, result: { reason: null } };
      const hold = o.hold, facts = factsOf(x.params);
      try { return { jsonrpc: "2.0", id: x.id, result: { reason: await reading(who, () => hold(lead, facts)) } }; }
      catch (e) { return { jsonrpc: "2.0", id: x.id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } }; }
    }
    const no = await scope.run(mcpTool.refusal, { input: { lead, m: x } });
    if (no.kind !== "ok") return { jsonrpc: "2.0", id: x.id, result: { content: [{ type: "text", text: no.text }], isError: true } };
    // a doer of this lead (its shim says so, server/lead-shim.ts childOf): the ledger of the token's mission, no more; or its
    // reviewer, which its place at home or its label there tells from a doer (src/mission/who.ts)
    const t = x.method === "tools/call" ? TOOLS.find((y) => y.name === x.params?.name) : undefined;
    if (doer !== "" && x.method === "tools/call" && x.params?.name !== "verdict" && !DOER_TOOLS.includes(String(x.params?.name)) && (t === undefined || changes(t, x.params?.arguments))) return { jsonrpc: "2.0", id: x.id, result: { content: [{ type: "text", text: `mission: a doer does not ${String(x.params?.name)}: its lead does. A doer of ${lead.mission} runs ${DOER_TOOLS.join(", ")}` }], isError: true } };
    // a sender sees only send; its send runs as asSender says
    if (lead.kind === "sender" && x.method === "tools/list") return { jsonrpc: "2.0", id: x.id, result: { tools: toolList.filter((y) => y.name === "send") } };
    const run = lead.kind === "sender" ? asSender(lead, x) : { m: x, env: { PASEO_AGENT_ID: lead.agentId, MISSION_FAR_MISSION: lead.mission, MISSION_FAR_HOST: lead.serverId, MISSION_FAR_DOER: doer, MISSION_FAR_ROLE: role,
      ...(linked && lead.plugin && (x.params?.name === "open" || x.params?.name === "close")
        ? { MISSION_CHECK_ID: String(x.id), MISSION_CHECK_PLUGIN: lead.plugin } : {}) } };
    const key = `${who} ${JSON.stringify(x.id)}`, stop = new AbortController();
    if (running.has(key)) return { jsonrpc: "2.0", id: x.id, error: { code: -32600, message: `id ${JSON.stringify(x.id)} is pending already` } };
    running.set(key, stop);
    try {
      // who asks is the token's lead: its agent id goes to the command, as the harness gives it to mission mcp on stdio
      const go = (): Promise<object | null> => {
        if (stop.signal.aborted) return Promise.resolve(null);
        // a write that waited behind another while a retire took the token back: not made, nor a send as nobody
        if (!still()) return Promise.resolve({ jsonrpc: "2.0", id: x.id, result: { content: [{ type: "text", text: "mission: this lead's token is taken back (the lead is retired): not run" }], isError: true } });
        return scope.run(mcpTool.handle, { input: { m: run.m, env: run.env, signal: stop.signal, transport: linked ? "plugin" : "http" } });
      };
      // the writes of a lead one at a time, in order; a read waits for none: a check of that lead's close that reads the
      // road (the mission command on its host) would else wait for the close that waits for it
      if (t === undefined || !changes(t, x.params?.arguments)) return await reading(who, go);
      // a term waits for the human, for minutes: it takes a lane of its own (one term of a lead at a time), so the
      // lead's other writes, and its doers', do not wait behind it till the far host gives up (b-home-hang). terms
      // waits in that lane: no keys to, nor a read of, a terminal while the human is asked there
      return await inTurn(t.name === "term" || t.name === "terms" ? who + " term" : who, go);
    } finally { if (running.get(key) === stop) running.delete(key); }
  };
  const send = (res: ServerResponse, code: number, body?: unknown, head: Record<string, string> = {}): void => {
    res.writeHead(code, { ...(body === undefined ? {} : { "content-type": "application/json" }), ...head });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  const body = (req: IncomingMessage): Promise<string | null> => new Promise((done) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on("data", (b: Buffer) => { size += b.length; if (size > MAX_BODY) { done(null); req.destroy(); } else parts.push(b); });
    req.on("end", () => done(Buffer.concat(parts).toString("utf8")));
    req.on("error", () => done(null));
  });
  const linkedHttp = linkedMcp();
  const server = createServer(async (req, res) => {
    try {
      // a page of a browser on this machine must not reach the tools (DNS rebinding): only a local host, no other origin
      const origin = req.headers.origin, host = req.headers.host ?? "";
      if (!LOCAL.test(host) || (origin !== undefined && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin))) { send(res, 403, { error: "not a local request" }); return; }
      const path = (req.url ?? "").split("?")[0] ?? "";
      if (path === "/doer") {
        const access = o.doers;
        try {
          if (!access || req.method !== "POST" || Object.keys(req.headers).some(h => h.startsWith("x-mission-"))) throw new Error();
          const secret = /^Bearer ([A-Za-z0-9_-]+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
          const binding = access.find(secret);
          const m: Msg = JSON.parse(await body(req) ?? "");
          if (m.method === "notifications/initialized") { send(res, 202); return; }
          if (m.method === "tools/list") {
            o.listed?.(binding.agentId, binding.serverId);
            send(res, 200, { jsonrpc: "2.0", id: m.id, result: { tools: toolList.filter(t => DOER_TOOLS.includes(t.name)) } });
            return;
          }
          if (m.method === "tools/call") {
            if (!DOER_TOOLS.includes(String(m.params?.name))) throw new Error();
          } else if (!["initialize","ping"].includes(String(m.method))) throw new Error();
          const result = await inTurn("doer " + binding.mission, () => scope.run(mcpTool.handle, {
            input: { m, transport: "http", env: { PASEO_AGENT_ID: binding.agentId }, run: (argv: string[]) => access.run(secret, argv) },
          }));
          send(res, 200, result);
        } catch { send(res, 403, { error: "remote doer denied" }); }
        return;
      }
      const served = path.startsWith("/s/") ? path.slice(3) : null;
      if (path !== "/mcp" && served === null) { send(res, 404, { error: "no such path: /mcp, or /s/<name> for an MCP server of Mission's config" }); return; }
      if (served === null && req.method !== "POST") { send(res, 405, { error: "POST only" }, { allow: "POST" }); return; }
      const auth = req.headers.authorization ?? "", token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      const local = served === null ? undefined : linkedHttp.take(token, served);
      const lead = local ? (local.still() ? local.lead : null) : o.tokens.find(token);
      const still = local?.still ?? (() => o.tokens.find(token) !== null);
      // a token a migrate holds (server/lead-tokens.ts hold): not taken back, so the host's command keeps its file (a 5xx
      // is "not run" there, server/lead-shim.ts); a failed migrate gives it back
      if (!lead && local === undefined && o.tokens.isHeld(token)) { send(res, 503, { error: "this lead's mission is moving to another host now: try again in a minute" }); return; }
      if (!lead) { send(res, 401, { error: "no lead has this token" }, { "www-authenticate": "Bearer" }); return; }
      // an MCP server of the config: the token's mission must be granted, at each call (docs/research/controller.md part 6)
      if (served !== null) {
        if (lead.kind === "sender") { send(res, 403, { error: "a sender token only sends" }); return; }
        const grant = () => grantOf(o.mcp?.() ?? { servers: [], errors: [] }, served, lead.mission);
        const g = grant();
        if (!g.ok) { send(res, g.code, { error: g.why }); return; }
        if (!o.route) { send(res, 501, { error: `MCP server ${g.server.name} is granted to ${lead.mission}, but this controller has no route to MCP servers yet` }); return; }
        delete req.headers.authorization; delete req.headers.cookie;
        await o.route(g.server, lead, req, res, () => still() && grant().ok);
        return;
      }
      // a version the server does not speak is a 400 (Streamable HTTP); no header: 2025-03-26, as the spec says
      const version = String(req.headers["mcp-protocol-version"] ?? "2025-03-26");
      if (!VERSIONS.includes(version)) { send(res, 400, { error: `MCP-Protocol-Version ${version} is not one of ${VERSIONS.join(", ")}` }); return; }
      const who = lead.agentId + " " + lead.serverId;
      // the mission command on the lead's host says its version; one this server does not speak is told how to update
      const shim = req.headers["x-mission-shim"];
      if (shim !== undefined && shim !== SHIM_VERSION && shim !== DOER_SHIM_VERSION) { send(res, 400, { error: `the mission command on host ${lead.name ?? lead.serverId} is version ${String(shim)}; home speaks ${SHIM_VERSION}: start the lead again from home to put the new one there` }); return; }
      // a doer of this lead on its host (server/lead-shim.ts childOf): its id, so its writes say it wrote them. The token
      // is the lead's, so the same user there could go as the lead anyway: the word only lessens what a call may do
      const d = req.headers["x-mission-doer"];
      if (d !== undefined && (typeof d !== "string" || !DOER_ID.test(d) || lead.kind === "sender" || d === lead.agentId || shim !== DOER_SHIM_VERSION)) { send(res, 400, { error: `x-mission-doer is the agent id of a doer of this token's lead (letters, digits, -), with x-mission-shim ${DOER_SHIM_VERSION}: not the lead's, and a sender has none` }); return; }
      // version 2 is the doer's: with no doer word it would run as the lead
      if (d === undefined && shim === DOER_SHIM_VERSION) { send(res, 400, { error: `x-mission-shim ${DOER_SHIM_VERSION} is a doer's call: it needs x-mission-doer` }); return; }
      const doer = d ?? "";
      const came = performance.now(), ran = (x: unknown, a: object | null): void => { if (doer !== "" && x !== null && typeof x === "object" && Reflect.get(x, "method") === "tools/call" && a && "result" in a && a.result && Reflect.get(Object(a.result), "isError") !== true) o.called?.(doer, lead.serverId, came); };
      // the reviewer's label, as that host has it: another word, or none (a command from before it), says nothing
      const role = doer !== "" && req.headers["x-mission-role"] === "reviewer" ? "reviewer" : "";
      const text = await body(req);
      if (text === null) { send(res, 413, { error: "the request is too big" }); return; }
      let m: unknown;
      try { m = JSON.parse(text); } catch { send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); return; }
      if (Array.isArray(m)) {
        // a batch is 2025-03-26 only; from 2025-06-18 one message is one POST
        if (version !== "2025-03-26" || m.length === 0 || m.length > MAX_BATCH) { send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: m.length === 0 ? "an empty batch" : m.length > MAX_BATCH ? `at most ${MAX_BATCH} in a batch` : `no batch in ${version}` } }); return; }
        // in the order they came: a read after a write in one batch sees that write
        const got: object[] = [];
        for (const x of m) { const a = await answer(lead, who, x, still, false, doer, role); ran(x, a); if (a !== null) got.push(a); }
        if (got.length === 0) send(res, 202); else send(res, 200, got);
        return;
      }
      if (shim === undefined && doer === "" && lead.kind !== "sender" && m !== null && typeof m === "object" && "method" in m && m.method === "tools/list") o.listed?.(lead.agentId, lead.serverId);
      const a = await answer(lead, who, m, still, false, doer, role);
      ran(m, a);
      if (a === null) send(res, 202); else send(res, 200, a);
    } catch (err) {
      if (!res.headersSent) send(res, 500, { jsonrpc: "2.0", id: null, error: { code: -32603, message: String(err) } });
    }
  });
  await new Promise<void>((done, fail) => { server.once("error", fail); server.listen(o.port ?? 0, "127.0.0.1", () => done()); });
  const addr = server.address();
  const port = addr !== null && typeof addr === "object" ? addr.port : 0;
  return {
    port,
    async linked(binding, call, deliver) {
      const reject = (text: string) => ({ text, isError: true });
      const match = (l: Lead) => l.kind !== "sender" && !!l.plugin && l.agentId === binding.agentId &&
        l.serverId === binding.serverId && l.mission === binding.mission;
      const lead = o.tokens.has(match);
      if (!lead) return reject("mission: lead is no longer active");
      if (call.tool === "mcp.http" && deliver) {
        const still = () => !!o.tokens.has(l => match(l) && l.at === lead.at);
        return linkedHttp.forward(port, lead, call.input, still, deliver)
          .catch(() => reject("mission: linked MCP request failed"));
      }
      if (call.tool === "mcp.list") {
        if (Object.keys(call.input).length) return reject("mission: mcp.list takes no arguments");
        const servers = o.mcp ? grantedTo(o.mcp(), lead.mission) : [];
        return { text: JSON.stringify(servers.map(server => server.name)), isError: false };
      }
      const spec = SHELL_TOOLS.find(t => "mission_" + t.name === call.tool);
      if (!spec || (spec.name === "board" && !ownBoard(lead.mission, call.input)) ||
          (spec.name !== "send" && "mission" in call.input && call.input.mission !== lead.mission)) {
        return reject("mission: tool or mission outside this link");
      }
      const req = { id: call.id, method: "tools/call", params: { name: spec.name, arguments: call.input } };
      const response = await answer(lead, lead.agentId + " " + lead.serverId, req,
        () => !!o.tokens.has(l => match(l) && l.at === lead.at), true) as
        { result?: { content: { text: string }[]; isError?: boolean; _meta?: { mission: { out: string; err: string; exit: number | null } } }; error?: { message: string } } | null;
      if (!response?.result) return reject(response?.error?.message ?? "mission: no response from home");
      return { text: response.result.content.map(x => x.text).join("\n"), isError: !!response.result.isError, run: response.result._meta?.mission };
    },
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections?.(); if (!o.scope) void scope.close(); }),
  };
}
