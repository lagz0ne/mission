// A lead whose account changed and whose new session never asked home for its tools (server/tools-came.ts): seen by the rotation's
// look (server/rotation.ts), said once in the log and on that mission's road, and taken back when the session asks after all.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createScope } from "@tinkered/core";

import { mcpTool } from "../cmds/mcp.ts";
import { leadTokensFile, serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { keepAccounts } from "../server/rotation.ts";
import { doerAccess, doerCredentials } from "../server/remote-doer.ts";
import { farAgents, TOOLS_MS, toolsWatch } from "../server/tools-came.ts";
import type { Config, PaseoPort, PortAgent } from "../src/mission/types.ts";
import { NOW, STATE } from "./world.ts";
import { runApp } from "./tinker/run-app.ts";

const MIN = 60_000, HOST = "srv_b", ID = "aaaaaaa-1", key = "gamma/moved";
let dir: string, led: string, now: number, leads: PortAgent[], said: string[], asleep: boolean;
const agent = (over: Partial<PortAgent> = {}): PortAgent => ({ id: ID, title: null, status: "running", metadata: {}, workspaceId: "w", cwd: "/w", createdAt: "2026-12-16T00:00:00Z", background: false,
  provider: "claude", model: "claude-opus-5-5", mode: "bypassPermissions", thinking: "high", labels: { role: "lead", project: "gamma", mission: "moved" }, ...over });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tools-came-")); led = join(dir, "ledgers"); now = NOW; leads = [agent()]; said = []; asleep = false;
  mkdirSync(join(led, "gamma"), { recursive: true });
  tokenStore(leadTokensFile(led)).mint({ mission: key, agentId: ID, serverId: HOST });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const file = () => join(led, ".tools-missing.json");
const missing = (): string[] => { try { return Object.values<{ mission: string }>(JSON.parse(readFileSync(file(), "utf8"))).map((x) => x.mission); } catch { return []; } };
/** one start of the controller; look: `min` minutes later */
const controller = () => {
  const tools = toolsWatch({ file: file(), far: () => farAgents(led), now: () => now, say: (l) => said.push(l) });
  const cfg: Config = { projects: {}, ledgerDir: led, lead: "claude/claude-opus-5-5", mode: "", thinking: "", reporterThinking: "", ctxMax: 1, checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {},
    rotation: { accounts: ["claude", "claude-b"], switchAt: 95 } };
  const port = { usage: async () => null, agents: async () => { if (asleep) throw new Error("no answer"); return leads; }, switchProvider: async () => {} } as unknown as PaseoPort;
  const k = keepAccounts({ cfg, tools, everyMs: 0, now: () => now, ports: async () => ({ ports: [{ name: "box", id: HOST, port }], close: async () => {} }) });
  return { came: (id = ID) => tools.came(id, HOST), look: async (min = 1) => { now += min * MIN; await k.look(); } };
};
const LINE = "tools: lead aaaaaaa (gamma/moved) on box changed to claude-b and its session never asked for its Mission tools: it works without them until the agent is reloaded in Paseo (a reload ends a turn that runs)";

test("a moved lead that never asked: one line after 3 minutes of its turn, and its road says it until the session asks", async () => {
  const c = controller();
  c.came();
  await c.look();
  leads = [agent({ provider: "claude-b" })];
  for (let i = 0; i < 3; i++) await c.look();
  expect([said, missing()]).toEqual([[], []]);
  for (let i = 0; i < 4; i++) await c.look();
  expect([said, missing()]).toEqual([[LINE], [key]]);
  // the road of that mission, by the command
  const root = join(dir, "home"), cwd = join(root, "proj"), env = { HOME: root, MISSION_CONFIG: join(root, "config.json") };
  mkdirSync(cwd, { recursive: true }); mkdirSync(dirname(STATE), { recursive: true });
  writeFileSync(env.MISSION_CONFIG, JSON.stringify({ projects: { gamma: cwd }, ledgerDir: led }));
  writeFileSync(STATE, JSON.stringify({ agents: [], schedules: [], workspaces: [] }));
  for (const m of ["moved", "other"]) writeFileSync(join(led, "gamma", m + ".jsonl"), JSON.stringify({ t: "2026-11-30T10:00:00Z", by: "human", kind: "leg", leg: "a", state: "now", text: "build it" }) + "\n");
  const road = async (m: string) => (await runApp({ argv: ["road", "gamma/" + m], cwd, env }, NOW)).stdout;
  const word = "The Mission tools of the lead did not come after its change to claude-b. Reload the agent in Paseo when no turn of it runs.";
  expect(await road("moved")).toContain("\n" + word + "\n");
  expect(await road("other")).not.toContain("Mission tools");
  // retired while its host is away, and a new lead on another host: its road, and so its first words, have no line of the old one,
  // also before the controller looks again
  const store = tokenStore(leadTokensFile(led)), file0 = readFileSync(leadTokensFile(led), "utf8");
  store.revoke((l) => l.agentId === ID);
  store.park({ mission: key, agentId: ID, serverId: HOST });
  store.mint({ mission: key, agentId: "ccccccc-9", serverId: "srv_c" });
  expect(missing()).toEqual([key]);
  expect(await road("moved")).not.toContain("Mission tools");
  writeFileSync(leadTokensFile(led), file0);
  // a controller that starts anew keeps it, and says nothing twice
  const d = controller();
  for (let i = 0; i < 5; i++) await d.look();
  expect([said.length, missing()]).toEqual([1, [key]]);
  d.came();
  expect([said.slice(1), missing()]).toEqual([["tools: lead aaaaaaa (gamma/moved) has its Mission tools again"], []]);
  for (let i = 0; i < 5; i++) await d.look();
  expect(said.length).toBe(2);
  expect(await road("moved")).not.toContain("Mission tools");
  writeFileSync(file(), "{");
  expect(await road("moved")).not.toContain("Mission tools");
});

test("no word: the tools came between two looks, also while the host did not answer; a lead that rests; one of home; one that is gone", async () => {
  const c = controller();
  await c.look();
  // the host stands still for four looks: the session asked in that time
  asleep = true;
  for (let i = 0; i < 2; i++) await c.look();
  c.came();
  for (let i = 0; i < 2; i++) await c.look();
  asleep = false;
  leads = [agent({ provider: "claude-b" })];
  for (let i = 0; i < 6; i++) await c.look();
  // back, and it rests: its session has not started
  leads = [agent({ status: "idle", lastUserMessageAt: new Date(NOW).toISOString() })];
  for (let i = 0; i < 6; i++) await c.look();
  expect([said, missing()]).toEqual([[], []]);
  // a turn that came and went between two looks counts from the look that sees it
  leads = [agent({ status: "idle", lastUserMessageAt: new Date(now).toISOString() })];
  await c.look();
  await c.look(TOOLS_MS / MIN);
  expect([said.length, missing()]).toEqual([1, [key]]);
  // it is retired: its road says no more
  leads = [];
  await c.look();
  expect(missing()).toEqual([]);
  // a lead of home has no token
  leads = [agent({ id: "bbbbbbb-2" })];
  await c.look();
  leads = [agent({ id: "bbbbbbb-2", provider: "claude-b" })];
  for (let i = 0; i < 6; i++) await c.look();
  expect(said.length).toBe(1);
});

test("a doer with home's own credential: its line, once for each move; none when it moved again, was archived or started anew", async () => {
  const D = "eeeeeeee-1111-4111-8111-111111111111", E = "ffffffff-1111-4111-8111-111111111111", grants = doerCredentials(led);
  const doer = (id: string, over: Partial<PortAgent> = {}): PortAgent => agent({ id, labels: { role: "doer", project: "gamma", mission: "moved" }, ...over });
  grants.issue({ mission: key, agentId: D, serverId: HOST, createdAt: "2026-12-16T00:00:00Z" });
  const c = controller(), line = (to: string) => LINE.replace("lead aaaaaaa", "doer eeeeeee").replace("claude-b", to), several = async (n: number) => { for (let i = 0; i < n; i++) await c.look(); };
  leads = [agent(), doer(D), doer("ddddddd-4")]; // the last one is on its lead's token: it has no session with home
  await c.look();
  leads = [agent(), doer(D, { provider: "claude-b" }), doer("ddddddd-4", { provider: "claude-b" })];
  await several(3);
  // it moves again before the time is up: that one counts from its own start
  leads = [agent(), doer(D, { provider: "claude-c" })];
  await several(3);
  expect(said).toEqual([]);
  await several(6);
  expect([said, missing()]).toEqual([[line("claude-c")], [key]]);
  // and after its line: the old line goes from the road, and the new move has its own
  leads = [agent(), doer(D, { provider: "claude" })];
  await c.look();
  expect(missing()).toEqual([]);
  await several(6);
  expect(said).toEqual([line("claude-c"), line("claude")]);
  c.came(D);
  leads = [agent(), doer(D, { provider: "claude-b" })];
  await several(2);
  // archived in that time, and another one started in its place on the new account
  grants.withdraw(D); grants.issue({ mission: key, agentId: E, serverId: HOST, createdAt: "2026-12-16T00:00:00Z" });
  leads = [agent(), doer(E, { provider: "claude-b" })];
  await several(8);
  expect([said.length, missing()]).toEqual([3, []]);
  // a line of an agent that was retired while its host is away goes too, at the look at another host
  leads = [agent(), doer(E, { provider: "claude" })];
  await several(5);
  expect([said.length, missing()]).toEqual([4, [key]]);
  grants.withdraw(E);
  toolsWatch({ file: file(), far: () => farAgents(led) }).look("home", "home", [], now);
  expect(missing()).toEqual([]);
});

test("a tokens file that does not read: said once, and the rotation goes on", async () => {
  const c = controller();
  writeFileSync(leadTokensFile(led), "{");
  await c.look(); await c.look();
  expect(said.length).toBe(1);
  expect(said[0]).toStartWith("tools: not looked at: the lead tokens file ");
});

test("home counts the tools/list of a lead's session, not a call, a command of its host or one of its doers", async () => {
  const tokens = tokenStore(leadTokensFile(led)), token = tokens.mint({ mission: "gamma/second", agentId: "ccccccc-3", serverId: HOST }), got: string[] = [];
  const scope = await createScope({ capsules: [mcpTool] }).ready, s = await serveLeadMcp({ tokens, scope, listed: (id, host) => got.push(id + " " + host), doers: doerAccess({ ledgerDir: led } as Parameters<typeof doerAccess>[0], async () => []) });
  const post = async (method: string, head: Record<string, string> = {}, path = "/mcp") => (await fetch(`http://127.0.0.1:${s.port}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token, ...head }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }) })).status;
  try {
    await post("ping");
    await post("tools/list", { "x-mission-shim": "1" });
    await post("tools/list", { "x-mission-shim": "2", "x-mission-doer": "ddddddd-4" });
    expect(await post("tools/list", { authorization: "Bearer no" })).toBe(401);
    expect(got).toEqual([]);
    expect(await post("tools/list")).toBe(200);
    expect(got).toEqual(["ccccccc-3 " + HOST]);
    // a doer at its own door
    const id = "eeeeeeee-1111-4111-8111-111111111111", own = { authorization: "Bearer " + doerCredentials(led).issue({ mission: key, agentId: id, serverId: HOST, createdAt: "2026-12-16T00:00:00Z" }) };
    expect(await post("tools/list", {}, "/doer")).toBe(403);
    expect(await post("ping", own, "/doer")).toBe(200);
    expect(await post("tools/list", own, "/doer")).toBe(200);
    expect(got.slice(1)).toEqual([id + " " + HOST]);
  } finally { await s.close(); await scope.close(); }
});
