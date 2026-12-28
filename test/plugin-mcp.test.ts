import { expect, test } from "bun:test";
import { createScope } from "@tinkered/core";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mcpTool } from "../cmds/mcp.ts";
import { serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { mcpListOf } from "../server/mcp-list.ts";
import { missionLink } from "../server/mission-link.ts";
import { pluginMcp } from "../server/plugin-mcp.ts";
import { linkedMcp } from "../server/linked-mcp.ts";

test("the isolated home proxy stops waiting when a server sends no headers", async () => {
  const plugin = pluginMcp(async () => { throw new Error("unexpected link call"); }, 500);
  let reached = false;
  const server = createServer(() => { reached = true; });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("missing port");
    const { probe } = await plugin.open("home", () => new Map([["probe", `http://127.0.0.1:${addr.port}/mcp`]]));
    if (!probe) throw new Error("missing grant");
    expect((await fetch(probe.url, { headers: probe.headers })).status).toBe(502);
    expect(reached).toBe(true);
  } finally {
    plugin.close();
    server.closeAllConnections();
    server.close();
  }
});

test("an isolated home call is in the call log with its server and tool; other methods are not", async () => {
  const plugin = pluginMcp(async () => { throw new Error("unexpected link call"); });
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    let b = ""; req.on("data", (c) => { b += c; });
    req.on("end", () => { bodies.push(b); res.writeHead(200, { "content-type": "application/json" }).end('{"jsonrpc":"2.0","id":1,"result":{}}'); });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("missing port");
    const logged: string[] = [];
    const { probe } = await plugin.open("home", () => new Map([["probe", `http://127.0.0.1:${addr.port}/mcp`]]), (s, ts) => logged.push(...ts.map((t) => s + "/" + t)));
    if (!probe) throw new Error("missing grant");
    const call = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"look"}}';
    for (const body of [call, '{"jsonrpc":"2.0","id":2,"method":"tools/list"}']) {
      const r = await fetch(probe.url, { method: "POST", headers: { ...probe.headers, "content-type": "application/json" }, body });
      expect(r.status).toBe(200); await r.text();
    }
    expect(logged).toEqual(["probe/look"]);
    expect(bodies[0]).toBe(call);
  } finally {
    plugin.close();
    server.closeAllConnections();
    server.close();
  }
});

test("an isolated home grant revoked during an idle stream closes the upstream connection", async () => {
  const plugin = pluginMcp(async () => { throw new Error("unexpected link call"); });
  let closed!: () => void;
  const ended = new Promise<void>(done => { closed = done; });
  const server = createServer((_req, res) => {
    res.once("close", closed);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: first\n\n");
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("missing port");
    let granted = true;
    const { probe } = await plugin.open("home", () => granted
      ? new Map([["probe", `http://127.0.0.1:${addr.port}/mcp`]]) : new Map());
    if (!probe) throw new Error("missing grant");
    const stream = await fetch(probe.url, { headers: probe.headers });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("data: first");
    granted = false;
    await ended;
    expect(await reader.read().then(r => r.done, () => true)).toBe(true);
  } finally {
    plugin.close();
    server.closeAllConnections();
    server.close();
  }
}, 15_000);

test("an idle event stream ends when the plugin loses the downstream client", async () => {
  const link = linkedMcp(25);
  const lead = { agentId: "b", serverId: "b", mission: "ops/probe", at: "now" };
  let closed!: () => void;
  const ended = new Promise<void>(done => { closed = done; });
  const server = createServer((req, res) => {
    const key = req.headers.authorization?.slice(7) ?? "";
    expect(link.take(key, "other")).toBeUndefined();
    expect(link.take(key, "probe")?.lead).toBe(lead);
    expect(link.take(key, "probe")).toBeUndefined();
    res.once("close", closed);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: first\n\n");
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("missing port");
    let received = false;
    const pending = link.forward(addr.port, lead, {
      name: "probe", method: "GET", headers: {}, body: "", stream: crypto.randomUUID(),
    }, () => true, async ({ frame }) => {
      if ("data" in frame) received = true;
      return !("alive" in frame && received);
    });
    await expect(pending).rejects.toThrow();
    await ended;
    expect(received).toBe(true);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("plugin MCP keeps sessions and SSE, rechecks grants, and closes on archive", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plugin-mcp-"));
  const tokens = tokenStore(join(dir, "tokens.json"));
  const lead = { agentId: "agent-b", serverId: "b", mission: "ops/probe", plugin: "mission" };
  tokens.mint(lead);
  let missions = ["ops/*"];
  const seen: unknown[] = [];
  const scope = await createScope({ capsules: [mcpTool] }).ready;
  const home = await serveLeadMcp({ tokens, scope, mcp: () => mcpListOf({ mcp: {
    probe: { host: "home", url: "http://127.0.0.1:3001/mcp", missions },
    other: { host: "home", url: "http://127.0.0.1:3002/mcp", missions: ["other/*"] },
  } }), async route(server, who, req, res) {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push([server.name, who.mission, req.method, req.headers.authorization, req.headers.cookie, req.headers["mcp-session-id"], body]);
    if (req.method === "DELETE") { res.writeHead(204).end(); return; }
    res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "session" });
    res.write("data: first\n\n");
    res.end("data: " + "x".repeat(90000) + "\n\n");
  } });
  const link = missionLink(3000);
  const plugin = pluginMcp(link.call);
  const stop = new AbortController();
  link.attach(lead.agentId, async call => {
    const result = await home.linked(lead, call, plugin.receive);
    link.reply(lead.agentId, call.id, result);
  }, stop.signal);
  try {
    const servers = await plugin.open(lead.agentId);
    expect(Object.keys(servers)).toEqual(["probe"]);
    const { url, headers } = servers.probe;
    expect((await fetch(url)).status).toBe(403);
    expect((await fetch(url.replace("/probe", "/other"), { headers })).status).toBe(403);
    const res = await fetch(url, { method: "POST", headers: { ...headers, cookie: "private" }, body: "hello" });
    expect(res.status).toBe(200);
    expect(res.headers.get("mcp-session-id")).toBe("session");
    expect(await res.text()).toBe("data: first\n\ndata: " + "x".repeat(90000) + "\n\n");
    expect((await fetch(url, { method: "DELETE", headers: { ...headers, "mcp-session-id": "session" } })).status).toBe(204);
    missions = ["other/*"];
    expect((await fetch(url, { headers })).status).toBe(403);
    expect(seen).toEqual([
      ["probe", lead.mission, "POST", undefined, undefined, undefined, "hello"],
      ["probe", lead.mission, "DELETE", undefined, undefined, "session", ""],
    ]);
    stop.abort();
    expect((await fetch(url, { headers })).status).toBe(502);
    plugin.archive(lead.agentId);
    await expect(fetch(url, { headers })).rejects.toThrow();
  } finally {
    stop.abort();
    plugin.close();
    await home.close();
    await scope.close();
    rmSync(dir, { recursive: true });
  }
});

test("a linked lead without native delivery gets only the enabled tools of its own link", async () => {
  const calls: unknown[] = [];
  const plugin = pluginMcp(async () => ({ text: "[]", isError: false }));
  try {
    const servers = await plugin.open("my-lead", undefined, undefined, {
      disabled: ["mission_send"], call: async (agent, name, input) => {
        calls.push({ agent, name, input });
        return { text: "road read", isError: false };
      },
    });
    expect(Object.keys(servers)).toEqual(["mission"]);
    const { url, headers } = servers.mission;
    const ask = async (method: string, name?: string) => (await fetch(url, { method: "POST", headers,
      body: JSON.stringify({ id: 1, method, params: { name, arguments: { mission: "proj/one" } } }) })).json() as Promise<any>;
    expect((await fetch(url, { method: "POST" })).status).toBe(403);
    const list = (await ask("tools/list")).result.tools;
    expect(list.filter((t: any) => t.annotations?.readOnlyHint).map((t: any) => t.name)).toEqual(["road", "rules", "ledger", "leg_show"]);
    const names = list.map((t: any) => t.name);
    expect(names).toContain("road");
    expect(names).not.toContain("send");
    expect((await ask("tools/call", "send")).error.code).toBe(-32602);
    expect((await ask("tools/call", "road")).result.content[0].text).toBe("road read");
    expect(calls).toEqual([{ agent: "my-lead", name: "mission_road", input: { mission: "proj/one" } }]);
  } finally { plugin.close(); }
});

test("a linked lead keeps Mission when the other grants cannot be read", async () => {
  for (const text of ["offline", "no reply", "not json", "{}", '["valid","bad name"]']) {
    const plugin = pluginMcp(async () => {
      if (text === "offline") throw new Error(text);
      return { text, isError: text === "no reply" };
    });
    try {
      const servers = await plugin.open("my-lead", undefined, undefined, {
        disabled: [], call: async () => ({ text: "road read", isError: false }),
      });
      expect(Object.keys(servers)).toEqual(["mission"]);
    } finally { plugin.close(); }
  }
});
