// A doer of a far lead (mission/mediator-2 far-doer): on a far host, an agent goes to home only as itself (its own token
// file) or as the running doer of its own lead (Paseo labels role=doer, project, mission, paseo.parent-agent-id); never as
// a token that its folder finds for another mission. A doer writes and reads its mission's ledger, as itself; it does not
// send, term or terms. At home (smith) a doer writes by its own labels, the same.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";

import { mcpTool, type Run } from "../cmds/mcp.ts";
import { type LeadMcp, leadTokensFile, serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { installShimVia } from "../server/lead-shim.ts";
import type { TermRun } from "../server/term-run.ts";

const dir = mkdtempSync(join(tmpdir(), "far-doer-")), work = join(dir, "work"), ph = join(dir, "ph");
const bin = join(dir, ".local", "share", "mission", "bin", "mission"), leads = join(dir, ".local", "state", "mission", "leads");
const bunDir = join(dir, "bun-bin");
mkdirSync(bunDir, { recursive: true });
symlinkSync(process.execPath, join(bunDir, "bun"));
const term: TermRun = async (script, args, input) => { const r = spawnSync("sh", ["-c", script, "sh", ...args], { input, encoding: "utf8", env: { HOME: dir, PATH: "/usr/bin:/bin" } }); return { code: r.status, out: (r.stdout + r.stderr).trim() }; };
const tokens = tokenStore(join(dir, "tokens.json"));
const ran: { argv: string[]; env: Record<string, string | undefined> }[] = [];
const run: Run = async (argv, _signal, env) => { ran.push({ argv, env: env ?? {} }); return { code: 0, out: "ran " + argv.join(" ") + "\n", err: "" }; };
const scope = createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
let srv: LeadMcp, url = "", perfToken = "";

/** an agent record of this host's Paseo, as Paseo keeps it */
const agent = (id: string, labels: Record<string, string>, more: Record<string, unknown> = {}): void => {
  mkdirSync(join(ph, "agents", "w"), { recursive: true });
  writeFileSync(join(ph, "agents", "w", id + ".json"), JSON.stringify({ id, labels, lastStatus: "running", archivedAt: null, ...more }));
};

beforeAll(async () => {
  mkdirSync(join(work, "sub"), { recursive: true });
  srv = await serveLeadMcp({ tokens, scope: await scope });
  url = "http://127.0.0.1:" + srv.port + "/mcp";
  perfToken = tokens.mint({ mission: "proj/perf", agentId: "lead-perf", serverId: "srv_b", name: "hostb" });
  // two leads whose work is the same folder: perf, and creative (closed; its file the newest)
  await installShimVia(term, { agentId: "lead-perf", url, token: perfToken, mission: "proj/perf", cwd: work });
  await installShimVia(term, { agentId: "lead-crea", url, token: tokens.mint({ mission: "proj/creative", agentId: "lead-crea", serverId: "srv_b", name: "hostb" }), mission: "proj/creative", cwd: work });
  utimesSync(join(leads, "lead-perf.json"), new Date("2026-01-01"), new Date("2026-01-01"));
  agent("lead-perf", { project: "proj", mission: "perf", role: "lead" });
  agent("doer-perf", { project: "proj", mission: "perf", role: "doer", "paseo.parent-agent-id": "lead-perf" });
  // a doer that says another mission than its lead's token
  agent("doer-othr", { project: "proj", mission: "creative", role: "doer", "paseo.parent-agent-id": "lead-perf" });
  agent("doer-arch", { project: "proj", mission: "perf", role: "doer", "paseo.parent-agent-id": "lead-perf" }, { archivedAt: "2026-12-01T00:00:00Z", lastStatus: "closed" });
  agent("revw-perf", { project: "proj", mission: "perf", role: "reviewer", "paseo.parent-agent-id": "lead-perf" });
  agent("work-perf", { project: "proj", mission: "perf", role: "worker", "paseo.parent-agent-id": "lead-perf" });
});
afterAll(async () => { await srv.close(); await (await scope).close(); rmSync(dir, { recursive: true, force: true }); });

const shim = (argv: string[], env: Record<string, string>, cwd = work): Promise<{ code: number | null; out: string; err: string }> => new Promise((done) => {
  const p = spawn(bin, argv, { cwd, env: { PATH: bunDir + ":/usr/bin:/bin", HOME: dir, PASEO_HOME: ph, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  p.stdout.on("data", (b: Buffer) => { out += b.toString(); });
  p.stderr.on("data", (b: Buffer) => { err += b.toString(); });
  p.on("close", (code) => done({ code, out, err }));
});

test("far: a doer writes and reads its mission through its lead's token, as itself", async () => {
  const words: string[][] = [
    ["leg", "proj/perf", "build", "now", "the build"], ["open", "proj/perf", "s1", "the work", "--check", "false"],
    ["log", "proj/perf", "s1", "started next: x"], ["close", "proj/perf", "s1", "done"], ["note", "proj/perf", "build", "found: x"],
    ["ledger", "proj/perf"], ["road", "proj/perf"], ["rules", "proj/perf"], ["pin", "proj/perf"],
  ];
  for (const w of words) {
    ran.length = 0;
    const r = await shim(w, { PASEO_AGENT_ID: "doer-perf" });
    expect({ w, code: r.code, err: r.err }).toEqual({ w, code: 0, err: "" });
    expect(ran.length).toBe(1);
    expect(ran[0]?.env).toMatchObject({ PASEO_AGENT_ID: "lead-perf", MISSION_FAR_MISSION: "proj/perf", MISSION_FAR_DOER: "doer-perf" });
  }
});

test("far: a doer does not send, term or terms; nothing runs", async () => {
  ran.length = 0;
  for (const w of [["send", "proj/other", "hi"], ["term", "proj/perf", "x", "--", "ls"], ["terms"], ["pin", "proj/perf", "a", "x"], ["unpin", "proj/perf", "a"]]) {
    const r = await shim(w, { PASEO_AGENT_ID: "doer-perf" });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("a doer does not");
  }
  expect(ran).toEqual([]);
});

test("far: the reviewer goes to home as itself, with its verdict and its reads; home knows it by its place", async () => {
  for (const [who, w] of [["revw-perf", ["verdict", "proj/perf", "build", "pass", "abc1234", "the tests hold"]], ["revw-perf", ["road", "proj/perf"]], ["doer-perf", ["verdict", "proj/perf", "build", "pass", "abc1234", "the tests hold"]]] as const) {
    ran.length = 0;
    const r = await shim([...w], { PASEO_AGENT_ID: who });
    expect({ w, code: r.code, err: r.err }).toEqual({ w, code: 0, err: "" });
    // the reviewer's label there goes with it; a doer has no such word
    expect(ran).toMatchObject([{ argv: w, env: { PASEO_AGENT_ID: "lead-perf", MISSION_FAR_DOER: who, MISSION_FAR_ROLE: who === "revw-perf" ? "reviewer" : "" } }]);
  }
  ran.length = 0;
  expect((await shim(["verdict", "proj/perf", "build", "pass"], { PASEO_AGENT_ID: "revw-perf" })).code).not.toBe(0);
  expect((await shim(["send", "proj/other", "hi"], { PASEO_AGENT_ID: "revw-perf" })).err).toContain("a doer does not");
  expect(ran).toEqual([]);
});

test("far: a doer of another mission, an archived doer, or an agent with no token goes to home as nobody", async () => {
  ran.length = 0;
  for (const id of ["doer-othr", "doer-arch", "no-such-agent"]) {
    for (const w of [["note", "proj/perf", "build", "found: x"], ["ledger", "proj/perf"], ["ledger", "proj/creative"], ["road", "proj/creative"]]) {
      const r = await shim(w, { PASEO_AGENT_ID: id });
      expect({ id, w, code: r.code }).toEqual({ id, w, code: 1 });
      expect(r.err).toContain("no lead token on this host");
    }
  }
  expect(ran).toEqual([]);
});

test("far: no fallback to another mission's token by the folder", async () => {
  ran.length = 0;
  // a worker of perf reads by its lead, never as creative (whose file is the newest here)
  const w = await shim(["ledger", "proj/perf"], { PASEO_AGENT_ID: "work-perf" });
  expect(w.code).toBe(0);
  expect(ran[0]?.env).toMatchObject({ PASEO_AGENT_ID: "lead-perf", MISSION_FAR_MISSION: "proj/perf" });
  expect(ran[0]?.env.MISSION_FAR_DOER).toBe("");
  const ww = await shim(["log", "proj/perf", "s1", "x"], { PASEO_AGENT_ID: "work-perf" });
  expect(ww.code).toBe(1);
  expect(ww.err).toContain("only the lead does");
  // a shell with no id, in a folder that two missions' leads work in: no pick between them
  ran.length = 0;
  const shell = await shim(["road", "proj/perf"], {}, join(work, "sub"));
  expect(shell.code).toBe(1);
  expect(shell.err).toContain("proj/creative, proj/perf");
  expect(ran).toEqual([]);
});

test("home: the doer word goes to the command; a doer's send, term and terms are refused at the door", async () => {
  const post = (body: unknown, doer: string) => fetch(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", authorization: "Bearer " + perfToken, "mcp-protocol-version": "2025-06-18", "x-mission-shim": "2", "x-mission-doer": doer } });
  ran.length = 0;
  for (const name of ["send", "term", "terms"]) {
    const j = await (await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { mission: "proj/perf", text: "x" } } }, "doer-perf")).json() as { result: { isError: boolean; content: { text: string }[] } };
    expect(j.result.isError).toBe(true);
    expect(j.result.content[0]?.text).toContain("a doer does not");
  }
  expect(ran).toEqual([]);
  const bad = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "road", arguments: { mission: "proj/perf" } } }, "not an id;");
  expect(bad.status).toBe(400);
  const self = await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "road", arguments: { mission: "proj/perf" } } }, "lead-perf");
  expect(self.status).toBe(400);
});

test("far: an agent of a mission does not send by the host's sender token; a plain shell does; a bad id is refused", async () => {
  const senders = join(dir, ".local", "state", "mission", "senders"), f = join(senders, "tick.json");
  mkdirSync(senders, { recursive: true, mode: 0o700 });
  const token = tokens.mint({ kind: "sender", to: ["proj/perf"], mission: "", agentId: "sender-tick", serverId: "srv_b", name: "hostb" });
  writeFileSync(f, JSON.stringify({ url, token, name: "tick", to: ["proj/perf"] }), { mode: 0o600 });
  try {
    ran.length = 0;
    for (const id of ["work-perf", "doer-arch", "doer-othr", "no-such-agent"]) {
      const r = await shim(["send", "proj/perf", "hi"], { PASEO_AGENT_ID: id });
      expect({ id, code: r.code }).toEqual({ id, code: 1 });
    }
    expect(ran).toEqual([]);
    const plain = await shim(["send", "proj/perf", "hi"], {}, dir);
    expect(plain.code).toBe(0);
    expect(ran.length).toBe(1);
    expect(ran[0]?.env.MISSION_FAR_SENDER).toBe("tick");
  } finally { rmSync(f, { force: true }); tokens.revoke((l) => l.agentId === "sender-tick"); }
  ran.length = 0;
  const bad = await shim(["road", "proj/perf"], { PASEO_AGENT_ID: "agent_123" }, join(work, "sub"));
  expect(bad.code).toBe(2);
  expect(bad.err).toContain("not an agent id");
  expect(ran).toEqual([]);
});

test("home: a doer's call is heard once it went well, and by when it came: not one that was refused, not a list, not a hook's", async () => {
  const heard: [string, string, number][] = [], s = await serveLeadMcp({ tokens, scope: await scope, called: (doer, host, at) => { heard.push([doer, host, at]); } });
  try {
    const post = async (body: unknown) => (await fetch("http://127.0.0.1:" + s.port + "/mcp", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json", authorization: "Bearer " + perfToken, "mcp-protocol-version": "2025-06-18", "x-mission-shim": "2", "x-mission-doer": "doer-perf" } })).status;
    const call = (name: string, id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: { mission: "proj/perf", text: "x" } } });
    await post("{"); await post(call("send", 1)); await post(call("no-such-tool", 2)); await post({ jsonrpc: "2.0", id: 3, method: "tools/list" }); await post({ jsonrpc: "2.0", id: 4, method: "mission/hold", params: { end: null, road: false, board: false } });
    expect(heard).toEqual([]);
    const from = performance.now(); expect(await post({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "road", arguments: { mission: "proj/perf" } } })).toBe(200); expect(heard).toEqual([["doer-perf", "srv_b", expect.any(Number)]]); expect(heard[0]![2]).toBeWithin(from, performance.now() + 1);
  } finally { await s.close(); }
});

test("home: the doer word needs shim version 2; a doer's turn gets no hold, the lead's does", async () => {
  const held = await serveLeadMcp({ tokens, scope: await scope, hold: async () => "HOLD" });
  try {
    const u = "http://127.0.0.1:" + held.port + "/mcp";
    const post = (body: unknown, head: Record<string, string>) => fetch(u, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", authorization: "Bearer " + perfToken, "mcp-protocol-version": "2025-06-18", ...head } });
    const hold = { jsonrpc: "2.0", id: 1, method: "mission/hold", params: { end: null, road: false, board: false } };
    expect(await (await post(hold, { "x-mission-shim": "1" })).json()).toMatchObject({ result: { reason: "HOLD" } });
    expect(await (await post(hold, { "x-mission-shim": "2", "x-mission-doer": "doer-perf" })).json()).toMatchObject({ result: { reason: null } });
    expect((await post(hold, { "x-mission-shim": "1", "x-mission-doer": "doer-perf" })).status).toBe(400);
    expect((await post(hold, { "x-mission-doer": "doer-perf" })).status).toBe(400);
    expect((await post(hold, { "x-mission-shim": "2" })).status).toBe(400);
    expect((await post(hold, { "x-mission-shim": "3" })).status).toBe(400);
  } finally { await held.close(); }
});

// the mission command at home, as the lead MCP runs it, and as a local agent runs it
const cmd = join(import.meta.dir, "..", "cmds", "mission.ts"), proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), lph = join(dir, "lph");
const env = { PATH: dirname(process.execPath) + ":/usr/bin:/bin", HOME: dir, MISSION_CONFIG: join(dir, "config.json"), MISSION_NOW: "1797235200" };
const mission = (argv: string[], more: Record<string, string>) => spawnSync(process.execPath, [cmd, ...argv], { env: { ...env, ...more }, cwd: proj, encoding: "utf8" });
const byOf = (key: string): string[] => readFileSync(join(ledgers, "proj", key + ".jsonl"), "utf8").trim().split("\n").map((l) => (JSON.parse(l) as { by: string }).by);
const localAgent = (id: string, labels: Record<string, string>, metadata: Record<string, unknown> = {}): void => {
  mkdirSync(join(lph, "agents", "w"), { recursive: true });
  writeFileSync(join(lph, "agents", "w", id + ".json"), JSON.stringify({ id, labels, metadata, lastStatus: "running" }));
};

beforeAll(() => {
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main", proj]);
  for (const k of ["one", "two", "far"]) writeFileSync(join(proj, "docs", "handoff", k + ".md"), "# " + k + "\n");
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: ledgers, paseoHome: lph }));
});

test("home: a far doer's write is recorded with the doer as actor, only under its lead's token", () => {
  tokenStore(leadTokensFile(ledgers)).mint({ mission: "proj/far", agentId: "lead-far1", serverId: "srv_b", name: "hostb" });
  const far = { MISSION_FAR_MISSION: "proj/far", MISSION_FAR_HOST: "srv_b", PASEO_AGENT_ID: "lead-far1" };
  expect(mission(["leg", "proj/far", "build", "now", "the build"], far).status).toBe(0);
  expect(mission(["leg", "proj/far", "test", "next", "the test"], far).status).toBe(0);
  // the doer word narrows the token to a doer (roles-build): it takes a next leg, and does not shape the road
  const r = mission(["leg", "proj/far", "test", "now"], { ...far, MISSION_FAR_DOER: "doer-far1" });
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  expect(byOf("far")).toEqual(["paseo-lead-fa@hostb", "paseo-lead-fa@hostb", "paseo-doer-fa@hostb"]);
  const shape = mission(["leg", "proj/far", "ship", "next", "the ship"], { ...far, MISSION_FAR_DOER: "doer-far1" });
  expect(shape.stderr).toBe("mission: a doer cannot move a leg to next of proj/far. Put it in your report to the lead.\n");
  // the reviewer's word from its host only narrows more: no write is left, and with no doer word it says nothing
  const n = byOf("far").length, reader = mission(["note", "proj/far", "test", "found: x"], { ...far, MISSION_FAR_DOER: "revw-far1", MISSION_FAR_ROLE: "reviewer" });
  expect(reader.stderr).toStartWith("mission: the reviewer of proj/far writes only its verdict");
  expect(byOf("far").length).toBe(n);
  expect(mission(["note", "proj/far", "test", "found: x"], { ...far, MISSION_FAR_ROLE: "reviewer" }).status).toBe(0);
  // the doer word with no lead's token is nobody's
  const forged = mission(["leg", "proj/far", "x", "next", "x"], { ...far, PASEO_AGENT_ID: "someone", MISSION_FAR_DOER: "doer-far1" });
  expect(forged.status).not.toBe(0);
  expect(forged.stderr).toContain("Your mission is none");
  // each write is a process of its own, and on a busy box they took more than the 5 s of a test
}, 30_000);

test("local: the doer the page names writes its own mission; a doer of another mission is refused", () => {
  // the lead as mission start tags it; the doer as the page's Doer: line names it (roles-build)
  localAgent("lead-one1", { project: "proj", mission: "one", role: "lead" }, { mission: { key: "proj/one" } });
  localAgent("doer-one1", { project: "proj", mission: "one", role: "doer", "paseo.parent-agent-id": "lead-one1" });
  localAgent("doer-two1", { project: "proj", mission: "two", role: "doer", "paseo.parent-agent-id": "lead-one1" });
  writeFileSync(join(proj, "docs", "handoff", "one.md"), "# one\n\nDoer: doer-one1 (2026-12-22).\n");
  // the doer controls go through the lead's mission tool, not its shell (roles-build.3); here the human writes the road
  expect(mission(["doer", "start", "proj/one", "brief"], { PASEO_AGENT_ID: "lead-one1" }).stderr).toBe("mission: an agent's shell cannot start a doer of proj/one: use the mission tool mission_doer.\n");
  expect(mission(["leg", "proj/one", "build", "next", "the build"], { MISSION_HUMAN: "1" }).status).toBe(0);
  const ok = mission(["leg", "proj/one", "build", "now"], { PASEO_AGENT_ID: "doer-one1" });
  expect(ok.stderr).toBe("");
  expect(ok.status).toBe(0);
  expect(byOf("one")).toEqual(["human", "paseo-doer-on"]);
  const no = mission(["leg", "proj/one", "x", "next", "x"], { PASEO_AGENT_ID: "doer-two1" });
  expect(no.status).not.toBe(0);
  expect(no.stderr).toContain("Your mission is proj/two");
});

test("a linked child's saved server uses the running child's role and id, never the lead's authority", async () => {
  const ask = async (id: string, role: string, name: string, home = ph) => {
    const p = Bun.spawn([bin, "mcp"], { cwd: work, env: { HOME: dir, PATH: bunDir + ":/usr/bin:/bin", PASEO_HOME: home || undefined, PASEO_AGENT_ID: id, MISSION_TOOL_ROLE: role },
      stdin: Buffer.from([ { method: "tools/list", id: 1 }, { method: "tools/call", id: 2, params: { name, arguments: { mission: "proj/perf" } } } ].map(m => JSON.stringify(m)).join("\n") + "\n"), stdout: "pipe" });
    return (await new Response(p.stdout).text()).trim().split("\n").map(line => JSON.parse(line));
  };
  for (const [id, role] of [["doer-perf", "doer"], ["revw-perf", "reviewer"]] as const) {
    ran.length = 0;
    const [list, road] = await ask(id, role, "road");
    expect(list.result.tools.filter((t: any) => t.annotations?.readOnlyHint).map((t: any) => t.name)).toEqual(["road", "rules", "ledger"]);
    expect(list.result.tools.map((t: any) => t.name).includes("verdict")).toBe(role === "reviewer");
    expect(road.result.content[0].text).toContain("ran road proj/perf");
    expect(ran[0]?.env.MISSION_FAR_DOER).toBe(id);
    expect((await ask(id, role, "doer"))[1].error.code).toBe(-32602);
    expect((await ask("lead-perf", role, "road"))[1].result.isError).toBe(true);
    expect((await ask("doer-arch", role, "road"))[1].result.isError).toBe(true);
    expect(ran).toHaveLength(1);
  }
  const ordinary = join(dir, ".paseo", "agents", "w"), owned = join(dir, ".local/share/mission-daemon/home/agents/w");
  const record = readFileSync(join(ph, "agents", "w", "revw-perf.json"));
  mkdirSync(ordinary, { recursive: true });
  writeFileSync(join(ordinary, "revw-perf.json"), record);
  const road = async () => (await ask("revw-perf", "reviewer", "road", ""))[1].result;
  expect((await road()).content[0].text).toContain("ran road proj/perf");
  const normal = join(dir, ".paseo"), alias = join(dir, "alias"), daemon = join(dir, ".local/share/mission-daemon/home");
  symlinkSync(normal, alias);
  const shell = (home: string) => shim(["road", "proj/perf"], { PASEO_HOME: home, PASEO_AGENT_ID: "revw-perf" });
  for (const home of [alias, normal + "/", join(dir, "empty")]) expect((await shell(home)).code).toBe(0);
  mkdirSync(dirname(daemon), { recursive: true });
  symlinkSync(normal, daemon);
  expect((await road()).content[0].text).toContain("ran road proj/perf");
  renameSync(daemon, daemon + "-alias");
  mkdirSync(owned, { recursive: true });
  expect((await road()).content[0].text).toContain("ran road proj/perf");
  writeFileSync(join(owned, "revw-perf.json"), record);
  expect((await road()).isError).toBe(true);
  expect((await shell(ph)).code).toBe(0);
  expect((await ask("revw-perf", "reviewer", "road"))[1].result.content[0].text).toContain("ran road proj/perf");
  mkdirSync(join(ph, "agents", "second"));
  writeFileSync(join(ph, "agents", "second", "revw-perf.json"), record);
  expect((await shell(ph)).code).not.toBe(0);
});
