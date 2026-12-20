// The route of a granted MCP call (docs/research/controller.md part 6, b-mcp-route): lead-mcp checked the token and the
// grant (server/mcp-list.ts); this carries the call to the server's loopback on its host and its answer back, streamed
// both ways (an SSE answer too). Home's server is dialed here; a server on another host through a Paseo tunnel to that
// host's loopback (server/tunnel-client.ts), one tunnel per host, kept while it lives. The lead's own token never goes
// on: lead-mcp takes authorization and cookie off the request before it comes here.
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { type IncomingMessage, request, type ServerResponse } from "node:http";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";

import type { Lead } from "./lead-tokens.ts";
import type { McpServer } from "./mcp-list.ts";
import { duplexOf, splice } from "./pool.ts";
import type { Tunnel } from "./tunnel-client.ts";

/** A stream to port on the loopback of host (a host's name, or "home"); rejects with why it is not reached. */
export type McpDial = (host: string, port: number) => Promise<Duplex>;
/** One row of the call log (b-cut.log): which lead, of which mission, on which host, called which tool of which server, and when. */
export interface CallRow { at: string; mission: string; lead: string; host: string; server: string; tool: string }
/** The most of a tool name kept in the call log. */
const TOOL_NAME = 200;
/** The tool of a row for a body too big to read for the log: the call went on, its tools are not known. */
export const OVER = "(body over 1 MiB)";
/** The tool names of the tools/call messages in a JSON-RPC body (one message or a batch); none when it is not JSON. */
export function toolsCalled(body: string): string[] {
  let v: unknown;
  try { v = JSON.parse(body); } catch { return []; }
  return (Array.isArray(v) ? v : [v]).flatMap((m) => {
    const x = m as { method?: unknown; params?: { name?: unknown } } | null;
    return x?.method === "tools/call" && typeof x.params?.name === "string" ? [x.params.name.slice(0, TOOL_NAME)] : [];
  });
}
/** The call log of home: one JSON line per tool call, in the ledger dir but outside every project (a dot file, which
 *  no ledger reader lists). Only the owner reads it. */
export const callLogFile = (ledgerDir: string): string => `${ledgerDir}/.mcp-calls.jsonl`;
/** The rows of one request in one append. */
export const callLog = (ledgerDir: string) => (rows: CallRow[]): void => {
  if (rows.length) appendFileSync(callLogFile(ledgerDir), rows.map((r) => JSON.stringify(r) + "\n").join(""), { mode: 0o600 });
};
/** The most of a body read for the call log; the call itself is never cut. */
const LOG_BODY = 1 << 20;
export type McpRouteFn = (server: McpServer, lead: Lead, req: IncomingMessage, res: ServerResponse, still: () => boolean) => Promise<void>;

/** Headers of one hop (RFC 9110 7.6.1), and the ones home keeps. */
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host", "authorization", "cookie", "x-mission-shim", "content-length"]);
/** How often a call that goes on (a stream) asks again whether its token and grant hold. */
const STILL_MS = 5_000;

/** A socket path that leads to wire, for one connection: Bun's http.request does not use createConnection (it dials the
 *  options' host itself), so the request goes to a socket in a folder of this user only (0700), spliced to the wire. */
async function socketTo(wire: Duplex): Promise<{ path: string; close: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), "mission-mcp-")), path = join(dir, "s");
  const srv = createServer((c) => { srv.close(); splice(c, wire); });
  const close = (): void => { try { srv.close(); } catch { /* not listening */ } rmSync(dir, { recursive: true, force: true }); };
  try { await new Promise<void>((ok, fail) => { srv.once("error", fail); srv.listen(path, () => ok()); }); }
  catch (e) { close(); throw e; }
  return { path, close };
}

const send = (res: ServerResponse, code: number, error: string): void => {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify({ error }));
};

/** The headers that go on: none of one hop, nor one the Connection header names (RFC 9110 7.6.1). */
function onward(h: IncomingMessage["headers"], also: (k: string) => boolean = () => false): Record<string, string | string[]> {
  const named = new Set(String(h.connection ?? "").split(",").map((x) => x.trim().toLowerCase()).filter((x) => x !== ""));
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(h)) if (v !== undefined && !HOP.has(k) && !named.has(k) && !also(k)) out[k] = v;
  return out;
}

/** The route of lead-mcp (LeadMcpOptions.route) over dial. */
/** The bridge of a stdio server (server/mcp-bridge.ts) on its host: its port while it is up, else why not. */
export type McpBridgeOf = (server: McpServer) => { port: number } | { why: string };

/** The route of lead-mcp (LeadMcpOptions.route) over dial. bridge: where the stdio servers' bridges are (none: a stdio
 *  server is answered 501). */
export function mcpRoute(o: { dial: McpDial; bridge?: McpBridgeOf; stillMs?: number; say?: (line: string) => void; record?: (rows: CallRow[]) => void }): McpRouteFn {
  return async (server, lead, req, res, still) => {
    let port: number, path: string, host: string;
    if (server.reach.kind === "stdio") {
      if (!o.bridge) { send(res, 501, `MCP server ${server.name} is a stdio server: this controller runs no bridges`); return; }
      const b = o.bridge(server);
      if ("why" in b) { send(res, 503, `MCP server ${server.name} is a stdio server: its bridge on host ${server.host} is not up: ${b.why}`); return; }
      // the bridge serves POST /mcp on the host's loopback
      port = b.port; path = "/mcp"; host = `127.0.0.1:${port}`;
    } else {
      const u = new URL(server.reach.url);
      port = Number(u.port); path = u.pathname; host = u.host;
      // mcp-list takes only http://127.0.0.1:<port>/...; anything else here is refused, never dialed
      if (u.protocol !== "http:" || !(port >= 1 && port <= 65535)) { send(res, 502, `MCP server ${server.name}: its url is not http on a loopback port`); return; }
    }
    const headers = onward(req.headers);
    headers.host = host;
    // a body of its own length or chunked, as the lead sent it; none when it sent none
    if (req.headers["content-length"] !== undefined) headers["content-length"] = req.headers["content-length"];
    else if (req.headers["transfer-encoding"] !== undefined) headers["transfer-encoding"] = "chunked";
    // the call ends (all of it, both ways) when the lead goes, or its token or grant goes, from before the dial on
    let done = false, gone = false, wire: Duplex | undefined, sock: Awaited<ReturnType<typeof socketTo>> | undefined, up: ReturnType<typeof request> | undefined;
    const end = (): void => { if (done) return; done = true; clearInterval(timer); up?.destroy(); wire?.destroy(); sock?.close(); if (!res.writableEnded) res.destroy(); };
    const timer = setInterval(() => { if (!done && !still()) { o.say?.(`mcp ${server.name}: ${lead.mission} lost its token or grant; its call ends`); end(); } }, o.stillMs ?? STILL_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    res.on("close", () => { if (!res.writableFinished) { gone = true; end(); } });
    const lost = (): boolean => gone || done || !still();
    try { wire = await o.dial(server.host, port); }
    catch (e) { clearInterval(timer); if (!done) send(res, 502, `MCP server ${server.name} on host ${server.host} is not reached: ${e instanceof Error ? e.message : String(e)}`); done = true; return; }
    if (lost()) { if (!gone && !done) send(res, 403, `MCP server ${server.name}: the token or grant of ${lead.mission} is gone`); end(); return; }
    try { sock = await socketTo(wire); }
    catch (e) { clearInterval(timer); wire.destroy(); if (!done) send(res, 502, `MCP server ${server.name}: ${e instanceof Error ? e.message : String(e)}`); done = true; return; }
    if (lost()) { if (!gone && !done) send(res, 403, `MCP server ${server.name}: the token or grant of ${lead.mission} is gone`); end(); return; }
    const call = request({ socketPath: sock.path, method: req.method, path, headers, agent: false });
    up = call;
    await new Promise<void>((settle) => {
      // a clean end: the answer read to its end and the lead's body sent; the checks go on until both
      let answered = false, asked = false;
      const clean = (): void => { if (!answered || !asked || done) return; done = true; clearInterval(timer); sock?.close(); settle(); };
      call.on("finish", () => { asked = true; clean(); });
      call.on("response", (r) => {
        res.writeHead(r.statusCode ?? 502, { ...onward(r.headers, (k) => k === "set-cookie"), ...(r.headers["content-length"] !== undefined ? { "content-length": r.headers["content-length"] } : {}) });
        r.pipe(res);
        r.on("end", () => { answered = true; clean(); });
        r.on("error", () => { end(); settle(); });
      });
      call.on("error", (e) => { if (!done) send(res, 502, `MCP server ${server.name} on host ${server.host}: ${e.message}`); end(); settle(); });
      call.on("close", () => { if (!done && !answered) { end(); } settle(); });
      res.on("close", () => settle());
      // the call log reads the body as it goes on (with the pipe, never before it, so no chunk is lost to the call)
      if (o.record) {
        const record = o.record;
        // the bytes, decoded once at the end (a letter split across two chunks stays whole)
        let chunks: Buffer[] = [], size = 0, over = false;
        req.on("data", (b: Buffer) => { if (over) return; size += b.length; if (size > LOG_BODY) { over = true; chunks = []; } else chunks.push(b); });
        req.on("end", () => {
          const at = new Date().toISOString();
          try {
            const tools = over ? [OVER] : toolsCalled(Buffer.concat(chunks).toString());
            record(tools.map((tool) => ({ at, mission: lead.mission, lead: lead.agentId, host: lead.serverId, server: server.name, tool }))); }
          catch (e) { o.say?.(`mcp ${server.name}: the call log failed: ${e instanceof Error ? e.message : String(e)}`); }
        });
      }
      req.pipe(call);
    });
  };
}

/** The dial of the controller: home's loopback here; another host's through a tunnel, one per host (opened at the first
 *  call, dropped when it closes). serverOf: a host's serverId by its name, or why there is none. */
export function controllerDial(o: { serverOf: (host: string) => string; open: (serverId: string) => Promise<Tunnel> }): { dial: McpDial; close: () => void } {
  const tunnels = new Map<string, Promise<Tunnel>>();
  let closed = false;
  const tunnelOf = (serverId: string): Promise<Tunnel> => {
    let t = tunnels.get(serverId);
    if (!t) {
      t = o.open(serverId);
      tunnels.set(serverId, t);
      const mine = t;
      t.then((x) => { if (closed) x.close("controller closed"); void x.closed.then(() => { if (tunnels.get(serverId) === mine) tunnels.delete(serverId); }); },
        () => { if (tunnels.get(serverId) === mine) tunnels.delete(serverId); });
    }
    return t;
  };
  const dial: McpDial = async (host, port) => {
    if (closed) throw new Error("the controller is closing");
    if (host === "home") {
      const s = connect(port, "127.0.0.1");
      await new Promise<void>((ok, fail) => { s.once("connect", () => ok()); s.once("error", fail); });
      s.setNoDelay(true);
      return s;
    }
    const serverId = o.serverOf(host);
    return duplexOf(await (await tunnelOf(serverId)).open("127.0.0.1", port));
  };
  return { dial, close: () => { closed = true; for (const t of tunnels.values()) void t.then((x) => x.close("controller closed"), () => {}); tunnels.clear(); } };
}
