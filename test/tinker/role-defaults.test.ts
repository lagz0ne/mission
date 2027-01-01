// The four words beside the lead's (role-defaults; the human, 12-27): "reporter" and "reporterMode" for a new project chat,
// "doerThinking" and "doerMode" for a new doer. Every start uses them, in both cores, at home and on a linked host; the
// account that a rotation or a fallback puts in their place keeps the rule from before them.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock, preset } from "@tinkered/core/testing";

import { type Opener, paseoLink } from "../../cmds/link.ts";
import { mcpTool } from "../../cmds/mcp.ts";
import { runCli } from "../../server/core/cli.ts";
import { loadConfig } from "../../server/core/config.ts";
import type { PaseoPort, PortUsage } from "../../server/core/port.ts";
import { disk } from "../../server/disk.ts";
import { hostLeads, type TermOpen } from "../../server/host-start.ts";
import { leadStateFile, startLeadMcp } from "../../server/lead-mcp.ts";
import { selectRole } from "../../server/start-role.ts";
import { manyPort } from "../../server/many-port.ts";
import { ROLE_DEFAULTS, roleWordsOf } from "../../shared/role-defaults.ts";
import { roleStart } from "../../shared/role-starts.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";
import { branchTerm } from "../branch-term.ts";
import { fakePort, loadState } from "../fake-paseo.ts";

const NOW = Date.parse("2026-12-15T10:00:00Z"), top = mkdtempSync(join(tmpdir(), "role-defaults-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));
const used = (id: string, usedPct: number): PortUsage => ({ id, status: "available", error: "", windows: [{ id: "five_hour", usedPct, resetsAt: new Date(NOW + 3_600_000).toISOString() }] });
const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@invalid", ...a], { encoding: "utf8" });
const WORDS = { reporter: "claude/chat-model", reporterMode: "plan", doerThinking: "low", doerMode: "acceptEdits" };
/** what each made-up profile is built on, at home and on the host */
const BASES = { "claude-b": "claude", "codex-b": "codex" };

let n = 0;
/** One home with a project, and a linked host with a clone of it. config: the words of this case. */
function world(config: Record<string, unknown>, o: { env?: Record<string, string>; usage?: PortUsage[]; bases?: () => Promise<Record<string, string>>; there?: () => Promise<Record<string, string>> } = {}) {
  const dir = join(top, "w" + ++n), proj = join(dir, "proj"), led = join(dir, "led"), origin = join(dir, "origin.git"), clone = join(dir, "b", "proj");
  for (const d of [join(dir, "home", ".paseo", "agents"), join(led, "gamma"), join(dir, "b")]) mkdirSync(d, { recursive: true });
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  spawnSync("git", ["clone", "-q", origin, proj]);
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
  for (const s of ["one", "reporter"]) writeFileSync(join(proj, "docs", "handoff", s + ".md"), "# Handoff: " + s + "\n");
  git(proj, "add", "."); git(proj, "commit", "-q", "-m", "one"); git(proj, "push", "-q", "origin", "HEAD:main"); git(proj, "fetch", "-q");
  spawnSync("git", ["clone", "-q", origin, clone]);
  const file = join(dir, "config.json"), files = { home: join(dir, "home.json"), b: join(dir, "b.json") };
  writeFileSync(file, JSON.stringify({ projects: { gamma: proj }, ledgerDir: led, worktrees: { gamma: false }, lead: "claude/lead-model", thinking: "high", reporterThinking: "medium",
    hosts: { hostb: { serverId: "srv-b", port: 4567, projects: { gamma: clone } } }, ...config }));
  writeFileSync(leadStateFile(led), JSON.stringify({ pid: process.pid, port: 1, hosts: { hostb: { serverId: "srv-b", remotePort: 4567 } } }));
  for (const f of Object.values(files)) writeFileSync(f, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }));
  const cfg = loadConfig({ HOME: join(dir, "home"), MISSION_CONFIG: file, ...o.env });
  const on = (f: string, bases: () => Promise<Record<string, string>>): PaseoPort => ({ ...fakePort(f, NOW), providerBases: bases,
    // every model the cases name is listed, on each login: the gate takes no other (shared/start-gate.ts)
    moveModels: async id => [{ id: "model", names: ["alias"], efforts: ["low", "high"] }, { id: f === files.home ? "here" : "there", names: [], efforts: ["high"] },
      ...["lead-model", "chat-model", "doer-model", "env-model", "env", "explicit", "normal", "rev", "other", "there", "x", "claude-opus-5-5", "claude-sonnet-5-6"].filter(m => f !== files.b || m !== "there").map(m => ({ id: m, names: [], efforts: [] }))],
    providerModes: async ids => Object.fromEntries(ids.map(id => [id, ["auto", "auto-review", "plan"]])),
    usage: async () => o.usage ?? [], providers: async () => ["claude", "claude-b", "codex", "codex-b"] });
  const home = on(files.home, o.bases ?? (async () => BASES)), b = on(files.b, o.there ?? (async () => BASES));
  const term: TermOpen = async (_id, cwd) => ({ run: async (script, args) => branchTerm(script, args, cwd) ?? { code: 0, out: "mission-shim-ok" }, close: async () => {} });
  /** the mission command (src/mission) */
  const app = async (argv: string[], id = "") => {
    const said = { out: "", err: "" };
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => hostLeads({ ...disk, out: (x) => { said.out += x; }, say: (l) => { said.out += l + "\n"; }, err: (x) => { said.err += x; } }, led, file, term) });
    const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: manyPort(home, [{ name: "host hostb", port: b, strict: false, serverId: "srv-b" }]).port, close: async () => {} }) }) });
    const it = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache"), configFile: file }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
    const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), it] }).ready;
    let code = -1;
    try { code = await live.run(it.main, { input: { argv, agentId: id, taskActor: "", cwd: proj, tool: id !== "" } }); } catch (e) { said.err += String(e); }
    await live.close();
    return { code, ...said };
  };
  /** the plugin's core (server/core) */
  const core = async (argv: string[], id = "") => {
    const r = await runCli(argv, { cfg, agentId: id, tty: id === "", cwd: proj, now: () => NOW, paseo: async () => home, check: async () => ({ rc: 0, out: "" }) });
    return { code: r.code, out: r.stdout, err: r.stderr };
  };
  const runs = (at: keyof typeof files = "home") => loadState(files[at]).calls.filter((c) => c.op === "run");
  /** what the last start asked the daemon for */
  const last = (at: keyof typeof files = "home") => { const r = runs(at).at(-1); return r ? [r.provider, r.mode ?? null, r.thinking ?? null] : null; };
  return { dir, led, file, cfg, home, b, app, core, runs, last, lead: (at: keyof typeof files = "home") => String(loadState(files[at]).agents.find((a) => a.labels.role === "lead")?.id ?? "") };
}
type World = ReturnType<typeof world>;
const CORES = ["app", "core"] as const;
const ok = (r: { code: number; out: string; err: string }) => { expect({ code: r.code, err: r.code === 0 ? "" : r.err + r.out }).toEqual({ code: 0, err: "" }); return r; };

test("the config's four words: each a text, else as if it were not there; both parsers read them by one function", () => {
  expect(ROLE_DEFAULTS).toEqual(["reporter", "reporterMode", "doerThinking", "doerMode"]);
  expect(roleWordsOf({ ...WORDS, lead: "claude/x" })).toEqual(WORDS);
  for (const odd of ["", 7, null, ["plan"], { a: 1 }]) expect(roleWordsOf({ reporter: odd, reporterMode: odd, doerThinking: odd, doerMode: odd })).toEqual({});
  for (const raw of [null, undefined, "x", []]) expect(roleWordsOf(raw)).toEqual({});
  expect(world(WORDS).cfg).toMatchObject(WORDS);
  expect(Object.keys(world({}).cfg).filter((k) => (ROLE_DEFAULTS as readonly string[]).includes(k))).toEqual([]);
  expect(readFileSync(join(import.meta.dir, "../../cmds/mission.ts"), "utf8")).toContain("...roleWordsOf(raw),");
});

test("the running controller names the four fields and roleStarts in its state file, so the app opens them", async () => {
  const w = world({}), dir = join(w.dir, "ctl");
  mkdirSync(dir);
  const scope = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => async () => ({ code: 0, out: "", err: "" }))] }).ready;
  const s = await startLeadMcp({ ledgerDir: dir, configFile: w.file, scope });
  try { expect(JSON.parse(readFileSync(leadStateFile(dir), "utf8")).roleDefaults).toEqual([...ROLE_DEFAULTS, "roleStarts"]); }
  finally { await s.close(); await scope.close(); }
});

for (const at of CORES) {
  test(at + ": a new project chat takes its own model and mode; with one of them the other is the lead's; a lead takes neither", async () => {
    const cases: [Record<string, unknown>, Record<string, string>, unknown[]][] = [
      [{}, {}, ["claude/lead-model", "auto", "medium"]],
      [{ mode: "acceptEdits" }, {}, ["claude/lead-model", "acceptEdits", "medium"]],
      [WORDS, {}, ["claude/chat-model", "plan", "medium"]],
      [{ reporter: "codex/chat-model" }, {}, ["codex/chat-model", "auto-review", "medium"]],
      [{ reporterMode: "plan" }, {}, ["claude/lead-model", "plan", "medium"]],
      // the lead's words from the environment reach the chat only where it has no word of its own
      [{}, { MISSION_LEAD: "claude/env-model", MISSION_MODE: "acceptEdits", MISSION_THINKING: "max" }, ["claude/env-model", "acceptEdits", "medium"]],
      [WORDS, { MISSION_LEAD: "claude/env-model", MISSION_MODE: "acceptEdits", MISSION_REPORTER_THINKING: "max" }, ["claude/chat-model", "plan", "max"]],
    ];
    for (const [config, env, want] of cases) {
      const w = world(config, { env });
      ok(await w[at](["reporter", "gamma"]));
      expect(w.last(), JSON.stringify([config, env])).toEqual(want);
    }
    const w = world(WORDS);
    ok(await w[at](["new", "gamma/fresh", "a goal"]));
    expect(w.last()).toEqual(["claude/lead-model", "auto", "high"]);
    ok(await w[at](["start", "gamma/one"]));
    expect(w.last()).toEqual(["claude/lead-model", "auto", "high"]);
  });

  test(at + ": a project chat that stands is not changed", async () => {
    const w = world({});
    ok(await w[at](["reporter", "gamma"]));
    writeFileSync(w.file, JSON.stringify({ ...JSON.parse(readFileSync(w.file, "utf8")), ...WORDS }));
    Object.assign(w.cfg, WORDS);
    expect(ok(await w[at](["reporter", "gamma"])).out).toContain("reporter: lead ");
    expect(loadState(join(w.dir, "home.json")).calls.filter((c) => !c.op.includes("meta")).map((c) => c.op)).toEqual(["ws-create", "run"]);
  });
}

test("a chat whose model or mode the daemon refuses does not start, and nothing else is started in its place", async () => {
  for (const at of CORES) {
    const w = world({ ...WORDS, reporterMode: "nosuch" }), bad = async (): Promise<string> => { throw new Error("Invalid mode 'nosuch' for provider 'claude'"); };
    const was = fakePort(join(w.dir, "home.json"), NOW);
    const said = { text: "" };
    if (at === "core") {
      const r = await runCli(["reporter", "gamma"], { cfg: w.cfg, agentId: "", tty: true, cwd: w.dir, now: () => NOW, paseo: async () => ({ ...was, run: bad }), check: async () => ({ rc: 0, out: "" }) });
      said.text = r.stderr + r.stdout;
      expect(r.code).not.toBe(0);
    } else {
      const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (x) => { said.text += x; }, say: (l) => { said.text += l; }, err: (x) => { said.text += x; } }) });
      const it = mission({ cfg: { ...w.cfg, cacheDir: join(w.dir, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: { ...was, run: bad }, close: async () => {} }) }) }) }) });
      const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), it] }).ready;
      expect(await live.run(it.main, { input: { argv: ["reporter", "gamma"], agentId: "", taskActor: "", cwd: w.dir } })).not.toBe(0);
      await live.close();
    }
    expect(said.text).toContain("Invalid mode 'nosuch' for provider 'claude'");
    expect(said.text).toContain("paseo run failed for gamma/reporter");
    expect(w.runs()).toHaveLength(0);
  }
});

const accounts = (...a: string[]) => ({ rotation: { accounts: a, switchAt: 95 } });
test("with a rotation the chat's words go with it to an account of the same kind; to one of the other kind go the lead's, and it is said", async () => {
  // the same kind: the account with the most room, the chat's model and mode
  const same = world({ ...WORDS, ...accounts("claude", "claude-b") }, { usage: [used("claude", 80), used("claude-b", 10)] });
  expect(ok(await same.app(["reporter", "gamma"])).err).not.toContain("the config's reporter");
  expect(same.last()).toEqual(["claude-b/chat-model", "plan", "medium"]);

  // a chat that may only plan has no equal on Codex: it stays with its kind and gets no more rights
  const plans = world({ ...WORDS, ...accounts("claude", "codex-b") }, { usage: [used("claude", 80), used("codex-b", 10)] });
  expect(ok(await plans.app(["reporter", "gamma"])).err).not.toContain("the config's reporter");
  expect(plans.last()).toEqual(["claude/chat-model", "plan", "medium"]);

  // the other kind: as before these words, in the equal mode
  const other = world({ ...WORDS, reporterMode: "auto", ...accounts("claude", "codex-b") }, { usage: [used("claude", 80), used("codex-b", 10)] });
  const said = ok(await other.app(["reporter", "gamma"]));
  expect(other.last()).toEqual(["codex-b", "auto-review", null]);
  // a start that goes through says no more than it did before
  expect(said.err).not.toContain("is of another kind");
  expect(said.err).toContain("mission: the config's reporter and reporterMode are for accounts of the same kind as claude; codex-b, picked for this chat, is not known to be one: it starts by the lead's words, on codex-b\n");

  // what the accounts are built on does not read: an account that is not plainly of its kind is not taken
  const blind = world({ reporterMode: "plan", ...accounts("claude", "claude-b") }, { usage: [used("claude", 80), used("claude-b", 10)], bases: async () => { throw new Error("offline"); } });
  expect(ok(await blind.app(["reporter", "gamma"])).err).not.toContain("the config's reporter");
  expect(blind.last()).toEqual(["claude/lead-model", "plan", "medium"]);

  // the very account of its words is of their kind without a reading
  const its = world({ reporter: "claude-b/chat-model", reporterMode: "plan", ...accounts("claude", "claude-b") }, { usage: [used("claude", 80), used("claude-b", 10)], bases: async () => { throw new Error("offline"); } });
  expect(ok(await its.app(["reporter", "gamma"])).err).not.toContain("the config's reporter");
  expect(its.last()).toEqual(["claude-b/chat-model", "plan", "medium"]);

  // with no word of its own, nothing is said and nothing else is read
  let reads = 0;
  const none = world(accounts("claude", "codex-b"), { usage: [used("claude", 80), used("codex-b", 10)], bases: async () => { reads++; return BASES; } });
  expect(ok(await none.app(["reporter", "gamma"])).err).not.toContain("the config's reporter");
  expect(none.last()).toEqual(["codex-b", "auto-review", null]);
  const plain = reads;
  const lead = world({ ...WORDS, ...accounts("claude", "codex-b") }, { usage: [used("claude", 80), used("codex-b", 10)], bases: async () => { reads++; return BASES; } });
  ok(await lead.app(["new", "gamma/fresh", "a goal"]));
  expect([lead.last(), reads - plain]).toEqual([["codex-b", "auto-review", null], plain]);
});

test("the pick for the lead's words can be another account than the one for the chat's: the line names the one it starts on", async () => {
  // codex-b has the most room, but not for the lead's model
  const later = new Date(NOW + 3_600_000).toISOString(), full = { id: "codex-b", status: "available", error: "", windows: [{ id: "five_hour", usedPct: 10, resetsAt: later }, { id: "weekly_model_opus", usedPct: 100, resetsAt: later }] };
  const config = { ...WORDS, reporterMode: "auto", lead: "claude/claude-opus-5-5", reporter: "claude/claude-sonnet-5-6", ...accounts("claude", "codex-b") };
  const line = "mission: the config's reporter and reporterMode are for accounts of the same kind as claude; codex-b, picked for this chat, is not known to be one: it starts by the lead's words, on claude\n";
  for (const at of ["home", "b"] as const) {
    const w = world(config, { usage: [used("claude", 80), full] });
    expect(ok(await w.app(at === "home" ? ["reporter", "gamma"] : ["start", "gamma/reporter", "--host", "hostb"])).err).toContain(line);
    expect(w.last(at)).toEqual(["claude/claude-opus-5-5", "auto", "medium"]);
  }
});

test("with none of the four words a project chat on a linked host takes reporterThinking, as at home", async () => {
  const w = world({});
  ok(await w.app(["start", "gamma/reporter", "--host", "hostb"]));
  expect(w.last("b")).toEqual(["claude/lead-model", "auto", "medium"]);
});

test("a strategy that keeps to one harness keeps the chat's, not the lead's", async () => {
  const w = world({ reporter: "codex/chat-model", ...accounts("claude", "codex-b"), rotationStrategy: { fallback: "same-family-only" } }, { usage: [used("claude", 10), used("codex-b", 80)] });
  expect(ok(await w.app(["reporter", "gamma"])).err).not.toContain("the config's reporter");
  expect(w.last()).toEqual(["codex-b/chat-model", "auto-review", "medium"]);
  ok(await w.app(["new", "gamma/fresh", "a goal"]));
  expect(w.last()).toEqual(["claude/lead-model", "auto", "high"]);
});

test("a Codex chat's mode that goes with it to Claude is said in Claude's words", async () => {
  const w = world({ reporter: "codex/chat-model", reporterMode: "read-only", ...accounts("claude", "codex-b") }, { usage: [used("claude", 10), used("codex-b", 99)] });
  ok(await w.app(["reporter", "gamma"]));
  expect(w.last()).toEqual(["claude/lead-model", "plan", "medium"]);
});

test("a fallback keeps its own defaults, whatever the chat's words say", async () => {
  // a chat that may only plan takes no fallback of the other kind (it waits), and stays planning on its own
  for (const [words, fallback, got] of [
    [WORDS, "codex-b", ["claude/chat-model", "plan", "medium"]], [WORDS, "claude-b", ["claude-b", "plan", null]],
    [{ ...WORDS, reporterMode: "auto" }, "codex-b", ["codex-b", "auto-review", null]], [{ ...WORDS, reporterMode: "auto" }, "claude-b", ["claude-b", null, null]],
  ] as const) {
    const w = world({ ...words, rotation: { accounts: ["claude"], switchAt: 95, fallback: [fallback] } }, { usage: [used("claude", 99), used(fallback, 10)] });
    const said = ok(await w.app(["reporter", "gamma"])).err;
    expect([fallback, w.last()]).toEqual([fallback, [...got]]);
    // the one that waits hears why, and how to start on the other kind
    expect(said.includes("mode plan has no equal on Codex: to start there, give a mode it has")).toBe(words === WORDS && fallback === "codex-b");
  }
});

test("on a linked host: a lead takes the lead's words, a project chat its own", async () => {
  const w = world(WORDS);
  ok(await w.app(["start", "gamma/one", "--host", "hostb"]));
  expect(w.last("b")).toEqual(["claude/lead-model", "auto", "high"]);
  const c = world(WORDS);
  ok(await c.app(["start", "gamma/reporter", "--host", "hostb"]));
  expect(c.last("b")).toEqual(["claude/chat-model", "plan", "medium"]);
  const r = world({ ...WORDS, reporterMode: "auto", ...accounts("claude", "codex-b") }, { usage: [used("claude", 80), used("codex-b", 10)] });
  expect(ok(await r.app(["start", "gamma/reporter", "--host", "hostb"])).err).toContain("codex-b, picked for this chat, is not known to be one");
  expect(r.last("b")).toEqual(["codex-b", "auto-review", null]);
  const same = world({ ...WORDS, ...accounts("claude", "claude-b") }, { usage: [used("claude", 80), used("claude-b", 10)] });
  expect(ok(await same.app(["start", "gamma/reporter", "--host", "hostb"])).err).not.toContain("the config's reporter");
  expect(same.last("b")).toEqual(["claude-b/chat-model", "plan", "medium"]);
  // a chat's harness that takes no system prompt cannot run there, though the lead's can
  const no = world({ reporter: "copilot/x" });
  const said = await no.app(["start", "gamma/reporter", "--host", "hostb"]);
  expect([said.code === 0, no.runs("b").length]).toEqual([false, 0]);
  expect(said.err + said.out).toContain("copilot/x");
});

/** a mission with its lead at home, and what a doer start by that lead asks for */
async function doer(config: Record<string, unknown>, flags: string[] = [], o: Parameters<typeof world>[1] = {}): Promise<{ w: World; got: unknown[] | null; code: number; err: string }> {
  const w = world(config, o);
  ok(await w.app(["start", "gamma/one"]));
  const r = await w.app(["doer", "start", "gamma/one", "the work", ...flags]);
  const run = w.runs().find((c) => c.labels.role !== "lead");
  return { w, got: run ? [run.provider, run.mode ?? null, run.thinking ?? null] : null, code: r.code, err: r.err };
}

test("a new doer takes its own effort and mode; a value given with the command goes first", async () => {
  const cases: [Record<string, unknown>, string[], unknown[], string][] = [
    [{}, [], ["claude/lead-model", "auto", "high"], ""],
    [WORDS, [], ["claude/lead-model", "acceptEdits", "low"], ""],
    [{ doerThinking: "low" }, [], ["claude/lead-model", "auto", "low"], ""],
    [{ doerMode: "acceptEdits", doer: "claude/doer-model" }, [], ["claude/doer-model", "acceptEdits", "high"], ""],
    [WORDS, ["--effort", "max"], ["claude/lead-model", "acceptEdits", "max"], ""],
    [WORDS, ["--mode", "auto"], ["claude/lead-model", "auto", "low"], ""],
    [WORDS, ["--model", "claude-b/other"], ["claude-b/other", "acceptEdits", "low"], ""],
    // automatic is one word for both harnesses
    [{ doer: "codex/doer-model", doerMode: "auto" }, [], ["codex/doer-model", "auto-review", "high"], ""],
    // a model of the other kind: not its words, and that is said; what was given needs none of them
    [WORDS, ["--model", "codex/other", "--mode", "auto-review"], ["codex/other", "auto-review", "high"], "mission: the config's doerThinking is for accounts of the same kind as claude; codex, where the doer starts, is not known to be one: not used\n"],
    [WORDS, ["--model", "codex/other", "--mode", "auto-review", "--effort", "max"], ["codex/other", "auto-review", "max"], ""],
  ];
  for (const [config, flags, want, err] of cases) {
    const r = await doer(config, flags);
    expect({ got: r.got, code: r.code, err: r.err }, JSON.stringify([config, flags])).toEqual({ got: want, code: 0, err });
  }
  // the config's mode is not used for the other kind, and what would run instead gives more: no start
  const wider = await doer(WORDS, ["--model", "codex/other"]);
  expect([wider.got, wider.code === 0]).toEqual([null, false]);
  expect(wider.err).toContain("would have run on codex/other in mode auto-review: that mode gives more rights than acceptEdits");
}, 60_000);

test("a doerMode above the cap is not used and that is said; the first of the cap is", async () => {
  const over = await doer({ ...WORDS, doerMode: "bypassPermissions" });
  expect({ got: over.got, code: over.code, err: over.err }).toEqual({ got: ["claude/lead-model", "auto", "low"], code: 0, err: "mission: the config's doerMode bypassPermissions is above the doer cap (auto, acceptEdits, auto-review): not used\n" });
  const own = await doer({ ...WORDS, doerModes: ["plan"] });
  expect({ got: own.got, err: own.err }).toEqual({ got: ["claude/lead-model", "plan", "low"], err: "mission: the config's doerMode acceptEdits is above the doer cap (plan): not used\n" });
  // inside the cap by its name, but what automatic is on this account is not: refused, as before
  const auto = await doer({ doer: "codex/x", doerMode: "auto", doerModes: ["acceptEdits", "auto"] });
  expect([auto.got, auto.code === 0]).toEqual([null, false]);
  // given with the command: the config's word is not looked at
  expect((await doer({ doerMode: "bypassPermissions" }, ["--mode", "auto"])).err).toBe("");
});

test("the reviewer keeps its own word: neither the doer's effort nor its mode", async () => {
  const r = await doer({ ...WORDS, worktrees: { gamma: { setup: "" } }, reviewer: { model: "claude/rev" } }, ["--reviewer"]);
  expect({ got: r.got, code: r.code, err: r.err }).toEqual({ err: "", got: ["claude/rev", "auto", "high"], code: 0 });
}, 30_000);

test("a doer on a linked host: its words when its lead's account there is of their kind, by what each side says its own accounts are", async () => {
  let down = false;
  const go = async (config: Record<string, unknown>, account: string, o: Parameters<typeof world>[1] = {}) => {
    down = false;
    const w = world({ lead: account, ...config }, o);
    ok(await w.app(["start", "gamma/one", "--host", "hostb"]));
    down = true;
    // as the daemon there lists its lead
    const st = loadState(join(w.dir, "b.json")), slash = account.indexOf("/");
    Object.assign(st.agents.find((a) => a.labels.role === "lead") ?? {}, { provider: account.slice(0, slash), model: account.slice(slash + 1) });
    writeFileSync(join(w.dir, "b.json"), JSON.stringify(st));
    const r = await w.app(["doer", "start", "gamma/one", "the work"]);
    const run = w.runs("b").find((c) => c.labels.role === "doer");
    expect(existsSync(w.led)).toBe(true);
    return { got: run ? [run.provider, run.mode ?? null, run.thinking ?? null] : null, err: r.err };
  };
  expect(await go(WORDS, "claude/lead-model")).toEqual({ got: ["claude/lead-model", "acceptEdits", "low"], err: "" });
  // the doer's own account is of the other kind than the lead's there
  const other = await go({ ...WORDS, doer: "codex/doer-model" }, "claude/lead-model");
  expect([other.got, other.err.includes("that mode gives more rights than acceptEdits")]).toEqual([null, true]);
  // claude-b is a Claude account at home and a Codex one on that host: review there gives more than acceptEdits
  const kind = await go({ ...WORDS, doer: "claude-b/x" }, "claude-b/lead-model", { there: async () => ({ "claude-b": "codex" }) });
  expect([kind.got, kind.err.includes("that mode gives more rights than acceptEdits")]).toEqual([null, true]);
  // a read that fails, there or at home, is not made good by the other side's: the same name can be another account
  const gone = async (): Promise<Record<string, string>> => { if (down) throw new Error("offline"); return BASES; }, cap = { ...WORDS, doerModes: ["plan", "acceptEdits"] };
  const left = { got: ["claude-b/lead-model", "plan", "high"], err: "mission: the config's doerThinking and doerMode are for accounts of the same kind as claude-b; claude-b, where the doer starts, is not known to be one: not used\n" };
  for (const o of [{ there: gone }, { bases: gone }, { there: gone, bases: gone }]) expect(await go(cap, "claude-b/lead-model", o)).toEqual(left);
  expect(await go(cap, "claude-b/lead-model")).toEqual({ got: ["claude-b/lead-model", "acceptEdits", "low"], err: "" });
  // claude and codex say it by their names
  expect(await go(WORDS, "claude/lead-model", { there: gone, bases: gone })).toEqual({ got: ["claude/lead-model", "acceptEdits", "low"], err: "" });
}, 60_000);

test("at home one account is of its own kind, also when what it is built on does not read", async () => {
  // a lead in mode auto would not start on a login whose kind does not read: this one plans
  const r = await doer({ ...WORDS, lead: "claude-b/lead-model", mode: "plan" }, [], { bases: async () => { throw new Error("offline"); } });
  expect({ got: r.got, code: r.code }).toEqual({ got: ["claude-b/lead-model", "acceptEdits", "low"], code: 0 });
});

const scoped = { roleStarts: {
  machine: { reviewer: { model: "claude-b/model", effort: "low" } },
  projects: { gamma: { doer: { model: "codex-b/alias", mode: "auto" } } },
  missions: { "gamma/one": { lead: { model: "claude-b/model", effort: "low" } } },
} };
for (const at of CORES) {
  test(at + ": scoped roles follow a renamed ledger, start on the named login and label each chat", async () => {
    const w = world({ ...scoped, worktrees: { gamma: { setup: "" } } });
    writeFileSync(join(w.led, "names.json"), JSON.stringify({ "gamma/shown": { key: "gamma/one", show: true } }));
    expect(ok(await w[at](["start", "gamma/shown"])).err).toContain("Starting on claude-b/model.");
    expect(w.last()).toEqual(["claude-b/model", "auto", "low"]);
    ok(await w[at](["doer", "start", "gamma/shown", "build"]));
    expect(w.last()).toEqual(["codex-b/model", "auto-review", "high"]);
    ok(await w[at](["doer", "start", "gamma/shown", "review", "--reviewer"]));
    expect(w.last()).toEqual(["claude-b/model", "auto", "low"]);
    expect(w.runs().map(r => r.labels.startLogin)).toEqual(["claude-b", "codex-b", "claude-b"]);
  }, 30000);
  test(at + ": a scoped model with no advertised efforts uses the requested effort", async () => {
    const w = world(scoped);
    const models = [{ id: "model", names: [], efforts: [] }];
    w.home.moveModels = async () => models;
    ok(await w[at](["start", "gamma/one"]));
    expect(w.last()).toEqual(["claude-b/model", "auto", "low"]);
    expect(roleStart(scoped, "gamma/one", "lead", [{ id: "claude-b", models }])?.problems).toEqual([]);
    expect(roleStart(scoped, "gamma/one", "lead", [{ id: "claude-b", models: [{ id: "model", efforts: ["high"] }] }])?.problems).toEqual(["unsupported effort low"]);
  });
  test(at + ": scoped lead skips a full login, then uses the old start if the model is gone", async () => {
    const w = world({ ...scoped, ...accounts("claude-b", "claude") }, { usage: [used("claude-b", 98), used("claude", 50)] });
    expect(ok(await w[at](["start", "gamma/one"])).err).toContain("claude-b has no room. Starting on claude/model.");
    expect(w.last()).toEqual(["claude/model", "auto", "low"]);
    for (const [lead, why] of [[{}, "expected login/model"], [{ model: "claude/lost" }, "claude does not offer lost"], [{ model: "gone/lost" }, "gone is unavailable"]] as const) {
      const b = world({ roleStarts: { machine: { lead } } });
      expect(ok(await b[at](["new", "gamma/fresh", "build"])).err).toContain(why + ". Using the usual settings. Starting on claude/lead-model.");
      expect(b.last()).toEqual(["claude/lead-model", "auto", "high"]);
    }
  }, 30000);
}

test("a linked lead without a usable default needs a scoped choice before making a worktree", async () => {
  for (const model of ["claude/missing", "claude/there"]) {
    const w = world({ lead: "copilot/x", worktrees: { gamma: { setup: "" } }, ...accounts("claude"),
      roleStarts: { machine: { lead: { model } } } }, { usage: [used("claude", 99)] });
    const r = await w.app(["start", "gamma/one", "--host", "hostb"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("the config's lead is copilot/x");
    expect(r.err).not.toContain("Using the usual settings");
    expect(loadState(join(w.dir, "b.json")).calls.map(c => c.op)).not.toContain("wt-create");
    expect(r.err).not.toContain("Made worktree");
    expect(w.runs("b")).toEqual([]);
  }
  const usable = world({ lead: "copilot/x", roleStarts: { machine: { lead: { model: "claude/there" } } } });
  ok(await usable.app(["start", "gamma/one", "--host", "hostb"]));
  expect(usable.last("b")?.[0]).toBe("claude/there");
});

test("a doer start whose usage read gets no answer is refused with the start's sentence, holds no place, and starts when run again", async () => {
  const w = world({ ...scoped, ...accounts("claude-b", "claude") });
  ok(await w.app(["start", "gamma/one"]));
  const usage = w.home.usage;
  w.home.usage = (pick) => (pick ? silent() : usage!());
  const ledger = () => { try { return readFileSync(join(w.led, "gamma", "one.jsonl"), "utf8"); } catch { return ""; } }, before = ledger();
  const r = await w.app(["doer", "start", "gamma/one", "build"]);
  expect([r.code, r.err.endsWith("mission: not started: the daemon's config does not read: try again in a minute\n")]).toEqual([1, true]);
  expect([w.runs().length, ledger()]).toEqual([1, before]);
  w.home.usage = usage;
  ok(await w.app(["doer", "start", "gamma/one", "build"]));
  expect(w.last()?.[0]).toBe("codex-b/model");
});

const SILENCE = "not started: the daemon's config does not read: try again in a minute";
const silent = () => Promise.reject(Object.assign(new Error("No response to a_request after 60000ms"), { code: "DAEMON_REQUEST_TIMEOUT" }));
/** gamma/one with a lead, then a daemon that changes: what a doer or a reviewer start says and runs */
const later = async (twist: (home: PaseoPort) => void, hand: string[] = []) => {
  const w = world({ ...scoped, ...accounts("claude-b", "claude") });
  ok(await w.app(["start", "gamma/one"]));
  twist(w.home);
  const r = await w.app(["doer", "start", "gamma/one", "build", ...hand]);
  return [r.code, r.err.endsWith("mission: " + SILENCE + "\n"), w.runs().length];
};

test("a doer or reviewer start whose model or mode list gets no answer does not go on to the default login", async () => {
  for (const hand of [[], ["--reviewer"]]) {
    expect(await later((home) => { home.moveModels = silent; }, hand)).toEqual([1, true, 1]);
    expect(await later((home) => { const modes = home.providerModes!; home.providerModes = (ids, pick) => (pick ? silent() : modes(ids)); }, hand)).toEqual([1, true, 1]);
  }
}, 30_000);

test("a reviewer start whose config never answers is refused after 15 s", async () => {
  const from = Date.now();
  expect(await later((home) => { home.providerBases = () => new Promise(() => {}); }, ["--reviewer"])).toEqual([1, true, 1]);
  expect(Date.now() - from).toBeLessThan(25_000);
}, 30_000);

test("a doer or reviewer start that takes no roleStarts row asks the config within 15 s, before it takes a place", async () => {
  // no roleStarts at all, and roleStarts passed over by a model given: the login is a profile, its mode is asked as auto
  for (const [roles, hand, answer] of [
    [{}, [], () => new Promise<never>(() => {})],
    [scoped, ["--reviewer"], silent],
  ] as const) {
    const w = world({ ...roles, ...accounts("claude-b", "claude"), worktrees: { gamma: { setup: "" } } });
    ok(await w.app(["start", "gamma/one"]));
    const bases = w.home.providerBases;
    w.home.providerBases = answer;
    const ledger = () => { try { return readFileSync(join(w.led, "gamma", "one.jsonl"), "utf8"); } catch { return ""; } }, before = ledger();
    const start = ["doer", "start", "gamma/one", "build", "--model", "codex-b/model", ...hand], from = Date.now();
    const r = await w.app(start);
    expect([r.code, r.err.endsWith("mission: " + SILENCE + "\n"), w.runs().length, ledger()]).toEqual([1, true, 1, before]);
    expect(Date.now() - from).toBeLessThan(25_000);
    w.home.providerBases = bases;
    ok(await w.app(start));
    expect(w.last()?.[0]).toBe("codex-b/model");
  }
}, 60_000);

test("the role pick of a doer asks the config once: a later silence cannot pass the row's login over for the usual one", async () => {
  const w = world({ ...scoped, ...accounts("claude-b", "claude") });
  ok(await w.app(["start", "gamma/one"]));
  let asked = 0;
  w.home.providerBases = () => (asked++ === 0 ? Promise.resolve(BASES) : silent());
  ok(await w.app(["doer", "start", "gamma/one", "build"]));
  expect(w.last()?.[0]).toBe("codex-b/model");
});

test("scoped roles ask the linked daemon about its model for lead and doer", async () => {
  const w = world({ worktrees: { gamma: { setup: "" } }, roleStarts: { machine: {
    lead: { model: "codex-b/there" }, doer: { model: "claude-b/there" }, reviewer: { model: "codex/there" },
  } } });
  ok(await w.app(["start", "gamma/one", "--host", "hostb"]));
  ok(await w.app(["doer", "start", "gamma/one", "do it"]));
  expect(w.runs("b").map(r => r.provider)).toEqual(["codex-b/there", "claude-b/there"]);
  expect(w.runs()).toEqual([]);
}, 30000);

test("scoped defaults leave explicit models, environment settings and reporter alone", async () => {
  const w = world(scoped, { env: { MISSION_LEAD: "claude/env" } });
  ok(await w.app(["start", "gamma/one"]));
  expect(w.last()).toEqual(["claude/env", "auto", "high"]);
  ok(await w.app(["doer", "start", "gamma/one", "build", "--model", "claude/explicit"]));
  expect(w.last()).toEqual(["claude/explicit", "auto", "high"]);
  const chat = world({ roleStarts: { machine: { lead: { model: "claude-b/model" } } } });
  ok(await chat.app(["reporter", "gamma"]));
  expect(chat.last()).toEqual(["claude/lead-model", "auto", "medium"]);
  expect(chat.runs()[0]?.labels.startLogin).toBeUndefined();
});

test("plugin selector resolves all scoped roles on the linked workspace, including the host's remembered refusals", async () => {
  const row = { model: "codex-b/there" };
  const w = world({ roleStarts: { machine: { lead: row, doer: row, reviewer: row } } });
  const workspace = await w.b.createWorkspace("/there", "b", {});
  const { port } = manyPort(w.home, [{ name: "b", port: w.b, strict: true, serverId: "srv-b" }]);
  await port.workspaces("all");
  const input = { key: "gamma/one", port, workspace, dir: "/home", now: NOW };
  for (const role of ["lead", "doer", "reviewer"] as const) {
    expect(await selectRole(w.cfg, { ...input, role })).toEqual({ start: { provider: "codex-b/there", thinking: "high", mode: "auto-review" }, why: "", row: { model: "codex-b/there" } });
  }
  writeFileSync(join(w.led, ".account-memory.json"), JSON.stringify({ refused: [["srv-b\ncodex-b", { at: NOW, here: NOW }]] }));
  expect(await selectRole(w.cfg, { ...input, role: "lead" })).toMatchObject({ start: { provider: "codex/there" } });
});

for (const at of CORES) test(at + ": a scoped change takes effect on the next start, unrelated settings survive", async () => {
  const w = world(scoped);
  const text = JSON.parse(readFileSync(w.file, "utf8"));
  text.roleStarts.missions["gamma/one"].lead = { model: "codex/here" };
  writeFileSync(w.file, JSON.stringify(text));
  ok(await w[at](["start", "gamma/one"]));
  expect(w.last()).toEqual(["codex/here", "auto-review", "high"]);
  expect(JSON.parse(readFileSync(w.file, "utf8"))).toEqual(text);
});

test("scoped fallback without rotation skips assigned layer builders but keeps ordinary logins", async () => {
  const row = { model: "codex/model" };
  const w = world({ roleStarts: { machine: { lead: row, reviewer: row, doer: { model: "layer-trial/model" } } } },
    { usage: [used("codex", 99)], bases: async () => ({ ...BASES, "layer-trial": "codex" }) });
  w.home.providers = async () => ["codex", "layer-trial", "codex-b"];
  const input = { key: "gamma/one", port: w.home, dir: w.dir, now: NOW };
  for (const role of ["lead", "reviewer", "doer"] as const) {
    const selected = await selectRole(w.cfg, { ...input, role });
    expect(selected?.start?.provider).toBe(role === "doer" ? "layer-trial/model" : "codex-b/model");
  }
});

test("scoped doer and reviewer fall back through a full login, then to the machine when none has room", async () => {
  const rotation = accounts("claude-b", "claude");
  const cfg = { ...rotation, roleStarts: { machine: { doer: { model: "claude-b/model" }, reviewer: { model: "claude-b/model" } } } };
  const usage = [used("claude-b", 99), used("claude", 20)];
  const d = await doer(cfg, [], { usage });
  expect(d.got).toEqual(["claude/model", "auto", "high"]);
  expect(d.err).toContain("claude-b has no room");
  const review = await doer({ ...cfg, worktrees: { gamma: { setup: "" } } }, ["--reviewer"], { usage });
  expect(review.got).toEqual(["claude/model", "auto", "high"]);
  const none = await doer({ ...cfg, doer: "claude/normal" }, [], { usage: [used("claude-b", 99), used("claude", 99)] });
  expect(none.got).toEqual(["claude/normal", "auto", "high"]);
  expect(none.err).toContain("Using the usual settings.");
}, 30000);

// What a review got past the picks with (login-model return 2), each through the real command and a Paseo that records
// the starts: nothing reaches it with a wider mode or a model its login does not list.
const full = (id: string) => used(id, 100);
const CODEX_MODES = async (ids: string[]): Promise<Record<string, string[]>> => Object.fromEntries(ids.map((id) => [id, id.startsWith("codex") ? ["auto", "auto-review", "full-access"] : ["auto", "plan", "default", "acceptEdits"]]));
for (const at of CORES) test(at + ": probe, a role pick that fails keeps the row's mode: no lead starts wider than it", async () => {
  for (const mode of ["plan", "default", "acceptEdits"]) {
    const w = world({ rotation: { accounts: ["claude"], switchAt: 95, fallback: ["codex"] }, roleStarts: { machine: { lead: { model: "claude/model", mode } } } }, { usage: [full("claude"), used("codex", 5)] });
    w.home.providerModes = CODEX_MODES;
    const r = await w[at](["new", "gamma/fresh", "a goal"]);
    expect([mode, w.last(), r.err.includes("that mode gives more rights than " + mode)]).toEqual([mode, null, true]);
  }
});
test("probe, a linked doer that inherits its lead's login keeps the allowed plan mode: no start in review", async () => {
  const w = world({ lead: "codex/lead-model", doer: "claude/doer-model", doerMode: "plan", doerModes: ["auto", "plan", "auto-review"] });
  ok(await w.app(["start", "gamma/one", "--host", "hostb"]));
  const st = loadState(join(w.dir, "b.json"));
  Object.assign(st.agents.find((a) => a.labels.role === "lead") ?? {}, { provider: "codex", model: "lead-model" });
  writeFileSync(join(w.dir, "b.json"), JSON.stringify(st));
  const r = await w.app(["doer", "start", "gamma/one", "the work"]);
  expect([w.runs("b").filter((c) => c.labels.role === "doer"), r.err.includes("that mode gives more rights than plan")]).toEqual([[], true]);
});
test("probe, an unknown profile while the kinds do not read is not taken as the lead's kind", async () => {
  for (const mode of ["plan", "auto"]) {
    const w = world({ lead: "claude", mode, rotation: { accounts: ["mystery"], switchAt: 95 } }, { bases: async () => { throw new Error("offline"); }, usage: [used("mystery", 5)] });
    w.home.providers = async () => ["claude", "mystery"];
    const r = await w.app(["new", "gamma/fresh", "a goal"]);
    expect([mode, w.last(), r.err.includes("what mystery is built on does not read there")]).toEqual([mode, null, true]);
  }
});
test("probe, a linked host with another base for the same name: no model that its login does not list", async () => {
  const w = world({ lead: "codex-b/chat-model", ...accounts("codex-b", "claude") }, { usage: [used("codex-b", 99), used("claude", 10)], there: async () => ({ "codex-b": "claude" }) });
  w.b.moveModels = async (id) => (id === "claude" ? [{ id: "lead-model", names: [], efforts: [] }] : [{ id: "chat-model", names: [], efforts: [] }]);
  const r = await w.app(["start", "gamma/one", "--host", "hostb"]);
  expect([w.runs("b"), r.err.includes("claude does not list the model chat-model")]).toEqual([[], true]);
});
test("probe, a login of the same kind that lists only another model takes no lead", async () => {
  const w = world(accounts("claude", "claude-b"), { usage: [used("claude", 99), used("claude-b", 10)] });
  w.home.moveModels = async (id) => [{ id: id === "claude-b" ? "sonnet" : "lead-model", names: [], efforts: [] }];
  const r = await w.app(["new", "gamma/fresh", "a goal"]);
  expect([w.last(), r.err.includes("claude-b does not list the model lead-model")]).toEqual([null, true]);
});
test("probe, a full reviewer is not picked onto the other kind by an alias both list", async () => {
  const r = await (async () => {
    const w = world({ worktrees: { gamma: { setup: "" } }, ...accounts("claude", "codex"), roleStarts: { machine: { reviewer: { model: "claude/alias", mode: "auto" } } } }, { usage: [full("claude"), used("codex", 5)] });
    const lead = await w.app(["start", "gamma/one"]);
    return { lead, w, got: await w.app(["doer", "start", "gamma/one", "review it", "--reviewer"]) };
  })();
  expect([r.w.runs().filter((c) => c.labels.role === "reviewer"), r.got.err.includes("a reviewer does not change kind")]).toEqual([[], true]);
});
test("probe, a project chat does not start on a login the daemon does not list; both command lines mark a named lead", async () => {
  const w = world({ reporter: "gone/chat-model" });
  const r = await w.app(["reporter", "gamma"]);
  expect([w.last(), r.err.includes("does not list the login gone")]).toEqual([null, true]);
  expect(readFileSync(join(import.meta.dir, "../../cmds/mission.ts"), "utf8")).toContain("leadNamed: true");
});

// Login-model return 3: what does not read is not proved.
for (const at of CORES) test(at + ": probe, a config read that is down starts no raw auto on a login whose kind it does not say", async () => {
  let reads = 0;
  // the reads of the start fail; one that came later would say codex. The command's start has one more, its first word
  const w = world({ lead: "codex-b/model" }, { bases: async () => { if (++reads <= (at === "app" ? 3 : 2)) throw new Error("the daemon config does not read"); return BASES; } });
  const r = await w[at](["new", "gamma/fresh", "a goal"]);
  expect([w.last(), r.err.includes("what codex-b is built on does not read there"), r.err.includes("try again in a minute")]).toEqual([null, true, true]);
  // a mode that the caller said starts without that proof
  const named = world({ lead: "codex-b/model" }, { env: { MISSION_MODE: "auto" }, bases: async () => { throw new Error("down"); } });
  ok(await named[at](["new", "gamma/fresh", "a goal"]));
  expect(named.last()).toEqual(["codex-b/model", "auto", "high"]);
});
test("probe, a project chat's refusal names the setting that is in effect", async () => {
  const model = world({ reporter: "claude/no-such-model" });
  const a = await model.app(["reporter", "gamma"]);
  expect([model.last(), a.err.includes('the config\'s "reporter" setting'), a.err.includes("MISSION_LEAD")]).toEqual([null, true, false]);
  const mode = world({ reporter: "codex-b/model", reporterMode: "auto" }, { bases: async () => { throw new Error("down"); } });
  const b = await mode.app(["reporter", "gamma"]);
  expect([mode.last(), b.err.includes('try again in a minute'), b.err.includes('the config\'s "reporterMode" setting'), b.err.includes("MISSION_MODE")]).toEqual([null, true, true, false]);
});

// The mode words of the setup in use (2027-01-01): the gate stops none of the four roles (the lead's condition on "refuse").
const TODAY = { mode: "auto", reporter: "codex/chat-model", reporterMode: "auto-review", reviewer: { model: "codex/rev", mode: "auto-review" }, worktrees: { gamma: { setup: "" } } };
for (const at of CORES) test(at + ": today's setup, a lead and the manager start", async () => {
  const w = world(TODAY);
  ok(await w[at](["new", "gamma/fresh", "a goal"]));
  expect(w.last()).toEqual(["claude/lead-model", "auto", "high"]);
  ok(await w[at](["reporter", "gamma"]));
  expect(w.last()).toEqual(["codex/chat-model", "auto-review", "medium"]);
});
test("today's setup, a doer on Claude and a reviewer on Codex start; with no doerMode a doer on Codex gets review for auto", async () => {
  const claude = await doer(TODAY);
  expect([claude.code, claude.got]).toEqual([0, ["claude/lead-model", "auto", "high"]]);
  const review = await doer(TODAY, ["--reviewer"]);
  expect([review.code, review.got]).toEqual([0, ["codex/rev", "auto-review", "high"]]);
  const codex = await doer({ ...TODAY, doer: "codex/doer-model" });
  expect([codex.code, codex.got]).toEqual([0, ["codex/doer-model", "auto-review", "high"]]);
});

test("a chat's named reporterThinking holds over the account profile's default; one not named yields, and so does a lead's", async () => {
  const held = (w: World, at: "home" | "b" = "home") => (w.runs(at).at(-1) as { namedEffort?: true } | undefined)?.namedEffort;
  for (const at of CORES) {
    for (const [config, env, want] of [[{}, {}, true], [{ reporterThinking: undefined }, {}, undefined], [{ reporterThinking: undefined }, { MISSION_REPORTER_THINKING: "low" }, true]] as const) {
      const w = world(config, { env });
      ok(await w[at](["reporter", "gamma"]));
      expect([at, w.last()?.[2], held(w)]).toEqual([at, w.cfg.reporterThinking, want]);
    }
    const lead = world({});
    ok(await lead[at](["start", "gamma/one"]));
    expect([at, held(lead)]).toEqual([at, undefined]);
  }
  const far = world({});
  ok(await far.app(["start", "gamma/reporter", "--host", "hostb"]));
  expect(held(far, "b")).toBe(true);
});
