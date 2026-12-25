// The bridge of a stdio MCP server (server/mcp-bridge.ts): a fake stdio server (node, by id) behind it, served as
// Streamable HTTP on the loopback. One call, a batch, a notification (202), the same id from two leads at once, a
// timeout, a server that ends (an error to the call, then started again), one that cannot start, the envFile read by
// the bridge, a request of the server to the client refused. Then the route through lead-mcp's door (mcpRoute with the
// bridge), and the controller (startLeadMcp) keeping a bridge for each stdio server of the config.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { connect, createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";

import { mcpTool, type Run } from "../cmds/mcp.ts";
import { leadStateFile, leadTokensFile, readLeadState, serveLeadMcp, startLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { type Bridge, BRIDGE, BRIDGE_LAUNCH, BRIDGE_PORT_BASE, bridgeTerminal, startHostBridge, BRIDGE_PORTS, bridgePort, bridgeSpec, type BridgeSpec, keepBridge, startHomeBridge } from "../server/mcp-bridge.ts";
import { bridgePortOf, mcpListOf } from "../server/mcp-list.ts";
import { mcpRoute } from "../server/mcp-route.ts";

const dir = mkdtempSync(join(tmpdir(), "mcp-stdio-"));
// the bridges' stderr files go here (the bridge reads XDG_STATE_HOME on its host)
process.env.XDG_STATE_HOME = join(dir, "state");
const said: string[] = [];
const open: Bridge[] = [];
afterAll(async () => { for (const b of open) await b.stop(); rmSync(dir, { recursive: true, force: true }); });

/** the fake stdio MCP server: answers by id; echo (after wait ms), env, pid, slow (never), crash, ask (asks the client) */
const FAKE = join(dir, "fake-mcp.cjs");
writeFileSync(FAKE, String.raw`"use strict";
const rl = require("node:readline").createInterface({ input: process.stdin });
const out = (m) => process.stdout.write(JSON.stringify(m) + "\n");
process.stdout.write("a log line, not JSON\n");
const waiting = new Map();
let others = 0, cancels = 0;
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "notifications/cancelled") cancels++;
  if (m.method === undefined && !waiting.has(m.id)) others++;
  if (m.method === undefined) { const w = waiting.get(m.id); if (w !== undefined) { waiting.delete(m.id); out({ jsonrpc: "2.0", id: w, result: { content: [{ type: "text", text: JSON.stringify(m.error || m.result) }] } }); } return; }
  if (m.id === undefined) return;
  const ok = (result) => out({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "initialize") return ok({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } });
  if (m.method === "tools/list") return ok({ tools: [{ name: "echo", inputSchema: { type: "object" } }] });
  if (m.method === "tools/call") {
    const a = m.params.arguments || {};
    const text = (t) => ok({ content: [{ type: "text", text: String(t) }] });
    switch (m.params.name) {
      case "echo": setTimeout(() => text(a.text), a.wait || 0); return;
      case "env": return text(process.env.FAKE_LOGIN);
      case "pid": return text(process.pid);
      case "others": return text(others + " " + cancels);
      case "err": process.stderr.write("stderr of the server: secret-in-stderr\n"); return text("said");
      case "slow": return;
      case "crash": process.exit(3);
      case "ask": out({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "hi" } }); out({ jsonrpc: "2.0", id: "s1", method: "roots/list" }); waiting.set("s1", m.id); return;
    }
  }
  out({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "no method " + m.method } });
});
`);
const ENV = join(dir, "fake.env");
writeFileSync(ENV, "# the fake's login, on its host only\nexport FAKE_LOGIN=\"from-env-file\"\n\nOTHER=1\n");
const spec = (o: Partial<BridgeSpec> = {}): BridgeSpec => ({ name: "fake", port: 0, command: "node", args: [FAKE], envFile: ENV, timeoutMs: 600, backoff: [50], ...o });
const up = async (s: BridgeSpec): Promise<Bridge> => { const b = await startHomeBridge(s, { say: (l) => said.push(l) }); open.push(b); return b; };

/** a POST to the bridge with node's http (a Host header of our own); the status and the parsed body */
const post = (port: number, body: unknown, o: { host?: string; method?: string; path?: string } = {}) => new Promise<{ status: number; body: any }>((done, fail) => {
  const r = request({ host: "127.0.0.1", port, method: o.method ?? "POST", path: o.path ?? "/mcp", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(o.host ? { host: o.host } : {}) } }, (res) => {
    let t = "";
    res.setEncoding("utf8");
    res.on("data", (d) => { t += d; });
    res.on("end", () => { let b: unknown = null; try { b = t === "" ? null : JSON.parse(t); } catch { b = t; } done({ status: res.statusCode ?? 0, body: b }); });
  });
  r.on("error", fail);
  r.end(typeof body === "string" ? body : JSON.stringify(body));
});
const call = (id: unknown, name: string, args: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const textOf = (m: any): string => m?.result?.content?.[0]?.text;

describe("the bridge", () => {
  let b: Bridge;
  test("comes up on the loopback and carries one call by its id", async () => {
    b = await up(spec());
    expect(b.port).toBeGreaterThan(0);
    const r = await post(b.port, { jsonrpc: "2.0", id: "init-a", method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(r.status).toBe(200);
    expect(r.body.id).toBe("init-a");
    expect(r.body.result.serverInfo.name).toBe("fake");
  });
  test("a batch: each request answered in order, the notification in it not", async () => {
    const r = await post(b.port, [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, { jsonrpc: "2.0", method: "notifications/initialized" }, call(2, "echo", { text: "two" })]);
    expect(r.status).toBe(200);
    expect(r.body.map((m: any) => m.id)).toEqual([1, 2]);
    expect(r.body[0].result.tools[0].name).toBe("echo");
    expect(textOf(r.body[1])).toBe("two");
  });
  test("notifications only: 202 with no body", async () => {
    const r = await post(b.port, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(r.status).toBe(202);
    expect(r.body).toBeNull();
  });
  test("the same id from two leads at once: each gets its own answer", async () => {
    const [x, y] = await Promise.all([post(b.port, call(7, "echo", { text: "slow one", wait: 150 })), post(b.port, call(7, "echo", { text: "fast one" }))]);
    expect([x.body.id, textOf(x.body)]).toEqual([7, "slow one"]);
    expect([y.body.id, textOf(y.body)]).toEqual([7, "fast one"]);
  });
  test("no answer in its time: a JSON-RPC error for that id", async () => {
    const t0 = Date.now();
    const r = await post(b.port, call("s", "slow"));
    expect(r.status).toBe(200);
    expect(r.body.id).toBe("s");
    expect(r.body.error.code).toBe(-32001);
    expect(Date.now() - t0).toBeLessThan(3000);
  });
  test("the envFile is read by the bridge, and only its path is in the spec", async () => {
    expect(textOf((await post(b.port, call(3, "env"))).body)).toBe("from-env-file");
    expect(JSON.stringify(spec())).not.toContain("from-env-file");
  });
  test("a request of the server to the client is answered with an error; its notification is dropped", async () => {
    const r = await post(b.port, call(4, "ask"));
    expect(r.body.id).toBe(4);
    expect(JSON.parse(textOf(r.body)).code).toBe(-32601);
  });
  test("a message with no method is refused with its id, a lead's answer is dropped: no caller's id reaches the server", async () => {
    const r = await post(b.port, [{ jsonrpc: "2.0", id: 1 }, { jsonrpc: "2.0", id: 2, result: {} }, { jsonrpc: "2.0", id: null, method: "tools/list" }, call(3, "others")]);
    expect(r.body.map((m: any) => [m.id, m.error?.code ?? 0])).toEqual([[1, -32600], [null, -32600], [3, 0]]);
    expect(textOf(r.body[2])).toBe("0 0");
    const only = await post(b.port, { jsonrpc: "2.0", id: 9, result: {} });
    expect(only.status).toBe(202);
    expect(textOf((await post(b.port, call(4, "others"))).body)).toBe("0 0");
  });
  test("a cancel is dropped: one lead cannot cancel another's call of the same id", async () => {
    const slow = post(b.port, call(7, "echo", { text: "kept", wait: 200 }));
    await Bun.sleep(50);
    expect((await post(b.port, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7 } })).status).toBe(202);
    expect(textOf((await slow).body)).toBe("kept");
    expect(textOf((await post(b.port, call(5, "others"))).body)).toBe("0 0");
  });
  test("the server's stderr goes to a 0600 file on its host, not to the bridge's output", async () => {
    expect(textOf((await post(b.port, call(6, "err"))).body)).toBe("said");
    const log = join(dir, "state", "mission", "mcp", "fake.stderr.log");
    for (let i = 0; i < 50 && !(existsSync(log) && readFileSync(log, "utf8").includes("secret-in-stderr")); i++) await Bun.sleep(20);
    expect(readFileSync(log, "utf8")).toContain("secret-in-stderr");
    expect(statSync(log).mode & 0o777).toBe(0o600);
    expect(said.join("\n")).not.toContain("secret-in-stderr");
  });
  test("a server that ends: its call gets an error, and it runs again", async () => {
    const before = textOf((await post(b.port, call(5, "pid"))).body);
    const r = await post(b.port, call(6, "crash"));
    expect(r.body.error.code).toBe(-32603);
    let after = "";
    for (let i = 0; i < 100 && (after === "" || after === before); i++) {
      const x = await post(b.port, call(8, "pid"));
      if (x.status === 200) after = textOf(x.body) ?? "";
      else { expect(x.status).toBe(503); await Bun.sleep(30); }
    }
    expect(after).not.toBe("");
    expect(after).not.toBe(before);
  });
  test("only local: another Host is 403; GET is 405; another path 404; bad JSON 400", async () => {
    expect((await post(b.port, call(1, "pid"), { host: "evil.example:80" })).status).toBe(403);
    expect((await post(b.port, "", { method: "GET" })).status).toBe(405);
    expect((await post(b.port, call(1, "pid"), { path: "/other" })).status).toBe(404);
    expect((await post(b.port, "{nope")).status).toBe(400);
  });
});

/** a routed client of a host, faked: one terminal of this owner and one of another left from before */
const fakeRc = (o: { observe?: "throw"; createMs?: number; killMs?: number } = {}) => {
  const killed: string[] = [], inputs: string[] = [], made: string[] = [];
  let feed: (s: string) => void = () => {};
  const rc = {
    createWorkspace: async () => ({ workspace: { id: "ws" } }),
    // as Paseo lists them: of one workspace when it is named, else of a folder, else all
    listTerminals: async (cwd?: string, _id?: string, more?: { workspaceId?: string }) => ({ terminals: [{ id: "old-mine", name: bridgeTerminal("fake", "own1"), workspaceId: "an-older-ws", cwd: "/r" }, { id: "old-other", name: bridgeTerminal("fake", "own2"), workspaceId: "ws", cwd: "/r" }, { id: "old-far", name: bridgeTerminal("fake", "own1"), workspaceId: "far-ws", cwd: "/r2" }]
      .filter((t) => (more?.workspaceId !== undefined ? t.workspaceId === more.workspaceId : cwd === undefined || t.cwd === cwd)) }),
    killTerminal: async (id: string) => { await Bun.sleep(o.killMs ?? 0); killed.push(id); },
    createTerminal: async (_cwd: string, name: string) => { await Bun.sleep(o.createMs ?? 0); made.push(name); return { terminal: { id: "new" } }; },
    observeTerminal: (_id: string, cb: (e: any) => void) => { if (o.observe === "throw") throw new Error("no stream"); feed = (s) => cb({ type: "output", data: s }); return { ready: Promise.resolve({}), subscribe: () => {}, release: () => {} }; },
    sendTerminalInput: async (_id: string, x: { data: string }) => { inputs.push(x.data); },
  };
  return { rc, killed, inputs, made, say: (s: string) => feed(s) };
};

describe("a bridge in a terminal on a host (startHostBridge, a fake host)", () => {
  test("kills its own old terminal, not another controller's; sends its lease; its stop kills the terminal", async () => {
    const f = fakeRc();
    const p = startHostBridge(f.rc, { cwd: "/r", spec: spec({ port: 47999, leaseMs: 200 }), owner: "own1" });
    for (let i = 0; i < 100 && f.made.length === 0; i++) await Bun.sleep(10);
    expect(f.made).toEqual([bridgeTerminal("fake", "own1")]);
    expect(f.killed).toEqual(["old-mine"]);
    f.say("mission-bridge-ok 47999" + String.fromCharCode(13, 10));
    const b = await p;
    expect(b.port).toBe(47999);
    await Bun.sleep(150);
    expect(f.inputs.length).toBeGreaterThan(0);
    await b.stop();
    expect(f.killed).toEqual(["old-mine", "new"]);
    const n = f.inputs.length;
    await Bun.sleep(150);
    expect(f.inputs.length).toBe(n);
  });
  test("a second stop waits for the first one's kill", async () => {
    const f = fakeRc({ killMs: 100 });
    const p = startHostBridge(f.rc, { cwd: "/r", spec: spec({ port: 47999 }), owner: "own3" });
    for (let i = 0; i < 100 && f.made.length === 0; i++) await Bun.sleep(10);
    f.say("mission-bridge-ok 47999" + String.fromCharCode(13, 10));
    const b = await p;
    void b.stop();
    await b.stop();
    expect(f.killed).toEqual(["new"]);
  });
  test("a stream that fails after the terminal is made: the terminal is killed", async () => {
    const f = fakeRc({ observe: "throw" });
    await expect(startHostBridge(f.rc, { cwd: "/r", spec: spec({ port: 47999 }), owner: "own1" })).rejects.toThrow("no stream");
    expect(f.killed).toContain("new");
  });
  test("an abort while the terminal is being made: the start ends at once, and the late terminal is killed", async () => {
    const f = fakeRc({ createMs: 200 });
    const stop = new AbortController();
    // an owner with no old terminal there: the start goes straight to make the terminal
    const p = startHostBridge(f.rc, { cwd: "/r", spec: spec({ port: 47999 }), owner: "own3", signal: stop.signal });
    await Bun.sleep(50);
    const t0 = Date.now();
    stop.abort();
    await expect(p).rejects.toThrow("stopped");
    expect(Date.now() - t0).toBeLessThan(100);
    for (let i = 0; i < 50 && !f.killed.includes("new"); i++) await Bun.sleep(10);
    expect(f.killed).toContain("new");
  });
});

describe("the lease", () => {
  test("a bridge with leaseMs runs while bytes come on its stdin, and stops when none come", async () => {
    const p = spawn("sh", ["-c", BRIDGE_LAUNCH, "mission-bridge", BRIDGE, JSON.stringify(spec({ leaseMs: 400 }))], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", exited = false;
    p.stdout.on("data", (d) => { out += d; });
    p.on("exit", () => { exited = true; });
    try {
      const ping = setInterval(() => p.stdin.write("."), 100);
      for (let i = 0; i < 100 && !out.includes("mission-bridge-ok"); i++) await Bun.sleep(20);
      await Bun.sleep(1000);
      expect(exited).toBe(false);
      clearInterval(ping);
      for (let i = 0; i < 150 && !exited; i++) await Bun.sleep(20);
      expect(exited).toBe(true);
      expect(out).toContain("mission-bridge-lease");
    } finally { if (!exited) p.kill(); }
  });
});

describe("a bridge that cannot run", () => {
  test("a command that is not there: the start fails with why", async () => {
    await expect(startHomeBridge(spec({ command: "no-such-mcp-command-x" }))).rejects.toThrow("cannot start");
  });
  test("an envFile not there: the start fails, and says the path, not a value", async () => {
    await expect(startHomeBridge(spec({ envFile: join(dir, "none.env") }))).rejects.toThrow("cannot be read here");
  });
  test("a server that ends at once, again and again: the bridge gives up and ends", async () => {
    const b = await up(spec({ args: ["-e", "process.exit(1)"], backoff: [20] }));
    const why = await Promise.race([b.ended, Bun.sleep(8000).then(() => "still running")]);
    expect(why).toContain("the bridge ended");
  });
  test("a port taken: the start fails on it", async () => {
    const held = netServer();
    await new Promise<void>((ok) => held.listen(0, "127.0.0.1", () => ok()));
    const port = (held.address() as { port: number }).port;
    try { await expect(startHomeBridge(spec({ port }))).rejects.toThrow("port " + port); } finally { held.close(); }
  });
});

describe("the port and the keeper", () => {
  test("the config's port, else one derived from the name", () => {
    const l = mcpListOf({ mcp: { a: { host: "home", command: "x", port: 47999, missions: ["p/*"] }, b: { host: "home", command: "x", missions: ["p/*"] }, c: { host: "home", url: "http://127.0.0.1:9/mcp", port: 5000, missions: ["p/*"] }, d: { host: "home", command: "x", port: 80, missions: ["p/*"] } } });
    expect(l.servers.map((s) => [s.name, bridgePort(s)])).toEqual([["a", 47999], ["b", bridgePort(l.servers[1]!)]]);
    const p = bridgePort(l.servers[1]!);
    expect(p >= BRIDGE_PORT_BASE && p < BRIDGE_PORT_BASE + BRIDGE_PORTS).toBe(true);
    expect(bridgeSpec(l.servers[1]!).port).toBe(p);
    expect(l.errors.join("\n")).toContain("mcp.c: args, envFile and port are for a stdio server");
    expect(l.errors.join("\n")).toContain("mcp.d: port:");
  });
  test("two servers on one port of one host: the second is left out, and says which holds it; another host is free", () => {
    const derived = bridgePortOf("b");
    const l = mcpListOf({ mcp: {
      web: { host: "box", url: "http://127.0.0.1:47300/mcp", missions: ["p/*"] },
      web2: { host: "box", url: "http://127.0.0.1:47300/other", missions: ["q/*"] },
      a: { host: "box", command: "x", port: 47300, missions: ["p/*"] },
      b: { host: "box", command: "x", missions: ["p/*"] },
      c: { host: "box", command: "x", port: derived, missions: ["p/*"] },
      d: { host: "far", command: "x", port: 47300, missions: ["p/*"] },
    } });
    expect(l.servers.map((s) => s.name)).toEqual(["web", "web2", "b", "d"]);
    expect(l.errors).toEqual([
      "mcp.a: port 47300 on host box is taken by mcp.web: give one of them another port (mcp.<name>.port)",
      `mcp.c: port ${derived} on host box is taken by mcp.b: give one of them another port (mcp.<name>.port)`,
    ]);
  });
  test("keepBridge starts it again after a failed start and after an end", async () => {
    let n = 0, end: (w: string) => void = () => {};
    const states: string[] = [];
    const k = keepBridge({
      port: 1, backoff: [10],
      start: async () => { n++; if (n === 1) throw new Error("no host"); return { port: 40 + n, ended: new Promise<string>((ok) => { end = ok; }), stop: async () => {} }; },
      onState: (s) => states.push(s.up ? "up " + s.port : "down " + s.error),
    });
    for (let i = 0; i < 100 && states.length < 2; i++) await Bun.sleep(10);
    end("gone");
    for (let i = 0; i < 100 && states.length < 4; i++) await Bun.sleep(10);
    await k.close();
    expect(states).toEqual(["down no host", "up 42", "down gone", "up 43"]);
  });
  test("keepBridge stops each bridge that ended (its client and terminal go), and the last one at close", async () => {
    let n = 0, stops = 0;
    const k = keepBridge({ port: 1, backoff: [10], onState: () => {}, start: async () => { n++; return { port: 1, ended: n < 3 ? Bun.sleep(20).then(() => "gone") : new Promise<string>(() => {}), stop: async () => { stops++; } }; } });
    for (let i = 0; i < 100 && n < 3; i++) await Bun.sleep(10);
    expect(stops).toBe(2);
    await k.close();
    expect(stops).toBe(3);
  });
  test("close aborts a start that runs and waits for it: no bridge comes up after close", async () => {
    let aborted = false, ups = 0;
    const k = keepBridge({ port: 1, onState: (s) => { if (s.up) ups++; }, start: (signal) => new Promise<Bridge>((_, no) => signal.addEventListener("abort", () => { setTimeout(() => { aborted = true; no(new Error("stopped")); }, 30); })) });
    await Bun.sleep(20);
    await k.close();
    expect(aborted).toBe(true);
    expect(ups).toBe(0);
  });
  test("a start over its setup time is aborted, and says so", async () => {
    const states: string[] = [];
    const k = keepBridge({ port: 1, setupMs: 50, backoff: [1000], onState: (s) => states.push(s.error), start: (signal) => new Promise<Bridge>((_, no) => signal.addEventListener("abort", () => no(new Error("stopped")))) });
    for (let i = 0; i < 100 && states.length === 0; i++) await Bun.sleep(10);
    await k.close();
    expect(states[0]).toContain("setup took over");
  });
});

const run: Run = async () => ({ code: 0, out: "", err: "" });
const scope = createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
const dialHome = async (_h: string, port: number) => { const s = connect(port, "127.0.0.1"); await new Promise<void>((ok, fail) => { s.once("connect", () => ok()); s.once("error", fail); }); return s; };

describe("through lead-mcp's door", () => {
  test("a granted lead calls the stdio server by its bridge; a bridge not up is a 503 with why", async () => {
    const b = await up(spec());
    const tokens = tokenStore(join(dir, "door-tokens.json"));
    const list = mcpListOf({ mcp: { fake: { host: "far", command: "node", args: [FAKE], missions: ["proj/*"] }, down: { host: "far", command: "node", missions: ["proj/*"] } } });
    const dialed: string[] = [];
    const door = await serveLeadMcp({ tokens, scope: await scope, mcp: () => list, route: mcpRoute({ dial: async (h, p) => { dialed.push(h + ":" + p); return dialHome(h, p); }, bridge: (s) => (s.name === "fake" ? { port: b.port } : { why: "the host is not linked now" }) }) });
    try {
      const token = tokens.mint({ mission: "proj/m", agentId: "agent-1", serverId: "srv_1" });
      const at = (name: string, body: unknown) => fetch("http://127.0.0.1:" + door.port + "/s/" + name, { method: "POST", body: JSON.stringify(body), headers: { authorization: "Bearer " + token, "content-type": "application/json" } });
      const r = await at("fake", call(9, "echo", { text: "through the door" }));
      expect(r.status).toBe(200);
      expect(textOf(await r.json())).toBe("through the door");
      expect(dialed).toEqual(["far:" + b.port]);
      const n = await at("fake", { jsonrpc: "2.0", method: "notifications/initialized" });
      expect(n.status).toBe(202);
      const d = await at("down", call(1, "pid"));
      expect(d.status).toBe(503);
      expect(JSON.stringify(await d.json())).toContain("not up: the host is not linked now");
    } finally { await door.close(); }
  });
});

describe("the controller keeps the bridges (startLeadMcp)", () => {
  test("a start that fails leaves no bridge keeper running", async () => {
    const ledgerDir = join(dir, "led-fail"), configFile = join(dir, "config-fail.json");
    mkdirSync(ledgerDir, { recursive: true });
    // the state file cannot be written (a folder is in its place): the start fails after the bridges' first round began
    mkdirSync(leadStateFile(ledgerDir));
    writeFileSync(configFile, JSON.stringify({ mcp: { local: { host: "home", command: "node", args: [FAKE], missions: ["proj/*"] } } }));
    let starts = 0;
    await expect(startLeadMcp({ ledgerDir, configFile, scope: await scope, hostsMs: 3_600_000, bridge: () => async () => { starts++; return { port: 1, ended: new Promise<string>(() => {}), stop: async () => {} }; } })).rejects.toThrow();
    await Bun.sleep(200);
    expect(starts).toBe(0);
  });
  test("home's bridge runs here and serves through the door; another host's starts there, by its serverId and folder", async () => {
    const free = netServer();
    await new Promise<void>((ok) => free.listen(0, "127.0.0.1", () => ok()));
    const port = (free.address() as { port: number }).port;
    await new Promise<void>((ok) => free.close(() => ok()));
    const ledgerDir = join(dir, "led"), configFile = join(dir, "config.json");
    mkdirSync(ledgerDir, { recursive: true });
    writeFileSync(configFile, JSON.stringify({ hosts: { box: { projects: { proj: "/r/proj" } } }, mcp: {
      local: { host: "home", command: "node", args: [FAKE], envFile: ENV, port, missions: ["proj/*"] },
      far: { host: "box", command: "far-mcp", missions: ["proj/*"] },
    } }));
    const daemon = async () => ({ c: { listHosts: async () => ({ hosts: [{ label: "box", serverId: "srv_box", status: "online" }] }) }, close: async () => {} });
    const placed: string[] = [];
    const real = (await import("../server/mcp-bridge.ts")).startHomeBridge;
    const s = await startLeadMcp({
      ledgerDir, configFile, daemon, scope: await scope, hostsMs: 3_600_000, keep: (() => ({ close: async () => {} })) as any,
      bridge: (sv, at) => {
        placed.push(sv.name + " " + (at === null ? "home" : at.serverId + " " + at.cwd));
        if (at === null) return () => real(bridgeSpec(sv));
        return async () => ({ port: bridgePort(sv), ended: new Promise<string>(() => {}), stop: async () => {} });
      },
    });
    try {
      await s.look();
      for (let i = 0; i < 200 && !(readLeadState(ledgerDir)?.bridges?.local?.up && readLeadState(ledgerDir)?.bridges?.far?.up); i++) await Bun.sleep(25);
      expect(placed.sort()).toEqual(["far srv_box /r/proj", "local home"]);
      expect(readLeadState(ledgerDir)?.bridges).toEqual({ local: { host: "home", port, up: true }, far: { host: "box", port: bridgePort(mcpListOf(JSON.parse(await Bun.file(configFile).text())).servers[1]!), up: true } });
      // a lead's call to home's stdio server, through the controller's own door and route
      const token = tokenStore(leadTokensFile(ledgerDir)).mint({ mission: "proj/m", agentId: "agent-2", serverId: "srv_1" });
      const r = await fetch("http://127.0.0.1:" + s.port + "/s/local", { method: "POST", body: JSON.stringify(call(1, "env")), headers: { authorization: "Bearer " + token, "content-type": "application/json" } });
      expect(r.status).toBe(200);
      expect(textOf(await r.json())).toBe("from-env-file");
    } finally { await s.close(); }
    expect(await Bun.file(leadStateFile(ledgerDir)).exists()).toBe(false);
  });
});
