// The mission tools over HTTP for leads on other machines (docs/research/hosts.md, Ledger and Trust): MCP's Streamable
// HTTP transport with JSON answers (no stream from the server), on this machine's loopback only; a lead on another
// machine reaches it through a tunnel (leg b-tunnel). Each request carries a lead's token, and the token, never the
// caller, says who asks: its mission, its agent id and the host it runs on. The tools and their text are those of
// mission mcp (cmds/mcp.ts). A remote lead writes only its own mission; send goes to any lead, as itself. A check would
// run on this machine, so a call that runs one is refused until checks run on the lead's host (leg b-checks).
// The tools run "this program" (cmds/mcp.ts runner): serve this only from the mission program itself.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname } from "node:path";

import { createScope } from "@tinkered/core";

import { mcpTool, type Msg, TOOLS, VERSIONS } from "../cmds/mcp.ts";
import { hostsOf, keepTunnels, type TunnelState } from "./lead-tunnel.ts";

/** What a token names. name: the host's name in the config, for the ledger lines (else the start of its serverId). at:
 *  when it was made. */
export interface Lead { mission: string; agentId: string; serverId: string; name?: string; at: string }
export interface Tokens {
  /** a new token for this lead: it is given once; the file keeps only its hash. taken: the agent ids of this machine;
   *  an id among them, or one with the same first 7 signs (a ledger line names paseo-<id7>), is refused */
  mint(lead: Omit<Lead, "at">, opts?: { now?: Date; taken?: string[] }): string;
  find(token: string): Lead | null;
  /** a lead that matches has a token (the command line takes a remote caller only then) */
  has(match: (l: Lead) => boolean): Lead | null;
  /** the tokens of the leads that match go; gives how many */
  revoke(match: (l: Lead) => boolean): number;
}

/** Where the tokens of remote leads are kept: beside the ledgers, a file no project reads. */
export const leadTokensFile = (ledgerDir: string): string => `${ledgerDir}/.lead-tokens.json`;

const hash = (token: string): string => createHash("sha256").update(token).digest("hex");

/** The tokens of remote leads, in a file of this machine (mode 0600), by the hash of each token, as a server keeps the
 *  hash of an API token and never the token. */
export function tokenStore(file: string): Tokens {
  const read = (): Record<string, Lead> => {
    try {
      const v: unknown = JSON.parse(readFileSync(file, "utf8"));
      const leads = v !== null && typeof v === "object" && "leads" in v ? (v as { leads: unknown }).leads : null;
      return leads !== null && typeof leads === "object" ? (leads as Record<string, Lead>) : {};
    } catch { return {}; }
  };
  /** one change of the file at a time, across processes: a folder is the lock; one older than a minute was left behind */
  const locked = <T>(f: () => T): T => {
    const d = `${file}.lock`;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    for (let i = 0; ; i++) {
      try { mkdirSync(d); break; } catch {
        try { if (Date.now() - statSync(d).mtimeMs > 60_000) { rmdirSync(d); continue; } } catch { continue; }
        if (i > 200) throw new Error(`the token file is locked: ${d}`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    try { return f(); } finally { try { rmdirSync(d); } catch { /* gone */ } }
  };
  const save = (leads: Record<string, Lead>): void => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, leads }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  };
  return {
    mint: (lead, opts = {}) => {
      if (!MISSION.test(lead.mission) || lead.agentId === "" || lead.serverId === "") throw new Error("a lead token needs a mission <project>/<slug>, an agent id and a host");
      const clash = (opts.taken ?? []).find((id) => id.slice(0, 7) === lead.agentId.slice(0, 7));
      if (clash !== undefined) throw new Error(`the agent id ${lead.agentId} is, or reads in a ledger as, an agent of this machine (${clash.slice(0, 7)})`);
      const token = randomBytes(32).toString("base64url");
      locked(() => {
        const leads = read();
        leads[hash(token)] = { mission: lead.mission, agentId: lead.agentId, serverId: lead.serverId, ...(lead.name ? { name: lead.name } : {}), at: (opts.now ?? new Date()).toISOString() };
        save(leads);
      });
      return token;
    },
    find: (token) => (token === "" ? null : read()[hash(token)] ?? null),
    has: (match) => Object.values(read()).find(match) ?? null,
    revoke: (match) => locked(() => {
      const leads = read();
      let n = 0;
      for (const [k, l] of Object.entries(leads)) if (match(l)) { delete leads[k]; n++; }
      if (n > 0) save(leads);
      return n;
    }),
  };
}

/** A mission as a lead names it: <project>/<slug>, no path in it. */
const MISSION = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
/** The lines of the mission note that the tool itself writes and reads back (src/mission/ctx.ts worktreeOf, worktreeMade,
 *  checkoutOf): a remote lead may not write them, or it would choose the folder where this machine runs git. */
const TOOL_LINES = /^\s*(worktree( made| gone)?:|checkout:|run:)/i;

/** Why this lead may not make this call, or "". A check runs on this machine, so every call that runs one is refused
 *  until checks run on the lead's host (leg b-checks). */
export function refusal(lead: Lead, m: Msg): string {
  if (m.method !== "tools/call") return "";
  const name = m.params?.name, raw = m.params?.arguments;
  const a: Record<string, unknown> = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return "";
  if ("mission" in a && (typeof a.mission !== "string" || !MISSION.test(a.mission))) return "mission: a mission is <project>/<slug>, letters, digits, . _ -";
  if (t.writes && t.name !== "send" && a.mission !== lead.mission) return `mission: a lead on host ${lead.serverId} writes only its own mission, ${lead.mission}`;
  if (t.name === "log" && a.stream === "-" && typeof a.text === "string" && TOOL_LINES.test(a.text)) return "mission: worktree, checkout and run lines of the mission note are the tool's own";
  const runsCheck = (t.name === "open" && typeof a.check === "string" && a.check !== "") || t.name === "close";
  if (runsCheck) return "mission: a check of a lead on another host runs on that host, and that is not built yet (leg b-checks): open the stream without a check, and close it later";
  return "";
}

type Scope = Awaited<ReturnType<typeof createScope>["ready"]>;
export interface LeadMcpOptions {
  tokens: Tokens;
  /** 0: any free port */
  port?: number;
  /** for the tests: a scope of mcpTool with its runner swapped */
  scope?: Scope;
}
export interface LeadMcp { port: number; close(): Promise<void> }

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
const MAX_BODY = 1 << 20;
const MAX_BATCH = 16;

/** Where the running lead MCP says its port and each host's tunnel (mission start reads it for a lead on a host). */
export const leadStateFile = (ledgerDir: string): string => `${ledgerDir}/.lead-mcp.json`;
export interface LeadState { pid: number; port: number; hosts: TunnelState }

/** The lead MCP and a tunnel to each ssh host of the config file; the state file follows each change. */
export async function startLeadMcp(o: { ledgerDir: string; configFile: string; port?: number; ssh?: string[]; scope?: Scope }): Promise<{ port: number; state: () => LeadState; close: () => Promise<void> }> {
  const file = leadStateFile(o.ledgerDir);
  const other = readLeadState(o.ledgerDir);
  if (other && other.pid !== process.pid) throw new Error(`a lead MCP already runs for this ledger dir (pid ${other.pid})`);
  const s = await serveLeadMcp({ tokens: tokenStore(leadTokensFile(o.ledgerDir)), port: o.port ?? 0, ...(o.scope ? { scope: o.scope } : {}) });
  let hosts: TunnelState = {};
  let closed = false;
  const save = (): void => {
    if (closed) return;
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ pid: process.pid, port: s.port, hosts }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  };
  // the file goes first, so nothing reads ports that are about to close; only our own file
  const drop = (): void => { if (readLeadState(o.ledgerDir)?.pid === process.pid) rmSync(file, { force: true }); };
  const tunnels = keepTunnels(hostsOf(o.configFile), s.port, (st) => { hosts = st; save(); }, o.ssh ? { ssh: o.ssh } : {});
  try {
    hosts = tunnels.state();
    save();
  } catch (e) {
    tunnels.close();
    await s.close();
    throw e;
  }
  return {
    port: s.port,
    state: () => ({ pid: process.pid, port: s.port, hosts }),
    close: async () => { closed = true; drop(); tunnels.close(); await s.close(); },
  };
}

/** The running lead MCP of this ledger dir, or null when there is none or its process is gone (a crash leaves the file). */
export function readLeadState(ledgerDir: string): LeadState | null {
  let raw: unknown = null;
  try { raw = JSON.parse(readFileSync(leadStateFile(ledgerDir), "utf8")); } catch { return null; }
  if (raw === null || typeof raw !== "object" || !("pid" in raw) || !("port" in raw) || !("hosts" in raw)) return null;
  const { pid, port, hosts } = raw;
  if (typeof pid !== "number" || typeof port !== "number" || hosts === null || typeof hosts !== "object") return null;
  try { process.kill(pid, 0); } catch (e) { if (e instanceof Error && "code" in e && e.code === "ESRCH") return null; }
  const out: TunnelState = {};
  for (const [name, v] of Object.entries(hosts)) {
    if (v !== null && typeof v === "object" && "serverId" in v && "remotePort" in v && typeof v.serverId === "string" && typeof v.remotePort === "number") out[name] = { serverId: v.serverId, remotePort: v.remotePort };
  }
  return { pid, port, hosts: out };
}

/** mission lead-mcp: serve on loopback, with the tunnels, until a signal; says the port it took. The exit code. */
export async function runLeadMcp(ledgerDir: string, configFile: string, port: number, say: (line: string) => void): Promise<number> {
  const s = await startLeadMcp({ ledgerDir, configFile, port });
  say(`lead-mcp: listening on 127.0.0.1:${s.port}\n`);
  const sigs = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  await new Promise<void>((done) => { for (const sig of sigs) process.once(sig, () => done()); });
  // a second signal while closing: exit now (the exit hook of the tunnels still stops each ssh)
  for (const sig of sigs) process.once(sig, () => process.exit(1));
  await s.close();
  return 0;
}

/** The lead on another host that the environment names (MISSION_LEAD, MISSION_LEAD_HOST, PASEO_AGENT_ID), when the
 *  tokens file has that lead; else none: the two words name no mission by themselves. */
export function remoteCaller(ledgerDir: string, env: Record<string, string | undefined>): { mission: string; host: string; name: string } | undefined {
  const mission = env.MISSION_LEAD ?? "", host = env.MISSION_LEAD_HOST ?? "", id = env.PASEO_AGENT_ID ?? "";
  if (mission === "" || host === "" || id === "") return undefined;
  const l = tokenStore(leadTokensFile(ledgerDir)).has((x) => x.mission === mission && x.serverId === host && x.agentId === id);
  return l ? { mission: l.mission, host: l.serverId, name: l.name ?? l.serverId.slice(0, 8) } : undefined;
}

/** Serves until close. */
export async function serveLeadMcp(o: LeadMcpOptions): Promise<LeadMcp> {
  // the runner runs this program again with the lead's words: it must be the mission program, not a host of this module
  const self = process.argv[1] ?? "";
  if (!o.scope && !(self.startsWith("/$bunfs/") || /\/cmds\/mission\.ts$/.test(self))) throw new Error("serve the lead MCP from the mission program (mission ...), not from another program");
  const scope = o.scope ?? (await createScope({ capsules: [mcpTool] }).ready);
  /** each lead's calls, one at a time, in the order they came (as mission mcp on stdio) */
  const chains = new Map<string, Promise<unknown>>();
  const inTurn = <T>(who: string, f: () => Promise<T>): Promise<T> => {
    const next = (chains.get(who) ?? Promise.resolve()).then(f, f);
    chains.set(who, next.then(() => {}, () => {}));
    return next;
  };
  /** the calls that run, by the token's hash and the request id: a cancel of that lead ends its call */
  const running = new Map<string, AbortController>();
  const answer = async (lead: Lead, who: string, m: unknown): Promise<object | null> => {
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
    const no = refusal(lead, x);
    if (no !== "") return { jsonrpc: "2.0", id: x.id, result: { content: [{ type: "text", text: no }], isError: true } };
    const key = `${who} ${JSON.stringify(x.id)}`, stop = new AbortController();
    if (running.has(key)) return { jsonrpc: "2.0", id: x.id, error: { code: -32600, message: `id ${JSON.stringify(x.id)} is pending already` } };
    running.set(key, stop);
    try {
      // who asks is the token's lead: its agent id goes to the command, as the harness gives it to mission mcp on stdio
      return await inTurn(who, () => (stop.signal.aborted ? Promise.resolve(null) : scope.run(mcpTool.handle, { input: { m: x, env: { PASEO_AGENT_ID: lead.agentId, MISSION_LEAD: lead.mission, MISSION_LEAD_HOST: lead.serverId }, signal: stop.signal } })));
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
  const server = createServer(async (req, res) => {
    try {
      // a page of a browser on this machine must not reach the tools (DNS rebinding): only a local host, no other origin
      const origin = req.headers.origin, host = req.headers.host ?? "";
      if (!LOCAL.test(host) || (origin !== undefined && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin))) { send(res, 403, { error: "not a local request" }); return; }
      if ((req.url ?? "").split("?")[0] !== "/mcp") { send(res, 404, { error: "no such path: /mcp" }); return; }
      if (req.method !== "POST") { send(res, 405, { error: "POST only" }, { allow: "POST" }); return; }
      const auth = req.headers.authorization ?? "", token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      const lead = o.tokens.find(token);
      if (!lead) { send(res, 401, { error: "no lead has this token" }, { "www-authenticate": "Bearer" }); return; }
      // a version the server does not speak is a 400 (Streamable HTTP); no header: 2025-03-26, as the spec says
      const version = String(req.headers["mcp-protocol-version"] ?? "2025-03-26");
      if (!VERSIONS.includes(version)) { send(res, 400, { error: `MCP-Protocol-Version ${version} is not one of ${VERSIONS.join(", ")}` }); return; }
      const who = lead.agentId + " " + lead.serverId;
      const text = await body(req);
      if (text === null) { send(res, 413, { error: "the request is too big" }); return; }
      let m: unknown;
      try { m = JSON.parse(text); } catch { send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); return; }
      if (Array.isArray(m)) {
        // a batch is 2025-03-26 only; from 2025-06-18 one message is one POST
        if (version !== "2025-03-26" || m.length === 0 || m.length > MAX_BATCH) { send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: m.length === 0 ? "an empty batch" : m.length > MAX_BATCH ? `at most ${MAX_BATCH} in a batch` : `no batch in ${version}` } }); return; }
        const got = (await Promise.all(m.map((x) => answer(lead, who, x)))).filter((a) => a !== null);
        if (got.length === 0) send(res, 202); else send(res, 200, got);
        return;
      }
      const a = await answer(lead, who, m);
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
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections?.(); if (!o.scope) void scope.close(); }),
  };
}
