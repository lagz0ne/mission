// The HTTP MCP of remote leads (server/lead-mcp.ts): a token names the lead, the lead writes only its own mission,
// a check is refused until it runs on the lead's host, and only local requests with a known token get in. The runner of
// mission mcp is swapped: the test sees the words and the environment each tool would run with.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";

import { mcpTool, type Run } from "../cmds/mcp.ts";
import { type LeadMcp, leadStateFile, readLeadState, serveLeadMcp, startLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { mcpListOf } from "../server/mcp-list.ts";

const dir = mkdtempSync(join(tmpdir(), "lead-mcp-"));
const tokens = tokenStore(join(dir, "tokens.json"));
const ran: { argv: string[]; env: Record<string, string | undefined> }[] = [];
const run: Run = async (argv, _signal, env) => { ran.push({ argv, env: env ?? {} }); return { code: 0, out: `ran ${argv.join(" ")}`, err: "" }; };
let srv: LeadMcp, token = "", url = "";
const scope = createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;

beforeAll(async () => {
  srv = await serveLeadMcp({ tokens, scope: await scope });
  url = `http://127.0.0.1:${srv.port}/mcp`;
  token = tokens.mint({ mission: "proj/remote", agentId: "agent-on-b", serverId: "srv_b" });
});
afterAll(async () => { await srv.close(); await (await scope).close(); rmSync(dir, { recursive: true }); });

const post = (body: unknown, head: Record<string, string> = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...head }, body: JSON.stringify(body) });
const call = async (name: string, args: Record<string, unknown>) => {
  const r = await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  return (await r.json()) as { result: { content: { text: string }[]; isError: boolean } };
};

describe("the run as it was, for the mission command on the lead's host", () => {
  test("a tool's answer carries the exit code, out and err of the run; mission mcp on stdio does not (no MISSION_FAR_MISSION)", async () => {
    const r = await post({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "road", arguments: { mission: "proj/remote" } } });
    const j = (await r.json()) as { result: { _meta?: { mission?: unknown } } };
    expect(j.result._meta?.mission).toEqual({ exit: 0, out: "ran road proj/remote", err: "" });
  });
  test("a batch runs in the order it came: a read after a write sees it", async () => {
    ran.length = 0;
    const r = await post([{ jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "log", arguments: { mission: "proj/remote", stream: "s1", text: "a" } } }, { jsonrpc: "2.0", id: 22, method: "tools/call", params: { name: "road", arguments: { mission: "proj/remote" } } }], { "mcp-protocol-version": "2025-03-26" });
    expect(r.status).toBe(200);
    expect(ran.map((x) => x.argv[0])).toEqual(["log", "road"]);
  });
  test("a mission command of another version is told to start the lead again", async () => {
    const r = await post({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "road", arguments: { mission: "proj/remote" } } }, { "x-mission-shim": "0" });
    expect(r.status).toBe(400);
    expect(JSON.stringify(await r.json())).toContain("start the lead again");
  });
});

describe("who gets in", () => {
  test("no token, a wrong token, a revoked token: 401", async () => {
    expect((await fetch(url, { method: "POST", body: "{}" })).status).toBe(401);
    expect((await post({}, { authorization: "Bearer nope" })).status).toBe(401);
    const old = tokens.mint({ mission: "proj/old", agentId: "agent-old", serverId: "srv_b" });
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: `Bearer ${old}` })).status).toBe(200);
    expect(tokens.revoke((l) => l.agentId === "agent-old")).toBe(1);
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: `Bearer ${old}` })).status).toBe(401);
  });
  test("another origin or host: 403; GET: 405; another path: 404", async () => {
    expect((await post({}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post({}, { host: "evil.example" })).status).toBe(403);
    expect((await fetch(url, { headers: { authorization: `Bearer ${token}` } })).status).toBe(405);
    expect((await fetch(url.replace("/mcp", "/x"), { method: "POST", headers: { authorization: `Bearer ${token}` } })).status).toBe(404);
  });
  test("the file keeps the hash of a token, not the token, mode 0600", async () => {
    const text = await Bun.file(join(dir, "tokens.json")).text();
    expect(text.includes(token)).toBe(false);
    expect(statSync(join(dir, "tokens.json")).mode & 0o777).toBe(0o600);
  });
});

describe("the runner of mission mcp (cmds/mcp.ts), as mission/embed asked", () => {
  test("the env of a call wins over the server's own PASEO_AGENT_ID, and MISSION_VIA stays mcp whatever the caller sets", async () => {
    // the runner runs this program again: here a script that prints what it got
    const script = join(dir, "print-env.ts");
    writeFileSync(script, 'console.log(`${process.env.PASEO_AGENT_ID} ${process.env.MISSION_VIA}`);\n');
    const argv1 = process.argv[1], had = process.env.PASEO_AGENT_ID;
    process.argv[1] = script;
    process.env.PASEO_AGENT_ID = "the-servers-own";
    const real = await createScope({ capsules: [mcpTool] }).ready;
    try {
      const runner = await real.resolve(mcpTool.runner);
      const r = await runner(["x"], undefined, { PASEO_AGENT_ID: "agent-x", MISSION_VIA: "caller" });
      expect(r.out.trim()).toBe("agent-x mcp");
    } finally {
      process.argv[1] = argv1 ?? "";
      if (had === undefined) delete process.env.PASEO_AGENT_ID; else process.env.PASEO_AGENT_ID = had;
      await real.close();
    }
  });
});

describe("the controller builds the runner at start (live-7b, codex round 8)", () => {
  test("the runner is built before the first request, so it reads this program's path before any swap", async () => {
    let built = 0;
    const s = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => { built++; return run; })] }).ready;
    const m = await serveLeadMcp({ tokens, scope: s });
    try {
      expect(built).toBe(1);
    } finally {
      await m.close();
      await s.close();
    }
  });
});

describe("the token store", () => {
  test("a mint is refused for an id of this machine (or its first 7 signs), an empty id, or a mission that is a path", () => {
    expect(() => tokens.mint({ mission: "proj/remote", agentId: "abcdef1-on-b", serverId: "srv_b" }, { taken: ["abcdef1999"] })).toThrow("an agent of this machine");
    expect(() => tokens.mint({ mission: "proj/remote", agentId: "", serverId: "srv_b" })).toThrow("needs");
    expect(() => tokens.mint({ mission: "proj/../x", agentId: "a1", serverId: "srv_b" })).toThrow("needs");
  });
  test("no file is no leads; a file that cannot be read, is not JSON or has no leads is an error, never no leads", () => {
    expect(tokenStore(join(dir, "none.json")).has(() => true)).toBe(null);
    writeFileSync(join(dir, "bad.json"), "{not json");
    expect(() => tokenStore(join(dir, "bad.json")).has(() => true)).toThrow("is not JSON");
    writeFileSync(join(dir, "empty.json"), "{}");
    expect(() => tokenStore(join(dir, "empty.json")).find("x")).toThrow("has no leads");
    writeFileSync(join(dir, "list.json"), '{"leads": []}');
    expect(() => tokenStore(join(dir, "list.json")).find("x")).toThrow("has no leads");
    writeFileSync(join(dir, "oddpark.json"), '{"leads": {}, "parked": [null, 3, {"mission": "p/m", "agentId": "a", "serverId": "s", "at": ""}]}');
    expect(tokenStore(join(dir, "oddpark.json")).parked(() => true).map((l) => l.agentId)).toEqual(["a"]);
    mkdirSync(join(dir, "adir.json"));
    expect(() => tokenStore(join(dir, "adir.json")).has(() => true)).toThrow("cannot be read");
  });
  test("a migrate holds a lead's token: home answers it 503 (not 401: the host keeps its file); release gives the same token back, drop ends it", async () => {
    const held = tokens.mint({ mission: "proj/moving", agentId: "agent-moving", serverId: "srv_b", name: "b" });
    const other = tokens.mint({ mission: "proj/stays", agentId: "agent-stays", serverId: "srv_b" });
    const ping = (t: string) => post({ jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: `Bearer ${t}` });
    expect(tokens.hold((l) => l.mission === "proj/moving")).toBe(1);
    expect(tokens.find(held)).toBeNull();
    expect(tokens.has((l) => l.mission === "proj/moving")).toBeNull();
    expect(tokens.isHeld(held)).toBe(true);
    expect(tokens.held((l) => l.mission === "proj/moving").map((l) => l.agentId)).toEqual(["agent-moving"]);
    const r = await ping(held);
    expect(r.status).toBe(503);
    expect(await r.text()).toContain("moving to another host now");
    expect((await ping(other)).status).toBe(200);
    expect(tokens.release((l) => l.agentId === "agent-moving")).toBe(1);
    expect(tokens.find(held)?.agentId).toBe("agent-moving");
    expect((await ping(held)).status).toBe(200);
    expect(tokens.hold((l) => l.mission === "proj/moving")).toBe(1);
    expect(tokens.drop((l) => l.agentId === "agent-moving")).toBe(1);
    expect(tokens.isHeld(held)).toBe(false);
    expect((await ping(held)).status).toBe(401);
    expect(tokens.release((l) => l.agentId === "agent-moving")).toBe(0);
    tokens.revoke((l) => l.mission === "proj/stays");
  });

  test("a parked lead is kept with no token until unparked; a token beside it stays", () => {
    const t = tokenStore(join(dir, "park.json"));
    const kept = t.mint({ mission: "proj/k", agentId: "agent-k", serverId: "srv_b" });
    t.park({ mission: "proj/p", agentId: "agent-p", serverId: "srv_b", name: "b" });
    t.park({ mission: "proj/p", agentId: "agent-p", serverId: "srv_b", name: "b" });
    expect(t.parked((l) => l.mission === "proj/p").map((l) => [l.agentId, l.name])).toEqual([["agent-p", "b"]]);
    expect(t.find(kept)?.agentId).toBe("agent-k");
    t.unpark("agent-p");
    expect(t.parked(() => true)).toEqual([]);
    expect(t.find(kept)?.agentId).toBe("agent-k");
  });
});

describe("what a lead may do", () => {
  test("initialize and list a remote lead's tools including ledger", async () => {
    const init = await (await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json() as { result: { serverInfo: { name: string } } };
    expect(init.result.serverInfo.name).toBe("mission");
    const list = await (await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json() as { result: { tools: { name: string }[] } };
    expect(list.result.tools.map((t) => t.name)).toContain("open");
    expect(list.result.tools.map((t) => t.name)).toContain("ledger");
    expect(list.result.tools.map((t) => t.name)).not.toContain("leg_show");
  });
  test("a write to its own mission runs as the token's agent, whatever the caller says", async () => {
    ran.length = 0;
    const r = await call("log", { mission: "proj/remote", stream: "s1", text: "started" });
    expect(r.result.isError).toBe(false);
    expect(ran[0]?.argv).toEqual(["log", "proj/remote", "s1", "started"]);
    expect(ran[0]?.env.PASEO_AGENT_ID).toBe("agent-on-b");
    expect(ran[0]?.env.MISSION_FAR_HOST).toBe("srv_b");
    expect(ran[0]?.env.MISSION_FAR_MISSION).toBe("proj/remote");
  });
  test("a write to another mission is refused and runs nothing", async () => {
    ran.length = 0;
    for (const [name, args] of [["log", { mission: "proj/other", stream: "s", text: "x" }], ["claim", { mission: "proj/other", paths: ["a.ts"] }], ["leg", { mission: "proj/other", leg: "l", state: "done" }], ["note", { mission: "proj/other", leg: "l", text: "found: x" }]] as const) {
      const r = await call(name, args);
      expect(r.result.isError).toBe(true);
      expect(r.result.content[0]?.text).toContain("writes only its own mission, proj/remote");
    }
    expect(ran).toEqual([]);
  });
  test("a mission that is a path, or a tool line of the mission note, is refused", async () => {
    ran.length = 0;
    expect((await call("road", { mission: "proj/../../etc/x" })).result.content[0]?.text).toContain("a mission is <project>/<slug>");
    for (const text of ["worktree: /some/dir on m-x", "worktree made: /d on b", "worktree gone: x", "checkout: main", "run: long"])
      expect((await call("log", { mission: "proj/remote", stream: "-", text })).result.content[0]?.text).toContain("the tool's own");
    expect(ran).toEqual([]);
    expect((await call("log", { mission: "proj/remote", stream: "-", text: "a note about the worktree" })).result.isError).toBe(false);
  });
  test("send and road reach another mission, ledger only reads this lead's own streams", async () => {
    ran.length = 0;
    expect((await call("send", { mission: "proj/other", text: "hello" })).result.isError).toBe(false);
    expect((await call("road", { mission: "proj/other" })).result.isError).toBe(false);
    for (const args of [{ mission: "proj/other" }, { mission: "proj/remote", verify: true }, { mission: "proj/remote", all: "yes" }, { mission: "../remote" }, {}]) {
      expect((await call("ledger", args)).result.isError).toBe(true);
    }
    expect((await call("ledger", { mission: "proj/remote", all: true })).result.isError).toBe(false);
    expect(ran.map((r) => r.argv)).toEqual([["send", "proj/other", "hello"], ["road", "proj/other"], ["ledger", "proj/remote", "--all"]]);
  });
  test("a call that runs a check goes to the CLI (it runs the check on the lead's host)", async () => {
    ran.length = 0;
    expect((await call("open", { mission: "proj/remote", stream: "s2", text: "t", check: "true" })).result.isError).toBe(false);
    expect((await call("close", { mission: "proj/remote", stream: "s2", text: "done" })).result.isError).toBe(false);
    expect(ran.map((r) => r.argv[0])).toEqual(["open", "close"]);
    expect(ran[0]?.env.MISSION_FAR_HOST).toBeTruthy();
  });
  test("a notification or an answer from the client gets 202; a batch only in 2025-03-26; a version it does not speak: 400", async () => {
    expect((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect((await post({ jsonrpc: "2.0", id: 9, result: {} })).status).toBe(202);
    const b = await (await post([{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }])).json() as unknown[];
    expect(b.length).toBe(1);
    expect((await post([{ jsonrpc: "2.0", id: 1, method: "ping" }], { "mcp-protocol-version": "2025-06-18" })).status).toBe(400);
    expect((await post([])).status).toBe(400);
    expect((await post(Array.from({ length: 17 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "ping" })))).status).toBe(400);
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-protocol-version": "1999-01-01" })).status).toBe(400);
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-protocol-version": "2025-06-18" })).status).toBe(200);
  });
  test("a call queued behind one during which the lead is retired does not run", async () => {
    const t = tokenStore(join(dir, "queued.json"));
    const tok = t.mint({ mission: "proj/q", agentId: "agent-q", serverId: "srv_b" });
    const seen: string[] = [];
    // the first call takes the token back, as a retire here does while the call runs
    const revoking: Run = async (argv) => { seen.push(argv[0] ?? ""); t.revoke((l) => l.agentId === "agent-q"); return { code: 0, out: "", err: "" }; };
    const s3 = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => revoking)] }).ready;
    const srv3 = await serveLeadMcp({ tokens: t, scope: s3 });
    try {
      const body = [1, 2].map((id) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "log", arguments: { mission: "proj/q", stream: "s", text: String(id) } } }));
      const r = await fetch(`http://127.0.0.1:${srv3.port}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, body: JSON.stringify(body) });
      const out = JSON.stringify(await r.json());
      expect(seen).toEqual(["log"]);
      expect(out).toContain("token is taken back");
    } finally { await srv3.close(); await s3.close(); }
  });
  test("a term that waits for the human holds none of the lead's other writes; a second term and terms wait for it", async () => {
    let free = (): void => {};
    const held = new Promise<void>((go) => { free = go; });
    const seen: string[] = [];
    // the term waits till the test lets it go, as a term waits for the human
    const waits: Run = async (argv) => { seen.push(argv[0] ?? ""); if (argv[0] === "term") await held; return { code: 0, out: `ran ${argv[0] ?? ""}`, err: "" }; };
    const s5 = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => waits)] }).ready;
    const srv5 = await serveLeadMcp({ tokens, scope: s5 });
    try {
      const u = `http://127.0.0.1:${srv5.port}/mcp`, h = { "content-type": "application/json", authorization: `Bearer ${token}` };
      const one = (id: number, name: string, args: Record<string, unknown>) => fetch(u, { method: "POST", headers: h, body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) });
      const term = one(31, "term", { command: ["true"] });
      for (let i = 0; i < 50 && !seen.includes("term"); i++) await Bun.sleep(10);
      expect(seen).toContain("term");
      const term2 = one(32, "term", { command: ["true"] });
      const keys = one(36, "terms", { keys: "t1", text: "y" });
      const quick = (p: Promise<Response>) => Promise.race([p.then((r) => r.status), Bun.sleep(1000).then(() => "waited")]);
      expect(await quick(one(33, "leg", { mission: "proj/remote", leg: "l1", state: "now" }))).toBe(200);
      expect(await quick(one(34, "send", { mission: "proj/other", text: "hi" }))).toBe(200);
      expect(await quick(one(35, "road", { mission: "proj/remote" }))).toBe(200);
      expect(seen.filter((x) => x === "term")).toEqual(["term"]);
      expect(await quick(keys)).toBe("waited");
      free();
      expect((await term).status).toBe(200);
      expect((await term2).status).toBe(200);
      expect(seen.filter((x) => x === "term")).toEqual(["term", "term"]);
      expect((await keys).status).toBe(200);
    } finally { free(); await srv5.close(); await s5.close(); }
  });
  test("a cancel of the lead ends its running call", async () => {
    let seen: AbortSignal | undefined;
    const slow: Run = (_argv, signal) => new Promise((done) => { seen = signal; signal?.addEventListener("abort", () => done({ code: 1, out: "", err: "cancelled" })); });
    const s2 = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => slow)] }).ready;
    const srv2 = await serveLeadMcp({ tokens, scope: s2 });
    try {
      const u = `http://127.0.0.1:${srv2.port}/mcp`, h = { "content-type": "application/json", authorization: `Bearer ${token}` };
      const pending = fetch(u, { method: "POST", headers: h, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "road", arguments: { mission: "proj/remote" } } }) });
      for (let i = 0; i < 50 && !seen; i++) await Bun.sleep(10);
      expect((await fetch(u, { method: "POST", headers: h, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7 } }) })).status).toBe(202);
      expect(seen?.aborted).toBe(true);
      await pending;
    } finally { await srv2.close(); await s2.close(); }
  });
});

describe("the door to the MCP servers of Mission's config (/s/<name>)", () => {
  test("the token's mission must be granted: a refused grant says why and reaches no server; a granted call goes to the route", async () => {
    let list = mcpListOf({ mcp: { docs: { host: "far", url: "http://127.0.0.1:1/mcp", missions: ["proj/*"] }, db: { host: "home", command: "db-mcp", missions: ["other/two"] } } });
    const routed: string[] = [], creds: unknown[] = [];
    let held: (() => boolean) | undefined;
    const s4 = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
    const srv4 = await serveLeadMcp({ tokens, scope: s4, mcp: () => list, route: (srv, lead, req, res, still) => { routed.push(`${srv.name} ${lead.mission} ${req.method}`); creds.push(req.headers.authorization, req.headers.cookie); held = still; res.writeHead(200).end("ok"); } });
    const bare = await serveLeadMcp({ tokens, scope: s4, mcp: () => list });
    try {
      const at = (p: string, h: Record<string, string> = {}, method = "POST", port = srv4.port) => fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { authorization: `Bearer ${token}`, ...h }, body: method === "POST" ? "{}" : undefined });
      const ok = await at("/s/docs", { cookie: "c=1" });
      expect(ok.status).toBe(200);
      // the lead's token and cookies stay at home: the route never sees them
      expect(creds).toEqual([undefined, undefined]);
      expect(held?.()).toBe(true);
      expect(await at("/s/docs", {}, "GET")).toHaveProperty("status", 200);
      expect(routed).toEqual(["docs proj/remote POST", "docs proj/remote GET"]);
      const no = await at("/s/db");
      expect(no.status).toBe(403);
      expect(JSON.stringify(await no.json())).toContain("not granted to mission proj/remote");
      expect((await at("/s/nope")).status).toBe(404);
      expect((await at("/s/%zz")).status).toBe(404);
      expect((await at("/s/docs", { authorization: "Bearer nope" })).status).toBe(401);
      expect((await at("/s/docs", { origin: "https://evil.example" })).status).toBe(403);
      expect(routed).toHaveLength(2);
      const unrouted = await at("/s/docs", {}, "POST", bare.port);
      expect(unrouted.status).toBe(501);
      expect(JSON.stringify(await unrouted.json())).toContain("no route to MCP servers yet");
      // a stream that goes on asks again: the grant taken out of the config, or the token taken back, ends it
      list = mcpListOf({ mcp: { docs: { host: "far", url: "http://127.0.0.1:1/mcp", missions: ["other/*"] } } });
      expect(held?.()).toBe(false);
      list = mcpListOf({ mcp: { docs: { host: "far", url: "http://127.0.0.1:1/mcp", missions: ["proj/*"] } } });
      expect(held?.()).toBe(true);
      const t2 = tokens.mint({ mission: "proj/held", agentId: "agent-held", serverId: "srv_b" });
      expect((await at("/s/docs", { authorization: `Bearer ${t2}` })).status).toBe(200);
      tokens.revoke((l) => l.agentId === "agent-held");
      expect(held?.()).toBe(false);
    } finally { await srv4.close(); await bare.close(); await s4.close(); }
  });
});

test("a second lead MCP on the same ledger dir is refused; a dead one's file, or a pid taken by another program, is not", async () => {
  const d = mkdtempSync(join(dir, "second-"));
  const run: Run = async () => ({ code: 0, out: "", err: "" });
  const scope = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
  // Before exec, /proc can still show the test runner's command line.
  const other = spawn(process.execPath, ["-e", 'console.log("peer ready"); setTimeout(() => {}, 30000)', "lead-mcp"],
    { stdio: ["ignore", "pipe", "ignore"] });
  const lines = createInterface({ input: other.stdout });
  try {
    const ready = await lines[Symbol.asyncIterator]().next();
    expect(ready.value).toBe("peer ready");
    writeFileSync(leadStateFile(d), JSON.stringify({ pid: other.pid, port: 9, hosts: {} }));
    expect(String(await startLeadMcp({ ledgerDir: d, configFile: join(d, "none.json"), scope }).catch((e: Error) => e))).toContain("already runs");
    // one starting now (its lock): refused too
    mkdirSync(`${leadStateFile(d)}.lock`);
    expect(String(await startLeadMcp({ ledgerDir: d, configFile: join(d, "none.json"), scope }).catch((e: Error) => e))).toContain("is starting");
    // a lock left by a start that died (older than a minute) goes; the start below takes it and lets it go when served
    const back = new Date(Date.now() - 120_000);
    utimesSync(`${leadStateFile(d)}.lock`, back, back);
    // a pid that lives but is another program (taken again after a crash): no lead MCP
    if (existsSync("/proc/1/cmdline")) { writeFileSync(leadStateFile(d), JSON.stringify({ pid: 1, port: 9, hosts: {} })); expect(readLeadState(d)).toBeNull(); }
    writeFileSync(leadStateFile(d), JSON.stringify({ pid: 2 ** 22 + 7, port: 9, hosts: {} }));
    expect(readLeadState(d)).toBeNull();
    const s = await startLeadMcp({ ledgerDir: d, configFile: join(d, "none.json"), scope });
    expect(readLeadState(d)?.pid).toBe(process.pid);
    expect(statSync(leadStateFile(d)).mode & 0o777).toBe(0o600);
    expect(existsSync(`${leadStateFile(d)}.lock`)).toBe(false);
    await s.close();
    expect(readLeadState(d)).toBeNull();
  } finally { lines.close(); other.kill(); await scope.close(); }
});
