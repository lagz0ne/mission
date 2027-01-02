// A manager's tools start, new and reporter (server/tools.ts) run on the app, as the bin does: with the rotation's room
// and the daemon's answers, and with what the core knew of leads on other hosts.
import { createScope, resource } from "@tinkered/core";
import { afterAll, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCommand } from "../bin/run.ts";
import * as daemons from "../server/daemon-port.ts";
import { disk } from "../server/disk.ts";
import { hostLeads, hostMembers } from "../server/host-start.ts";
import { loadConfig } from "../server/core/config.ts";
import { leadStateFile } from "../server/lead-state.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import { missionPort } from "../server/mission-port.ts";
import { startPlugin } from "../server/plugin.ts";
import { runOnApp } from "../server/send-app.ts";
import * as tools from "../server/tools.ts";
import { type Opener, paseoLink } from "../cmds/link.ts";
import type { PaseoPort } from "../server/core/port.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import type { Host } from "../src/mission/types.ts";
import { branchTerm } from "./branch-term.ts";
import { fakePort, loadState } from "./fake-paseo.ts";

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const NOW = Date.now(), at = (h: number): string => new Date(NOW + h * 3_600_000).toISOString();
/** the manager's chat, as the plugin names the caller of a tool */
const CALLER = "c0000000-cccc-4ccc-8ccc-cccccccccccc", FAR = "fa000000-ffff-4fff-8fff-ffffffffffff";

function world(config: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tool-start-")), proj = join(dir, "p"), led = join(dir, "led"), ph = join(dir, "paseo"), state = join(dir, "fake.json");
  roots.push(dir);
  for (const d of [join(proj, "docs", "handoff"), join(led, "p"), join(ph, "agents", "local")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(proj, "docs", "handoff", "a.md"), "# Handoff: a\n");
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { p: proj }, ledgerDir: led, paseoHome: ph, ...config }));
  writeFileSync(state, JSON.stringify({ agents: [], workspaces: [], schedules: [], calls: [], seq: 0 }));
  const port: PaseoPort = fakePort(state, NOW);
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
  const w = {
    dir, proj, led, state, port, tokens: tokenStore(leadTokensFile(led)),
    async tool(command: string, input: Record<string, unknown>) {
      const spec = tools.TOOLS.find((t) => t.command === command)!;
      // as server/plugin.ts gives a thrown error to the agent
      return tools.runTool(spec, spec.input.parse(input), CALLER, { cfg, cwd: dir, check: async () => { throw new Error("no check"); }, paseo: async () => w.port })
        .catch((e: Error) => ({ isError: true, text: `mission: ${e.message}\n` }));
    },
    runs: () => loadState(state).calls.filter((c) => c.op === "run"),
    ledger: (slug: string) => { try { return readFileSync(join(led, "p", slug + ".jsonl"), "utf8"); } catch { return ""; } },
  };
  return w;
}
type World = ReturnType<typeof world>;

const lead = (mission: string) => ({ mission, agentId: FAR, serverId: "srv-b", name: "hostb" });
const live = (key: string) => key + " has a lead on host hostb: fa00000. Its lead may be live there, also when that host is offline.\nTalk to it: mission send " + key + " \"...\". Or retire it: mission retire " + key + ". Do not start a second lead.\n";
const parked = (key: string) => key + " has a lead on host hostb that a retire could not archive: fa00000.\nRun mission retire " + key + " when host hostb answers: it archives it there. Do not start a second lead.\n";
const FAR_LEADS = [
  ["on another host", (w: World, key: string) => { w.tokens.mint(lead(key)); }, live],
  ["parked there", (w: World, key: string) => { w.tokens.park(lead(key)); }, parked],
  ["held by a stopped move", (w: World, key: string) => { w.tokens.mint(lead(key)); w.tokens.hold((x) => x.mission === key); }, live],
] as const;

for (const [command, key, input] of [["start", "p/a", { mission: "p/a" }], ["new", "p/n", { mission: "p/n", goal: "a goal" }], ["reporter", "p/reporter", { project: "p" }]] as const)
  for (const [where, put, says] of FAR_LEADS) test("the " + command + " tool refuses a second lead while one is " + where, async () => {
    const w = world();
    put(w, key);
    expect([await w.tool(command, input), w.runs().length]).toEqual([{ text: says(key), isError: true }, 0]);
    // nothing is made for it: no file of the project chat either
    expect(existsSync(join(w.proj, "docs", "handoff", "README.md"))).toBe(false);
  });

test("the checkout's reporter refuses a second project chat, as its tool does", async () => {
  const w = world();
  w.tokens.mint(lead("p/reporter"));
  const p = await plugin(w, daemon(w));
  try { expect([await p.checkout(["reporter", "p"]), w.runs().length]).toEqual([{ isError: true, text: live("p/reporter") }, 0]); } finally { p.done(); }
});

test("a lead tokens file that does not read stops the start tool: it is never no leads", async () => {
  const w = world();
  writeFileSync(leadTokensFile(w.led), "{");
  const r = await w.tool("start", { mission: "p/a" });
  expect([r.isError, r.text.includes("is not JSON"), w.runs().length]).toEqual([true, true, 0]);
});

test("a lead that a retire left behind is not counted by the start and new tools", async () => {
  for (const [command, slug, input] of [["start", "a", { mission: "p/a" }], ["new", "n", { mission: "p/n", goal: "a goal" }]] as const) {
    const w = world(), id = "1ead0000-1111-4111-8111-111111111111";
    writeFileSync(w.state, JSON.stringify({ schedules: [], calls: [], seq: 0,
      workspaces: [{ id: "wks_old", name: "old", dir: w.proj, createdAt: at(-1), metadata: {}, background: false, archivedAt: null }],
      agents: [{ id, title: "old", status: "idle", labels: { project: "p", mission: slug, role: "lead", gen: "1" }, metadata: {}, workspaceId: "wks_old", cwd: w.proj, createdAt: at(-1), background: false, archivedAt: null }] }));
    const old = { mission: "p/" + slug, agentId: id, serverId: "srv-b" };
    w.tokens.park(old);
    w.tokens.leaveBehind(old.mission, id, old.serverId);
    const r = await w.tool(command, input);
    expect([r.isError, w.runs().length]).toEqual([false, 1]);
  }
});

const rotation = { accounts: ["claude", "claude-b"], switchAt: 95 };
const used = (id: string, usedPct: number) => ({ id, status: "available", error: "", windows: [{ id: "five_hour", usedPct, resetsAt: at(2) }] });

test("with the usual login full, the start, new and reporter tools start on the account with room", async () => {
  for (const [command, input] of [["start", { mission: "p/a" }], ["new", { mission: "p/n", goal: "a goal" }], ["reporter", { project: "p" }]] as const) {
    const w = world({ rotation, lead: "claude/claude-opus-5-6" });
    w.port = { ...w.port, providerBases: async () => ({ "claude-b": "claude" }), usage: async () => [used("claude", 99), used("claude-b", 10)],
      moveModels: async () => [{ id: "claude-opus-5-6", names: [], efforts: [] }] };
    const r = await w.tool(command, input);
    expect([r.isError, w.runs().map((c) => c.provider)]).toEqual([false, ["claude-b/claude-opus-5-6"]]);
  }
});

test("a daemon that gives no answer refuses the start, new and reporter tools, and nothing is started", async () => {
  const no = async (): Promise<never> => { throw Object.assign(new Error("No response"), { code: "DAEMON_REQUEST_TIMEOUT" }); };
  for (const [command, input] of [["start", { mission: "p/a" }], ["new", { mission: "p/n", goal: "a goal" }], ["reporter", { project: "p" }]] as const) {
    const w = world({ rotation });
    w.port = { ...w.port, providerBases: no, usage: no, providers: no };
    const r = await w.tool(command, input);
    expect([r.isError, r.text.includes("mission: not started: the daemon's config does not read: try again in a minute\n"), w.runs().length]).toEqual([true, true, 0]);
  }
});

test("the start tool starts no lead at home against the ledger's host: it says what to run", async () => {
  const w = world(), note = JSON.stringify({ t: at(-1), kind: "step", stream: "-", by: "human", text: "host: hostb" }) + "\n";
  writeFileSync(join(w.led, "p", "a.jsonl"), note);
  expect([await w.tool("start", { mission: "p/a" }), w.runs().length, w.ledger("a")]).toEqual([{ isError: true,
    text: "mission: not started: p/a is for host hostb, and no lead there starts from here. Next: in a terminal on this machine, with the installed mission command: mission start p/a. If the human wants it on this machine instead: mission start p/a --host here\n" }, 0, note]);
});

test("the start tool with no handoff says so and leaves no lock file", async () => {
  const w = world();
  expect(await w.tool("start", { mission: "p/none" })).toEqual({ isError: true, text: "mission: no " + w.proj + "/docs/handoff/none.md\n" });
  expect(readdirSync(join(w.led, "p"))).toEqual([]);
});

test("the plugin's command line (bin/run.ts) runs start and new on the app, as the bin does", async () => {
  const w = world(), env = { HOME: w.dir, MISSION_CONFIG: join(w.dir, "config.json"), MISSION_SOCKET: "off", PASEO_HOME: join(w.dir, "paseo"), MISSION_HUMAN: "1" };
  for (const [argv, says] of [[["start", "p/a", "more"], "start takes <project/slug> [--host <name>|here] [--anyway]"], [["new", "p/n", "a goal", "--host"], "give the host after --host"]] as const) {
    let out = "";
    const code = await runCommand([...argv], env, (t) => { out += t; }, (t) => { out += t; });
    expect([code, out]).toEqual([1, "mission: " + says + "\n"]);
  }
});

// The ways a start runs in: the plugin's tools, with the port of the plugin's link; and the checkout's command line and the
// installed command, which open the daemons themselves. A word the plugin's port drops is dropped here too.

/** the daemon's port with every word a start reads: one login full, the other with room */
const daemon = (w: World, called = new Set<string>(), base: PaseoPort = w.port, full = "claude"): PaseoPort => Object.fromEntries(Object.entries({ ...base,
  providers: async () => ["claude", "claude-b"], providerBases: async () => ({ "claude-b": "claude" }),
  usage: async () => [used("claude", full === "claude" ? 99 : 10), used("claude-b", full === "claude" ? 10 : 99)],
  rotationProfiles: async () => ({ bases: { "claude-b": "claude" }, keys: new Map([["claude-b", "k"]]) }),
  moveModels: async () => [{ id: "claude-opus-5-6", names: [], efforts: [] }], providerModes: async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, ["auto"]])),
  workspaceHost: async () => "home", serverId: async () => "srv-a",
}).map(([name, f]) => [name, (...a: unknown[]) => { called.add(name); return (f as (...x: unknown[]) => unknown)(...a); }])) as unknown as PaseoPort;

/** one daemon as bothDaemons opens it */
const opened = (port: PaseoPort) => ({ port, close: async () => {}, alive: () => true });
/** how bothDaemons opens each daemon of this machine, by its home */
type Open = Parameters<typeof daemons.bothDaemons>[3];

/** bin/run.ts as the human runs it in a checkout; the daemons it opens are the ones given */
async function checkout(env: Record<string, string>, argv: string[], open: Open): Promise<{ isError: boolean; text: string }> {
  const real = daemons.bothDaemons, spy = spyOn(daemons, "bothDaemons").mockImplementation((cfg, other, e, _open, say) => real(cfg, other, e, open, say));
  try {
    let text = "";
    const code = await runCommand(argv, { ...env, MISSION_HUMAN: "1" }, (t) => { text += t; }, (t) => { text += t; });
    return { isError: code !== 0, text };
  } finally { spy.mockRestore(); }
}

/** startPlugin as Paseo starts it, on a link whose port is given (or, with open, the daemons of this machine): its tools, its
 *  socket, and the checkout's command line beside it */
async function plugin(w: World, port: PaseoPort, open?: Open, more: Record<string, string> = {}) {
  const sock = join(w.dir, "m.sock"), env = { HOME: w.dir, MISSION_CONFIG: join(w.dir, "config.json"), MISSION_SOCKET: sock, PASEO_HOME: join(w.dir, "paseo"), ...more };
  const hooks: Record<string, (x: { request: unknown }) => Promise<any>> = {}, state = process.env.APP_STATE_DIR;
  process.env.APP_STATE_DIR = join(w.dir, "state");
  const stop = startPlugin({ addHook: ((name: string, fn: any) => { hooks[name] = fn; return () => {}; }) as any, handle: (() => {}) as any }, env,
    open ? (cfg, other, e, _open, say) => daemons.bothDaemons(cfg, other, e, open, say) : async () => ({ ...opened(port), double: false }) as any);
  for (let i = 0; i < 100 && !existsSync(sock); i++) await Bun.sleep(20);
  const done = (): void => { stop(); if (state === undefined) delete process.env.APP_STATE_DIR; else process.env.APP_STATE_DIR = state; };
  return {
    done, env,
    async tool(command: string, input: Record<string, unknown>): Promise<{ isError?: boolean; text: string }> {
      const got = await hooks["agent.open.before"]!({ request: { purpose: "interactive", cwd: w.proj, tools: [], labels: {} } });
      return got.tools.find((t: { name: string }) => t.name === "mission_" + command).execute(input, { agent: { id: CALLER } });
    },
    checkout: (argv: string[]) => checkout(env, argv, open ?? (async () => opened(port))),
  };
}

const STARTING = [["start", { mission: "p/a" }, ["start", "p/a"]], ["new", { mission: "p/n", goal: "a goal" }, ["new", "p/n", "a goal"]], ["reporter", { project: "p" }, ["reporter", "p"]]] as const;
const WAYS = ["the plugin's tool", "the checkout's command line"] as const;

for (const way of WAYS) test("with the usual login full, " + way + " starts start, new and reporter on the account with room", async () => {
  for (const [command, input, argv] of STARTING) {
    const w = world({ rotation, lead: "claude/claude-opus-5-6" }), p = await plugin(w, daemon(w));
    try {
      const r = way === WAYS[0] ? await p.tool(command, input) : await p.checkout([...argv]);
      expect([command, r.isError ?? false, w.runs().map((c) => c.provider)]).toEqual([command, false, ["claude-b/claude-opus-5-6"]]);
    } finally { p.done(); }
  }
});

/** A second daemon on this machine, which holds the mission's workspace and has the usual login full; the home's has it free */
function beside(w: World) {
  const other = join(w.dir, "other"), state = join(w.dir, "beside.json");
  mkdirSync(other);
  writeFileSync(join(other, "paseo.pid"), JSON.stringify({ pid: process.pid }));
  writeFileSync(state, JSON.stringify({ agents: [], schedules: [], calls: [], seq: 0,
    workspaces: [{ id: "wks_b", name: "m: p/a", dir: w.proj, createdAt: at(-1), metadata: { mission: { key: "p/a", project: "p", slug: "a" } }, background: false, archivedAt: null }] }));
  const home = daemon(w, new Set(), w.port, "claude-b"), held = daemon(w, new Set(), fakePort(state, NOW));
  return { other, env: { MISSION_DAEMON_HOME: other }, open: (async (cfg) => opened(cfg.paseoHome === other ? held : home)) as NonNullable<Open>,
    runs: () => [w.runs().length, loadState(state).calls.filter((c) => c.op === "run").map((c) => c.provider)] };
}

test("with two daemons on this machine each way picks the account by the one that holds the workspace", async () => {
  const onBeside = [0, ["claude-b/claude-opus-5-6"]];
  for (const way of [...WAYS, "the installed command"] as const) {
    const w = world({ rotation, lead: "claude/claude-opus-5-6" }), b = beside(w);
    // the plugin runs on each way: for the checkout with the home alone, which a start must not ask
    const p = way === WAYS[1] ? await plugin(w, daemon(w, new Set(), w.port, "claude-b")) : await plugin(w, w.port, b.open, b.env);
    try {
      let r: { isError?: boolean };
      if (way === WAYS[0]) r = await p.tool("start", { mission: "p/a" });
      else if (way === WAYS[1]) r = await checkout({ ...p.env, ...b.env }, ["start", "p/a"], b.open);
      else {
        // the installed command opens its port with server/mission-port.ts, and runs the same app on it
        const cfg = loadConfig(p.env), link = await missionPort({ ...cfg, cacheDir: join(w.dir, "cache") }, b.other, p.env, { ledgerDir: w.led, configFile: join(w.dir, "config.json"), argv: ["start", "p/a"], open: { one: b.open } });
        if ("refused" in link) throw new Error(link.refused);
        const done = await runOnApp(["start", "p/a"], { cfg, agentId: "", taskActor: "", tty: true, check: async () => { throw new Error("no check"); }, paseo: async () => link.port }, { tool: false });
        r = { isError: done.code !== 0 };
      }
      expect([way, r.isError ?? false, ...b.runs()]).toEqual([way, false, ...onBeside]);
    } finally { p.done(); }
  }
});

test("the checkout's start waits while the daemon beside runs but does not answer, as the installed command does", async () => {
  const w = world(), b = beside(w);
  const r = await checkout({ HOME: w.dir, MISSION_CONFIG: join(w.dir, "config.json"), MISSION_SOCKET: "off", PASEO_HOME: join(w.dir, "paseo"), ...b.env }, ["start", "p/a"],
    async (cfg) => { if (cfg.paseoHome === b.other) throw new Error("connect timed out"); return opened(daemon(w)); });
  expect([r.isError, r.text.includes("runs but does not answer, so its leads are not seen: mission start waits"), ...b.runs()]).toEqual([true, true, 0, []]);
});

/** Every word of the port: does a start need it from the plugin? A new word does not typecheck until it is said here. A
 *  true word must come through the plugin's port. */
const NEEDS: Record<keyof PaseoPort, boolean> = {
  agents: true, workspaces: true, run: true, startsOnce: true, creation: true, updateAgent: true, setAgentMetadata: true, archiveAgent: true,
  createWorkspace: true, setWorkspaceMetadata: true, setWorkspaceTitle: true, archiveWorkspace: true, createWorktree: true, schedules: true, pauseSchedule: true,
  localAgent: true, agentProviderBases: true, silent: true, providers: true, providerBases: true, providerModels: true, providerModes: true, moveModels: true,
  usage: true, rotationProfiles: true, workspaceHost: true, serverId: true, workspacePort: true,
  // the profiles of the login layer: no start of a lead reads or changes them
  providerEntries: false, patchProviders: false,
  // a start on another host, or a retire, runs only with links of the command's own (cmds/mission.ts)
  host: false, connected: false,
  send: false, cancelAgent: false, setAgent: false, answerAgent: false, plans: false, setPlan: false, makePlan: false, openTerminal: false, followTerminal: false,
  killTerminal: false, listTerminals: false, captureTerminal: false, typeTerminal: false, heartbeat: false, queued: false, switching: false, failedSwitch: false,
  withdrawQueued: false, letGo: false, movesOnce: false, messageSeen: false, messageStands: false, timeline: false, switchProvider: false,
  // a move's own reads
  moveAgents: false, moveQueueClear: false, moveProfiles: false, moveReading: false,
};
const NEEDED = Object.entries(NEEDS).flatMap(([name, needed]) => (needed ? [name] : []));

/** the words of NEEDED that a call through port does not bring to the daemon */
async function dropped(port: PaseoPort, reached: Set<string>): Promise<string[]> {
  const no: string[] = [];
  for (const name of NEEDED) {
    reached.clear();
    const f = (port as unknown as Record<string, ((x: string) => Promise<unknown>) | undefined>)[name];
    await f?.("x").catch(() => {});
    if (!reached.has(name)) no.push(name);
  }
  return no;
}

test("each port word a start needs comes through the plugin's port", async () => {
  const reached = new Set<string>();
  const words: PaseoPort = Object.fromEntries(NEEDED.map((name) => [name, async () => { reached.add(name); return name === "workspacePort" ? words : name === "agents" || name === "workspaces" || name === "schedules" ? [] : null; }])) as unknown as PaseoPort;
  const w = world(), p = await plugin(w, words);
  // the port the plugin gives a tool, taken where the tool takes it
  let port: PaseoPort | undefined;
  const spy = spyOn(tools, "runTool").mockImplementation(async (_spec, _input, _caller, deps) => { port = await deps.paseo(); return { text: "", isError: false }; });
  try {
    await p.tool("start", { mission: "p/a" });
    // and the port it gives for a workspace, where a start reads the accounts, is held to the same list
    expect([await dropped(port!, reached), await dropped(await port!.workspacePort!("wks"), reached)]).toEqual([[], []]);
  } finally { spy.mockRestore(); p.done(); }
});

test("the calls of a start are all among the words that are checked", async () => {
  const called = new Set<string>();
  for (const [command, input] of STARTING) {
    const w = world({ rotation, lead: "claude/claude-opus-5-6" }), p = await plugin(w, daemon(w, called));
    try { await p.tool(command, input); } finally { p.done(); }
  }
  expect([...called].filter((name) => !NEEDED.includes(name))).toEqual([]);
});

const noted = JSON.stringify({ t: at(-1), kind: "step", stream: "-", by: "human", text: "host: hostb" }) + "\n";
const forHost = (key: string) => "mission: not started: " + key + " is for host hostb, and no lead there starts from here. Next: in a terminal on this machine, with the installed mission command: mission start " + key + ". If the human wants it on this machine instead: mission start " + key + " --host here\n";

test("new with a ledger that names another host is refused as start is, and nothing is written", async () => {
  for (const way of WAYS) {
    const w = world();
    writeFileSync(join(w.led, "p", "n.jsonl"), noted);
    const p = await plugin(w, daemon(w));
    try {
      const r = way === WAYS[0] ? await p.tool("new", { mission: "p/n", goal: "a goal" }) : await p.checkout(["new", "p/n", "a goal"]);
      expect([r.isError, r.text, w.runs().length, w.ledger("n")]).toEqual([true, forHost("p/n"), 0, noted]);
    } finally { p.done(); }
  }
  // the human's word for this machine, as in the words above
  const w = world();
  writeFileSync(join(w.led, "p", "n.jsonl"), noted);
  const p = await plugin(w, daemon(w));
  try { expect([(await p.checkout(["new", "p/n", "a goal", "--host", "here"])).isError, w.runs().length]).toEqual([false, 1]); } finally { p.done(); }
});

test("the checkout's new asks the controller for a first doer", async () => {
  const w = world();
  writeFileSync(leadStateFile(w.led), JSON.stringify({ pid: process.pid, port: 1, hosts: {}, firstDoer: 1 }));
  const p = await plugin(w, daemon(w));
  try {
    const r = await p.checkout(["new", "p/n", "a goal", "--first-doer", "v1"]);
    expect([r.text.includes("needs the controller"), r.isError, w.runs().length]).toEqual([false, false, 1]);
  } finally { p.done(); }
});

test("a daemon connection that goes refuses a start both ways, also when its words say no such thing", async () => {
  const gone = async (): Promise<never> => { throw new Error("Failed to list provider usage: Transport closed", { cause: Object.assign(new Error("Transport closed"), { code: "DAEMON_CONNECTION_LOST" }) }); };
  for (const way of WAYS) {
    const w = world({ rotation, lead: "claude/claude-opus-5-6" }), p = await plugin(w, { ...daemon(w), usage: gone });
    try {
      const r = way === WAYS[0] ? await p.tool("start", { mission: "p/a" }) : await p.checkout(["start", "p/a"]);
      expect([way, r.isError, r.text.includes("not started: the daemon's config does not read"), w.runs().length]).toEqual([way, true, true, 0]);
    } finally { p.done(); }
  }
});

// doer-start-app: the checkout's doer start runs on the app too, on daemons it opens itself
const ways = { rotation, lead: "claude/claude-opus-5-6", roleStarts: { machine: { doer: { model: "claude/claude-opus-5-6" } } } };
const START_DOER = ["doer", "start", "p/a", "a brief"];
const full = "claude-b/claude-opus-5-6";

test("with the usual login full, the checkout's doer start takes the account with room", async () => {
  const w = world(ways), p = await plugin(w, daemon(w));
  try {
    expect((await p.tool("start", { mission: "p/a" })).isError ?? false).toBe(false);
    const r = await p.checkout(START_DOER);
    expect([r.isError, w.runs().map((c) => c.provider)]).toEqual([false, [full, full]]);
  } finally { p.done(); }
});

test("with two daemons on this machine the checkout's doer start goes to the one that holds the lead", async () => {
  const w = world(ways), b = beside(w);
  // the plugin runs with the home alone, which a doer start must not ask
  const p = await plugin(w, daemon(w, new Set(), w.port, "claude-b"));
  try {
    for (const argv of [["start", "p/a"], START_DOER]) expect((await checkout({ ...p.env, ...b.env }, argv, b.open)).isError).toBe(false);
    expect(b.runs()).toEqual([0, [full, full]]);
  } finally { p.done(); }
});

test("the checkout's doer start waits while the daemon beside runs but does not answer", async () => {
  const w = world(), b = beside(w);
  const r = await checkout({ HOME: w.dir, MISSION_CONFIG: join(w.dir, "config.json"), MISSION_SOCKET: "off", PASEO_HOME: join(w.dir, "paseo"), ...b.env }, START_DOER,
    async (cfg) => { if (cfg.paseoHome === b.other) throw new Error("connect timed out"); return opened(daemon(w)); });
  expect([r.isError, r.text.includes("runs but does not answer, so its leads are not seen: mission doer waits"), ...b.runs()]).toEqual([true, true, 0, []]);
});

test("the checkout's doer start refuses in the words it had: a far lead, an agent that is not the lead, a mode above the cap", async () => {
  const w = world(ways), p = await plugin(w, daemon(w));
  try {
    const said = async (argv: string[], env: Record<string, string> = {}) => (await checkout({ ...p.env, ...env }, argv, async () => opened(daemon(w)))).text;
    const mode = await said([...START_DOER, "--mode", "bypassPermissions"]);
    const other = await said(START_DOER, { PASEO_AGENT_ID: CALLER });
    w.tokens.mint(lead("p/a"));
    const far = [await said(START_DOER), await said(START_DOER, { PASEO_AGENT_ID: CALLER })];
    const level = "mission: this ledger is p/a. Your mission is none. Do not take its work. Ask its lead: mission send p/a \"...\"\n";
    expect([mode, other, ...far, w.runs().length]).toEqual([
      "mission: mode bypassPermissions is above the doer cap (auto, acceptEdits, auto-review): it is the human's. Add an ask leg: mission leg p/a ask-mode ask \"doer mode bypassPermissions: <why>\"\n",
      level,
      "mission: the lead of p/a runs on another host: from here mission doer runs a doer at home only. Its lead starts the doer there with its doer tool. Tell it: mission send p/a \"<the work>\"\n",
      level, 0,
    ]);
  } finally { p.done(); }
});

const unanswered = () => Object.assign(new Error("No response to fetch_workspaces_request after 60000ms"), { code: "DAEMON_REQUEST_TIMEOUT" });
const rejected = () => new Error("fetch_workspaces_request rejected: not now");
/** the daemon beside fails its n-th workspaces read of the command, once: with no answer, or as it is given */
const deafAt = (b: ReturnType<typeof beside>, n: number, failure: () => Error = unanswered): NonNullable<Open> => (async (...a: Parameters<NonNullable<Open>>) => {
  const got = await b.open(...a);
  if (a[0].paseoHome !== b.other) return got;
  let read = 0;
  const spaces = got.port.workspaces;
  return { ...got, port: { ...got.port, workspaces: async (view: Parameters<PaseoPort["workspaces"]>[0]) => {
    if (++read === n) throw failure();
    return spaces(view);
  } } };
}) as NonNullable<Open>;

// the reads up to the pick of an account: a failed one read as "no workspace" picks by the home's usage and runs on the owner
for (const [name, argv, roles, reads] of [
  ["doer start with a row of roleStarts", START_DOER, ways, [1, 2, 3]],
  ["doer start with no row", START_DOER, { rotation, lead: "claude/claude-opus-5-6" }, [1, 2]],
  ["start", ["start", "p/a"], ways, [1]],
] as const) test("a workspaces read that fails refuses " + name + " where its account is picked, and nothing is made", async () => {
  for (const [failure, says] of [[unanswered, "not started: the daemon's config does not read: try again in a minute"], [rejected, "fetch_workspaces_request rejected: not now"]] as const) for (const n of reads) {
    const w = world(roles), b = beside(w);
    const env = { HOME: w.dir, MISSION_CONFIG: join(w.dir, "config.json"), MISSION_SOCKET: "off", PASEO_HOME: join(w.dir, "paseo"), ...b.env };
    if (argv[0] === "doer") expect((await checkout(env, ["start", "p/a"], b.open)).isError).toBe(false);
    const before = b.runs();
    const r = await checkout(env, [...argv], deafAt(b, n, failure));
    expect([n, r.isError, r.text.includes(says), b.runs()]).toEqual([n, true, true, before]);
  }
});

// an empty variable in a script: --model "" is no model, at the pick as everywhere else (--doer-model "" is refused at the ask)
test("an empty --model counts as not given: the account with room is picked on the daemon that holds the lead", async () => {
  const w = world(ways), b = beside(w);
  const env = { HOME: w.dir, MISSION_CONFIG: join(w.dir, "config.json"), MISSION_SOCKET: "off", PASEO_HOME: join(w.dir, "paseo"), ...b.env };
  expect((await checkout(env, ["start", "p/a"], b.open)).isError).toBe(false);
  const r = await checkout(env, [...START_DOER, "--model", ""], b.open);
  expect([r.isError, b.runs()]).toEqual([false, [0, [full, full]]]);
});

test("a doer start with --model picks no account, so a failed workspaces read before it does not stop it", async () => {
  for (const failure of [unanswered, rejected]) for (const n of [1, 2]) {
    const w = world(ways), b = beside(w);
    const env = { HOME: w.dir, MISSION_CONFIG: join(w.dir, "config.json"), MISSION_SOCKET: "off", PASEO_HOME: join(w.dir, "paseo"), ...b.env };
    expect((await checkout(env, ["start", "p/a"], b.open)).isError).toBe(false);
    const r = await checkout(env, [...START_DOER, "--model", full], deafAt(b, n, failure));
    expect([n, r.isError, b.runs()]).toEqual([n, false, [0, [full, full]]]);
  }
});


/** The installed command (cmds/mission.ts) on one command line: its port from server/mission-port.ts, which picks by the words
 *  what host links open, and its host words with the links to other hosts. Host B has the agents given. lost: the hosts
 *  whose first link does not open. */
async function installed(w: World, argv: string[], far: object[] = [], lost: string[] = [], loads: object[] = []): Promise<{ code: number; text: string; linked: string[]; ranOnB: number; spacesThere: number }> {
  const b = join(w.dir, "hostb.json"), c2 = join(w.dir, "hostc.json"), configFile = join(w.dir, "config.json"), linked: string[] = [];
  for (const [file, agents] of [[b, far], [c2, []]] as const) writeFileSync(file, JSON.stringify({ agents, workspaces: [], schedules: [], calls: [], seq: 0 }));
  const env = { HOME: w.dir, MISSION_CONFIG: configFile, MISSION_DAEMON_HOME: "" }, cfg = { ...loadConfig(env), cacheDir: join(w.dir, "cache") };
  const link = await missionPort(cfg, "", env, { ledgerDir: w.led, configFile, argv, open: { one: async () => opened(daemon(w)),
    hosts: (c, e, o) => hostMembers(c, e, { ...o, open: (async (_: unknown, sid: string) => {
      const first = !linked.includes(sid);
      linked.push(sid);
      if (first && lost.includes(sid)) throw new Error("the link did not open");
      return { port: fakePort(sid === "srv-c" ? c2 : b, NOW), close: async () => {} };
    }) as never }) } });
  if ("refused" in link) throw new Error(link.refused);
  let text = "";
  const say = (t: string): void => { text += t; };
  // the link to host B is up, as the controller writes it, and a terminal there answers: nothing else stands in a start's way
  writeFileSync(leadStateFile(w.led), JSON.stringify({ pid: process.pid, port: 1, hosts: { hostb: { serverId: "srv-b", remotePort: 4567 }, hostc: { serverId: "srv-c", remotePort: 4568 } } }));
  const term = async (_: string, cwd: string) => ({ run: async (script: string, args: string[]) => branchTerm(script, args, cwd) ?? { code: 0, out: script.includes("mission-handoff") ? "mission-handoff at=file remote=no" : "mission-shim-ok" }, close: async () => {} });
  const host = resource({ label: "test.installed", depends: { disk }, factory: ({ disk }): Host => ({ ...hostLeads({ ...disk, checkOn: (async () => ({ rc: 0, out: "" })) as never, out: say, say: (l) => say(l + "\n"), err: say }, w.led, configFile, term),
    ...(loads.length ? { hostLoads: (async () => loads) as never } : {}) }) });
  const fake = resource({ label: "test.installedPaseo", factory: (): Opener => ({ open: async () => ({ port: link.port, close: link.close }) }) });
  const app = mission({ cfg: { ...cfg, configFile }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const live = await createScope({ capsules: [app] }).ready;
  try {
    const code = await live.run(app.main, { input: { argv, agentId: "", taskActor: "", cwd: w.dir, tty: true } }).catch((e: Error) => { say("mission: " + e.message + "\n"); return 1; });
    return { code, text, linked, ranOnB: loadState(b).calls.filter((c) => c.op === "run").length, spacesThere: loadState(b).workspaces.length + loadState(c2).workspaces.length };
  } finally { await live.close(); }
}

const HOSTS = (dir: string) => ({ hosts: { hostb: { serverId: "srv-b", projects: { p: join(dir, "p") } }, hostc: { serverId: "srv-c", projects: { p: join(dir, "p") } } } });

test("the installed command's new over a ledger that names another host starts nowhere and names both ways", async () => {
  const w = world();
  writeFileSync(join(w.dir, "config.json"), JSON.stringify({ projects: { p: w.proj }, ledgerDir: w.led, paseoHome: join(w.dir, "paseo"), ...HOSTS(w.dir) }));
  const note = JSON.stringify({ t: at(-1), by: "human", stream: "-", kind: "step", text: "host: hostb" }) + "\n";
  writeFileSync(join(w.led, "p", "n.jsonl"), note);
  const r = await installed(w, ["new", "p/n", "a goal"]);
  expect([r.code, r.text, w.runs().length, r.ranOnB, loadState(w.state).workspaces.length, w.ledger("n")]).toEqual([1,
    "mission: not started: p/n is for host hostb, its ledger says. Run the same new with --host hostb to start it there, or with --host here to start it on this machine\n", 0, 0, 0, note]);
  const here = await installed(w, ["new", "p/n", "a goal", "--host", "here"]);
  expect([here.code, w.runs().length, here.ranOnB]).toEqual([0, 1, 0]);
});

const chat = { id: FAR, title: "m: p reporter", status: "idle", workspaceId: "wks_b", labels: { project: "p", mission: "reporter", role: "lead" }, metadata: {}, archivedAt: null, createdAt: at(-1), background: false };
const ASIDE = [
  ["parked there", (w: World) => { w.tokens.park(lead("p/reporter")); }, parked("p/reporter")],
  ["held by a stopped move", (w: World) => { w.tokens.mint(lead("p/reporter")); w.tokens.hold((x) => x.mission === "p/reporter"); }, live("p/reporter")],
] as const;
for (const [where, put, says] of ASIDE) test("the installed command's reporter refuses a far project chat that is " + where + ", also when it is still listed", async () => {
  const w = world();
  writeFileSync(join(w.dir, "config.json"), JSON.stringify({ projects: { p: w.proj }, ledgerDir: w.led, paseoHome: join(w.dir, "paseo"), ...HOSTS(w.dir) }));
  put(w);
  const r = await installed(w, ["reporter", "p"], [chat]);
  expect([r.code, r.text, r.linked, w.runs().length, r.ranOnB]).toEqual([1, says, ["srv-b"], 0, 0]);
});

test("the installed command's reporter shows a live project chat on a linked host, and starts no second one", async () => {
  const w = world();
  writeFileSync(join(w.dir, "config.json"), JSON.stringify({ projects: { p: w.proj }, ledgerDir: w.led, paseoHome: join(w.dir, "paseo"), ...HOSTS(w.dir) }));
  w.tokens.mint(lead("p/reporter"));
  const r = await installed(w, ["reporter", "p"], [chat]);
  expect([r.code, r.text, w.runs().length, r.ranOnB]).toEqual([0, "reporter: lead fa00000. Talk to it in Paseo, or: mission send p/reporter \"...\"\n", 0, 0]);
});

const withHosts = (w: World): void => { writeFileSync(join(w.dir, "config.json"), JSON.stringify({ projects: { p: w.proj }, ledgerDir: w.led, paseoHome: join(w.dir, "paseo"), ...HOSTS(w.dir) })); };
const notOpened = (name: string) => "host " + name + " did not answer when this command opened its link, so nothing was made or written: run it again";
/** what a start could have made or written: a run, a workspace on either side, a line of the ledger, a token */
const made = (w: World, slug: string, r: { ranOnB: number; spacesThere: number }) => [w.runs().length, r.ranOnB, loadState(w.state).workspaces.length, r.spacesThere, w.ledger(slug), w.tokens.has(() => true) ?? null];

for (const [command, slug, argv] of [["new", "n", ["new", "p/n", "a goal", "--host", "hostb"]], ["start", "a", ["start", "p/a", "--host", "hostb"]]] as const)
  test("the installed command's " + command + " --host makes nothing when that host's link did not open", async () => {
    const w = world();
    withHosts(w);
    const r = await installed(w, [...argv], [], ["srv-b"]);
    expect([r.code, r.text, r.linked[0], ...made(w, slug, r)]).toEqual([1, "mission: not started: " + notOpened("hostb") + "\n", "srv-b", 0, 0, 0, 0, "", null]);
    // the same command again, with the link open, starts there
    const again = await installed(w, [...argv]);
    expect([again.code, again.ranOnB, w.runs().length]).toEqual([0, 1, 0]);
  });

// migrate asks for the worktree by the host's id, which a port with another host refuses: its preflight already stops
test("the installed command's migrate makes no worktree when the new host's link did not open", async () => {
  const w = world();
  withHosts(w);
  w.tokens.mint(lead("p/a"));
  const there = { id: FAR, title: "m: p/a", status: "idle", workspaceId: "wks_b", cwd: w.proj, labels: { project: "p", mission: "a", role: "lead" }, metadata: {}, archivedAt: null, createdAt: at(-1), background: false };
  const r = await installed(w, ["migrate", "p/a", "--host", "hostc"], [there], ["srv-c"]);
  expect([r.code, r.text.includes("FAIL worktree on host hostc: no host srv-c is connected to this daemon"), w.runs().length, loadState(w.state).workspaces.length, r.spacesThere, w.ledger("a")]).toEqual([1, true, 0, 0, 0, ""]);
});

// with a built-in lead no word of the command asks for the picked host's link, so the port never holds it
test("the installed command's pick passes over a host this command holds no link to, and says so", async () => {
  const w = world();
  withHosts(w);
  const load = (name: string, home: boolean, n: number) => ({ name, home, load: n, cpus: 1, agents: 0, down: false });
  const r = await installed(w, ["new", "p/n", "a goal"], [], [], [load("here", true, 2), load("hostb", false, 0)]);
  expect([r.code, r.text.includes("host: hostb is not linked by this command, passed over\n"), r.text.includes("picked hostb"), w.runs().length, r.ranOnB, w.ledger("n").includes("hostb")]).toEqual([0, true, false, 1, 0, false]);
});

// the pick chose a linked host, and the start there fails before a lead is sent: "picked" stands above, so the fallback is said
test("the installed command's pick says in one line that the lead starts here when the picked host did not take it", async () => {
  const w = world();
  writeFileSync(join(w.dir, "config.json"), JSON.stringify({ projects: { p: w.proj }, ledgerDir: w.led, paseoHome: join(w.dir, "paseo"), hosts: { hostb: { serverId: "srv-b", projects: {} } } }));
  w.tokens.mint(lead("p/other"));
  const load = (name: string, home: boolean, n: number) => ({ name, home, load: n, cpus: 1, agents: 0, down: false });
  const r = await installed(w, ["new", "p/n", "a goal"], [], [], [load("here", true, 2), load("hostb", false, 0)]);
  const lines = r.text.split("\n");
  expect([r.code, lines.filter((l) => l.startsWith("host: picked hostb")).length, lines.filter((l) => l.includes("the lead starts here")), w.runs().length, r.ranOnB]).toEqual([0, 1,
    [expect.stringMatching(/^host: the start on hostb did not go \(.*no clone of p.*\): the lead starts here$/)], 1, 0]);
});
