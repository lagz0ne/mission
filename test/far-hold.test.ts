// far-hold (docs/research/mediator-2/far-hold.md): a lead on another host gets the goal loop through the far shim.
// mission-hook stop asks home (mission/hold) with the facts of the turn only, and never holds a turn on a fault;
// mission-hook session-start gives the road, the ledger and the rules again, as home's hook does; mission-setup --host
// puts the command and the hook launchers there again (no token) and the hooks in each settings.json, a copy first.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";

import { wantedHooks } from "../bin/setup-lib.ts";
import { mcpTool, type Run } from "../cmds/mcp.ts";
import { loadConfig } from "../server/core/config.ts";
import { leadGuardScript } from "../server/core/guard.ts";
import { sessionStartHook, stopHook, turnFacts, type TurnFacts } from "../server/core/hooks.ts";
import { holdAtHome, type Lead, type LeadMcp, serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { FAR_HOOKS, hostSetup, installShimVia, SHIM } from "../server/lead-shim.ts";
import type { TermRun } from "../server/term-run.ts";
import { holdSays } from "./hook-cases.ts";

const dir = mkdtempSync(join(tmpdir(), "far-hold-")), wt = join(dir, "wt"), bin = join(dir, ".local", "share", "mission", "bin");
const leads = join(dir, ".local", "state", "mission", "leads");
const bunDir = join(dir, "bun-bin");
mkdirSync(bunDir, { recursive: true });
symlinkSync(process.execPath, join(bunDir, "bun"));
const put = (f: string, text: string): void => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
/** a terminal on the host, here: sh with this HOME (home: another test host) */
const termAt = (home: string): TermRun => async (script, args, input) => {
  const r = spawnSync("sh", ["-c", script, "sh", ...args], { input, encoding: "utf8", env: { HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), PASEO_HOME: join(home, ".paseo"), MISSION_CONFIG: join(home, "mission.json"), MISSION_LEDGER_DIR: join(home, "ledgers"), PATH: `${bunDir}:/usr/bin:/bin` } });
  return { code: r.status, out: `${r.stdout}${r.stderr}`.trim() };
};
const tokens = tokenStore(join(dir, "tokens.json"));
let ledgerFails = false;
const run: Run = async (argv) => (argv[0] === "ledger" && ledgerFails ? { code: 1, out: "", err: "no ledger" } : { code: 0, out: `ran ${argv.join(" ")}\n`, err: "" });
const scope = createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
/** what home's hold got, and what it answers */
const asked: { lead: Lead; facts: TurnFacts }[] = [];
let answer: string | null = "Go on. (from home)";
let srv: LeadMcp, old: LeadMcp, url = "", oldUrl = "", hung: Server, hungUrl = "", deadUrl = "";
const ID = "agent-on-b";

beforeAll(async () => {
  mkdirSync(wt, { recursive: true });
  srv = await serveLeadMcp({ tokens, scope: await scope, hold: async (lead, facts) => { asked.push({ lead, facts }); return answer; } });
  old = await serveLeadMcp({ tokens, scope: await scope });
  url = `http://127.0.0.1:${srv.port}/mcp`; oldUrl = `http://127.0.0.1:${old.port}/mcp`;
  // a home that takes the connection and never answers
  hung = createServer(() => { /* no answer */ });
  await new Promise<void>((done) => hung.listen(0, "127.0.0.1", () => done()));
  hungUrl = `http://127.0.0.1:${(hung.address() as { port: number }).port}/mcp`;
  // a port with nothing on it
  const gone = createServer();
  await new Promise<void>((done) => gone.listen(0, "127.0.0.1", () => done()));
  deadUrl = `http://127.0.0.1:${(gone.address() as { port: number }).port}/mcp`;
  await new Promise<void>((done) => gone.close(() => done()));
  await installShimVia(termAt(dir), { agentId: ID, url, token: tokens.mint({ mission: "proj/remote", agentId: ID, serverId: "srv_b", name: "hostb" }), mission: "proj/remote", cwd: wt });
});
afterAll(async () => { await srv.close(); await old.close(); hung.close(); await (await scope).close(); rmSync(dir, { recursive: true, force: true }); });

const tokenOf = (): string => JSON.parse(readFileSync(join(leads, ID + ".json"), "utf8")).token;
const leadAt = (u: string, token = tokenOf()): void => writeFileSync(join(leads, ID + ".json"), JSON.stringify({ url: u, token, mission: "proj/remote", cwd: wt }));
/** Runs mission-hook as Claude Code on the host would: the event on stdin, the session's env. */
const hook = (event: string, stdin: string, env: Record<string, string> = {}): Promise<{ code: number | null; out: string; err: string; ms: number }> => new Promise((done) => {
  const t0 = Date.now(), p = spawn(join(bin, "mission-hook"), [event], { cwd: wt, env: { PATH: `${bunDir}:/usr/bin:/bin`, HOME: dir, PASEO_AGENT_ID: ID, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let out = "", err = "";
  p.stdout.on("data", (b: Buffer) => { out += b.toString(); });
  p.stderr.on("data", (b: Buffer) => { err += b.toString(); });
  p.on("close", (code) => done({ code, out, err, ms: Date.now() - t0 }));
  p.stdin.end(stdin);
});
const stopEvent = (last: string, more: Record<string, unknown> = {}): string => JSON.stringify({ hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: last, ...more });
const roadOf = (key: string, time = "12-21 09:00"): string => `mission road\n${key} · road · ${time} UTC\n  a leg\n  ◎  end    Done when\n`, ROAD = roadOf("proj/remote"), SHOWN = { road: true, shown: "12-21 09:00" };
let n = 0;
const agent = (labels: Record<string, string>, lastStatus: string, more: Record<string, unknown> = {}): string => {
  const id = `far${String(++n).padStart(5, "0")}-0000-4000-8000-000000000000`;
  put(join(dir, ".paseo", "agents", "d1", id + ".json"), JSON.stringify({ id, labels, lastStatus, ...more }));
  return id;
};

describe("mission-hook stop on the far host", () => {
  test("start --host puts the hook launcher beside the command, 0755", () => {
    expect(statSync(join(bin, "mission-hook")).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(bin, "mission.cjs"), "utf8")).toBe(SHIM);
  });
  test("home's answer is the block, word for word; home got the facts of the turn, never its text", async () => {
    asked.length = 0; answer = "Go on. (from home)";
    const r = await hook("stop", stopEvent("I fixed the test."));
    expect(r).toMatchObject({ code: 0, out: JSON.stringify({ decision: "block", reason: "Go on. (from home)" }) });
    expect(asked).toHaveLength(1);
    expect(asked[0].lead).toMatchObject({ mission: "proj/remote", agentId: ID, serverId: "srv_b" });
    expect(asked[0].facts).toEqual({ end: null, road: false, board: false, worker: false });
    asked.length = 0;
    await hook("stop", stopEvent(ROAD + "news\n**waiting: Human** - which one?"));
    expect(asked[0].facts).toEqual({ end: "Human", ...SHOWN, board: false, worker: false });
    answer = null;
    expect((await hook("stop", stopEvent("WAITING: jobs - the build runs"))).out).toBe("");
    expect(asked.at(-1)?.facts).toEqual({ end: "jobs", road: false, board: false, alone: true, worker: false });
    answer = "Go on. (from home)";
  });
  test("no call home: no lead's token here, another id, a turn sent back once, a helper", async () => {
    asked.length = 0;
    for (const r of [
      await hook("stop", stopEvent("I fixed it."), { PASEO_AGENT_ID: "someone-else" }),
      await hook("stop", stopEvent("I fixed it."), { PASEO_AGENT_ID: "../x" }),
      await hook("stop", stopEvent("I fixed it."), { PASEO_AGENT_ID: "" }),
      await hook("stop", stopEvent("I fixed it.", { stop_hook_active: true })),
      await hook("stop", stopEvent("news\nWAITING: human - which one?", { stop_hook_active: true })),
      await hook("stop", stopEvent("I fixed it.", { agent_id: "helper-1" })),
      await hook("stop", "not json"),
    ]) expect(r).toMatchObject({ code: 0, out: "" });
    expect(asked).toHaveLength(0);
  });
  test("home gets the session, and each road that this chat shows, also of a turn that a block sent back; that turn is not held again", async () => {
    asked.length = 0; answer = "Go on. (from home)";
    await hook("stop", stopEvent("WAITING: human - the pin q", { session_id: "s-1" }));
    expect(asked[0].facts).toEqual({ end: "human", road: false, board: false, alone: true, worker: false, session: "s-1" });
    expect(await hook("stop", stopEvent(ROAD + "WAITING: human - the pin q", { session_id: "s-1", stop_hook_active: true }))).toMatchObject({ code: 0, out: "" });
    expect(asked[1].facts).toEqual({ end: "human", ...SHOWN, board: false, worker: false, session: "s-1", again: true });
    // a session that is no session word is left out
    await hook("stop", stopEvent("x", { session_id: "a b\n" }));
    expect(asked[2].facts).toEqual({ end: null, road: false, board: false, worker: false });
    // with a worker here and no end line only a road goes home
    const doer = agent({ project: "proj", mission: "remote", role: "doer" }, "running");
    await hook("stop", stopEvent(ROAD + "The doer runs."));
    expect(asked[3].facts).toEqual({ end: null, ...SHOWN, board: false, worker: true });
    await hook("stop", stopEvent("The doer runs."));
    expect(asked).toHaveLength(4);
    rmSync(join(dir, ".paseo", "agents", "d1", doer + ".json"));
  });
  test("the shim reads a text as home does: the same facts", async () => {
    asked.length = 0; answer = null;
    const key = "proj/remote", end = "WAITING: human - the pin q", whole = roadOf(key), cut = whole.replace(/ {2}◎.*\n/, "");
    for (const text of ["<!-- quiet -->\n" + end, "<!-- answers: what is ready -->\n" + end, end, "**" + end + "**\n\n", "news\n" + end, whole + end, whole + "news", cut + end, cut + roadOf("proj/other") + end, roadOf("proj/other") + whole + end, roadOf("> shown name (proj/remote)") + end,
      roadOf("proj/remote2") + end, "the · road · of proj/remote\n" + end, "see " + whole.slice(13) + end, whole.replace("09:00", "9") + end, whole + roadOf(key, "12-21 09:04") + end, "· board ·\n" + end, "x", ""]) {
      await hook("stop", stopEvent(text));
      expect({ text, facts: asked.at(-1)?.facts }).toEqual({ text, facts: { ...turnFacts(text, key), worker: false } });
    }
    answer = "Go on. (from home)";
  });
  test("a page doer on the linked host cannot be a born lead or override a foreign birth with labels", async () => {
    const page = join(wt, "docs/handoff/remote.md");
    const other = agent({}, "running", { metadata: { mission: { key: "proj/remote" } } });
    put(page, "Doer: " + other);
    for (const labelled of [false, true]) {
      if (labelled) agent({ project: "proj", mission: "remote", role: "doer" }, "running", { metadata: { mission: { key: "proj/other", role: "doer" } } });
      asked.length = 0;
      await hook("stop", stopEvent("I fixed it."));
      expect(asked.at(-1)?.facts.worker).toBe(false);
    }
    rmSync(page);
  });
  test("a page doer or birth tag alone ends the hold on the linked host", async () => {
    const page = join(wt, "docs/handoff/remote.md"), file = join(wt, "mission.md");
    const live = agent({}, "running");
    put(page, "Mission page: `mission.md`");
    put(file, "Doer: absent1; second: " + live + " separate tests");
    asked.length = 0;
    expect(await hook("stop", stopEvent("I fixed it."))).toMatchObject({ code: 0, out: "" });
    expect(asked).toHaveLength(0);
    put(file, "Doer: absent1; second: " + live + " <why>");
    await hook("stop", stopEvent("I fixed it."));
    expect(asked.at(-1)?.facts.worker).toBe(false);
    for (const role of ["worker", "reviewer", "doer"]) {
      const born = agent({}, "initializing", { metadata: { mission: { role, key: "proj/remote" } } });
      await hook("stop", stopEvent("news\nWAITING: human - which one?"));
      expect(asked.at(-1)?.facts.worker).toBe(true);
      rmSync(join(dir, ".paseo", "agents", "d1", born + ".json"));
    }
    rmSync(page);
    rmSync(file);
  });
  test("a doer or a worker of the mission that runs here: no end line ends the turn with no call; a report still asks (the road nudge)", async () => {
    asked.length = 0;
    agent({ project: "proj", mission: "remote", role: "doer" }, "idle");
    agent({ project: "proj", mission: "remote", role: "doer" }, "running", { archivedAt: "2026-12-21T08:00:00Z" });
    agent({ project: "proj", mission: "other", role: "doer" }, "running");
    agent({ project: "beta", mission: "remote", role: "worker" }, "running");
    expect((await hook("stop", stopEvent("I fixed it."))).out).not.toBe("");
    expect(asked.at(-1)?.facts.worker).toBe(false);
    const doer = agent({ project: "proj", mission: "remote", role: "doer" }, "running");
    asked.length = 0;
    expect(await hook("stop", stopEvent("I started the doer."))).toMatchObject({ code: 0, out: "" });
    expect(asked).toHaveLength(0);
    await hook("stop", stopEvent("news\nWAITING: human - which one?"));
    expect(asked.at(-1)?.facts).toEqual({ end: "human", road: false, board: false, worker: true });
    rmSync(join(dir, ".paseo", "agents", "d1", doer + ".json"));
    agent({ project: "proj", mission: "remote", role: "worker", leg: "a" }, "initializing");
    asked.length = 0;
    expect((await hook("stop", stopEvent("I started the worker."))).out).toBe("");
    expect(asked).toHaveLength(0);
    rmSync(join(dir, ".paseo"), { recursive: true, force: true });
  });
  test("a fault never holds a turn: home refused, hung, an old home, a token home does not know; the token file stays", async () => {
    const token = tokenOf();
    try {
      for (const [u, env] of [[deadUrl, {}], [hungUrl, { MISSION_SHIM_HOOK_MS: "300" }], [oldUrl, {}]] as [string, Record<string, string>][]) {
        leadAt(u, token);
        const r = await hook("stop", stopEvent("I fixed it."), env);
        expect({ u, code: r.code, out: r.out, err: r.err }).toEqual({ u, code: 0, out: "", err: "" });
        expect(r.ms).toBeLessThan(5000);
      }
      leadAt(url, "not-a-token");
      expect(await hook("stop", stopEvent("I fixed it."))).toMatchObject({ code: 0, out: "" });
      expect(existsSync(join(leads, ID + ".json"))).toBe(true);
    } finally { leadAt(url, token); }
  });
  test("the hook launcher with no node and no bun: exit 0, nothing said", () => {
    const r = spawnSync(join(bin, "mission-hook"), ["stop"], { input: stopEvent("x"), encoding: "utf8", env: { PATH: join(dir, "nothing"), HOME: dir, PASEO_AGENT_ID: ID } });
    expect({ code: r.status, out: r.stdout, err: r.stderr }).toEqual({ code: 0, out: "", err: "" });
  });
});

describe("mission/hold at home", () => {
  const call = async (token: string, params: unknown): Promise<any> => (await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token, "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "mission/hold", params }) })).json();
  test("the mission is the token's; facts that are no facts count as none; a sender gets no hold", async () => {
    asked.length = 0;
    const r = await call(tokenOf(), { end: "rm -rf", road: "yes", board: true, worker: 1, mission: "proj/other" });
    expect(r.result).toEqual({ reason: "Go on. (from home)" });
    expect(asked[0].lead.mission).toBe("proj/remote");
    expect(asked[0].facts).toEqual({ end: null, road: false, board: true, worker: false });
    const sender = tokens.mint({ kind: "sender", to: ["proj/remote"], mission: "", agentId: "sender-s", serverId: "srv_b", name: "hostb" });
    expect((await call(sender, { end: null })).result).toEqual({ reason: null });
    // codex review: a reporter has no road of its own; no hold, no nudge to write one
    const reporter = tokens.mint({ mission: "proj/reporter", agentId: "rep-on-b", serverId: "srv_b", name: "hostb" });
    expect((await call(reporter, { end: "jobs" })).result).toEqual({ reason: null });
    expect(asked).toHaveLength(1);
  });
  test("a home with no hold says it has no such method", async () => {
    const r: any = await (await fetch(oldUrl, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + tokenOf(), "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "mission/hold", params: {} }) })).json();
    expect(r.error.code).toBe(-32601);
  });
  test("holdAtHome reads the ledger and the homes here: the same words as the Stop hook of a lead here; a plugin host gets the hold alone", async () => {
    const root = mkdtempSync(join(tmpdir(), "far-hold-home-")), home = join(root, "home"), live = join(home, ".paseo");
    try {
      const configFile = join(root, "config.json");
      put(configFile, JSON.stringify({ projects: { alpha: join(root, "proj", "alpha") }, ledgerDir: join(root, "ledgers") }));
      put(join(live, "paseo.pid"), JSON.stringify({ pid: process.pid }));
      put(join(root, "ledgers", "alpha", "far.jsonl"), JSON.stringify({ t: "2026-12-21T08:00:00Z", by: "human", kind: "leg", leg: "a", state: "next", text: "a" }) + "\n");
      const env = { HOME: home, MISSION_CONFIG: configFile }, cfg = loadConfig(env);
      // a lead here with the same mission, for the Stop hook of this machine to compare with
      const here = "local000-0000-4000-8000-000000000000";
      put(join(live, "agents", "d1", here + ".json"), JSON.stringify({ id: here, labels: { project: "alpha", mission: "far", role: "lead" }, lastStatus: "running" }));
      const hold = holdAtHome(env, configFile), lead: Lead = { mission: "alpha/far", agentId: "far-lead", serverId: "srv_b", at: "" };
      const reasonHere = (last: string): string | null => { const o = stopHook(cfg, here, stopEvent(last), Date.now); return o === "" ? null : JSON.parse(o).reason; };
      const facts = (last: string): TurnFacts => turnFacts(last, "alpha/far");
      for (const last of ["I fixed it.", "news\nWAITING: human - which one?", roadOf("alpha/far") + "WAITING: jobs - builds"]) expect({ last, got: await hold(lead, facts(last)) }).toEqual({ last, got: reasonHere(last) });
      expect(await hold(lead, facts("I fixed it."))).toBe(holdSays("alpha/far", "a"));
      // a doer that runs on the far host, or here, ends the hold
      expect(await hold(lead, { ...facts("I fixed it."), worker: true })).toBeNull();
      put(join(live, "agents", "d1", "doer.json"), JSON.stringify({ id: "doer", labels: { project: "alpha", mission: "far", role: "doer" }, lastStatus: "running" }));
      expect(await hold(lead, facts("I fixed it."))).toBeNull();
      rmSync(join(live, "agents", "d1", "doer.json"));
      // the road nudge: only where no plugin sends it
      expect(await hold({ ...lead, agentId: "far-2" }, facts("news\nWAITING: jobs - builds"))).toContain("no road");
      expect(await hold({ ...lead, agentId: "far-2", plugin: "mission" }, facts("news\nWAITING: jobs - builds"))).toBeNull();
      // nothing new since the road that far chat showed: the end line alone passes, till a leg changes or its session does
      const quiet = { ...facts("WAITING: jobs - builds"), session: "s1" }, far3 = { ...lead, agentId: "far-3" };
      expect(await hold(far3, { ...quiet, ...SHOWN, again: true })).toBeNull();
      expect(await hold(far3, quiet)).toBeNull();
      expect(await hold(far3, { ...quiet, session: "s2" })).toContain("no road");
      // a shim from before this sends no time: its report has a road, and its quiet turn is asked for one, as before
      expect(await hold(far3, { end: "jobs", road: true, board: false, session: "s2" })).toBeNull();
      expect(await hold(far3, { end: "jobs", road: false, board: false, session: "s2" })).toContain("no road");
      expect(await hold(far3, { ...quiet, ...SHOWN })).toBeNull();
      expect(await hold(far3, quiet)).toBeNull();
      put(join(root, "ledgers", "alpha", "far.jsonl"), JSON.stringify({ t: "2026-12-21T08:00:00Z", by: "human", kind: "leg", leg: "a", state: "now", text: "a, and b" }) + "\n");
      expect(await hold(far3, quiet)).toContain("no road");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("mission-hook session-start on the far host", () => {
  test("the same text as home's hook for the same reads; a ledger that does not read: nothing", async () => {
    const root = mkdtempSync(join(tmpdir(), "far-hold-start-"));
    try {
      put(join(root, "config.json"), JSON.stringify({ projects: { proj: join(root, "proj") }, ledgerDir: join(root, "ledgers") }));
      put(join(root, ".paseo", "agents", "d1", ID + ".json"), JSON.stringify({ id: ID, labels: { project: "proj", mission: "remote", role: "lead" } }));
      const cfg = loadConfig({ HOME: root, MISSION_CONFIG: join(root, "config.json") });
      const want = await sessionStartHook(cfg, ID, async (argv) => { const r = await run(argv); return { code: r.code ?? 1, stdout: r.out }; });
      expect(want).toContain("ran road proj/remote");
      expect(want).toContain("Only a registered Mission doer builds, validates and fixes.");
      const r = await hook("session-start", "");
      expect(r).toMatchObject({ code: 0, out: want, err: "" });
      ledgerFails = true;
      expect(await hook("session-start", "")).toMatchObject({ code: 0, out: "" });
    } finally { ledgerFails = false; rmSync(root, { recursive: true, force: true }); }
  });
});

describe("mission-hook guard on the far host", () => {
  const bash = (command: string): string => JSON.stringify({ tool_name: "Bash", tool_input: { command } }), tool = (name: string, input: unknown = {}): string => JSON.stringify({ tool_name: name, tool_input: input });
  const make = tool("mcp__paseo__create_agent", { prompt: "x" }), chat = tool("mcp__paseo__get_agent_activity", { agentId: "a" }), keys = tool("mcp__paseo__send_terminal_keys", { terminalId: "t" });
  const same = [make, chat, keys, bash("paseo run x"), bash("paseo terminal send-keys t ls"), bash("paseo run --label role=lead x"), bash("git commit -m 'use paseo run'"), bash("ls"), tool("mcp__paseo__create_agent", { labels: { for: "human" } }), "not json"];
  const said = async (input: string, env: Record<string, string> = {}): Promise<string> => { const r = await hook("guard", input, env); expect(r).toMatchObject({ code: 0, err: "" }); return r.out; };
  test("crew: timed groups are checked on the linked host for every crew role", async () => {
    for (const id of ["", agent({ role: "doer", project: "proj", mission: "remote" }, "running"), agent({ role: "reviewer", project: "proj", mission: "remote" }, "running")]) {
      expect(await said(bash("time (paseo run x)"), id ? { PASEO_AGENT_ID: id } : {})).toContain("mission_doer");
    }
  });
  test("a lead there gets the words of home's guard for each event, and home is asked nothing", async () => {
    asked.length = 0;
    const lead = spawnSync(process.execPath, ["-e", leadGuardScript()], { input: "", encoding: "utf8" });
    expect(lead.status).toBe(0);
    for (const input of same) {
      const home = spawnSync(process.execPath, ["-e", leadGuardScript()], { input, encoding: "utf8" }).stdout;
      expect({ input, out: await said(input) }).toEqual({ input, out: home });
    }
    expect((await said(make)).includes("mission_doer")).toBe(true);
    expect(asked).toHaveLength(0);
  });
  test("a doer and a reviewer there start no agent and read no whole chat; keys are theirs, as at home; any other session: only no lead by hand", async () => {
    const at = async (id: string): Promise<boolean[]> => Promise.all([make, chat, keys, bash("paseo run x"), bash("paseo run --label role=lead x")].map(async (x) => (await said(x, { PASEO_AGENT_ID: id })) !== ""));
    const crew = [true, true, false, true, true], other = [false, false, false, false, true];
    expect(await at(agent({ project: "proj", mission: "remote", role: "doer" }, "running"))).toEqual(crew);
    expect(await at(agent({}, "running", { metadata: { mission: { key: "proj/remote", role: "reviewer" } } }))).toEqual(crew);
    // the birth tag goes before the labels
    expect(await at(agent({ project: "proj", mission: "remote", role: "doer" }, "running", { metadata: { mission: { key: "proj/remote", role: "retired" } } }))).toEqual(other);
    expect(await at(agent({ project: "proj", mission: "reporter", role: "lead" }, "running"))).toEqual(other);
    expect(await at(agent({ topic: "x" }, "running"))).toEqual(other);
    for (const id of ["nobody", "", "../x"]) expect(await at(id)).toEqual(other);
  });
  test("a project's chat with a token there starts agents, as at home, and reads no whole chat", async () => {
    writeFileSync(join(leads, "rep-1.json"), JSON.stringify({ url, token: "x", mission: "proj/reporter", cwd: wt }));
    expect(await said(make, { PASEO_AGENT_ID: "rep-1" })).toBe("");
    expect(await said(chat, { PASEO_AGENT_ID: "rep-1" })).not.toBe("");
    rmSync(join(leads, "rep-1.json"));
  });
  test("a doer of Mission's own daemon there has its record in that daemon's folder; a home that the session names is read too", async () => {
    const rec = JSON.stringify({ labels: { project: "proj", mission: "remote", role: "doer" } });
    put(join(dir, ".local", "share", "mission-daemon", "home", "agents", "d2", "own-1.json"), rec);
    put(join(dir, "else", "agents", "d3", "else-1.json"), rec);
    expect(await said(make, { PASEO_AGENT_ID: "own-1" })).not.toBe("");
    expect(await said(make, { PASEO_AGENT_ID: "else-1" })).toBe("");
    expect(await said(make, { PASEO_AGENT_ID: "else-1", PASEO_HOME: join(dir, "else") })).not.toBe("");
  });
});

describe("mission-setup --host: the command again, and the hooks in each settings.json there", () => {
  const h = join(dir, "hostc"), term = termAt(h), cb = join(h, ".claude"), b2 = join(h, ".claude-b");
  const settings = (d: string): any => JSON.parse(readFileSync(join(d, "settings.json"), "utf8"));
  const copies = (d: string): string[] => readdirSync(d).filter((x) => x.startsWith("settings.json.bak-"));
  const OTHER = { type: "command", command: "other-tool stop" }, GUARD = FAR_HOOKS[2];
  beforeAll(() => {
    put(join(cb, "settings.json"), JSON.stringify({ model: "x", hooks: { Stop: [{ hooks: [OTHER] }], PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard-x" }] }] } }));
    mkdirSync(b2, { recursive: true });
    put(join(h, ".paseo", "config.json"), JSON.stringify({ providers: { b: { env: { CLAUDE_CONFIG_DIR: "~/.claude-b" } }, c: { env: { CLAUDE_CONFIG_DIR: "$HOME/.claude-c" } } } }));
  });
  test("crew: linked setup checks both daemon homes, only for providers", async () => {
    const home = join(dir, "both"), t = termAt(home), account = join(home, "extra"), other = join(home, "other");
    for (const d of [account, other]) mkdirSync(d, { recursive: true });
    put(join(home, ".paseo", "config.json"), JSON.stringify({ mcpServers: { tool: { env: { CLAUDE_CONFIG_DIR: other } } } }));
    put(join(home, ".local", "share", "mission-daemon", "home", "config.json"), JSON.stringify({ agents: { providers: { a: { env: { CLAUDE_CONFIG_DIR: account } } } } }));
    expect((await hostSetup(t, {})).code).toBe(0);
    expect(existsSync(join(other, "settings.json"))).toBe(false);
    expect(settings(account).hooks.PreToolUse).toHaveLength(1);
  });
  test("crew: a linked removal survives naming the same account by another link", async () => {
    const home = join(dir, "removed"), t = termAt(home), account = join(home, "extra");
    mkdirSync(account, { recursive: true });
    const config = (d: string) => put(join(home, ".paseo", "config.json"), JSON.stringify({ providers: { a: { env: { CLAUDE_CONFIG_DIR: d } } } }));
    config(account);
    expect((await hostSetup(t, {})).code).toBe(0);
    const cut = settings(account); delete cut.hooks.PreToolUse;
    put(join(account, "settings.json"), JSON.stringify(cut));
    symlinkSync(account, join(home, "alias")); config(join(home, "alias"));
    expect((await hostSetup(t, {})).code).toBe(0);
    expect(settings(account)).toEqual(cut);
    expect((await hostSetup(t, { hooksAgain: true })).code).toBe(0);
    expect(settings(account).hooks.PreToolUse).toHaveLength(1);
  });
  for (const before of [null, '{"model":"x"}']) {
    test("crew: linked retry after the record but before rename, original " + (before ? "present" : "absent"), async () => {
      const home = join(dir, before ? "existing" : "new"), account = join(home, ".claude");
      const t = termAt(home), file = join(account, "settings.json");
      mkdirSync(account, { recursive: true });
      if (before) put(file, before);
      expect((await hostSetup(t, {})).code).toBe(0);
      // Replay the disk state between recording the change and replacing the file.
      if (before) put(file, before); else rmSync(file);
      const retry = await hostSetup(t, {});
      expect(retry.code).toBe(0);
      expect(retry.lines.join()).not.toContain("by hand");
      expect(Object.keys(settings(account).hooks).sort()).toEqual(["PreToolUse", "SessionStart", "Stop"]);
      if (before) expect(settings(account).model).toBe("x");
      expect((await hostSetup(t, {})).lines.join()).toContain("as is");
    });
  }
  test("crew: a broken linked settings refusal contains only the path and fixed words", async () => {
    const home = join(dir, "broken"), file = join(home, ".claude", "settings.json"), broken = '{"model": BROKEN_MARKER}';
    put(file, broken);
    const result = await hostSetup(termAt(home), {});
    expect(result.code).toBe(1);
    expect(result.lines.slice(1)).toEqual(["~/.claude/settings.json: not JSON, left alone"]);
    expect(readFileSync(file, "utf8")).toBe(broken);
  });
  test("crew: linked diagnostics name a conflict without the hook text", async () => {
    const home = join(dir, "quiet"), file = join(home, ".claude", "settings.json");
    put(file, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: "MARKER/mission-hook guard" }] }] } }));
    const r = await hostSetup(termAt(home), {});
    expect(r.code).toBe(1);
    expect(r.lines.join()).toContain("settings.json");
    expect(r.lines.join()).not.toContain("MARKER");
  });
  test("--dry-run says what it would do and changes nothing", async () => {
    const before = readFileSync(join(cb, "settings.json"), "utf8");
    const r = await hostSetup(term, { dryRun: true });
    expect(r.code).toBe(0);
    expect(r.lines).toEqual([
      "would write ~/.local/share/mission/bin/mission, mission.cjs and mission-hook beside it (no token file)",
      "~/.claude/settings.json: would have put in the mission hooks (a copy first)",
      "~/.claude-b/settings.json: would have put in the mission hooks (a new file)",
      "~/.claude-c/settings.json: no such folder, left alone",
    ]);
    expect(readFileSync(join(cb, "settings.json"), "utf8")).toBe(before);
    expect(existsSync(join(b2, "settings.json"))).toBe(false);
    expect(existsSync(join(h, ".local"))).toBe(false);
  });
  test("apply: the three files, no token; each settings file gets both hooks, the rest stays, a copy first; again: as is", async () => {
    const r = await hostSetup(term, {});
    expect(r.code).toBe(0);
    for (const f of ["mission", "mission-hook"]) expect(statSync(join(h, ".local", "share", "mission", "bin", f)).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(h, ".local", "share", "mission", "bin", "mission.cjs"), "utf8")).toBe(SHIM);
    expect(existsSync(join(h, ".local", "state"))).toBe(false);
    const s = settings(cb);
    expect(s.model).toBe("x");
    expect(s.hooks.PreToolUse).toEqual([{ matcher: "Bash", hooks: [{ type: "command", command: "guard-x" }] }, { matcher: GUARD.matcher, hooks: [{ type: "command", command: GUARD.command, timeout: 10, onFailure: "continue" }] }]);
    expect(s.hooks.Stop).toEqual([{ hooks: [OTHER] }, { hooks: [{ type: "command", command: FAR_HOOKS[0].command, timeout: 15 }] }]);
    expect(s.hooks.SessionStart).toEqual([{ matcher: "compact", hooks: [{ type: "command", command: FAR_HOOKS[1].command, timeout: 60 }] }]);
    expect(settings(b2)).toEqual({ hooks: { Stop: [s.hooks.Stop[1]], SessionStart: s.hooks.SessionStart, PreToolUse: [s.hooks.PreToolUse[1]] } });
    expect(copies(cb)).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(cb, copies(cb)[0]), "utf8")).hooks.Stop).toEqual([{ hooks: [OTHER] }]);
    expect(r.lines.slice(1)).toEqual([
      `~/.claude/settings.json: put in the mission hooks; copy: ~/.claude/${copies(cb)[0]}`,
      "~/.claude-b/settings.json: put in the mission hooks (a new file)",
      "~/.claude-c/settings.json: no such folder, left alone",
    ]);
    const again = await hostSetup(term, { hooks: true });
    expect(again.lines.slice(1, 3)).toEqual(["~/.claude/settings.json: as is", "~/.claude-b/settings.json: as is"]);
    expect(copies(cb)).toHaveLength(1);
  });
  test("the hooks of a setup from before the guard, and a guard that does not say onFailure: put right, once", async () => {
    // A pre-guard installation has no record of ever installing the guard.
    const legacy = join(dir, "legacy"), term = termAt(legacy), whole = settings(b2), account = join(legacy, ".claude");
    const { PreToolUse: _, ...before } = whole.hooks;
    put(join(account, "settings.json"), JSON.stringify({ hooks: before }));
    expect((await hostSetup(term, {})).code).toBe(0);
    expect(settings(account)).toEqual(whole);
    const old = structuredClone(whole);
    delete old.hooks.PreToolUse[0].hooks[0].onFailure;
    put(join(account, "settings.json"), JSON.stringify(old));
    expect((await hostSetup(term, {})).code).toBe(0);
    expect(settings(account)).toEqual(whole);
    // two copies in one second have names of their own
    expect(copies(account)).toHaveLength(2);
    for (const c of copies(account)) rmSync(join(account, c));
  });
  test("a Claude Code there from before the word onFailure is named, not by --remove", async () => {
    const claude = join(bunDir, "claude"), named = async (v: string, o = {}): Promise<boolean> => { writeFileSync(claude, `#!/bin/sh\necho '${v} (Claude Code)'\n`, { mode: 0o755 }); return (await hostSetup(term, { dryRun: true, ...o })).lines.some((l) => l.startsWith(`Claude Code there is ${v}: before 2.1.295`)); };
    try { expect([await named("2.1.290"), await named("2.0.999"), await named("2.1.295"), await named("2.2.0"), await named("3.0.0"), await named("2.1.290", { remove: true })]).toEqual([true, true, false, false, false, false]); }
    finally { rmSync(claude, { force: true }); }
  });
  test("the matcher and the words of the guard there are home's", () => {
    const home = wantedHooks("/b/mission-hook").find((h) => h.event === "PreToolUse");
    expect({ ...GUARD, command: "" }).toEqual({ ...home, command: "" } as never);
  });
  test("left alone and counted: a mission-hook of a checkout, a file that is no JSON object", async () => {
    const mine = readFileSync(join(cb, "settings.json"), "utf8");
    put(join(b2, "settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "'/opt/mission/bin/mission-hook' stop --hold-only" }] }] } }));
    const r = await hostSetup(term, { hooks: true });
    expect(r.code).toBe(1);
    expect(r.lines).toContain("~/.claude-b/settings.json: it has the mission-hook of a checkout; that one stays, left alone");
    expect(readFileSync(join(cb, "settings.json"), "utf8")).toBe(mine);
    put(join(b2, "settings.json"), "[1]");
    expect((await hostSetup(term, {})).lines).toContain("~/.claude-b/settings.json: not a JSON object, left alone");
    expect(readFileSync(join(b2, "settings.json"), "utf8")).toBe("[1]");
    rmSync(join(b2, "settings.json"));
  });
  test("codex review: a settings.json that is a link stays a link; a hook that only looks like ours stays", async () => {
    // Explicitly reapply after this fixture has removed the hooks installed earlier.
    const dot = join(h, "dotfiles", "claude-b.json"), custom = '"$HOME/.local/share/mission/bin/mission-hook-custom" stop';
    put(dot, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: custom }] }] } }));
    symlinkSync(dot, join(b2, "settings.json"));
    const r = await hostSetup(term, { hooksAgain: true });
    expect(r.code).toBe(0);
    expect(lstatSync(join(b2, "settings.json")).isSymbolicLink()).toBe(true);
    const s = JSON.parse(readFileSync(dot, "utf8"));
    expect(s.hooks.Stop.map((g: any) => g.hooks[0].command)).toEqual([custom, FAR_HOOKS[0].command]);
    expect(s.hooks.SessionStart).toHaveLength(1);
  });
  test("--remove: the mission hooks out, the rest stays, the hook launcher gone, the command stays; with --no-hooks: refused", async () => {
    const r = await hostSetup(term, { remove: true });
    expect(r.code).toBe(0);
    const s = settings(cb);
    expect(s.hooks.Stop).toEqual([{ hooks: [OTHER] }]);
    expect(s.hooks.SessionStart).toBeUndefined();
    expect(s.hooks.PreToolUse).toEqual([{ matcher: "Bash", hooks: [{ type: "command", command: "guard-x" }] }]);
    expect(existsSync(join(h, ".local", "share", "mission", "bin", "mission-hook"))).toBe(false);
    expect(existsSync(join(h, ".local", "share", "mission", "bin", "mission"))).toBe(true);
    expect(JSON.parse(readFileSync(join(h, "dotfiles", "claude-b.json"), "utf8")).hooks).toEqual({ Stop: [{ hooks: [{ type: "command", command: '"$HOME/.local/share/mission/bin/mission-hook-custom" stop' }] }] });
    await expect(hostSetup(term, { remove: true, hooks: false })).rejects.toThrow("--no-hooks");
  });
  test("codex review: --remove with a settings file left alone keeps the hook launcher, which it may still name", async () => {
    expect((await hostSetup(term, {})).code).toBe(0);
    writeFileSync(join(h, "dotfiles", "claude-b.json"), "[1]");
    const r = await hostSetup(term, { remove: true });
    expect(r.code).toBe(1);
    expect(r.lines.at(-1)).toBe("kept ~/.local/share/mission/bin/mission-hook: a settings file left alone may still name it");
    expect(existsSync(join(h, ".local", "share", "mission", "bin", "mission-hook"))).toBe(true);
  });
  test("mission-setup: --host refuses local-only options", () => {
    for (const extra of [["--bin-dir", "/x"], ["--replace-bash"], ["--remove", "--no-hooks"]]) {
      const r = spawnSync(process.execPath, [join(import.meta.dir, "..", "bin", "mission-setup.ts"), "--host", "hostc", ...extra], { encoding: "utf8", env: { HOME: dir, PATH: "/usr/bin:/bin" } });
      expect({ extra, code: r.status }).toEqual({ extra, code: 2 });
      expect(r.stderr).toContain("mission-setup --host <name> [--dry-run] [--remove] [--no-hooks]");
    }
  });
});

test("the shim speaks the version home speaks: a bump would make home refuse each live far lead", () => {
  const home = /const SHIM_VERSION = "(\d+)"/.exec(readFileSync(join(import.meta.dir, "..", "server", "lead-mcp.ts"), "utf8"))?.[1];
  expect(/const VERSION = "(\d+)"/.exec(SHIM)?.[1]).toBe(home);
  expect(home).toBe("1");
});
