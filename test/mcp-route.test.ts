// The route of a granted MCP call (server/mcp-route.ts) behind lead-mcp's door: the call and its answer go through as
// they are (an SSE stream too), with no lead token or cookie; the path and host are the server's; a stream ends once
// its token or grant is gone; a server not reached is a 502; a stdio server with no bridges here is a 501 (its bridge:
// test/mcp-stdio.test.ts). The controller's
// dial keeps one tunnel per host. hostLead gives a far lead the servers granted to its mission, at the door.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, request as httpRequest, type Server } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";

import { mcpTool, type Run } from "../cmds/mcp.ts";
import { hostLead } from "../server/host-start.ts";
import { type LeadMcp, leadStateFile, serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { mcpListOf } from "../server/mcp-list.ts";
import { type CallRow, callLog, callLogFile, controllerDial, mcpRoute, OVER, toolsCalled } from "../server/mcp-route.ts";
import type { Tunnel } from "../server/tunnel-client.ts";

const dir = mkdtempSync(join(tmpdir(), "mcp-route-"));
const tokens = tokenStore(join(dir, "tokens.json"));
const run: Run = async () => ({ code: 0, out: "", err: "" });
const scope = createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
/** the MCP server on host far: what it saw, a JSON answer to a POST, an SSE stream to a GET */
const seen: { method: string; url: string; headers: IncomingMessage["headers"]; body: string }[] = [];
let streams = 0, streamClosed = 0;
const up: Server = createServer((req, res) => {
  let body = "";
  req.on("data", (b) => { body += b; });
  req.on("end", () => {
    seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
    if (req.method === "GET") {
      streams++;
      res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "sess-1" });
      const t = setInterval(() => res.write("data: tick\n\n"), 20);
      res.on("close", () => { clearInterval(t); streamClosed++; });
      return;
    }
    res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-1", "set-cookie": "s=1", connection: "keep-alive" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { echo: body } }));
  });
});
const dialed: string[] = [];
const calls: CallRow[] = [];
let logFails = false;
let srv: LeadMcp, base = "", token = "", upPort = 0;
let list = mcpListOf({});

beforeAll(async () => {
  await new Promise<void>((done) => up.listen(0, "127.0.0.1", () => done()));
  upPort = (up.address() as { port: number }).port;
  list = mcpListOf({ mcp: {
    docs: { host: "far", url: `http://127.0.0.1:${upPort}/mcp`, missions: ["proj/*"] },
    gone: { host: "far", url: "http://127.0.0.1:1/mcp", missions: ["proj/*"] },
    db: { host: "far", command: "db-mcp", missions: ["proj/*"] },
  } });
  // the dial a tunnel would make: a stream to the port on far's loopback (here, this machine's); port 1 is refused
  const dial = async (host: string, port: number) => {
    dialed.push(`${host}:${port}`);
    if (port === 1) throw new Error("ConnectRefused");
    const s = connect(port, "127.0.0.1");
    await new Promise<void>((ok, fail) => { s.once("connect", () => ok()); s.once("error", fail); });
    return s;
  };
  srv = await serveLeadMcp({ tokens, scope: await scope, mcp: () => list, route: mcpRoute({ dial, stillMs: 30, record: (r) => { if (logFails) throw new Error("disk full"); calls.push(...r); } }) });
  base = `http://127.0.0.1:${srv.port}`;
  token = tokens.mint({ mission: "proj/remote", agentId: "agent-r", serverId: "srv_b" });
});
afterAll(async () => { await srv.close(); await (await scope).close(); up.close(); up.closeAllConnections(); rmSync(dir, { recursive: true, force: true }); });

const at = (p: string, init: RequestInit = {}, tok = token) => fetch(base + p, { ...init, headers: { authorization: `Bearer ${tok}`, ...(init.headers as Record<string, string> | undefined) } });

describe("the call log (b-cut.log)", () => {
  test("a tools/call is logged with its lead, mission, host, server, tool and time; the body goes on as it is", async () => {
    seen.length = 0; calls.length = 0;
    const body = '[{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search","arguments":{"q":"x"}}},{"jsonrpc":"2.0","id":2,"method":"ping"}]';
    const r = await at("/s/docs", { method: "POST", body, headers: { "content-type": "application/json" } });
    expect(r.status).toBe(200);
    await r.text();
    expect(seen[0]?.body).toBe(body);
    for (let i = 0; i < 50 && calls.length === 0; i++) await Bun.sleep(10);
    expect(calls).toHaveLength(1);
    const c = calls[0]!;
    expect({ ...c, at: "" }).toEqual({ at: "", mission: "proj/remote", lead: "agent-r", host: "srv_b", server: "docs", tool: "search" });
    expect(Number.isNaN(Date.parse(c.at))).toBe(false);
  });
  test("a call with no tools/call logs nothing; a body that is not JSON logs nothing", async () => {
    calls.length = 0;
    await (await at("/s/docs", { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })).text();
    await (await at("/s/docs", { method: "POST", body: "not json" })).text();
    await Bun.sleep(50);
    expect(calls).toHaveLength(0);
    expect(toolsCalled('{"method":"tools/call","params":{"name":7}}')).toEqual([]);
    expect(toolsCalled(JSON.stringify({ method: "tools/call", params: { name: "x".repeat(500) } }))[0]).toHaveLength(200);
  });
  test("a log that fails never stops the call", async () => {
    calls.length = 0; logFails = true;
    try {
      const r = await at("/s/docs", { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search"}}' });
      expect(r.status).toBe(200);
      expect(((await r.json()) as { result: { echo: string } }).result.echo).toContain("search");
    } finally { logFails = false; }
    expect(calls).toHaveLength(0);
  });
  test("a body over 1 MiB, in many chunks, reaches the server whole and leaves a marked row", async () => {
    seen.length = 0; calls.length = 0;
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "big", arguments: { x: "a".repeat(1 << 20) } } });
    const r = await at("/s/docs", { method: "POST", body });
    expect(r.status).toBe(200); await r.text();
    expect(seen[0]?.body.length).toBe(body.length);
    expect(seen[0]?.body === body).toBe(true);
    for (let i = 0; i < 50 && calls.length === 0; i++) await Bun.sleep(10);
    expect(calls.map((c) => c.tool)).toEqual([OVER]);
  });
  test("a tool name with non-ASCII letters is kept as it is", () => {
    expect(toolsCalled(JSON.stringify({ method: "tools/call", params: { name: "tìm" } }))).toEqual(["tìm"]);
  });
  test("the log file: one JSON line per call, a dot file in the ledger dir, only the owner reads it", () => {
    const d = mkdtempSync(join(tmpdir(), "call-log-"));
    const row: CallRow = { at: "2026-12-20T00:00:00.000Z", mission: "p/s", lead: "a", host: "h", server: "docs", tool: "search" };
    callLog(d)([row]); callLog(d)([{ ...row, tool: "fetch" }]); callLog(d)([]);
    const f = callLogFile(d);
    expect(f).toBe(join(d, ".mcp-calls.jsonl"));
    expect(readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l).tool)).toEqual(["search", "fetch"]);
    expect(statSync(f).mode & 0o777).toBe(0o600);
    rmSync(d, { recursive: true, force: true });
  });
});

describe("a granted call goes through", () => {
  test("a POST and its answer, as they are; the server's path and host; no token, cookie or hop headers either way", async () => {
    seen.length = 0;
    const r = await at("/s/docs?x=1", { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"ping"}', headers: { "content-type": "application/json", cookie: "c=1", "mcp-session-id": "sess-1", "mcp-protocol-version": "2025-06-18" } });
    expect(r.status).toBe(200);
    expect(r.headers.get("mcp-session-id")).toBe("sess-1");
    expect(r.headers.get("set-cookie")).toBeNull();
    expect(await r.json()).toEqual({ jsonrpc: "2.0", id: 1, result: { echo: '{"jsonrpc":"2.0","id":1,"method":"ping"}' } });
    const s = seen[0];
    expect(s?.url).toBe("/mcp");
    expect(s?.headers.host).toBe(`127.0.0.1:${upPort}`);
    expect(s?.headers.authorization).toBeUndefined();
    expect(s?.headers.cookie).toBeUndefined();
    expect(s?.headers["mcp-session-id"]).toBe("sess-1");
    expect(s?.headers["mcp-protocol-version"]).toBe("2025-06-18");
    expect(dialed.at(-1)).toBe(`far:${upPort}`);
  });
  test("an SSE stream goes on while the token holds, and ends once it is taken back", async () => {
    const t2 = tokens.mint({ mission: "proj/stream", agentId: "agent-s", serverId: "srv_b" });
    const r = await at("/s/docs", { method: "GET", headers: { accept: "text/event-stream" } }, t2);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("text/event-stream");
    const rd = r.body!.getReader();
    const first = new TextDecoder().decode((await rd.read()).value);
    expect(first).toContain("data: tick");
    const before = streamClosed;
    tokens.revoke((l) => l.agentId === "agent-s");
    let ended = false;
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) { try { const x = await rd.read(); if (x.done) { ended = true; break; } } catch { ended = true; break; } }
    expect(ended).toBe(true);
    for (let i = 0; i < 50 && streamClosed === before; i++) await Bun.sleep(20);
    expect(streamClosed).toBe(before + 1);
  });
  test("a server not reached: 502 with why; a stdio server with no bridges here: 501", async () => {
    const r = await at("/s/gone", { method: "POST", body: "{}" });
    expect(r.status).toBe(502);
    expect(JSON.stringify(await r.json())).toContain("not reached: ConnectRefused");
    const s = await at("/s/db", { method: "POST", body: "{}" });
    expect(s.status).toBe(501);
  });
  test("the name mission is kept for the mission tools", () => {
    expect(mcpListOf({ mcp: { mission: { host: "far", url: "http://127.0.0.1:2/mcp", missions: ["p/*"] } } }).errors[0]).toContain("name it otherwise");
  });
});

describe("the controller's dial", () => {
  test("home: this machine's loopback; another host: one tunnel for its calls, a new one after it closes; an unknown host says why", async () => {
    let opened = 0, shut: (w: string) => void = () => {};
    const fake = (): Tunnel => ({ open: async () => { throw new Error("ConnectRefused"); }, ping: async () => 1, close: () => {}, closed: new Promise<string>((done) => { shut = done; }), size: 0, stats: () => ({ connSend: 0, connRecv: 0, streams: [] }) });
    const d = controllerDial({ serverOf: (h) => { if (h !== "far") throw new Error(`no host ${h}`); return "srv_far"; }, open: async () => { opened++; return fake(); } });
    const home = await d.dial("home", upPort);
    home.destroy();
    await expect(d.dial("far", 5)).rejects.toThrow("ConnectRefused");
    await expect(d.dial("far", 6)).rejects.toThrow("ConnectRefused");
    expect(opened).toBe(1);
    shut("gone");
    await Bun.sleep(10);
    await expect(d.dial("far", 5)).rejects.toThrow("ConnectRefused");
    expect(opened).toBe(2);
    await expect(d.dial("nope", 5)).rejects.toThrow("no host nope");
    d.close();
    await expect(d.dial("home", upPort)).rejects.toThrow("closing");
  });
});

describe("a far lead gets the servers granted to its mission (hostLead)", () => {
  test("each at the door with the lead's token; none for a mission with no grant", async () => {
    const led = join(dir, "led"), cfg = join(dir, "config.json");
    mkdirSync(led, { recursive: true });
    writeFileSync(cfg, JSON.stringify({ hosts: { box: { projects: { proj: "/r/proj", other: "/r/other" } } }, mcp: { docs: { host: "far", url: "http://127.0.0.1:9/mcp", missions: ["proj/*"] } } }));
    writeFileSync(leadStateFile(led), JSON.stringify({ pid: process.pid, port: 1, hosts: { box: { serverId: "srv_1", remotePort: 47100 } }, paseo: [{ label: "box", serverId: "srv_1", online: true }] }));
    const plan = hostLead({ ledgerDir: led, configFile: cfg, mission: "proj/m", project: "proj", host: "box", taken: [] });
    expect(plan.servers).toEqual({ docs: { type: "http", url: "http://127.0.0.1:47100/s/docs", headers: plan.mcp.headers } });
    await plan.revoke();
    const other = hostLead({ ledgerDir: led, configFile: cfg, mission: "other/m", project: "other", host: "box", taken: [] });
    expect(other.servers).toEqual({});
    await other.revoke();
  });
});

describe("the route itself (mcpRoute, no door)", () => {
  /** a front server that hands each request to the route, with the docs server and a still() the test sets */
  const front = async (dial: (h: string, p: number) => Promise<import("node:stream").Duplex>, still: () => boolean) => {
    const route = mcpRoute({ dial, stillMs: 1000 });
    const docs = list.servers.find((s) => s.name === "docs");
    if (!docs) throw new Error("no docs server");
    const f = createServer((req, res) => { void route(docs, { mission: "proj/remote", agentId: "agent-r", serverId: "srv_b", at: "" }, req, res, still); });
    await new Promise<void>((done) => f.listen(0, "127.0.0.1", () => done()));
    return { f, port: (f.address() as { port: number }).port };
  };
  const dialUp = async (_h: string, port: number) => { const s = connect(port, "127.0.0.1"); await new Promise<void>((ok, fail) => { s.once("connect", () => ok()); s.once("error", fail); }); return s; };
  const post = (port: number, headers: Record<string, string>) => new Promise<{ status: number }>((done, fail) => {
    const r = httpRequest({ host: "127.0.0.1", port, method: "POST", path: "/s/docs", headers: { "content-type": "application/json", ...headers } }, (res) => { res.resume(); res.on("end", () => done({ status: res.statusCode ?? 0 })); });
    r.on("error", fail);
    r.end('{"jsonrpc":"2.0","id":1,"method":"ping"}');
  });
  test("a token taken back while the dial waits: 403, and no request reaches the server", async () => {
    let ok = true;
    seen.length = 0;
    const { f, port } = await front(async (h, p) => { ok = false; return dialUp(h, p); }, () => ok);
    try {
      expect((await post(port, {})).status).toBe(403);
      expect(seen.length).toBe(0);
    } finally { f.close(); f.closeAllConnections(); }
  });
  test("a header the Connection header names does not go on", async () => {
    seen.length = 0;
    const { f, port } = await front(dialUp, () => true);
    try {
      expect((await post(port, { connection: "x-hop", "x-hop": "secret", "x-keep": "1" })).status).toBe(200);
      expect(seen[0]?.headers["x-hop"]).toBeUndefined();
      expect(seen[0]?.headers["x-keep"]).toBe("1");
    } finally { f.close(); f.closeAllConnections(); }
  });
});
