// The mission tools over HTTP for leads on other machines (docs/research/hosts.md, Ledger and Trust): MCP's Streamable
// HTTP transport with JSON answers (no stream from the server), on this machine's loopback only; a lead on another
// machine reaches it through a tunnel (leg b-tunnel). Each request carries a lead's token, and the token, never the
// caller, says who asks: its mission, its agent id and the host it runs on. The tools and their text are those of
// mission mcp (cmds/mcp.ts). A remote lead writes only its own mission; send goes to any lead, as itself. A check would
// run on this machine, so a call that runs one is refused until checks run on the lead's host (leg b-checks).
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname } from "node:path";

import { createScope } from "@tinkered/core";

import { mcpTool, type Msg, TOOLS, VERSIONS } from "../cmds/mcp.ts";

/** What a token names. at: when it was made. */
export interface Lead { mission: string; agentId: string; serverId: string; at: string }
export interface Tokens {
  /** a new token for this lead: it is given once; the file keeps only its hash */
  mint(lead: Omit<Lead, "at">, now?: Date): string;
  find(token: string): Lead | null;
  /** the tokens of the leads that match go; gives how many */
  revoke(match: (l: Lead) => boolean): number;
}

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
  const save = (leads: Record<string, Lead>): void => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, leads }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  };
  return {
    mint: (lead, now = new Date()) => {
      const token = randomBytes(32).toString("base64url"), leads = read();
      leads[hash(token)] = { mission: lead.mission, agentId: lead.agentId, serverId: lead.serverId, at: now.toISOString() };
      save(leads);
      return token;
    },
    find: (token) => (token === "" ? null : read()[hash(token)] ?? null),
    revoke: (match) => {
      const leads = read();
      let n = 0;
      for (const [k, l] of Object.entries(leads)) if (match(l)) { delete leads[k]; n++; }
      if (n > 0) save(leads);
      return n;
    },
  };
}

/** Why this lead may not make this call, or "". checks: "refuse" until a check runs on the lead's host. */
export function refusal(lead: Lead, m: Msg, checks: "refuse" | "host"): string {
  if (m.method !== "tools/call") return "";
  const name = m.params?.name, raw = m.params?.arguments;
  const a: Record<string, unknown> = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return "";
  if (t.writes && t.name !== "send" && a.mission !== lead.mission) return `mission: a lead on host ${lead.serverId} writes only its own mission, ${lead.mission}`;
  const runsCheck = (t.name === "open" && typeof a.check === "string" && a.check !== "") || t.name === "close";
  if (runsCheck && checks === "refuse") return "mission: a check of a lead on another host runs on that host, and that is not built yet (leg b-checks): open the stream without a check, and close it later";
  return "";
}

type Scope = Awaited<ReturnType<typeof createScope>["ready"]>;
export interface LeadMcpOptions {
  tokens: Tokens;
  /** 0: any free port */
  port?: number;
  checks?: "refuse" | "host";
  /** for the tests: a scope of mcpTool with its runner swapped */
  scope?: Scope;
}
export interface LeadMcp { port: number; close(): Promise<void> }

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
const MAX_BODY = 1 << 20;

/** Serves until close. */
export async function serveLeadMcp(o: LeadMcpOptions): Promise<LeadMcp> {
  const scope = o.scope ?? (await createScope({ capsules: [mcpTool] }).ready);
  const checks = o.checks ?? "refuse";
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
    const no = refusal(lead, x, checks);
    if (no !== "") return { jsonrpc: "2.0", id: x.id, result: { content: [{ type: "text", text: no }], isError: true } };
    const key = `${who} ${JSON.stringify(x.id)}`, stop = new AbortController();
    running.set(key, stop);
    try {
      // who asks is the token's lead: its agent id goes to the command, as the harness gives it to mission mcp on stdio
      return await scope.run(mcpTool.handle, { input: { m: x, env: { PASEO_AGENT_ID: lead.agentId, MISSION_LEAD_HOST: lead.serverId }, signal: stop.signal } });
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
        if (version !== "2025-03-26" || m.length === 0) { send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: m.length === 0 ? "an empty batch" : `no batch in ${version}` } }); return; }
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
