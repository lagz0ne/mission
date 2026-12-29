// One lead per mission, whatever fails on the way (the human, 12-17). Each test goes the whole way: what a retire or a
// start leaves behind, then the start that would make a second lead. A made-up home daemon and a made-up host B, with the
// real list of the hosts a command opens (server/host-start.ts hostMembers), so a host with no lead of ours is not read.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isParked, RESTARTED } from "../../shared/review.ts";
import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { type Opener, paseoLink } from "../../cmds/link.ts";
import { loadConfig } from "../../server/core/config.ts";
import { audit } from "../../server/core/doctor.ts";
import { tryFlock } from "../../server/core/lock.ts";
import type { PaseoPort } from "../../server/core/port.ts";
import { hostPort, portOn } from "../../server/daemon-port.ts";
import { disk } from "../../server/disk.ts";
import { hostLeads, hostMembers, type HostTerm, type LinkWords, type TermOpen } from "../../server/host-start.ts";
import { leadStateFile } from "../../server/lead-mcp.ts";
import { leadTokensFile, tokenStore } from "../../server/lead-tokens.ts";
import { manyPort } from "../../server/many-port.ts";
import { runCheckProcess } from "../../server/core/check.ts";
import { runCli } from "../../server/core/cli.ts";
import { runTool, TOOLS } from "../../server/tools.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";
import { branchTerm } from "../branch-term.ts";
import { type FakeState, fakePort, loadState } from "../fake-paseo.ts";

const NOW = Date.parse("2026-12-15T10:00:00Z"), KEY = "gamma/far";

/** what a test turns: B's link that does not open, B's reads of its agents that fail (all, or the first bAgentsOnce), the home's schedules that fail, a
 *  run on B that waits (atRun: it got there), and the next read of B's agents that waits (called when it gets there) */
interface Knobs { sameLabel?: boolean; beside?: boolean; tries: number; enabled: boolean; bDown: boolean; bAgentsFail: boolean; bAgentsOnce: number; plansFail: boolean; hold: Promise<void> | null; atRun: () => void; atRead: (() => Promise<void>) | null;
  /** a run on B whose answer is lost, and made nothing yet; ms since NOW */
  runLost: boolean; later: number;
  /** which reads of B's agents fail (the first is 1), and an archive on B that fails for a doer or a reviewer alone */
  readFails: (n: number) => boolean; reads: number; crewStays: boolean;
  /** the folder a command runs in; "" for the one above the project */
  cwd: string }

async function world(worktrees = false) {
  const dir = mkdtempSync(join(tmpdir(), "one-lead-")), proj = join(dir, "proj"), led = join(dir, "led"), origin = join(dir, "origin.git"), bRepo = join(dir, "b", "proj");
  for (const d of [join(dir, "home", ".paseo", "agents"), join(led, "gamma"), join(dir, "b")]) mkdirSync(d, { recursive: true });
  const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@invalid", ...a], { encoding: "utf8" });
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  spawnSync("git", ["clone", "-q", origin, proj]);
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
  for (const s of ["far", "other"]) writeFileSync(join(proj, "docs", "handoff", `${s}.md`), `# Handoff: ${s}\n`);
  git(proj, "add", "."); git(proj, "commit", "-q", "-m", "one"); git(proj, "push", "-q", "origin", "HEAD:main"); git(proj, "fetch", "-q");
  spawnSync("git", ["clone", "-q", origin, bRepo]);
  const cfgFile = join(dir, "config.json");
  writeFileSync(cfgFile, JSON.stringify({ projects: { gamma: proj }, ledgerDir: led, reviewer: { model: "claude/fable", effort: "high", mode: "auto" }, ...(worktrees ? { worktrees: ["gamma"] } : {}), hosts: { hostb: { serverId: "srv-b", port: 4567, projects: { gamma: bRepo } } } }));
  writeFileSync(leadStateFile(led), JSON.stringify({ pid: process.pid, port: 1, hosts: { hostb: { serverId: "srv-b", remotePort: 4567 } } }));
  const homeState = join(dir, "home.json"), bState = join(dir, "b.json");
  for (const f of [homeState, bState]) writeFileSync(f, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }));
  const k: Knobs = { tries: 0, enabled: true, bDown: false, bAgentsFail: false, bAgentsOnce: 0, plansFail: false, hold: null, atRun: () => {}, atRead: null, runLost: false, later: 0, readFails: () => false, reads: 0, crewStays: false, cwd: "" };
  const bPort = (): PaseoPort => {
    const p = fakePort(bState, NOW);
    return { ...p,
      run: async (r) => { k.atRun(); if (k.hold) await k.hold; if (k.runLost) throw new Error("route closed"); return p.run(r); },
      startsOnce: async () => true,
      archiveAgent: async (id) => { if (k.crewStays && loadState(bState).agents.some((a) => a.id === id && a.labels.role !== "lead")) throw new Error("no"); return p.archiveAgent(id); },
      agents: async (v) => { const n = ++k.reads; if (k.readFails(n)) throw new Error("route closed"); const wait = k.atRead; k.atRead = null; await wait?.(); if (k.bAgentsFail || k.bAgentsOnce-- > 0) throw new Error("route closed"); return p.agents(v); } };
  };
  const homePort = (): PaseoPort => { const p = fakePort(homeState, NOW); return { ...p, schedules: async () => { if (k.plansFail) throw new Error("Request timed out: schedule.list"); return p.schedules(); } }; };
  const open = (async (_cfg: unknown, serverId: string, _env: unknown, confirm: boolean) => {
    k.tries++;
    if (k.bDown) return hostPort({
      openHostRoute: async () => { throw new Error("no route"); },
      listHosts: async () => ({ hosts: [
        ...(k.sameLabel ? [{ serverId: "other", label: "hostb", enabled: true, status: "online" }] : []),
        { serverId, label: "hostb", enabled: k.enabled, status: "offline" },
      ] }),
    }, serverId, confirm);
    return { port: bPort(), close: async () => {} }; }) as unknown as NonNullable<LinkWords["open"]>;
  // a terminal on B: the mission command and the token go there at start (made up), the git of its worktrees is real
  const term: TermOpen = async (_serverId, cwd) => ({ run: async (script, args) => {
    const b = branchTerm(script, args, cwd);
    if (b) return b;
    if (!/\bgit\b/.test(script) || script.includes("mission-shim-ok")) return { code: 0, out: "mission-shim-ok" };
    const g = spawnSync("sh", ["-c", script, "sh", ...args], { encoding: "utf8" });
    return { code: g.status, out: g.stdout.split("\n").filter((l) => l !== "").join("\n") };
  }, close: async () => {} }), hostTerm: HostTerm = (serverId) => term(serverId, "", "");
  const cfg = { ...loadConfig({ HOME: join(dir, "home"), MISSION_CONFIG: cfgFile }), cacheDir: join(dir, "cache"), configFile: cfgFile };
  /** one command in a scope of its own, as the command line has. lead: from the lead on B; chat: from a chat here */
  const command = async (argv: string[], lead = "", chat = ""): Promise<{ code: number; out: string }> => {
    let out = "";
    const missed = new Set<string>(), unanswered = new Set<string>();
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host =>
      hostLeads({ ...disk, out: (x) => { out += x; }, say: (l) => { out += l + "\n"; }, err: (x) => { out += x; } }, led, cfgFile, term, hostTerm, undefined, missed, unanswered) });
    const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => {
      const hm = await hostMembers(cfg, {}, { ledgerDir: led, configFile: cfgFile, argv, open, unanswered });
      for (const x of hm.missed) missed.add(x);
      const local = k.beside ? manyPort(homePort(), [{ name: "beside", strict: true, port: { ...bPort(), serverId: async () => "srv-b" } }]).port : homePort();
      return { port: manyPort(hm.active(local), hm.members).port, close: hm.close };
    } }) });
    const app = mission({ cfg, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
    const live = await createScope({ clock: makeTestClock({ now: NOW + k.later }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
    // the lead on B calls by its token, as server/lead-mcp.ts names it
    const code = await live.run(app.main, { input: { argv, agentId: lead || chat, taskActor: "", cwd: k.cwd || dir, ...(lead === "" ? {} : { tty: false, tool: true, remote: { mission: KEY, host: "srv-b", name: "hostb" } }) } });
    await live.close();
    return { code, out };
  };
  const run = (...argv: string[]) => command(argv);
  /** one command in the old core (bin/run.ts) */
  const oldAs = async (agentId: string, ...argv: string[]): Promise<{ code: number; out: string }> => { const r = await runCli(argv, { cfg, agentId, cwd: dir, tty: true, now: () => NOW, check: runCheckProcess, paseo: async () => homePort() }); return { code: r.code, out: r.stdout + r.stderr }; };
  const old = (...argv: string[]) => oldAs("", ...argv);
  const store = tokenStore(leadTokensFile(led));
  const tokens = () => ({ leads: store.has((x) => x.mission === KEY)?.agentId ?? "", parked: store.parked((x) => x.mission === KEY).map((x) => x.agentId), held: store.held((x) => x.mission === KEY).map((x) => x.agentId) });
  const calls = (f: string, op: string) => loadState(f).calls.filter((c) => c.op === op);
  const edit = (f: string, change: (st: FakeState) => void): void => { const st = loadState(f); change(st); writeFileSync(f, JSON.stringify(st)); };
  /** the live leads of the mission: how many at home, how many on B */
  const leads = () => { const of = (f: string) => loadState(f).agents.filter((a) => !a.archivedAt && a.labels.role === "lead" && a.labels.mission === "far").length; return { home: of(homeState), b: of(bState) }; };
  const idle = (): void => { edit(bState, (st) => { for (const a of st.agents) a.status = "idle"; }); };
  /** a lead on B at rest; gives its id */
  const startB = async (): Promise<string> => { expect((await run("start", KEY, "--host", "hostb")).code).toBe(0); idle(); return loadState(bState).agents.at(-1)?.id ?? ""; };
  /** the live doers and reviewers of the mission on B */
  const crew = () => loadState(bState).agents.filter((a) => !a.archivedAt && a.labels.role !== "lead").map((a) => a.labels.role);
  /** the next read of B's agents waits: there says that a command got to it, go lets it on */
  const stopAtRead = () => { let go = (): void => {}, came = (): void => {}; const there = new Promise<void>((r) => { came = r; }), on = new Promise<void>((r) => { go = r; }); k.atRead = () => { came(); return on; }; return { there, go: () => { go(); } }; };
  return { projects: cfg.projects, dir, proj, led, bRepo, k, run, old, oldAs, paseoHome: cfg.paseoHome, command, crew, stopAtRead, git, store, tokens, calls, edit, leads, idle, startB, homeState, bState, end: () => rmSync(dir, { recursive: true, force: true }) };
}
type World = Awaited<ReturnType<typeof world>>;
const inWorld = (f: (w: World) => Promise<void>, worktrees = false) => async (): Promise<void> => { const w = await world(worktrees); try { await f(w); } finally { w.end(); } };
const HERE = ["start", KEY, "--host", "here"];

for (const core of ["command", "old"]) test(`${core}: retire at home keeps another project's schedules with the same slug`, inWorld(async w => {
  const delta = join(w.proj, "delta");
  w.git(w.dir, "clone", "-q", w.proj, delta);
  w.projects.delta = delta;
  const run = core === "command" ? w.run : w.old;
  expect((await run("start", "delta/far")).code).toBe(0);
  const other = loadState(w.homeState);
  expect((await run("start", KEY)).code).toBe(0);
  const rows = [w.proj, delta, undefined].map((cwd, i) => ({ id: "night" + i, name: "m: far · nightly", status: "active",
    cadence: { type: "every", everyMs: 60_000 }, target: { type: "new-agent", config: { provider: "claude", cwd } } }));
  const lead = loadState(w.homeState).agents.find(a => a.labels.project === "gamma")!;
  const aimed = (id: string, type: string, agentId: string, name: string | null) => ({ ...rows[0], id, name, target: { type, agentId } });
  const extras = [aimed("own", "self", lead.id, null), aimed("check", "agent", lead.id, "review"),
    aimed("other", "agent", other.agents[0]!.id, "m: far · nightly"), aimed("prefix", "self", lead.id + "-other", "m: far · nightly")];
  const schedules = await portOn({ scheduleList: async () => ({ schedules: [...rows, ...extras], error: null }) }).schedules();
  w.edit(w.homeState, st => {
    st.schedules = schedules;
    for (const a of st.agents) if (a.labels.project === "gamma") a.status = "idle";
  });
  expect((await run("retire", KEY)).code).toBe(0);
  const now = loadState(w.homeState);
  expect(now.agents[0]).toEqual(other.agents[0]);
  expect(now.workspaces[0]).toEqual(other.workspaces[0]);
  expect(now.schedules.filter(s => s.status === "paused").map(s => s.id)).toEqual(["night0", "own", "check"]);
  expect(now.schedules.filter(s => s.status === "active").map(s => s.id)).toEqual(["night1", "night2", "other", "prefix"]);
}));

for (const core of ["command", "old"]) test(`${core}: retire leaves out a completed schedule and pauses the active one`, inWorld(async w => {
  const run = core === "command" ? w.run : w.old;
  expect((await run("start", KEY)).code).toBe(0);
  const lead = loadState(w.homeState).agents.find(a => a.labels.project === "gamma")!;
  const row = (id: string, status: string) => ({ id, name: "m: far · nightly", status,
    cadence: { type: "every", everyMs: 60_000 }, target: { type: "self", agentId: lead.id }, nextRunAt: status === "active" ? NOW + 60_000 : null });
  const schedules = await portOn({ scheduleList: async () => ({ schedules: [row("done1", "completed"), row("act1", "active")], error: null }) }).schedules();
  w.edit(w.homeState, st => {
    st.schedules = schedules;
    for (const a of st.agents) if (a.labels.project === "gamma") a.status = "idle";
  });
  expect((await run("retire", KEY)).code).toBe(0);
  const now = loadState(w.homeState);
  expect(now.agents.find(a => a.id === lead.id)!.archivedAt).not.toBeNull();
  expect(now.schedules.map(s => [s.id, s.status])).toEqual([["done1", "completed"], ["act1", "paused"]]);
}));

// the lock: a start on a host makes the token before its lead runs, so a retire beside it took the token of a lead that
// was being made, and called it gone
test("retire beside a start on a host: it waits, says so, changes nothing, and the lead keeps its token", inWorld(async (w) => {
  let go = (): void => {};
  w.k.hold = new Promise<void>((r) => { go = r; });
  const there = new Promise<void>((r) => { w.k.atRun = r; }), started = w.run("start", KEY, "--host", "hostb");
  await there;
  const r = await w.run("retire", KEY);
  expect(r).toEqual({ code: 1, out: `mission: another command starts, moves, messages or retires ${KEY} now: retire waits for it, 5 s at most\n`
    + `mission: ${KEY} is still being started, moved, messaged or retired by another command. Nothing was retired. Run it again in a minute: mission retire ${KEY}\n` });
  go(); w.k.hold = null;
  expect((await started).code).toBe(0); w.idle();
  expect(w.tokens().leads).not.toBe("");
  expect((await w.run(...HERE)).code).toBe(1);
  expect(w.leads()).toEqual({ home: 0, b: 1 });
}), 20_000);

test("the app's retire beside a start on a host: it waits, then sees that lead, and frees and writes nothing", inWorld(async (w) => {
  const at = w.stopAtRead(), started = w.run("start", KEY, "--host", "hostb");
  await at.there;
  // nothing on this machine names that lead yet
  expect(w.tokens()).toEqual({ leads: "", parked: [], held: [] });
  const retired = w.old("retire", KEY);
  await Bun.sleep(300); at.go();
  expect((await started).code).toBe(0);
  const id = w.tokens().leads, r = await retired;
  expect(id).not.toBe("");
  expect(r.code).toBe(1);
  expect(r.out).toContain("This command does not reach that host: run mission retire " + KEY);
  expect(readFileSync(join(w.led, "gamma", "far.jsonl"), "utf8")).not.toMatch(/"text":"retired: |"kind":"free"/);
  expect(w.leads()).toEqual({ home: 0, b: 1 });
}), 20_000);

test("retire goes on when the lock comes free in its 5 s", inWorld(async (w) => {
  await w.startB();
  const free = await tryFlock(join(w.led, "gamma", ".far.lock"), 0);
  if (free === "busy") throw new Error("the lock of a mission at rest is taken");
  setTimeout(() => void free(), 700);
  const r = await w.run("retire", KEY);
  expect(r.code).toBe(0);
  expect(r.out).toContain("retire waits for it, 5 s at most");
  expect(r.out).toContain(`retired ${KEY}`);
  expect(w.leads()).toEqual({ home: 0, b: 0 });
}), 20_000);

test("a retire with nothing beside it does not say it waits, and lets go of the lock", inWorld(async (w) => {
  await w.startB();
  const r = await w.run("retire", KEY);
  expect(r.code).toBe(0);
  expect(r.out).not.toContain("waits for it");
  expect((await w.run(...HERE)).code).toBe(0);
  expect(w.leads()).toEqual({ home: 1, b: 0 });
}));

// the crew: a doer or a reviewer that starts on B holds the lock before its place is on disk, so a retire that looked for
// the place alone went on beside it, and the doer came to a mission with no lead
for (const [hand, argv] of [["doer", ["doer", "start", KEY, "build it"]], ["reviewer", ["doer", "start", KEY, "review leg build", "--reviewer"]]] as const) {
  test(`retire beside the start of a ${hand} on a host: it changes nothing; the next retire takes the lead and the ${hand}`, inWorld(async (w) => {
    const lead = await w.startB(), at = w.stopAtRead(), started = w.command([...argv], lead);
    await at.there;
    const r = await w.run("retire", KEY);
    at.go();
    const s = await started;
    expect(r.out).toContain("Nothing was retired.");
    expect(s).toMatchObject({ code: 0 });
    expect([w.leads(), w.crew()]).toEqual([{ home: 0, b: 1 }, [hand]]);
    w.idle();
    expect((await w.run("retire", KEY)).code).toBe(0);
    expect([w.leads(), w.crew()]).toEqual([{ home: 0, b: 0 }, []]);
    expect(existsSync(join(w.led, "gamma", hand === "doer" ? ".far.crew" : ".far.reviewer"))).toBe(false);
  }), 20_000);
}

// parked first: Mission keeps the lead of a host until it knows that it is gone. start refuses while one is kept
test("retire: B's list of agents fails after its link opened: the lead is kept, no second one starts, and the next retire archives it", inWorld(async (w) => {
  const id = await w.startB();
  w.k.bAgentsFail = true;
  // no answer is no word that the lead is gone: the ledger does not get a line
  const file = join(w.led, "gamma", "far.jsonl"), before = readFileSync(file, "utf8");
  const r = await w.run("retire", KEY);
  expect(readFileSync(file, "utf8")).toBe(before);
  expect(r.code).toBe(1);
  expect(r.out).not.toContain("was not there to archive");
  expect(r.out).not.toContain("--accept-late-risk");
  expect(r.out).toContain(`the lead on host hostb (${id.slice(0, 7)}) was not archived: that host did not answer`);
  expect(w.tokens()).toEqual({ leads: "", parked: [id], held: [] });
  w.k.bAgentsFail = false;
  expect((await w.run(...HERE)).code).toBe(1);
  expect(w.leads()).toEqual({ home: 0, b: 1 });
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect(w.tokens()).toEqual({ leads: "", parked: [], held: [] });
  expect((await w.run(...HERE)).code).toBe(0);
  expect(w.leads()).toEqual({ home: 1, b: 0 });
}));

test("retire: a step that fails after the token went leaves the lead kept, and the next retire archives it", inWorld(async (w) => {
  const id = await w.startB();
  w.k.plansFail = true;
  expect((await w.run("retire", KEY)).code).toBe(1);
  expect(w.tokens()).toEqual({ leads: "", parked: [id], held: [] });
  w.k.plansFail = false;
  expect((await w.run(...HERE)).code).toBe(1);
  expect(w.leads()).toEqual({ home: 0, b: 1 });
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect(w.leads()).toEqual({ home: 0, b: 0 });
  expect(w.tokens()).toEqual({ leads: "", parked: [], held: [] });
}));

test("retire: the link of B does not open: the lead is kept, as before", inWorld(async (w) => {
  const id = await w.startB();
  w.k.bDown = true;
  expect((await w.run("retire", KEY)).code).toBe(1);
  expect(w.tokens().parked).toEqual([id]);
  expect((await w.run(...HERE)).code).toBe(1);
  expect(w.leads()).toEqual({ home: 0, b: 1 });
}));

const risk = "--accept-late-risk";
for (const flag of [[], [risk]]) {
  test(`late risk: an idle mirror cannot hide a running lead beside home with ${flag[0] ?? "no flag"}`, inWorld(async (w) => {
    const id = await w.startB();
    expect((await w.command(["claim", KEY, "a.ts"], id)).code).toBe(0);
    w.edit(w.homeState, (st) => { st.agents.push(...loadState(w.bState).agents); });
    w.edit(w.bState, (st) => { for (const a of st.agents) a.status = "running"; });
    w.k.bDown = w.k.beside = true;
    const file = join(w.led, "gamma/far.jsonl"), before = readFileSync(file, "utf8");
    const r = await w.run("retire", KEY, ...flag);
    expect(r.code).toBe(1);
    expect(r.out).not.toContain("retired " + KEY);
    expect(r.out).toContain("a connected daemon identifies itself as host hostb. Nothing was retired.");
    expect(r.out).not.toContain(risk);
    expect(readFileSync(file, "utf8") === before).toBe(true);
    expect(w.tokens()).toEqual({ leads: id, parked: [], held: [] });
    expect(w.calls(w.homeState, "archive")).toEqual([]);
    expect(w.calls(w.bState, "archive")).toEqual([]);
  }));

  test(`late risk: a connected target with an empty roster refuses ${flag[0] ?? "no flag"}`, inWorld(async (w) => {
    const id = await w.startB();
    w.edit(w.bState, (st) => { st.agents = []; });
    w.k.bDown = w.k.beside = true;
    const r = await w.run("retire", KEY, ...flag);
    expect(r.code).toBe(1);
    expect(r.out).toContain("connected daemon");
    expect(r.out).not.toContain(risk);
    expect(w.tokens().leads).toBe(id);
  }));
}

test("late risk: a running mirror still vetoes release when no local daemon identifies as the host", inWorld(async (w) => {
  const id = await w.startB();
  w.edit(w.homeState, (st) => { st.agents.push(...loadState(w.bState).agents.map((a) => ({ ...a, status: "running" }))); });
  w.k.bDown = true;
  const r = await w.run("retire", KEY, risk);
  expect(r.code).toBe(1);
  expect(r.out).toContain("is running");
  expect(w.tokens().leads).toBe(id);
}));

test("retire: a working route beside home still checks the running lead and archives it once idle", inWorld(async (w) => {
  const id = await w.startB();
  w.k.beside = true;
  w.edit(w.bState, (st) => { for (const a of st.agents) a.status = "running"; });
  expect((await w.run("retire", KEY)).out).toContain("is running");
  expect(w.tokens().leads).toBe(id);
  w.idle();
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect(w.calls(w.bState, "archive")).toHaveLength(1);
}));

test("late risk: a failed route frees only on a fresh try, and the lead that comes back stays retired", inWorld(async (w) => {
  const id = await w.startB();
  expect(await w.command(["doer", "start", KEY, "build it"], id)).toMatchObject({ code: 0 });
  w.idle();
  const doer = loadState(w.bState).agents.find((a) => a.labels.role === "doer")?.id;
  w.k.bDown = true;
  const refused = await w.run("retire", KEY);
  expect(refused.code).toBe(1);
  expect(refused.out).toContain("that host did not answer");
  expect(refused.out.trimEnd()).toEndWith(`(start refuses until then). If the machine is gone for good: mission retire ${KEY} ${risk}. The old lead and its doers may still work there when the machine comes back.`);
  const tries = w.k.tries;
  const r = await w.run("retire", KEY, risk);
  expect(r.code).toBe(0);
  expect(w.k.tries).toBeGreaterThan(tries);
  expect(r.out.indexOf("may still work there")).toBeGreaterThanOrEqual(0);
  expect(r.out.indexOf("may still work there")).toBeLessThan(r.out.indexOf("retired " + KEY));
  expect(w.tokens()).toEqual({ leads: "", held: [], parked: [] });
  expect(w.calls(w.bState, "archive")).toEqual([]);
  const notes = readFileSync(join(w.led, "gamma/far.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const note = notes.find((one) => one.text?.includes(risk));
  expect(note).toMatchObject({ by: "human", t: "2026-12-15T10:00:00Z", host: "srv-b", lead: id, crew: [doer] });

  expect((await w.run(...HERE)).code).toBe(0);
  // Another mission opens B, so its old lead is in the joined roster again.
  writeFileSync(join(w.led, ".hosts-offline.json"), "{}");
  w.k.bDown = false;
  w.store.park({ mission: "gamma/other", agentId: "other", serverId: "srv-b" });
  const reads = w.k.reads;
  expect((await w.run("send", KEY, "still here")).code).toBe(0);
  expect(w.k.reads).toBeGreaterThan(reads);
  expect(w.calls(w.bState, "send")).toEqual([]);
  expect(w.calls(w.homeState, "send")).toHaveLength(1);
  expect((await w.run(...HERE)).code).toBe(1);
  expect(w.leads()).toEqual({ home: 1, b: 1 });
  // The home daemon can also mirror the old lead to the server core.
  w.edit(w.homeState, (st) => { st.agents.push(...loadState(w.bState).agents); });
  expect((await w.old("send", KEY, "only the new lead")).code).toBe(0);
  expect(w.calls(w.homeState, "send").at(-1)?.to).not.toBe(id);
}));

for (const core of ["app", "server"]) test(`late risk: a leftover agent record grants no writes in the ${core} core`, inWorld(async (w) => {
  const id = await w.startB();
  w.k.bDown = true;
  expect((await w.run("retire", KEY, risk)).code).toBe(0);
  expect((await w.run(...HERE)).code).toBe(0);
  const current = loadState(w.homeState).agents.find((a) => a.labels.role === "lead")!.id;
  expect(current).not.toBe(id);
  const agents = join(w.paseoHome, "agents", "local"), file = join(w.led, "gamma/far.jsonl");
  mkdirSync(agents, { recursive: true });
  for (const agent of [id, current]) writeFileSync(join(agents, agent + ".json"), JSON.stringify({
    id: agent, labels: { role: "lead", project: "gamma", mission: "far" }, metadata: { mission: { key: KEY } },
  }));
  const claim = (agent: string) => core === "app" ? w.command(["claim", KEY, "a.ts"], "", agent) : w.oldAs(agent, "claim", KEY, "a.ts");
  const before = readFileSync(file, "utf8"), r = await claim(id);
  expect(r.code).toBe(1);
  expect(r.out).toContain("left behind");
  // Send resolves the sender from its record without passing the level gate for a claim.
  const send = ["send", KEY, "check the replacement"];
  const mail = core === "app" ? await w.command(send, "", id) : await w.oldAs(id, ...send);
  expect(mail.code).toBe(1);
  expect(mail.out).toContain("left behind");
  expect(w.calls(w.homeState, "send")).toEqual([]);
  expect(readFileSync(file, "utf8") === before).toBe(true);
  expect((await claim(current)).code).toBe(0);
}));

test("late risk: a home mirror cannot archive the missing machine's lead or crew", inWorld(async (w) => {
  const id = await w.startB();
  expect((await w.command(["doer", "start", KEY, "build it"], id)).code).toBe(0);
  w.idle();
  w.edit(w.homeState, (st) => { st.agents.push(...loadState(w.bState).agents); });
  w.k.bDown = true;
  expect((await w.run("retire", KEY, risk)).code).toBe(0);
  expect(w.calls(w.homeState, "archive")).toEqual([]);
  expect(w.calls(w.bState, "archive")).toEqual([]);
}));

test("late risk: B opens but does not list, so retire refuses; once B lists, the flag archives normally", inWorld(async (w) => {
  const id = await w.startB();
  w.k.bAgentsFail = true;
  const r = await w.run("retire", KEY, risk);
  expect(r.code).toBe(1);
  expect(r.out).toContain("answered but did not list its agents");
  expect(w.tokens().parked).toEqual([id]);
  w.k.bAgentsFail = false;
  expect((await w.run("retire", KEY, risk)).code).toBe(0);
  expect(w.leads().b).toBe(0);
}));

test("late risk: a shared label cannot identify the offline machine, an explicit server id can", inWorld(async (w) => {
  const id = await w.startB(), file = join(w.dir, "config.json");
  w.k.bDown = w.k.sameLabel = true;
  writeFileSync(file, JSON.stringify({ hosts: { hostb: {} } }));
  const r = await w.run("retire", KEY, risk);
  expect(r.code).toBe(1);
  expect(r.out).toContain("exactly one");
  expect(w.tokens().parked).toEqual([id]);
  writeFileSync(file, JSON.stringify({ hosts: { hostb: { serverId: "srv-b" } } }));
  expect((await w.run("retire", KEY, risk)).code).toBe(0);
}));

test("late risk: a disabled link or a missing config entry proves nothing", inWorld(async (w) => {
  const id = await w.startB();
  w.k.bDown = true;
  w.k.enabled = false;
  expect((await w.run("retire", KEY, risk)).code).toBe(1);
  w.k.enabled = true;
  writeFileSync(join(w.dir, "config.json"), "{}");
  expect((await w.run("retire", KEY, risk)).code).toBe(1);
  expect(w.tokens().parked).toEqual([id]);
}));

test("retire: the archive on B fails: the lead is kept", inWorld(async (w) => {
  const id = await w.startB();
  w.edit(w.bState, (st) => { st.fail = { archive: "no" }; });
  const r = await w.run("retire", KEY);
  expect(r.code).toBe(1);
  expect(r.out).toContain(`could not archive the lead on host hostb (${id.slice(0, 7)})`);
  expect(w.tokens().parked).toEqual([id]);
}));

test("retire: B answers and does not list the lead (archived there by hand): it is let go", inWorld(async (w) => {
  await w.startB();
  w.edit(w.bState, (st) => { for (const a of st.agents) a.archivedAt = "2026-12-15T09:59:00Z"; });
  const r = await w.run("retire", KEY);
  expect(r.code).toBe(0);
  expect(r.out).toContain("was not there to archive");
  expect(w.tokens()).toEqual({ leads: "", parked: [], held: [] });
}));

// a migrate killed in its cutover holds the old lead's token, before it parked that lead: no list of hosts named B then
test("retire: a lead whose token a stopped migrate holds is archived too", inWorld(async (w) => {
  const id = await w.startB();
  w.store.hold((x) => x.mission === KEY);
  expect(w.tokens()).toEqual({ leads: "", parked: [], held: [id] });
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect(w.tokens()).toEqual({ leads: "", parked: [], held: [] });
  expect(w.leads()).toEqual({ home: 0, b: 0 });
}));

test("retire: a held lead whose host does not answer is kept, and the next retire archives it", inWorld(async (w) => {
  const id = await w.startB();
  w.store.hold((x) => x.mission === KEY);
  w.k.bDown = true;
  const file = join(w.led, "gamma", "far.jsonl"), before = readFileSync(file, "utf8");
  const r = await w.run("retire", KEY);
  expect(readFileSync(file, "utf8")).toBe(before);
  expect([r.code, w.tokens()]).toEqual([1, { leads: "", parked: [id], held: [] }]);
  expect(r.out).toContain(`the lead on host hostb (${id.slice(0, 7)}) was not archived: that host did not answer`);
  expect((await w.run(...HERE)).code).toBe(1);
  w.k.bDown = false;
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect([w.leads(), w.tokens()]).toEqual([{ home: 0, b: 0 }, { leads: "", parked: [], held: [] }]);
}));

// the retire reads the leads by their labels. One that it does not find so is asked for by its id
test("retire: B did not list the lead at first and lists it at the second look: it is archived there then", inWorld(async (w) => {
  const id = await w.startB();
  w.k.bAgentsOnce = 2;
  const r = await w.run("retire", KEY);
  expect(r.code).toBe(0);
  expect(r.out).toContain(`${id}  archived`);
  expect([w.leads(), w.tokens()]).toEqual([{ home: 0, b: 0 }, { leads: "", parked: [], held: [] }]);
}));

test("retire: a lead on B whose labels changed is archived by its id, but not in the middle of a turn, nor as the lead of another mission", inWorld(async (w) => {
  const id = await w.startB(), at = (labels: Record<string, string>, status: string): void => w.edit(w.bState, (st) => { for (const a of st.agents) { a.labels = labels; a.status = status; } });
  const kept = (why: string, when: string) => `mission: the lead on host hostb (${id.slice(0, 7)}) was not archived: ${why}. Its token is taken back, so it reaches no ledger here. Mission keeps it: run mission retire ${KEY} again ${when} (start refuses until then).\n`;
  // while the lead may still be there, the ledger does not call the mission retired (that line wakes the project's chat), and its claims stay
  const retired = (): number => (readFileSync(join(w.led, "gamma", "far.jsonl"), "utf8").match(/"text":"retired: /g) ?? []).length;
  at({}, "running");
  const busy = await w.run("retire", KEY);
  expect([busy.code, w.tokens().parked]).toEqual([1, [id]]);
  expect(busy.out).toEndWith(kept("it is running there", "when its turn has ended"));
  at({ role: "lead", project: "gamma", mission: "other" }, "idle");
  const theirs = await w.run("retire", KEY);
  expect([theirs.code, w.tokens().parked]).toEqual([1, [id]]);
  expect(theirs.out).toEndWith(kept("its labels name gamma/other", "when you have archived it there by hand, or put its labels right"));
  expect(w.calls(w.bState, "archive")).toEqual([]);
  at({ role: "retired", project: "gamma", mission: "far" }, "idle");
  w.edit(w.bState, (st) => { st.fail = { archive: "no" }; });
  const failed = await w.run("retire", KEY);
  expect([failed.code, w.tokens().parked]).toEqual([1, [id]]);
  expect(failed.out).toEndWith(kept("that host could not archive it (no)", "to try it again"));
  expect(retired()).toBe(0);
  w.edit(w.bState, (st) => { delete st.fail; });
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect(retired()).toBe(1);
  expect([w.calls(w.bState, "archive").length, w.tokens()]).toEqual([1, { leads: "", parked: [], held: [] }]);
  expect((await w.run(...HERE)).code).toBe(0);
}));

// the crew of a lead on B runs there too. The list that joins all daemons leaves out a host whose read failed, and says
// nothing: so B's own list says whether its doers were looked for. Whichever reads fail, the retire that ends well took all
const CREWS = [["doer", ["doer", "start", KEY, "build it"]], ["reviewer", ["doer", "start", KEY, "review leg build", "--reviewer"]]] as const;
for (const [from, to] of [[1, 1], [1, 2], [1, 3], [1, 4], [2, 2], [2, 3], [3, 3], [2, 5]] as const)
  for (const [hand, argv] of CREWS)
    test(`retire: B's reads ${from} to ${to} of its agents fail: no ${hand} is left there by a retire that ends well`, inWorld(async (w) => {
      const lead = await w.startB();
      expect(await w.command([...argv], lead)).toMatchObject({ code: 0 });
      w.idle();
      w.k.reads = 0; w.k.readFails = (n) => n >= from && n <= to;
      const r = await w.run("retire", KEY);
      w.k.readFails = () => false;
      if (r.code !== 0) {
        expect(w.tokens().parked).toEqual([lead]);
        expect(r.out).toContain(`Mission keeps it: run mission retire ${KEY} again when hostb is back`);
        expect((await w.run(...HERE)).code).toBe(1);
        expect((await w.run("retire", KEY)).code).toBe(0);
      }
      expect([w.leads(), w.crew(), w.tokens()]).toEqual([{ home: 0, b: 0 }, [], { leads: "", parked: [], held: [] }]);
    }));

test("retire: B lists its agents at the second look: a doer that only the page and its lead name goes too", inWorld(async (w) => {
  const lead = await w.startB(), doer = "d0e20001-0000-4000-8000-000000000001";
  w.edit(w.bState, (st) => { const own = st.agents[0]; if (own) st.agents.push({ ...own, id: doer, title: "a doer", labels: { "paseo.parent-agent-id": lead } }); });
  writeFileSync(join(w.proj, "docs", "handoff", "far.md"), `# Handoff: far\nDoer: ${doer}\n`);
  w.k.reads = 0; w.k.readFails = (n) => n <= 2;
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect(loadState(w.bState).agents.filter((a) => !a.archivedAt)).toEqual([]);
}));

test("retire: the lead on B is archived and its doer is not: the lead stays parked, so the next retire reads B again", inWorld(async (w) => {
  const lead = await w.startB();
  expect(await w.command([...CREWS[0][1]], lead)).toMatchObject({ code: 0 });
  w.idle(); w.k.crewStays = true;
  const r = await w.run("retire", KEY);
  expect(r.code).toBe(1);
  const doer = loadState(w.bState).agents.find((a) => a.labels.role === "doer")?.id.slice(0, 7) ?? "";
  // the host answered: the line names it, and what a person does there
  expect(r.out).toContain(`mission: could not archive doer ${doer} on host hostb. Archive it there, then retire again: mission retire ${KEY} (start refuses until then)\n`);
  expect([w.leads(), w.crew(), w.tokens().parked]).toEqual([{ home: 0, b: 0 }, ["doer"], [lead]]);
  // start, in both cores: the lead is archived, so only its doer may run there; no word that the host must answer
  const only = `${KEY} has a lead on host hostb that is archived (${lead.slice(0, 7)}), but a doer or a reviewer of it may still run there.\n`
    + `Run mission retire ${KEY} first: it archives them there. When it says that it cannot, archive them on host hostb by hand, then retire again.\n`;
  for (const s of [await w.run(...HERE), await w.old("start", KEY)]) {
    expect(s.code).toBe(1);
    expect(s.out).toContain(only);
    expect(s.out).not.toContain("answers");
  }
  w.k.crewStays = false;
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect([w.crew(), w.tokens().parked]).toEqual([[], []]);
}));

// Mission keeps that the lead itself was archived: all that is said later is of its doers alone
test("retire: the lead on B was archived, then B goes: retire and who say that only a doer may still run there", inWorld(async (w) => {
  const lead = await w.startB(), id7 = lead.slice(0, 7), at = join(w.proj, "a.ts"), rest = `Run mission retire ${KEY} before you take its work.\n`;
  w.k.cwd = w.proj;
  expect((await w.command(["claim", KEY, "a.ts"], lead)).code).toBe(0);
  expect(await w.command([...CREWS[0][1]], lead)).toMatchObject({ code: 0 });
  w.idle(); w.k.crewStays = true;
  expect((await w.run("retire", KEY)).code).toBe(1);
  for (const name of [`@paseo-${id7}`, `@paseo-${id7}@hostb`])
    expect(await w.run("who", name)).toEqual({ code: 0, out: `${name}: archived, but parked (the lead of ${KEY}, on host hostb: a doer or a reviewer of it may still run there). ${rest}` });
  expect(await w.run("who", at)).toEqual({ code: 0, out: `a.ts: ${KEY} claims a.ts, and its lead ${id7} on host hostb is archived, but a doer or a reviewer of it may still run there. ${rest}` });
  expect(await w.run("who")).toEqual({ code: 0, out: `${"a.ts".padEnd(48)} ${KEY} lead ${id7}@hostb, archived; a doer may still run there\n` });
  w.k.crewStays = false; w.k.bDown = true;
  // each retire while B is away says it, and keeps the mark
  for (let i = 0; i < 2; i++) {
    const r = await w.run("retire", KEY);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`the lead on host hostb (${id7}) was archived, but that host did not answer, so a doer or a reviewer of the mission may still run there. Its token is taken back, so it reaches no ledger here. Mission keeps it: run mission retire ${KEY} again when hostb is back (start refuses until then).`);
    expect(r.out).not.toContain("not archived");
  }
  w.k.bDown = false;
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect([w.crew(), w.tokens().parked]).toEqual([[], []]);
}));

test("retire: B archived the lead, and its list fails after that: Mission keeps that the lead is archived", inWorld(async (w) => {
  const lead = await w.startB();
  w.k.reads = 0; w.k.readFails = (n) => n >= 2;
  expect((await w.run("retire", KEY)).code).toBe(1);
  expect(w.leads()).toEqual({ home: 0, b: 0 });
  expect((await w.run(...HERE)).out).toContain(`that is archived (${lead.slice(0, 7)})`);
  // beside it a lead that may still run there itself: start names that one
  w.store.park({ mission: KEY, agentId: "01de20001", serverId: "srv-b", name: "hostb" });
  expect((await w.run(...HERE)).out).toContain("that a retire could not archive: 01de200.");
}));

// a start that lost its answer parked the lead 90 s; this one was seen and archived, so B's list without it is proof
test("retire: a lead that a start parked is archived in its first 90 s, and its doer not: the next retire does not wait for the 90 s", inWorld(async (w) => {
  const lead = await w.startB();
  expect(await w.command([...CREWS[0][1]], lead)).toMatchObject({ code: 0 });
  w.store.park({ mission: KEY, agentId: lead, serverId: "srv-b", name: "hostb", launched: new Date(NOW).toISOString() });
  w.idle(); w.k.crewStays = true;
  expect((await w.run("retire", KEY)).code).toBe(1);
  w.k.crewStays = false; w.k.later = 1000;
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect([w.crew(), w.tokens().parked]).toEqual([[], []]);
}));

// a start whose answer was lost may still land on B: one list without the lead is no proof in the first 90 s
test("retire just after a start on B lost its answer: the lead is kept until B had time to make it", inWorld(async (w) => {
  w.k.runLost = true;
  expect((await w.run("start", KEY, "--host", "hostb")).code).toBe(1);
  w.k.runLost = false;
  const [id = ""] = w.tokens().parked;
  expect(id).not.toBe("");
  w.k.later = 30_000;
  const r = await w.run("retire", KEY);
  expect([r.code, w.tokens().parked]).toEqual([1, [id]]);
  expect(r.out).toContain(`the lead on host hostb (${id.slice(0, 7)}) was not archived: its start there lost its answer 30 s ago, so that host may still make it`);
  // it lands
  w.edit(w.bState, (st) => { st.agents.push({ id, provider: "claude", model: "", status: "idle", cwd: w.bRepo, title: `m: ${KEY}`, createdAt: "2026-12-15T10:00:40Z", updatedAt: "2026-12-15T10:00:40Z", workspaceId: st.workspaces[0]?.id ?? "", labels: { role: "lead", project: "gamma", mission: "far" }, metadata: {}, background: false, archivedAt: null } as unknown as FakeState["agents"][number]); });
  expect((await w.run(...HERE)).code).toBe(1);
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect([w.leads(), w.tokens()]).toEqual([{ home: 0, b: 0 }, { leads: "", parked: [], held: [] }]);
}));

test("retire just after a start on B lost its answer, with a token of that lead still there: the lead is kept too", inWorld(async (w) => {
  w.k.runLost = true;
  expect((await w.run("start", KEY, "--host", "hostb")).code).toBe(1);
  w.k.runLost = false;
  const [id = ""] = w.tokens().parked;
  w.store.mint({ mission: KEY, agentId: id, serverId: "srv-b", name: "hostb" });
  w.k.later = 30_000;
  expect([(await w.run("retire", KEY)).code, w.tokens()]).toEqual([1, { leads: "", parked: [id], held: [] }]);
  w.k.later = 90_000;
  expect([(await w.run("retire", KEY)).code, w.tokens()]).toEqual([0, { leads: "", parked: [], held: [] }]);
}));

test("retire 90 s after a start on B lost its answer: B does not list the lead, so it is let go", inWorld(async (w) => {
  w.k.runLost = true;
  expect((await w.run("start", KEY, "--host", "hostb")).code).toBe(1);
  w.k.runLost = false; w.k.later = 90_000;
  const r = await w.run("retire", KEY);
  expect([r.code, w.tokens()]).toEqual([0, { leads: "", parked: [], held: [] }]);
  expect(r.out).toContain("was not there to archive");
}));

// a workspace on a host is never one of the home's: not by its folder (one path on two machines), not by a tag that an old
// doctor --fix gave it. Its worktree there holds the work of the lead there
const FAR_WS = { "mission.host": "srv-b", "mission.onHost": KEY }, TAG = { key: KEY, project: "gamma", slug: "far" };

test("start --host here: a workspace on B with this machine's path is not taken, and no second lead can come", inWorld(async (w) => {
  await w.startB();
  expect((await w.run("retire", KEY)).code).toBe(0);
  // another mission has a lead on B, so B is in the reads
  expect((await w.run("start", "gamma/other", "--host", "hostb")).code).toBe(0);
  w.edit(w.bState, (st) => { for (const x of st.workspaces) if (x.name === `m: ${KEY}`) x.dir = w.proj; });
  expect((await w.run(...HERE)).code).toBe(0);
  expect(w.leads()).toEqual({ home: 1, b: 0 });
  expect(loadState(w.bState).workspaces.find((x) => x.name === `m: ${KEY}`)?.metadata).toEqual(FAR_WS);
  w.k.bDown = true;
  expect((await w.run(...HERE)).code).toBe(1);
  expect(w.leads()).toEqual({ home: 1, b: 0 });
}));

test("start --host here in a worktree: a workspace on B with the path of the worktree here is not taken", inWorld(async (w) => {
  await w.startB();
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect((await w.run("start", "gamma/other", "--host", "hostb")).code).toBe(0);
  const tree = join(w.dir, "proj.worktrees", "m-far");
  w.git(w.proj, "worktree", "add", "-q", "-b", "m-far", tree, "origin/main");
  w.edit(w.bState, (st) => { for (const x of st.workspaces) if (x.name === `m: ${KEY}`) x.dir = tree; });
  const s = await w.run(...HERE);
  expect(s.code).toBe(0);
  expect(s.out).toContain(`Made worktree ${tree} on m-far (there already)`);
  expect(w.leads()).toEqual({ home: 1, b: 0 });
  expect(loadState(w.bState).workspaces.find((x) => x.name === `m: ${KEY}`)?.metadata).toEqual(FAR_WS);
}, true));

test("retire: a workspace on B that has the mission's tag too is not archived, and its worktree stays", inWorld(async (w) => {
  await w.startB();
  w.edit(w.bState, (st) => { for (const x of st.workspaces) x.metadata.mission = TAG; });
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect(w.calls(w.bState, "ws-archive")).toEqual([]);
  expect(existsSync(loadState(w.bState).workspaces[0]?.dir ?? "")).toBe(true);
}));

// the old core (server/core: the plugin's tools and bin/run.ts) has the same lookups. Its list can hold a workspace of a
// "host" when that host is the other Paseo of this machine
test("the old core: start and retire do not take or archive a workspace on a host", inWorld(async (w) => {
  const cfg = loadConfig({ HOME: join(w.dir, "home"), MISSION_CONFIG: join(w.dir, "config.json") }), port = fakePort(w.homeState, NOW);
  const tool = async (command: string): Promise<{ text: string; isError: boolean }> => {
    const spec = TOOLS.find((x) => x.command === command);
    if (!spec) throw new Error(`no tool ${command}`);
    return runTool(spec, { mission: KEY }, "", { cfg, cwd: w.dir, now: () => NOW, check: runCheckProcess, paseo: async () => port });
  };
  for (const metadata of [{ ...FAR_WS, mission: TAG }, FAR_WS]) {
    w.edit(w.homeState, (st) => { st.agents = []; st.calls = []; st.workspaces = [{ id: "wks_far", name: `m: ${KEY}`, dir: w.proj, createdAt: "2026-12-15T09:00:00Z", background: false, archivedAt: null, metadata: { ...metadata } }]; });
    await tool("retire");
    expect(w.calls(w.homeState, "ws-archive")).toEqual([]);
    await tool("start");
    expect(w.calls(w.homeState, "run").map((c) => c.workspace === "wks_far")).toEqual([false]);
    expect(loadState(w.homeState).workspaces[0]?.metadata).toEqual(metadata);
  }
}));

// the same for a workspace with no such tag: a start there that stopped before it tagged it, or a folder opened by hand.
// The port says which daemon holds it
const onB = async (w: World, metadata: Record<string, unknown>, dir: string, name = "notes"): Promise<void> => {
  // another mission has a lead on B, so B is in the reads
  expect((await w.run("start", "gamma/other", "--host", "hostb")).code).toBe(0);
  w.idle();
  w.edit(w.bState, (st) => { st.workspaces.push({ id: "wks_b", name, dir, createdAt: "2026-12-15T09:00:00Z", background: false, archivedAt: null, metadata }); });
};
const wksB = (w: World) => loadState(w.bState).workspaces.find((x) => x.id === "wks_b");
/** the worktree of the mission here, that Paseo has no workspace of */
const treeOf = (w: World): string => { const tree = join(w.dir, "proj.worktrees", "m-far"); w.git(w.proj, "worktree", "add", "-q", "-b", "m-far", tree, "origin/main"); return tree; };

test("start --host here: a workspace on B with no host tag is not taken, by its path or its name", inWorld(async (w) => {
  await onB(w, {}, w.proj, `m: ${KEY}`);
  expect((await w.run(...HERE)).code).toBe(0);
  expect([w.leads(), wksB(w)?.metadata]).toEqual([{ home: 1, b: 0 }, {}]);
}));

test("start --host here in a worktree: a workspace on B with no host tag and the path of the worktree is not taken", inWorld(async (w) => {
  await onB(w, {}, treeOf(w));
  expect((await w.run(...HERE)).code).toBe(0);
  expect([w.leads(), wksB(w)?.metadata]).toEqual([{ home: 1, b: 0 }, {}]);
}, true));

test("start --host here: a workspace on B with only the mission's tag is not taken", inWorld(async (w) => {
  await onB(w, { mission: TAG }, w.proj, `m: ${KEY}`);
  expect((await w.run(...HERE)).code).toBe(0);
  expect([w.leads(), w.calls(w.homeState, "run").length, wksB(w)?.metadata]).toEqual([{ home: 1, b: 0 }, 1, { mission: TAG }]);
}));

test("retire and worktree: a workspace on B with only the mission's tag is not theirs", inWorld(async (w) => {
  const tree = treeOf(w);
  await onB(w, { mission: { key: "gamma/other", project: "gamma", slug: "other" } }, tree);
  expect(await w.run("worktree", KEY)).toMatchObject({ code: 0 });
  w.edit(w.bState, (st) => { for (const x of st.workspaces) if (x.id === "wks_b") x.metadata = { mission: TAG }; });
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect(w.calls(w.bState, "ws-archive")).toEqual([]);
  expect(wksB(w)?.archivedAt).toBe(null);
}, true));

// a workspace on a host in the home's own list: that host is the other Paseo of this machine. Its tag says it, in both cores
for (const core of ["run", "old"] as const) {
  const far = (w: World, metadata: Record<string, unknown>, dir: string): void => w.edit(w.homeState, (st) => { st.workspaces = [{ id: "wks_far", name: "notes", dir, createdAt: "2026-12-15T09:00:00Z", background: false, archivedAt: null, metadata }]; });
  const ranIn = (w: World) => w.calls(w.homeState, "run").map((c) => c.workspace);
  test(`${core}: start in a worktree does not take the workspace of a host with the path of that worktree`, inWorld(async (w) => {
    far(w, FAR_WS, treeOf(w));
    expect(await w[core]("start", KEY)).toMatchObject({ code: 0 });
    expect(ranIn(w)).not.toEqual(["wks_far"]);
    expect(loadState(w.homeState).workspaces[0]?.metadata).toEqual(FAR_WS);
  }, true));
  test(`${core}: worktree does not read the mission of a workspace of a host`, inWorld(async (w) => {
    far(w, { ...FAR_WS, mission: { key: "gamma/other", project: "gamma", slug: "other" } }, treeOf(w));
    expect(await w[core]("worktree", KEY)).toMatchObject({ code: 0 });
  }, true));
  test(`${core}: start and retire do not take the workspace of a host that has the mission's tag too`, inWorld(async (w) => {
    far(w, { ...FAR_WS, mission: TAG }, w.proj);
    expect(await w[core]("start", KEY)).toMatchObject({ code: 0 });
    expect(ranIn(w)).not.toContain("wks_far");
    w.edit(w.homeState, (st) => { for (const a of st.agents) a.status = "idle"; });
    expect(await w[core]("retire", KEY)).toMatchObject({ code: 0 });
    expect(loadState(w.homeState).workspaces.find((x) => x.id === "wks_far")).toMatchObject({ archivedAt: null, metadata: { ...FAR_WS, mission: TAG } });
  }));
  test(`${core}: start does not take the workspace of a host by its name`, inWorld(async (w) => {
    far(w, FAR_WS, w.proj);
    w.edit(w.homeState, (st) => { for (const x of st.workspaces) x.name = `m: ${KEY}`; });
    expect(await w[core]("start", KEY)).toMatchObject({ code: 0 });
    expect(ranIn(w)).not.toContain("wks_far");
    expect(loadState(w.homeState).workspaces[0]?.metadata).toEqual(FAR_WS);
  }));
}

// a doer goes to the workspace of its mission; from before the tags, the one its lead sits in
for (const [where, metadata] of [["in the home's list, with a host tag", FAR_WS], ["on B, with no tag", {}]] as const)
  test(`doer start here does not go to the workspace of a lead ${where}`, inWorld(async (w) => {
    if (where.startsWith("on B")) await onB(w, metadata, w.proj);
    const file = where.startsWith("on B") ? w.bState : w.homeState, id = where.startsWith("on B") ? "wks_b" : "wks_far";
    w.edit(file, (st) => {
      if (id === "wks_far") st.workspaces = [{ id, name: "notes", dir: w.proj, createdAt: "2026-12-15T09:00:00Z", background: false, archivedAt: null, metadata }];
      st.agents.push({ id: "1a7e1ead", title: "a lead", status: "idle", cwd: w.proj, createdAt: "2026-12-15T09:00:00Z", workspaceId: id, labels: { role: "lead", project: "gamma", mission: "far" }, metadata: {}, background: false, archivedAt: null });
    });
    expect(await w.run("doer", "start", KEY, "build it")).toMatchObject({ code: 0 });
    expect([...w.calls(w.homeState, "run"), ...w.calls(w.bState, "run")].filter((c) => c.workspace === id)).toEqual([]);
    expect(loadState(file).workspaces.find((x) => x.id === id)?.metadata).toEqual(metadata);
  }));
// who: a lead on a host has two names, <id7>@<host> as a ledger names it and <id7>, and neither may read as free
test("who: the lead on B is live by both its names, also when this machine has a record of it", inWorld(async (w) => {
  const id = await w.startB(), id7 = id.slice(0, 7);
  const short = { code: 0, out: `@paseo-${id7}: live (the lead of ${KEY}, on host hostb). Ask it before you take its work.\n` };
  const long = { code: 0, out: `@paseo-${id7}@hostb: live (the lead of ${KEY}, on another host). Ask it before you take its work.\n` };
  expect(await w.run("who", `@paseo-${id7}`)).toEqual(short);
  expect(await w.run("who", `@paseo-${id7}@hostb`)).toEqual(long);
  // a move of it that stopped half way holds its token: the lead may still run there
  w.store.hold((x) => x.mission === KEY);
  expect(await w.run("who", `@paseo-${id7}`)).toEqual(short);
  expect(await w.run("who", `@paseo-${id7}@hostb`)).toEqual(long);
  w.store.release((x) => x.mission === KEY);
  // the host is the other Paseo of this machine: its agent files are here too
  const rec = join(w.dir, "home", ".paseo", "agents", "proj");
  mkdirSync(rec, { recursive: true });
  writeFileSync(join(rec, `${id}.json`), JSON.stringify({ id, title: `m: ${KEY}`, archivedAt: null, labels: { role: "lead", project: "gamma", mission: "far" } }));
  expect(await w.run("who", `@paseo-${id7}@hostb`)).toEqual(long);
  // a name that no token and no record has stays as it was
  expect(await w.run("who", "@paseo-fffffff")).toEqual({ code: 1, out: "" });
  expect((await w.run("who", "@paseo-fffffff@hostb")).out).toContain("no lead on another host has this name now");
}));

test("who: a lead on B that a retire could not archive is parked by both its names, never free", inWorld(async (w) => {
  const id = await w.startB(), id7 = id.slice(0, 7);
  w.k.bDown = true;
  await w.run("retire", KEY);
  expect(w.tokens()).toEqual({ leads: "", parked: [id], held: [] });
  for (const name of [`@paseo-${id7}`, `@paseo-${id7}@hostb`])
    expect(await w.run("who", name)).toEqual({ code: 0, out: `${name}: parked (the lead of ${KEY}, on host hostb, that a retire could not archive: it may still run there). Run mission retire ${KEY} when that host answers, before you take its work.\n` });
  // that retire frees both names
  w.k.bDown = false;
  expect((await w.run("retire", KEY)).code).toBe(0);
  expect((await w.run("who", `@paseo-${id7}@hostb`)).out).toContain("no lead on another host has this name now");
}));

// who <file>: the claims of a mission whose lead is on a host. A retire that stopped after it parked the lead leaves them
// in the ledger, so the file is not called free; the claim itself holds nobody, or it would for good
test("who: a file claimed by a mission whose lead is parked names that lead, and another mission can still claim it", inWorld(async (w) => {
  const lead = await w.startB(), id7 = lead.slice(0, 7), at = join(w.proj, "a.ts");
  // the mission that asks: its lead is here, by its agent file
  const rec = join(w.dir, "home", ".paseo", "agents", "proj");
  mkdirSync(rec, { recursive: true });
  writeFileSync(join(rec, "07e20001.json"), JSON.stringify({ id: "07e20001", title: "m: gamma/other", archivedAt: null, labels: { role: "lead", project: "gamma", mission: "other" } }));
  w.k.cwd = w.proj;
  expect((await w.command(["claim", KEY, "a.ts"], lead)).code).toBe(0);
  const live = `a.ts: ${KEY} claims a.ts (lead ${id7}@hostb, live). Ask it: mission send ${KEY} "..."\n`;
  expect(await w.run("who", at)).toEqual({ code: 0, out: live });
  // a move that stopped half way holds the token of the lead: it may still run there
  w.store.hold((x) => x.mission === KEY);
  expect(await w.run("who", at)).toEqual({ code: 0, out: live });
  const held = await w.run("claim", "gamma/other", "a.ts");
  expect(held.code).toBe(1);
  expect(held.out).toContain(`a.ts: ${KEY} claims a.ts (lead ${id7}@hostb, live).`);
  w.store.release((x) => x.mission === KEY);
  w.k.plansFail = true;
  expect((await w.run("retire", KEY)).code).toBe(1);
  expect(w.tokens().parked).toEqual([lead]);
  expect(await w.run("who", at)).toEqual({ code: 0, out: `a.ts: ${KEY} claims a.ts, and its lead ${id7} is parked on host hostb: it may still run there. Run mission retire ${KEY} when that host answers, before you take its work.\n` });
  expect(await w.run("who")).toEqual({ code: 0, out: `${"a.ts".padEnd(48)} ${KEY} lead ${id7}@hostb, parked\n` });
  const took = await w.run("claim", "gamma/other", "a.ts");
  expect(took.code).toBe(0);
  expect(took.out).toContain(`${KEY}, which has no lead`);
}));

// doctor: the workspace of a lead on a host names its mission in mission.onHost. The tag of this machine is not missing
// there, and its worktree holds the work of the lead there: no tag by --fix, no advice to archive it
const writes = (w: World): unknown[] => ["ws-meta", "ws-title", "agent-meta", "ws-archive"].flatMap((op) => w.calls(w.bState, op));
test("doctor: a lead on B and its workspace there are ok, and --fix writes nothing", inWorld(async (w) => {
  await w.startB();
  const before = writes(w), ok = { code: 0, out: "mission doctor: ok, each mission has one lead and one workspace\n" };
  expect(await w.run("doctor")).toEqual(ok);
  expect(await w.run("doctor", "--fix")).toEqual({ code: 0, out: `${ok.out}after the fix:\n${ok.out}` });
  expect(await audit(fakePort(w.bState, NOW), true)).toEqual([]);
  expect(writes(w)).toEqual(before);
  expect(loadState(w.bState).workspaces[0]?.metadata).toEqual(FAR_WS);
}));

test("doctor: the workspace that a retired lead left on B is no workspace to archive", inWorld(async (w) => {
  await w.startB();
  expect((await w.run("retire", KEY)).code).toBe(0);
  // another mission has a lead on B, so B is in the reads
  expect((await w.run("start", "gamma/other", "--host", "hostb")).code).toBe(0);
  expect((await w.run("doctor")).out).toBe("mission doctor: ok, each mission has one lead and one workspace\n");
  expect(await audit(fakePort(w.bState, NOW), false)).toEqual([]);
}));

test("doctor: two workspaces of one mission on B are a conflict that names the one to keep, and archives nothing", inWorld(async (w) => {
  await w.startB();
  const twin = (createdAt: string): void => w.edit(w.bState, (st) => { const own = st.workspaces[0]; if (own) st.workspaces = [own, { ...own, id: "wks_twin", createdAt, metadata: { ...FAR_WS } }]; });
  twin("2026-12-15T09:00:00Z");
  const own = loadState(w.bState).workspaces[0]?.id.slice(-6) ?? "", before = writes(w);
  const row = (keep: string, why: string) => ({ level: "conflict", key: KEY, what: `2 workspaces on host srv-b: "m: ${KEY}" (${own}), "m: ${KEY}" (twin)`,
    use: `use "m: ${KEY}" (${keep}) (${why}); the others may hold work on that host: look there before you remove one` });
  const d = await w.run("doctor", "--fix");
  expect(d.code).toBe(1);
  expect(d.out).toContain(`CONFLICT ${KEY}`);
  expect(d.out).toContain(row(own, "its lead sits there").what);
  expect(d.out).toContain(row(own, "its lead sits there").use);
  expect(d.out).not.toContain("paseo workspace archive");
  expect(await audit(fakePort(w.bState, NOW), true)).toEqual([row(own, "its lead sits there")]);
  // no lead: the oldest
  w.edit(w.bState, (st) => { st.agents = []; });
  expect(await audit(fakePort(w.bState, NOW), true)).toEqual([row("twin", "the oldest")]);
  expect(writes(w)).toEqual(before);
  // on two hosts it is one each
  w.edit(w.bState, (st) => { for (const x of st.workspaces) if (x.id === "wks_twin") x.metadata["mission.host"] = "srv-c"; });
  expect(await audit(fakePort(w.bState, NOW), true)).toEqual([]);
}));

test("doctor: a workspace on B with this machine's tag too is a warning, not one to archive", inWorld(async (w) => {
  await w.startB();
  w.edit(w.bState, (st) => { for (const x of st.workspaces) x.metadata.mission = TAG; });
  // a workspace here with the same tag is the only one of this machine
  w.edit(w.homeState, (st) => { st.workspaces = [{ id: "wks_home", name: `m: ${KEY}`, dir: w.proj, createdAt: "2026-12-15T09:00:00Z", background: false, archivedAt: null, metadata: { mission: TAG } }]; });
  const before = writes(w), d = await w.run("doctor", "--fix"), own = loadState(w.bState).workspaces[0]?.id.slice(-6) ?? "";
  const row = { level: "warn", key: KEY, what: `"m: ${KEY}" (${own}) on host srv-b also has the mission tag of this machine (an old mission doctor --fix)`, use: "leave it: its worktree there holds the lead's work; do not archive it from here" };
  expect(d.out).toContain(row.what);
  expect(d.out).toContain(row.use);
  expect(d.out).not.toContain("CONFLICT");
  expect(d.out).not.toContain("paseo workspace archive");
  expect(await audit(fakePort(w.bState, NOW), true)).toEqual([row]);
  expect(writes(w)).toEqual(before);
}));

// one on a host with both tags, in the home's own list (that host is the other Paseo of this machine), renamed there by hand
test("doctor, both cores: a workspace on a host with both tags is not renamed by --fix, nor counted with the one here", inWorld(async (w) => {
  w.edit(w.homeState, (st) => { st.workspaces = [
    { id: "wks_home", name: `m: ${KEY}`, dir: w.proj, createdAt: "2026-12-15T09:30:00Z", background: false, archivedAt: null, metadata: { mission: TAG } },
    { id: "wks_far", name: "the work there", dir: w.bRepo, createdAt: "2026-12-15T09:00:00Z", background: false, archivedAt: null, metadata: { ...FAR_WS, mission: TAG } }]; });
  const warn = `"the work there" (far) on host srv-b also has the mission tag of this machine (an old mission doctor --fix)`;
  const d = await w.run("doctor", "--fix"), old = await audit(fakePort(w.homeState, NOW), true);
  expect(d.out).toContain(warn);
  expect(d.out).not.toContain("CONFLICT");
  expect(old).toMatchObject([{ level: "warn", key: KEY, what: warn }]);
  expect(w.calls(w.homeState, "ws-title")).toEqual([]);
}));

// adopt: a chat here becomes the lead. Its workspace gets the mission, and the next lead goes there
const chatHere = (w: World, metadata: Record<string, unknown> = {}): void => w.edit(w.homeState, (st) => {
  st.workspaces.push({ id: "wks_chat", name: "a chat", dir: w.proj, createdAt: "2026-12-15T09:00:00Z", background: false, archivedAt: null, metadata });
  st.agents.push({ id: "c4a70001", title: "a chat", status: "idle", cwd: w.proj, createdAt: "2026-12-15T09:00:00Z", workspaceId: "wks_chat", labels: {}, metadata: {}, background: false, archivedAt: null });
});
const adopt = (w: World) => w.command(["adopt", KEY], "", "c4a70001");
/** the workspace that the lead's own tag names, and the mission of the chat's workspace */
const adopted = (w: World) => { const st = loadState(w.homeState); return [st.agents.find((x) => x.id === "c4a70001")?.metadata.mission?.workspace, st.workspaces.find((x) => x.id === "wks_chat")?.metadata.mission?.key]; };
const LEADS = { code: 0, out: `c4a7000 is the lead of ${KEY} (gen 1). Next: mission road ${KEY}\n` };

for (const [what, metadata] of [["the mission's tag alone", { mission: TAG }], ["the mission's tag and a host tag", { ...FAR_WS, mission: TAG }]] as const)
  test(`adopt: a workspace on B with ${what} is not taken; the chat's own gets the mission`, inWorld(async (w) => {
    await onB(w, metadata, w.proj, `m: ${KEY}`);
    chatHere(w);
    expect(await adopt(w)).toEqual(LEADS);
    expect(adopted(w)).toEqual(["wks_chat", KEY]);
    expect(wksB(w)?.metadata).toEqual(metadata);
    // the chat is the one lead, and after it the next one goes to its workspace, not to B
    expect((await w.run(...HERE)).code).toBe(1);
    w.idle();
    w.edit(w.homeState, (st) => { for (const a of st.agents) a.archivedAt = "2026-12-15T10:00:00Z"; });
    expect((await w.run(...HERE)).code).toBe(0);
    expect(w.calls(w.homeState, "run").map((c) => c.workspace)).toEqual(["wks_chat"]);
    expect(w.leads()).toEqual({ home: 1, b: 0 });
  }));

test("adopt: a chat that sits in the mission's workspace is its lead there, and nothing else is tagged", inWorld(async (w) => {
  chatHere(w, { mission: TAG });
  expect(await adopt(w)).toEqual(LEADS);
  expect(adopted(w)).toEqual(["wks_chat", KEY]);
  expect(w.calls(w.homeState, "ws-meta")).toEqual([]);
  expect(w.leads()).toEqual({ home: 1, b: 0 });
}));

test("adopt: a chat here does not become the lead while the lead is on B", inWorld(async (w) => {
  await w.startB();
  chatHere(w);
  expect((await adopt(w)).code).toBe(1);
  expect(w.leads()).toEqual({ home: 0, b: 1 });
}));

// the branch of a mission on a host (shared/branch.ts): a start there went on from origin/main, without what the last lead had pushed
// from another machine, on a branch m-far-1 when the clone there had m-far (the rehearsal of a move, 12-26)
{
  /** another machine that pushes a commit to origin's m-far; gives its sha */
  const pushed = (w: World, file = "far.txt"): string => {
    const at = join(w.dir, "elsewhere");
    if (!existsSync(at)) { spawnSync("git", ["clone", "-q", join(w.dir, "origin.git"), at]); w.git(at, "checkout", "-q", "-b", "m-far"); }
    writeFileSync(join(at, file), "x"); w.git(at, "add", "."); w.git(at, "commit", "-q", "-m", file); w.git(at, "push", "-q", "origin", "m-far");
    return w.git(at, "rev-parse", "HEAD").stdout.trim();
  };
  const treeB = (w: World): string => loadState(w.bState).workspaces.filter((x) => !x.archivedAt).at(-1)?.dir ?? "";
  const headB = (w: World): string => w.git(treeB(w), "rev-parse", "HEAD").stdout.trim();

  test("start on a host goes on from origin's m-<slug>, also when the clone there has an old one", inWorld(async (w) => {
    w.git(w.bRepo, "branch", "m-far", "origin/main");
    const sha = pushed(w), r = await w.run("start", KEY, "--host", "hostb");
    expect(r).toMatchObject({ code: 0, out: expect.stringContaining(`m-far on host hostb is at origin's ${sha.slice(0, 8)} now: 1 commit that this worktree did not have`) });
    expect(headB(w)).toBe(sha);
    expect(w.git(treeB(w), "branch", "--show-current").stdout.trim()).toBe("m-far");
  }));

  test("the next start on a host fetches the branch again; when both sides have work of their own it stops, and no lead starts", inWorld(async (w) => {
    await w.startB();
    expect((await w.run("retire", KEY)).code).toBe(0);
    const sha = pushed(w);
    await w.startB();
    expect(headB(w)).toBe(sha);
    expect((await w.run("retire", KEY)).code).toBe(0);
    writeFileSync(join(treeB(w), "mine"), "x"); w.git(treeB(w), "add", "mine"); w.git(treeB(w), "commit", "-q", "-m", "mine");
    const mine = headB(w), runs = w.calls(w.bState, "run").length;
    pushed(w, "more.txt");
    const r = await w.run("start", KEY, "--host", "hostb");
    expect(r.code).toBe(1);
    expect(r.out).toContain(`m-far went two ways on host hostb: ${treeB(w)} has 1 commit that origin does not have`);
    expect(r.out).toContain(`then: mission start ${KEY} --host hostb`);
    expect(headB(w)).toBe(mine);
    expect(w.calls(w.bState, "run").length).toBe(runs);
    expect(w.tokens()).toEqual({ leads: "", parked: [], held: [] });
  }));

  test("m-<slug> is checked out elsewhere on the host: the worktree on m-<slug>-1 goes again, and the start names the folder", inWorld(async (w) => {
    w.git(w.bRepo, "checkout", "-q", "-b", "m-far");
    const r = await w.run("start", KEY, "--host", "hostb");
    expect(r.code).toBe(1);
    expect(r.out).toContain(`m-far is taken on host hostb: ${w.bRepo} has it, so Paseo made m-far-1. That worktree is gone again.`);
    expect(r.out).toContain(`git -C '${w.bRepo}' switch main, then: mission start ${KEY} --host hostb`);
    expect(w.git(w.bRepo, "branch", "--list", "m-far-1").stdout).toBe("");
    expect(treeB(w)).toBe("");
    expect(w.leads()).toEqual({ home: 0, b: 0 });
    expect(w.tokens()).toEqual({ leads: "", parked: [], held: [] });
    // the branch is free again: the same start goes
    w.git(w.bRepo, "switch", "-q", "main");
    expect((await w.run("start", KEY, "--host", "hostb")).code).toBe(0);
  }));

  test("back here from a host: a worktree here too, at what the lead there pushed; a start that stops leaves the ledger as it was", inWorld(async (w) => {
    await w.startB();
    expect((await w.run("retire", KEY)).code).toBe(0);
    const sha = pushed(w), ledger = () => readFileSync(join(w.led, "gamma", "far.jsonl"), "utf8"), was = ledger();
    w.git(w.proj, "checkout", "-q", "-b", "m-far", "origin/main");
    const no = await w.run(...HERE);
    expect(no.code).toBe(1);
    expect(no.out).toContain(`m-far is taken: ${w.proj} has it, so Paseo made m-far-1.`);
    expect(ledger()).toBe(was);
    w.git(w.proj, "switch", "-q", "main");
    expect((await w.run(...HERE)).code).toBe(0);
    const here = loadState(w.homeState).workspaces.filter((x) => !x.archivedAt).at(-1)?.dir ?? "";
    expect(here).toEndWith("/m-far");
    expect(w.git(here, "rev-parse", "HEAD").stdout.trim()).toBe(sha);
    expect(ledger()).toContain('"text":"host: here"');
  }));
}

for (const core of ["run", "old", "linked"] as const) test(core + ": a retired mission keeps notes without moving legs until start", inWorld(async w => {
  const file = join(w.led, "gamma/far.jsonl"), meta = { t: "2026-12-14T10:00:00Z", by: "human" };
  const before = [
    { ...meta, kind: "leg", leg: "a", state: "now", text: "work" },
    { ...meta, kind: "leg", leg: "ask-b", state: "ask", text: "Pick?" },
    { ...meta, by: "paseo-d", kind: "leg", leg: "c", state: "now", text: "build c", worker: "d1", owner: "paseo-d", task: "build c", review: "building" },
    { ...meta, kind: "leg", leg: "c", state: "done", text: "done", worker: "d1", owner: "human", task: "build c", review: "accepted" },
    { ...meta, kind: "step", stream: "-", text: "retired: 0 open streams parked; claims freed: none" },
  ];
  writeFileSync(file, before.map(x => JSON.stringify(x) + "\n").join(""));
  const lines = () => readFileSync(file, "utf8").trim().split("\n").map(l => JSON.parse(l));
  const note = async (text: string) => expect((await w.run("note", KEY, "c", text)).code).toBe(0);
  for (const text of ["human: yes A", "decided: mission changed", "found: a fact"]) await note(text);
  expect(lines().slice(before.length).map(l => [l.kind, l.text])).toEqual([
    ["note", "human: yes A"], ["note", "decided: mission changed"], ["note", "found: a fact"],
  ]);
  if (core === "linked") await w.startB();
  else expect((await w[core]("start", KEY)).code).toBe(0);
  await note("human: try B");
  expect(lines().at(-1)).toMatchObject({ kind: "leg", leg: "c", state: "now", review: "building", worker: "d1" });
}));

const parkedStep = { t: "2026-12-14T10:00:00Z", by: "human", kind: "step", stream: "-", text: "retired: parked" };
test("old retained checkout and reporter work show a live lead, unlike notes and incoming mail", () => {
  const agent = { by: "paseo-1234567" };
  const quiet = [parkedStep, { ...agent, kind: "msg" }, { ...agent, kind: "note", text: "human: fix" },
    { by: "human", kind: "note", text: "decided: mission changed" }, { ...agent, kind: "leg", state: "now", worker: "d" }];
  expect(isParked(quiet)).toBe(true);
  for (const work of [{ kind: "leg", state: "done" }, { kind: "leg", state: "next" }, { kind: "sent" }]) {
    const live = [...quiet, { ...agent, ...work }];
    expect(isParked(live)).toBe(false);
    expect(isParked([...live, parkedStep])).toBe(true);
  }
});
for (const core of ["run", "old"] as const) for (const action of ["adopt", "reporter"])
  test(core + ": " + action + " records a restart of a parked mission", inWorld(async w => {
    const file = join(w.led, action === "adopt" ? "gamma/far.jsonl" : "gamma/reporter.jsonl");
    writeFileSync(file, JSON.stringify(parkedStep) + "\n");
    if (action === "adopt") {
      chatHere(w);
      expect((await (core === "run" ? adopt(w) : w.oldAs("c4a70001", "adopt", KEY))).code).toBe(0);
    } else {
      expect((await w[core]("reporter", "gamma")).code).toBe(0);
      expect((await w[core]("reporter", "gamma")).code).toBe(0);
    }
    expect(readFileSync(file, "utf8").trim().split("\n").map(l => JSON.parse(l).text)).toEqual([parkedStep.text, RESTARTED]);
  }));
