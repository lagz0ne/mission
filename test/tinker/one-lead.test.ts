// One lead per mission, whatever fails on the way (the human, 12-17). Each test goes the whole way: what a retire or a
// start leaves behind, then the start that would make a second lead. A made-up home daemon and a made-up host B, with the
// real list of the hosts a command opens (server/host-start.ts hostMembers), so a host with no lead of ours is not read.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { type Opener, paseoLink } from "../../cmds/link.ts";
import { loadConfig } from "../../server/core/config.ts";
import { tryFlock } from "../../server/core/lock.ts";
import type { PaseoPort } from "../../server/core/port.ts";
import { disk } from "../../server/disk.ts";
import { hostLeads, hostMembers, type HostTerm, linkWithin, type LinkWords, reachOf, type TermOpen } from "../../server/host-start.ts";
import { leadStateFile } from "../../server/lead-mcp.ts";
import { leadTokensFile, tokenStore } from "../../server/lead-tokens.ts";
import { manyPort } from "../../server/many-port.ts";
import { runCheckProcess } from "../../server/core/check.ts";
import { runCli } from "../../server/core/cli.ts";
import { runTool, TOOLS } from "../../server/tools.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";
import { type FakeState, fakePort, loadState } from "../fake-paseo.ts";

const NOW = Date.parse("2026-12-15T10:00:00Z"), KEY = "gamma/far";

/** what a test turns: B's link that does not open, B's reads of its agents that fail (all, or the first bAgentsOnce), the home's schedules that fail, a
 *  run on B that waits (atRun: it got there), and the next read of B's agents that waits (called when it gets there) */
interface Knobs { bDown: boolean; bAgentsFail: boolean; bAgentsOnce: number; plansFail: boolean; hold: Promise<void> | null; atRun: () => void; atRead: (() => Promise<void>) | null;
  /** a run on B whose answer is lost, and made nothing yet; ms since NOW */
  runLost: boolean; later: number;
  /** which reads of B's agents fail (the first is 1), and an archive on B that fails for a doer or a reviewer alone */
  readFails: (n: number) => boolean; reads: number; crewStays: boolean }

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
  const k: Knobs = { bDown: false, bAgentsFail: false, bAgentsOnce: 0, plansFail: false, hold: null, atRun: () => {}, atRead: null, runLost: false, later: 0, readFails: () => false, reads: 0, crewStays: false };
  const bPort = (): PaseoPort => {
    const p = fakePort(bState, NOW);
    return { ...p,
      run: async (r) => { k.atRun(); if (k.hold) await k.hold; if (k.runLost) throw new Error("route closed"); return p.run(r); },
      startsOnce: async () => true,
      archiveAgent: async (id) => { if (k.crewStays && loadState(bState).agents.some((a) => a.id === id && a.labels.role !== "lead")) throw new Error("no"); return p.archiveAgent(id); },
      agents: async (v) => { const n = ++k.reads; if (k.readFails(n)) throw new Error("route closed"); const wait = k.atRead; k.atRead = null; await wait?.(); if (k.bAgentsFail || k.bAgentsOnce-- > 0) throw new Error("route closed"); return p.agents(v); } };
  };
  const homePort = (): PaseoPort => { const p = fakePort(homeState, NOW); return { ...p, schedules: async () => { if (k.plansFail) throw new Error("Request timed out: schedule.list"); return p.schedules(); } }; };
  const open = (async () => { if (k.bDown) throw new Error("no route"); return { port: bPort(), close: async () => {} }; }) as unknown as NonNullable<LinkWords["open"]>;
  // a terminal on B: the mission command and the token go there at start (made up), the git of its worktrees is real
  const term: TermOpen = async () => ({ run: async (script, args) => {
    if (!/\bgit\b/.test(script) || script.includes("mission-shim-ok")) return { code: 0, out: "mission-shim-ok" };
    const g = spawnSync("sh", ["-c", script, "sh", ...args], { encoding: "utf8" });
    return { code: g.status, out: g.stdout.split("\n").filter((l) => l !== "").join("\n") };
  }, close: async () => {} }), hostTerm: HostTerm = (serverId) => term(serverId, "", "");
  const cfg = { ...loadConfig({ HOME: join(dir, "home"), MISSION_CONFIG: cfgFile }), cacheDir: join(dir, "cache"), configFile: cfgFile };
  /** one command in a scope of its own, as the command line has */
  const command = async (argv: string[], lead = ""): Promise<{ code: number; out: string }> => {
    let out = "";
    const missed = new Set<string>(), reach = reachOf(linkWithin(cfg, {}, led, { alone: () => true, missed, open }), missed);
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host =>
      hostLeads({ ...disk, out: (x) => { out += x; }, say: (l) => { out += l + "\n"; }, err: (x) => { out += x; } }, led, cfgFile, reach, term, hostTerm, undefined, missed) });
    const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => {
      const hm = await hostMembers(cfg, {}, { ledgerDir: led, configFile: cfgFile, argv, open });
      for (const x of hm.missed) missed.add(x);
      return { port: manyPort(homePort(), hm.members).port, close: hm.close };
    } }) });
    const app = mission({ cfg, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
    const live = await createScope({ clock: makeTestClock({ now: NOW + k.later }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
    // the lead on B calls by its token, as server/lead-mcp.ts names it
    const code = await live.run(app.main, { input: { argv, agentId: lead, taskActor: "", cwd: dir, ...(lead === "" ? {} : { tty: false, tool: true, remote: { mission: KEY, host: "srv-b", name: "hostb" } }) } });
    await live.close();
    return { code, out };
  };
  const run = (...argv: string[]) => command(argv);
  /** one command in the old core (bin/run.ts) */
  const old = async (...argv: string[]): Promise<{ code: number; out: string }> => { const r = await runCli(argv, { cfg, cwd: dir, tty: true, now: () => NOW, check: runCheckProcess, paseo: async () => homePort() }); return { code: r.code, out: r.stdout + r.stderr }; };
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
  return { dir, proj, led, bRepo, k, run, old, command, crew, stopAtRead, git, store, tokens, calls, edit, leads, idle, startB, homeState, bState, end: () => rmSync(dir, { recursive: true, force: true }) };
}
type World = Awaited<ReturnType<typeof world>>;
const inWorld = (f: (w: World) => Promise<void>, worktrees = false) => async (): Promise<void> => { const w = await world(worktrees); try { await f(w); } finally { w.end(); } };
const HERE = ["start", KEY, "--host", "here"];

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
  const r = await w.run("retire", KEY);
  expect(r.code).toBe(1);
  expect(r.out).not.toContain("was not there to archive");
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
  const r = await w.run("retire", KEY);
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
  w.edit(w.bState, (st) => { delete st.fail; });
  expect((await w.run("retire", KEY)).code).toBe(0);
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
  expect(r.out).toContain("could not archive doer");
  expect([w.leads(), w.crew(), w.tokens().parked]).toEqual([{ home: 0, b: 0 }, ["doer"], [lead]]);
  w.k.crewStays = false;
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
