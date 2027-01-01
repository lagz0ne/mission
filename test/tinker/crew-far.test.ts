// Doers 2 to 5 of a mission whose lead runs on a linked host (mission/mediator-2 crew-far): each in a worktree of its own, made on
// that host, with the checks of one at home. The host is made up: its daemon is an object that keeps a creation once per key, its
// folders are a real git clone here, and its terminal runs the script here and drops empty lines, as Paseo's reader does.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { type Opener, paseoLink } from "../../cmds/link.ts";
import { disk } from "../../server/disk.ts";
import type { Place } from "../../shared/crew.ts";
import { BeforeCreate, type Creation } from "../../shared/home-launch.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission as missionApp } from "../../src/mission/index.ts";
import { loadConfig } from "../../server/core/config.ts";
import type { Host, PaseoPort, PortAgent } from "../../src/mission/types.ts";

const top = mkdtempSync(join(tmpdir(), "crew-far-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]): string => {
  const g = spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  if (g.status !== 0) throw new Error("git " + args.join(" ") + ": " + g.stderr);
  return g.stdout;
};
type Space = Awaited<ReturnType<PaseoPort["workspaces"]>>[number];
const KEY = "proj/one", LEAD = "1ead0000-far";
const WHYS = ["", "the phone app", "the docs", "tests of the port", "the bench"], FLAGS = ["", "--second", "--third", "--fourth", "--fifth"];

let worlds = 0;
function world(o: { ownTree?: boolean } = {}) {
  const dir = join(top, "w" + ++worlds), proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), clone = join(dir, "far", "clone"), wt = join(dir, "far", "one-wt");
  for (const x of [join(proj, "docs", "handoff"), join(dir, "ph", "agents", "w"), join(ledgers, "proj"), clone]) mkdirSync(x, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: ledgers, paseoHome: join(dir, "ph"), reviewer: { model: "claude/fable", effort: "high", mode: "auto" } }));
  writeFileSync(join(proj, "docs", "handoff", "one.md"), "# one\n");
  git(clone, "init", "-q", "-b", "main");
  writeFileSync(join(clone, "a.txt"), "a\n");
  git(clone, "add", "-A");
  git(clone, "commit", "-q", "-m", "base");
  if (o.ownTree !== false) git(clone, "worktree", "add", "-q", "-b", "one-br", wt);
  const at = o.ownTree === false ? clone : wt, ledger = join(ledgers, "proj", "one.jsonl"), book = join(ledgers, "proj", ".one.crew");
  writeFileSync(ledger, JSON.stringify({ t: "2026-12-22T00:00:00Z", by: "human", stream: "-", kind: "step", text: "mission: one" }) + "\n");
  const agents: PortAgent[] = [], spaces: (Space & { gone?: boolean })[] = [{ id: "ws-far", name: "m: " + KEY, dir: at, createdAt: "2026-12-23T00:00:00Z", metadata: { "mission.host": "far", "mission.onHost": KEY }, background: false }];
  const listed = (id: string, labels: Record<string, string>, metadata: Record<string, unknown>, workspaceId: string, sec: number): PortAgent =>
    ({ id, title: null, status: "idle", labels, metadata, workspaceId, cwd: at, createdAt: new Date(Date.UTC(2026, 11, 23, 0, 0, sec)).toISOString(), background: false, provider: "claude", model: "far-1", mode: "auto", thinking: "high" });
  agents.push(listed(LEAD, { project: "proj", mission: "one", role: "lead" }, {}, "ws-far", 0));
  const w = {
    dir, clone, wt, agents, spaces, calls: [] as string[], once: true,
    /** what the link does: runs of a terminal until it breaks; a call of the daemon that breaks before or after it did its work */
    termLeft: Infinity, away: false, cut: {} as { tree?: "before" | "after"; run?: "before" | "after" | "afterOnly" | "afterList" | "over" | "never" | "refused"; read?: boolean; list?: boolean; git?: RegExp },
    /** called once: after the list of agents was read; before the daemon makes the next agent (what comes between two answers) */
    then: undefined as (() => void) | undefined, hold: undefined as (() => Promise<unknown>) | undefined, noLock: false,
    creations: new Map<string, Creation & { agent?: PortAgent }>(),
    doers: () => agents.filter((a) => a.labels.role === "doer" && a.status !== "archived"),
    trees: () => git(clone, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("branch ")).map((l) => l.slice("branch refs/heads/".length)).filter((b) => /-d\d$/.test(b)),
    dirOf: (n: number) => join(dir, "far", "one-br-d" + n),
    places: (): Place[] => (existsSync(book) ? JSON.parse(readFileSync(book, "utf8")).places : []),
    book, ledger, reader: (): Place[] => (existsSync(book.replace(/crew$/, "reviewer")) ? JSON.parse(readFileSync(book.replace(/crew$/, "reviewer"), "utf8")).places : []),
    /** home lists the agents of its linked hosts too, as the controller does; what went to an agent */
    merged: false, atHome: [] as PortAgent[], sent: [] as { to: string; text: string }[], senders: [] as [string, string | undefined][],
    lines: (): string[] => readFileSync(ledger, "utf8").trim().split("\n").map((l) => String(JSON.parse(l).text)),
  };
  const lost = (what: string): never => { throw new Error("the connection to the daemon went away before its answer (" + what + ")"); };
  const port: PaseoPort = {
    providers: async () => ["claude", "codex"],
    moveModels: async () => [{ id: "far-review", names: [], efforts: ["high"] }, { id: "far-1", names: [], efforts: ["high"] }, { id: "fable", names: [], efforts: ["high"] }],
    providerModes: async () => ({ codex: ["auto-review"], claude: ["auto"] }),
    providerBases: async () => ({}), schedules: async () => [], pauseSchedule: async () => ({ id: "", name: null, cadence: "", target: "", status: "", nextRunAt: null }),
    agents: async () => { if (w.cut.read || w.cut.list) lost("agents"); const all = agents.filter((a) => a.status !== "archived"), then = w.then; w.then = undefined; then?.(); return all; },
    workspaces: async () => { if (w.cut.read) lost("workspaces"); return spaces.filter((x) => x.gone !== true); },
    startsOnce: async () => w.once,
    creation: async (key) => { if (w.cut.read) lost("creation"); return w.creations.get(key) ?? null; },
    run: async (r) => {
      w.calls.push("run " + r.workspace);
      if (w.cut.run === "refused") { w.creations.set(r.birth!.key, { phase: "failed", agentId: null, error: "no", failedStage: "agent", outcomeUnknown: false }); throw new Error("no"); }
      if (w.cut.run === "before") throw new BeforeCreate("no link");
      if (w.cut.run === "never") { w.cut.read = true; return lost("create"); }
      if (r.birth && w.hold && !w.creations.has(r.birth.key)) { const wait = w.hold; w.hold = undefined; w.creations.set(r.birth.key, { phase: "creating", agentId: null, error: null, failedStage: null, outcomeUnknown: false }); await wait(); w.creations.delete(r.birth.key); }
      // the daemon makes it once for a key
      const id = r.birth?.agentId ?? crypto.randomUUID();
      if (!r.birth || !w.creations.has(r.birth.key)) {
        const a = listed(id, r.labels, r.birth?.metadata ?? {}, r.workspace, agents.length);
        agents.push(a);
        if (r.birth) w.creations.set(r.birth.key, { phase: "completed", agentId: id, error: null, failedStage: null, outcomeUnknown: false });
      }
      if (w.cut.run === "after") { w.cut.read = true; return lost("create"); }
      if (w.cut.run === "afterList") w.cut.list = true;
      // it was made, and archived before the answer
      if (w.cut.run === "over") agents.at(-1)!.status = "archived";
      if (w.cut.run !== undefined) return lost("create");
      return id;
    },
    send: async (to, text, how) => { w.sent.push({ to, text }); w.senders.push([how.from, how.fromHost]); return {}; }, updateAgent: async (id, ch) => { const a = agents.find((x) => x.id === id); if (a) Object.assign(a.labels, ch.labels); },
    setAgentMetadata: async (id, md) => { const a = agents.find((x) => x.id === id); if (a) a.metadata = md; }, cancelAgent: async () => {},
    archiveAgent: async (id) => { const a = agents.find((x) => x.id === id); if (a) a.status = "archived"; return "2026-12-23T01:00:00Z"; },
    createWorkspace: async () => { throw new Error("not asked for"); },
    setWorkspaceMetadata: async (id, md) => { for (const x of spaces) if (x.id === id) x.metadata = { ...x.metadata, ...md, "mission.host": "far" }; }, setWorkspaceTitle: async () => {},
    archiveWorkspace: async (id) => { for (const x of spaces) if (x.id === id) x.gone = true; return "2026-12-23T01:00:00Z"; },
    createWorktree: async (r) => {
      w.calls.push("worktree " + r.branch);
      if (w.cut.tree === "before") { w.cut.read = true; return lost("worktree"); }
      const to = join(dir, "far", r.branch), id = "ws-" + r.branch;
      git(r.repo, "worktree", "add", "-q", ...(r.fresh ? ["-b", r.branch, to, r.base] : [to, r.branch]));
      spaces.push({ id, name: r.branch, dir: to, createdAt: "2026-12-23T00:00:00Z", metadata: { "mission.host": "far" }, background: false });
      if (w.cut.tree === "after") { w.cut.read = true; return lost("worktree"); }
      return { id, dir: to };
    },
  } as PaseoPort;
  port.workspacePort = async () => port;
  const home: PaseoPort = { ...port, agents: async () => (w.merged ? port.agents("all") : w.atHome), workspaces: async () => [], host: async (sid: string) => { if (sid !== "far" || w.away) throw new Error("no host " + sid); return port; } };
  const termOn: Host["termOn"] = async () => ({
    run: async (script, args) => {
      if (w.termLeft-- <= 0) throw new Error("the terminal went away");
      if (w.cut.git?.test(script + " " + args.join(" "))) return { code: 128, out: "" };
      const r = spawnSync("sh", ["-c", script, "sh", ...args], { encoding: "utf8" });
      return { code: r.status, out: r.stdout.split("\n").map((l) => l.trimEnd()).filter((l) => l !== "").join("\n") };
    },
    close: async () => {},
  });
  /** The mission command as the lead there calls it; me: a doer there, by its lead's token; says: what the command there read of its label. */
  const app = async (argv: string[], me = "", says = ""): Promise<{ code: number; out: string; err: string }> => {
    const said = { out: "", err: "" };
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, ...(w.noLock ? { flock: async () => async () => {} } : {}), termOn,
      // Run the check in the linked lead's actual checkout, with the usual remote result (no checkedSha).
      checkOn: (_far, cmd, seconds) => disk.check(at, cmd, seconds),
      farLeadOf: (k: string) => (k === KEY ? { agentId: LEAD, serverId: "far", name: "far" } : null),
      out: (t) => { said.out += t; }, say: (t) => { said.out += t + "\n"; }, err: (t) => { said.err += t; } }) });
    const P = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: home, close: async () => {} }) }) });
    const a = missionApp({ cfg: { ...loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") }), cacheDir: join(dir, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: P }) });
    const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), a] }).ready;
    try {
      const code = await live.run(a.main, { input: { argv, agentId: me || LEAD, taskActor: "", cwd: proj, tty: false, tool: true, remote: { mission: KEY, host: "far", name: "far" }, ...(me ? { farDoer: true } : {}), ...(says === "reviewer" ? { farReviewer: true } : {}) } });
      return { code: code === 0 ? 0 : 1, ...said };
    } finally { await live.close(); }
  };
  const start = (n: number, why = WHYS[n - 1]!) => app(["doer", "start", KEY, "work", ...(n > 1 ? [FLAGS[n - 1]!, why] : [])]);
  const stop = (id = "") => app(["doer", "stop", KEY, "done with it", ...(id ? ["--id", id] : [])]);
  /** the link is back */
  const mend = () => { w.cut = {}; w.termLeft = Infinity; };
  return Object.assign(w, { app, start, stop, mend, port, home });
}
const well = (r: { code: number; out: string; err: string }) => { expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: "" }); return r; };

test("five doers on a linked host: the first beside its lead, each other one in a worktree made there; a sixth is refused; every one has a place", async () => {
  const w = world();
  for (const n of [1, 2, 3, 4, 5]) {
    const r = well(await w.start(n));
    if (n > 1) expect(r.out).toContain("; its worktree: " + w.dirOf(n) + " on one-br-d" + n + " (new, from one-br)");
  }
  expect(w.trees()).toEqual(["one-br-d2", "one-br-d3", "one-br-d4", "one-br-d5"]);
  expect(w.doers().map((a) => a.workspaceId)).toEqual(["ws-far", "ws-one-br-d2", "ws-one-br-d3", "ws-one-br-d4", "ws-one-br-d5"]);
  expect(w.places().map((p) => [p.agentId, p.state, p.serverId, p.dir, p.branch])).toEqual(w.doers().map((a, i) => [a.id, "live", "far", i ? w.dirOf(i + 1) : "", i ? "one-br-d" + (i + 1) : ""]));
  expect(w.lines()).toContain("doer worktree: " + w.dirOf(3) + " on one-br-d3 for " + w.doers()[2]!.id);
  const six = await w.start(5, "one more");
  expect(six.code).toBe(1);
  expect(six.err).toContain(KEY + " has 5 doers");
  expect(w.doers().length).toBe(5);
});

test("with no lock between them: a second start sees the first one's place, on disk before the doer is made, and makes nothing", async () => {
  const w = world();
  w.noLock = true;
  let go = (): void => {}, asked = (): void => {};
  const made = new Promise<void>((r) => { asked = r; }), wait = new Promise<void>((r) => { go = r; });
  w.hold = async () => { asked(); await wait; };
  const first = w.start(1);
  await made;
  const [p] = w.places();
  expect([p?.state, w.places().length, w.doers().length]).toEqual(["starting", 1, 0]);
  const second = await w.start(1);
  expect(second.err).toBe("mission: doer " + p!.agentId.slice(0, 7) + " of " + KEY + " is starting now. Run the same start again in a minute: it makes no second one\n");
  expect(w.calls.length).toBe(1);
  go();
  well(await first);
  expect(w.doers().map((a) => a.id)).toEqual([p!.agentId]);
  expect(w.places().map((x) => [x.agentId, x.state])).toEqual([[p!.agentId, "live"]]);
});

test("two starts at once on a linked host give one doer", async () => {
  const w = world();
  const r = await Promise.all([w.start(1), w.start(1)]);
  expect(r.map((x) => x.code).sort()).toEqual([0, 1]);
  expect(w.doers().length).toBe(1);
  expect(w.places().length).toBe(1);
});

// Return 1, point 1: the review's P1
test("the reply is lost and then the list of agents does not come: the doer that was made keeps its place, and the same start goes on with it", async () => {
  const w = world();
  well(await w.start(1));
  w.cut = { run: "afterList" };
  const no = await w.start(2), d2 = w.doers()[1]!;
  expect(no.err).toContain("host far did not say whether the doer of " + KEY + " started: its place is kept (" + d2.id.slice(0, 7) + ")");
  expect(w.places().map((p) => [p.agentId, p.state])).toEqual([[w.doers()[0]!.id, "live"], [d2.id, "starting"]]);
  w.mend();
  well(await w.app(["leg", KEY, "road", "now", "the work"]));
  well(await w.app(["note", KEY, "road", "hello"], d2.id));
  expect((await w.start(2)).code).toBe(0);
  expect([w.doers().length, w.places().length, w.trees().length]).toEqual([2, 2, 1]);
});

test("only the reply is lost: the start itself goes on with the doer that the daemon made", async () => {
  const w = world();
  well(await w.start(1));
  w.cut = { run: "afterOnly" };
  const r = await w.start(2), d2 = w.doers()[1]!;
  expect(r.code).toBe(0);
  expect(r.out).toContain("doer " + d2.id + " of " + KEY);
  expect(w.places().map((p) => [p.agentId, p.state])).toEqual(w.doers().map((a) => [a.id, "live"]));
  expect(w.lines().filter((l) => l.startsWith("decided: doer " + d2.id + " start: ") || l.endsWith(" for " + d2.id)).length).toBe(2);
});

test("the reply is lost and the daemon says that creation is over, with no such agent in its list: the place comes free, its tree has a name", async () => {
  const w = world();
  well(await w.start(1));
  w.cut = { run: "over" };
  expect((await w.start(2)).err).toContain("paseo run failed for the doer of " + KEY);
  expect(w.places().length).toBe(1);
  expect(w.lines().filter((l) => l.startsWith("doer worktree: " + w.dirOf(2) + " on one-br-d2 for ")).length).toBe(1);
  w.mend();
  expect(well(await w.start(2)).out).toContain("(there already)");
});

for (const [name, cut] of [["before the worktree", { tree: "before" }], ["after the worktree", { tree: "after" }], ["before the doer", { run: "never" }], ["after the doer", { run: "after" }]] as const)
  test("the link breaks " + name + " is made: the same start again gives one doer and one tree", async () => {
    const w = world();
    well(await w.start(1));
    w.cut = { ...cut };
    const no = await w.start(2);
    expect(no.code).toBe(1);
    expect(w.places().length).toBe(2);
    // still away: nothing new
    expect((await w.start(2)).code).toBe(1);
    w.mend();
    // another start is not that one
    const r = await w.start(2);
    expect(r.code, r.err).toBe(0);
    expect(w.doers().length).toBe(2);
    expect(w.trees()).toEqual(["one-br-d2"]);
    expect(w.places().map((p) => p.state)).toEqual(["live", "live"]);
    expect(w.places().map((p) => p.agentId)).toEqual(w.doers().map((a) => a.id));
    expect(w.lines().filter((l) => l.startsWith("doer worktree: ")).length).toBe(1);
    expect(w.lines().filter((l) => l.startsWith("decided: doer " + w.doers()[1]!.id + " start: ")).length).toBe(1);
    well(await w.start(3));
    expect(w.trees()).toEqual(["one-br-d2", "one-br-d3"]);
  });

test("the terminal of the host breaks at each of its steps: a retry never makes a second tree or doer", async () => {
  for (let n = 0; ; n++) {
    const w = world();
    well(await w.start(1));
    w.termLeft = n;
    const r = await w.start(2);
    if (r.code === 0) { expect(n).toBeGreaterThan(3); break; }
    expect(r.err).toContain("host far did not answer");
    w.mend();
    const again = await w.start(2);
    expect({ n, code: again.code, err: again.err }).toEqual({ n, code: 0, err: "" });
    expect(w.trees()).toEqual(["one-br-d2"]);
    expect(w.doers().length).toBe(2);
  }
}, 60_000);

test("a doer the daemon surely refused gives its place back; its tree is kept for the next one", async () => {
  const w = world();
  well(await w.start(1));
  for (const run of ["refused", "before"] as const) {
    w.cut = { run };
    expect((await w.start(2)).err).toContain("paseo run failed for the doer of " + KEY);
    expect(w.places().length).toBe(1);
  }
  w.mend();
  expect(well(await w.start(2)).out).toContain("(there already)");
  expect(w.trees()).toEqual(["one-br-d2"]);
});

test("a place whose start was not finished is given back by a stop with its id; its tree stays, and a doer that comes late writes nothing", async () => {
  const w = world();
  well(await w.start(1));
  w.cut = { run: "never" };
  await w.start(2);
  const p = w.places()[1]!;
  w.mend();
  const other = await w.start(1);
  expect(other.code).toBe(1);
  expect(well(await w.stop(p.agentId.slice(0, 7))).out).toBe("the place of doer " + p.agentId.slice(0, 7) + " of " + KEY + " is free: its start was not finished; doer worktree kept: " + w.dirOf(2) + " on one-br-d2\n");
  expect(w.places().length).toBe(1);
  const late = await w.app(["note", KEY, "road", "hello"], p.agentId);
  expect(late.code).toBe(1);
  expect(late.err).toContain(KEY + " gave agent " + p.agentId.slice(0, 7) + " no place: it writes nothing here");
  expect(well(await w.start(2)).out).toContain("(there already)");
});

// Return 1, point 2: the review's P7
test("a stop of a doer whose start was cut names its tree and ends it like any other: the next one can start", async () => {
  for (const dirty of [false, true]) {
    const w = world();
    well(await w.start(1));
    w.cut = { run: "after" };
    expect((await w.start(2)).code).toBe(1);
    w.mend();
    const d2 = w.doers()[1]!;
    if (dirty) writeFileSync(join(w.dirOf(2), "notes.txt"), "half done\n");
    const s = well(await w.stop(d2.id.slice(0, 7))).out;
    expect(s).toContain(dirty ? "doer worktree kept: " + w.dirOf(2) + " on one-br-d2 (1 uncommitted change)" : "doer worktree removed: " + w.dirOf(2));
    expect(w.lines()).toContain("doer worktree: " + w.dirOf(2) + " on one-br-d2 for " + d2.id);
    expect(w.places().length).toBe(1);
    expect(well(await w.start(2)).out).toContain(dirty ? "(there already)" : "(new, from one-br)");
    expect(w.trees()).toEqual(["one-br-d2"]);
  }
});

test("a doer whose start was cut and that was archived since: the next start frees its place and takes its tree", async () => {
  const w = world();
  well(await w.start(1));
  w.cut = { run: "after" };
  await w.start(2);
  w.mend();
  const d2 = w.doers()[1]!;
  d2.status = "archived";
  expect(well(await w.start(2)).out).toContain("(there already)");
  expect(w.lines()).toContain("doer worktree: " + w.dirOf(2) + " on one-br-d2 for " + d2.id);
  expect([w.trees(), w.places().length, w.doers().length]).toEqual([["one-br-d2"], 2, 2]);
});

test("a doer that comes while its place is given back is stopped, not left with no place", async () => {
  const w = world();
  well(await w.start(1));
  w.cut = { run: "never" };
  await w.start(2);
  const p = w.places()[1]!;
  w.mend();
  w.then = () => {
    w.agents.push({ ...w.doers()[0]!, labels: { ...w.doers()[0]!.labels }, id: p.agentId, metadata: { mission: { key: KEY, role: "doer", place: true } }, workspaceId: p.workspaceId, cwd: p.dir });
    w.creations.set(p.request, { phase: "completed", agentId: p.agentId, error: null, failedStage: null, outcomeUnknown: false });
  };
  expect(well(await w.stop(p.agentId.slice(0, 7))).out).toContain("stopped");
  expect([w.doers().length, w.places().length]).toEqual([1, 1]);
});

test("git there gives no list of worktrees: nothing is made, and no tree is taken for one of ours", async () => {
  const w = world();
  well(await w.start(1));
  w.cut = { git: /worktree list/ };
  expect((await w.start(2)).err).toContain("git cannot list the worktrees of " + w.wt);
  expect([w.trees(), w.doers().length, w.lines().filter((l) => l.startsWith("doer worktree"))]).toEqual([[], 1, []]);
  w.mend();
  well(await w.start(2));
});

test("the lead's branch has another name when the cut start goes on: its tree is the one it had", async () => {
  const w = world();
  well(await w.start(1));
  w.cut = { tree: "after" };
  await w.start(2);
  w.mend();
  git(w.wt, "branch", "-m", "one-br", "one-new");
  expect((await w.start(2)).code).toBe(0);
  expect(w.trees()).toEqual(["one-br-d2"]);
  expect(w.places()[1]).toMatchObject({ branch: "one-br-d2", dir: w.dirOf(2), state: "live" });
});

test("a stop keeps the work of a doer there: a dirty tree, an unmerged branch and a cut link stay; a tree with nothing of its own goes", async () => {
  const w = world();
  for (const n of [1, 2, 3, 4]) well(await w.start(n));
  const [, d2, d3, d4] = w.doers().map((a) => a.id.slice(0, 7));
  writeFileSync(join(w.dirOf(2), "notes.txt"), "half done\n");
  expect(well(await w.stop(d2)).out).toContain("doer worktree kept: " + w.dirOf(2) + " on one-br-d2 (1 uncommitted change)");
  writeFileSync(join(w.dirOf(3), "b.txt"), "b\n");
  git(w.dirOf(3), "add", "-A");
  git(w.dirOf(3), "commit", "-q", "-m", "work");
  w.termLeft = 0;
  expect(well(await w.stop(d3)).out).toContain("doer worktree kept: " + w.dirOf(3) + " on one-br-d3 (host far did not answer");
  w.mend();
  const gone = well(await w.stop(d4)).out;
  expect(gone).toContain("doer worktree removed: " + w.dirOf(4));
  expect(w.trees()).toEqual(["one-br-d2", "one-br-d3"]);
  expect(w.places().length).toBe(1);
  // the next second doer goes on in the tree that was kept
  expect(well(await w.start(2)).out).toContain("its worktree: " + w.dirOf(2) + " on one-br-d2 (there already)");
  expect(existsSync(join(w.dirOf(2), "notes.txt"))).toBe(true);
});

test("a doer there that Paseo lists no more: a stop frees its place and ends its worktree; a place from before the lead moved leaves its worktree", async () => {
  const w = world();
  for (const n of [1, 2]) well(await w.start(n));
  const [one, two] = w.doers(), was = w.places();
  two!.status = "archived";
  // the first one is there: no word of the other without its id
  const gone = well(await w.stop(two!.id));
  expect(gone.out).toContain("the place of doer " + two!.id + " of " + KEY + " is free: Paseo lists it no more; 0 open streams logged\ndoer worktree removed: " + w.dirOf(2) + " and its branch one-br-d2\n");
  expect([w.places().map((p) => p.agentId), w.trees()]).toEqual([[one!.id], []]);
  // the lead was at home when that place was taken: home answers and does not list its doer
  const old = { ...was[1]!, request: "r-old", agentId: "0ld00000-home", serverId: "", dir: "/there/one-br-d2" };
  writeFileSync(w.book, JSON.stringify({ version: 1, mission: KEY, places: [w.places()[0], old] }));
  expect(well(await w.stop(old.agentId)).out).toContain("the place of doer 0ld00000-home of " + KEY + " is free: Paseo lists it no more; 0 open streams logged\ndoer worktree kept: /there/one-br-d2 on one-br-d2 (host home, where the lead was then)\n");
  expect(w.places().map((p) => p.agentId)).toEqual([one!.id]);
  // home lists it: it is not the lead's here to end, and it keeps its place. So does one whose start was not finished: it may still come
  for (const [atHome, state] of [[[{ ...one!, id: old.agentId }], "live"], [[], "starting"]] as const) {
    w.atHome = [...atHome];
    writeFileSync(w.book, JSON.stringify({ version: 1, mission: KEY, places: [w.places()[0], { ...old, state }] }));
    const r = await w.stop(old.agentId);
    expect([state, r.code, r.err, w.places().length]).toEqual([state, 1, "mission: " + KEY + " has no live doer " + old.agentId + ". Its doers: " + one!.id.slice(0, 7) + "\n", 2]);
  }
  // on a host that nothing reaches now it may live
  writeFileSync(w.book, JSON.stringify({ version: 1, mission: KEY, places: [w.places()[0], { ...old, serverId: "srv-old" }] }));
  const no = await w.stop(old.agentId);
  expect([no.code, no.err, w.places().length]).toEqual([1, "mission: doer 0ld0000 of " + KEY + " may still run: host srv-old does not answer. Its place is kept: run the stop again when it answers. Gone for good? A host: the human moves the mission with mission start. A Paseo daemon: start it once for this stop\n", 2]);
});

test("the checks of home hold there: another mission's tree, a branch it did not make and a main checkout are refused", async () => {
  const w = world();
  well(await w.start(1));
  const foreign = join(w.dir, "far", "theirs");
  git(w.clone, "worktree", "add", "-q", "-b", "one-br-d2", foreign, "main");
  w.spaces.push({ id: "ws-theirs", name: "x", dir: foreign, createdAt: "2026-12-23T00:00:00Z", metadata: { mission: { key: "proj/other" } }, background: false });
  const no = await w.start(2);
  expect(no.err).toContain("the worktree " + foreign + " on one-br-d2 is not one a doer of " + KEY + " left");
  expect(w.places().length).toBe(1);
  git(w.clone, "worktree", "remove", foreign);
  w.spaces.pop();
  expect((await w.start(2)).err).toContain("branch one-br-d2 is there with no worktree");
  expect(w.doers().length).toBe(1);
  const m = world({ ownTree: false });
  well(await m.start(1));
  expect((await m.start(2)).err).toContain(KEY + " has no worktree of its own");
});

test("a host whose Paseo cannot start a doer once starts none", async () => {
  const w = world();
  w.once = false;
  expect((await w.start(1)).err).toContain("the Paseo of host far cannot promise to start a doer only once: update it");
  expect([w.doers().length, w.places().length]).toEqual([0, 0]);
  // nor a worktree or a word of one
  w.once = true;
  well(await w.start(1));
  w.once = false;
  expect((await w.start(2)).err).toContain("the Paseo of host far cannot promise to start a doer only once: update it");
  expect([w.trees(), w.places().length, w.lines().filter((l) => l.startsWith("doer worktree"))]).toEqual([[], 1, []]);
});

for (const how of ["does not read", "is gone"] as const)
  test("the file of the places " + how + ": the doers go on, no doer starts, and the file is written anew from what is there", async () => {
    const w = world();
    for (const n of [1, 2, 3]) well(await w.start(n));
    const before = w.places(), ids = w.doers().map((a) => a.id);
    const lose = () => (how === "is gone" ? rmSync(w.book) : writeFileSync(w.book, "{ half a fi"));
    lose();
    // each present doer goes on: the older rules say
    expect((await w.app(["note", KEY, "road", "hello"], ids[1]!)).err).not.toContain("no place");
    // one has lost its label and is known by its birth tag alone, one by the page's Doer: line alone
    w.agents.find((a) => a.id === ids[1])!.labels = {};
    writeFileSync(join(w.dir, "proj", "docs", "handoff", "one.md"), "# one\nDoer: " + ids[0] + "; second: " + ids[1] + " the phone app; third: " + ids[2] + " the docs\n");
    w.agents.find((a) => a.id === ids[2])!.labels = {};
    w.agents.find((a) => a.id === ids[2])!.metadata = {};
    const no = await w.start(2);
    expect(no.code).toBe(1);
    expect(no.err).toContain(how === "is gone" ? "were gone" : "did not read (kept as " + w.book + ".bad)");
    expect(no.err).toContain("written anew from its live doers (" + ids.map((x) => x.slice(0, 7)).join(", ") + ")");
    expect(no.err).toContain("Nothing was started");
    expect(w.agents.length).toBe(4);
    expect(w.places().map((p) => [p.agentId, p.dir, p.branch, p.state])).toEqual(before.map((p) => [p.agentId, p.dir, p.branch, p.state]));
    if (how === "does not read") expect(readFileSync(w.book + ".bad", "utf8")).toBe("{ half a fi");
    // a stop goes on, and mends it too
    lose();
    const stop = await w.stop(ids[0]!.slice(0, 7));
    expect(stop.code).toBe(0);
    expect(stop.err).toContain("written anew");
    expect(w.places().map((p) => p.agentId)).toEqual(ids.slice(1));
  });

test("a doer with a token of its own writes with no place in the file", async () => {
  const w = world(), id = "abcdef01-0000-4000-8000-000000000001";
  well(await w.start(1));
  expect((await w.app(["note", KEY, "road", "hello"], id)).err).toContain("no place");
  writeFileSync(join(w.dir, "ledgers", ".doer-tokens.json"), JSON.stringify({ leads: { x: { mission: KEY, agentId: id, serverId: "far", name: "far", at: "2026-12-24T00:00:00Z" } } }));
  const r = await w.app(["note", KEY, "road", "hello"], id);
  expect(r.err).not.toContain("no place");
  expect(r.err).not.toContain("remote");
});

test("no file: a doer there that only its labels name writes until the controller has seen it without a place; a doer it has not seen as one goes on", async () => {
  const w = world(), id = "abcdef02-0000-4000-8000-000000000002";
  well(await w.start(1));
  rmSync(w.book);
  well(await w.app(["leg", KEY, "road", "now", "the work"]));
  well(await w.app(["note", KEY, "road", "before the look"], id));
  writeFileSync(w.book.replace(/crew$/, "strays"), JSON.stringify({ version: 1, mission: KEY, at: "2026-12-26T00:00:00Z", hosts: { far: "far" }, lost: [], doers: [{ id: w.doers()[0]!.id, host: "far", state: "idle" }],
    strays: [{ id, host: "far", state: "idle", title: "", by: "", told: false }], chats: [], note: null }));
  const lines = w.lines().length, no = await w.app(["note", KEY, "road", "after the look"], id);
  expect([no.code, no.err, w.lines().length]).toEqual([1, `mission: ${KEY} gave agent abcdef0 no place: it writes nothing here. Its doers: ${w.doers()[0]!.id.slice(0, 7)}. Ask the lead\n`, lines]);
  well(await w.app(["note", KEY, "road", "after the look"], w.doers()[0]!.id));
});

test("a mission from before the file: its doers are taken in by the first start, and nothing is refused", async () => {
  const w = world();
  well(await w.start(1));
  rmSync(w.book);
  // as the older command tagged it
  const a = w.doers()[0]!, tag = (a.metadata.mission as Record<string, unknown>);
  delete tag.place;
  well(await w.start(2));
  expect(w.places().map((p) => [p.agentId, p.how])).toEqual([[a.id, "old"], [w.doers()[1]!.id, "start"]]);
});

test("a mission from before the file: a doer with a birth tag, and one that only its labels and the page name, both keep writing after the first start", async () => {
  const w = world();
  for (const n of [1, 2]) well(await w.start(n));
  rmSync(w.book);
  const [a, b] = w.doers();
  delete (a!.metadata.mission as Record<string, unknown>).place;
  b!.metadata = {};
  writeFileSync(join(w.dir, "proj", "docs", "handoff", "one.md"), "# one\n\nDoer: " + a!.id + " (2026-12-23); second: " + b!.id + " (2026-12-23) the phone app\n");
  well(await w.app(["leg", KEY, "road", "now", "the work"]));
  well(await w.app(["note", KEY, "road", "before"], b!.id));
  well(await w.start(3));
  expect(w.places().map((p) => [p.agentId, p.how])).toEqual([[a!.id, "old"], [b!.id, "old"], [w.doers()[2]!.id, "start"]]);
  for (const x of w.doers()) well(await w.app(["note", KEY, "road", "after"], x.id));
});

test("the file is there: an agent whose birth tag names the mission, but with no doer's labels or not made by its lead, gets no place and takes none", async () => {
  const w = world();
  well(await w.start(1));
  const born = { mission: { key: KEY, project: "proj", slug: "one", role: "doer", by: LEAD, workspace: "ws-far" } };
  w.agents.push({ ...w.doers()[0]!, id: "57ea0000-0000-4000-8000-000000000001", labels: { "paseo.parent-agent-id": LEAD }, metadata: born },
    { ...w.doers()[0]!, id: "57ea1111-0000-4000-8000-000000000002", labels: { project: "proj", mission: "one", role: "doer", "paseo.parent-agent-id": "another-agent" }, metadata: { mission: { ...born.mission, by: "another-agent" } } });
  await w.start(3);
  await w.stop("57ea9");
  expect(w.places().some((p) => p.agentId.startsWith("57ea"))).toBe(false);
  well(await w.app(["leg", KEY, "road", "now", "the work"]));
  for (const x of w.agents.filter((a) => a.id.startsWith("57ea"))) expect((await w.app(["note", KEY, "road", "hello"], x.id)).err).toContain("no place");
});

// Return 1, point 3: the review's P3. An older command starts far doers with no place, and does not touch the file
for (const by of ["start", "stop"] as const)
  test("back to the older command and forward again: the doer it started gets a place with the next " + by + ", and writes", async () => {
    const w = world();
    for (const n of [1, 2]) well(await w.start(n));
    const [d1, d2] = w.doers();
    d1!.status = "archived";
    const old: PortAgent = { ...d1!, id: "01d00000-0000-4000-8000-000000000009", status: "idle", metadata: { mission: { key: KEY, project: "proj", slug: "one", role: "doer", by: LEAD, workspace: "ws-far" } } };
    w.agents.push(old);
    well(await w.app(["leg", KEY, "road", "now", "the work"]));
    expect((await w.app(["note", KEY, "road", "hello"], old.id)).err).toContain("no place");
    if (by === "start") well(await w.start(3)); else well(await w.stop(d2!.id.slice(0, 7)));
    well(await w.app(["note", KEY, "road", "hello"], old.id));
    expect(w.places().find((p) => p.agentId === old.id)).toMatchObject({ how: "old", state: "live", serverId: "far" });
  });

test("five places are taken: a doer of an older command gets none, and one with a birth tag that says place gets none", async () => {
  const w = world();
  for (const n of [1, 2, 3, 4, 5]) well(await w.start(n));
  const extra = (id: string, place: boolean): void => { w.agents.push({ ...w.doers()[0]!, id, metadata: { mission: { key: KEY, role: "doer", by: LEAD, ...(place ? { place: true } : {}) } } }); };
  extra("01d00000-0000-4000-8000-000000000009", false);
  expect((await w.start(5, "one more")).code).toBe(1);
  expect(w.places().length).toBe(5);
  const m = world();
  well(await m.start(1));
  m.agents.push({ ...m.doers()[0]!, id: "1a7e0000-0000-4000-8000-000000000009" });
  await m.start(2);
  expect(m.places().some((p) => p.agentId.startsWith("1a7e"))).toBe(false);
});

test("an agent that the lead there started by itself: adopted it is a doer by its lead's token, in the place after the first; one is closed there", async () => {
  const w = world(), KID = "5c1d0001-far", MATE = "5c1d0002-far", strays = join(w.dir, "ledgers", "proj", ".one.strays");
  const kid = (id: string, dir: string): PortAgent => ({ ...w.agents[0]!, id, labels: { "paseo.parent-agent-id": LEAD }, metadata: {}, workspaceId: "ws-" + id, cwd: dir, createdAt: "2026-12-01T00:00:00.000Z" });
  mkdirSync(join(w.dir, "far", "kid"));
  w.agents.push({ ...kid(KID, join(w.dir, "far", "kid")), labels: { "paseo.parent-agent-id": MATE } }, kid(MATE, w.wt));
  const adopt = (id: string, ...more: string[]) => w.app(["doer", "adopt", KEY, "it tests the port", "--id", id, ...more]);
  well(await w.start(1));
  const first = w.places()[0]!.agentId;
  // the folders are compared on that host
  expect((await adopt("5c1d0002", "--second", "tests")).err).toContain("5c1d000 works in the same folder as doer " + first.slice(0, 7));
  w.termLeft = 0;
  expect((await adopt("5c1d0001", "--second", "tests")).err).toContain("host far did not answer");
  expect(w.places()).toHaveLength(1);
  w.mend();
  well(await w.app(["leg", KEY, "road", "now", "the work"]));
  expect((await w.app(["note", KEY, "road", "hello"], KID)).code).toBe(1);
  const r = well(await adopt("5c1d0001", "--second", "tests"));
  expect(r.out).toContain("; second: " + KID + " (");
  expect(w.places().map((p) => [p.agentId, p.how, p.state, p.serverId])).toEqual([[first, "start", "live", "far"], [KID, "adopt", "live", "far"]]);
  expect(w.agents.find((a) => a.id === KID)).toMatchObject({ labels: { project: "proj", mission: "one", role: "doer", "paseo.parent-agent-id": LEAD }, metadata: { mission: { key: KEY, role: "doer", place: true, workspace: "ws-" + KID } }, cwd: join(w.dir, "far", "kid") });
  well(await w.app(["note", KEY, "road", "hello"], KID));
  // the next start goes on after it
  expect((await w.start(2)).err).toContain("has two doers: start a third");
  well(await w.start(3));
  expect(w.places()).toHaveLength(3);
  // the controller saw the other one there; the list of home does not have it
  writeFileSync(strays, JSON.stringify({ version: 1, mission: KEY, at: new Date().toISOString(), hosts: { far: "far" }, lost: [], doers: [], strays: [{ id: MATE, host: "far", state: "idle", title: "", by: LEAD, told: true }], chats: [], note: null }) + "\n");
  const shut = () => w.app(["doer", "close", KEY, "not needed", "--id", MATE]);
  for (const cut of [() => { w.cut.list = true; }, () => { w.away = true; }]) {
    cut();
    expect(well(await shut()).out).toContain("its host far does not answer. The controller closes it when that host is back");
    expect(w.agents.find((a) => a.id === MATE)?.status).toBe("idle");
    w.mend();
    w.away = false;
  }
  expect(well(await shut()).out).toContain("agent " + MATE + " of " + KEY + " closed: its turn ended, archived");
  expect(w.agents.find((a) => a.id === MATE)).toMatchObject({ status: "archived", labels: { role: "retired" } });
  expect(JSON.parse(readFileSync(strays, "utf8")).strays).toEqual([]);
  expect(w.lines().filter((l) => l.startsWith("decided: agent " + MATE + " close: "))).toHaveLength(1);
});

// login-model return 3: on another daemon than where the word is meant, both kinds must read and be equal
test("probe, a reviewer on a name whose kind home does not read starts on no profile of that name there", async () => {
  const word = { model: "codex-b/fable", effort: "high", mode: "auto" };
  for (const set of [{ reviewer: word }, { roleStarts: { machine: { reviewer: word } } }]) {
    const w = world(), file = join(w.dir, "config.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), reviewer: undefined, ...set }));
    // there the name is a Claude profile; home's config, where it may be a Codex one, does not read
    for (const at of [w.port, w.home]) Object.assign(at, { providers: async () => ["claude", "codex", "codex-b"], providerModes: async () => ({ "codex-b": ["auto"] }) });
    w.port.providerBases = async () => ({ "codex-b": "claude" });
    w.home.providerBases = async () => { throw new Error("the daemon config does not read"); };
    const r = await w.app(["doer", "start", KEY, "review the work", "--reviewer"]);
    expect([w.agents.filter((a) => a.labels.role === "reviewer"), r.err.includes("a reviewer does not change kind"), r.err.includes("try again in a minute")]).toEqual([[], true, true]);
  }
});

test("probe, a cut start of a linked reviewer is judged again, by both kinds", async () => {
  const w = world(), file = join(w.dir, "config.json"), start = () => w.app(["doer", "start", KEY, "review the work", "--reviewer"]);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), roleStarts: { machine: { reviewer: { model: "codex-b/fable", effort: "high", mode: "auto-review" } } } }));
  for (const at of [w.port, w.home]) Object.assign(at, { providers: async () => ["claude", "codex", "codex-b"], providerModes: async () => ({ "codex-b": ["auto-review"] }), providerBases: async () => ({ "codex-b": "claude" }) });
  w.cut.run = "never";
  expect((await start()).err).toContain("its place is kept");
  w.mend();
  w.calls.length = 0;
  // the daemon there now builds that name on Codex; nobody named it on the command
  w.port.providerBases = async () => ({ "codex-b": "codex" });
  const r = await start();
  expect([w.calls.filter((c) => c.startsWith("run")), r.err.includes("a reviewer does not change kind")]).toEqual([[], true]);
  // nor when the command now names another model: the saved pick is not what it named
  const named = await w.app(["doer", "start", KEY, "review the work", "--reviewer", "--model", "claude/fable"]);
  expect([w.calls.filter((c) => c.startsWith("run")), named.err.includes("a reviewer does not change kind")]).toEqual([[], true]);
  // nor another model of the same login while home does not read: the saved one would run, and nobody named it. The
  // place keeps that pick, so the next step is to free it
  w.port.providerBases = async () => ({ "codex-b": "claude" });
  w.home.providerBases = async () => { throw new Error("the daemon config does not read"); };
  const other = await w.app(["doer", "start", KEY, "review the work", "--reviewer", "--model", "codex-b/far-review"]);
  const id = w.reader()[0]!.agentId.slice(0, 7);
  expect([w.calls.filter((c) => c.startsWith("run")), other.err.includes("a reviewer does not change kind"), other.err.includes("mission doer stop " + KEY + " --id " + id)]).toEqual([[], true, true]);
});

test("a reviewer on a linked host: its worktree is made there, it writes only its verdict, from that folder, and home tells the lead there", async () => {
  const w = world();
  w.merged = true;
  well(await w.app(["leg", KEY, "road", "now", "the work"]));
  writeFileSync(join(w.wt, "a.txt"), "b\n");
  git(w.wt, "commit", "-q", "-am", "the work");
  const sha = git(w.wt, "rev-parse", "HEAD").trim(), tree = join(w.dir, "far", "one-br-r");
  const start = () => w.app(["doer", "start", KEY, "review leg road", "--reviewer"]);
  // the link breaks after the daemon there made it: the same start finds it
  w.cut.run = "after";
  expect((await start()).err).toContain("its place is kept");
  w.mend();
  expect(well(await start()).out).toContain("its worktree: " + tree + " on one-br-r");
  const r = w.agents.find((a) => a.labels.role === "reviewer")!, id = r.id.slice(0, 7);
  expect([w.agents.filter((a) => a.labels.role === "reviewer").length, w.reader().map((p) => [p.agentId, p.state, p.serverId, p.dir, p.branch]), w.places()]).toEqual([1, [[r.id, "live", "far", tree, "one-br-r"]], []]);
  expect((await start()).err).toContain("has a reviewer (" + id + "): one at most");
  // a doer beside it is the first one
  well(await w.start(1));
  const doer = w.doers()[0]!, verdict = (who = r.id, word = "pass") => w.app(["verdict", KEY, "road", word, sha, "the tests hold"], who);
  const n = w.lines().length;
  for (const argv of [["note", KEY, "road", "hello"], ["leg", KEY, "road", "done"], ["open", KEY, "s1", "x", "--check", "true"]]) expect((await w.app(argv, r.id)).err).toContain("the reviewer of " + KEY + " writes only its verdict");
  expect((await verdict(doer.id)).err).toContain("only the reviewer of " + KEY + " gives a verdict");
  // its folder is looked at there
  writeFileSync(join(tree, "a.txt"), "mine\n");
  expect((await verdict()).err).toContain(tree + " has 1 changed file that git tracks (a.txt)");
  git(tree, "checkout", "-q", "a.txt");
  w.away = true;
  expect((await verdict()).err).toContain("far");
  w.mend(); w.away = false; w.termLeft = 0;
  expect((await verdict()).code).toBe(1);
  w.mend();
  expect([w.lines().length, w.sent.length]).toEqual([n, 0]);
  writeFileSync(join(tree, "scratch.test.ts"), "x\n");
  expect(well(await verdict()).out).toBe("verdict " + KEY + ": road pass " + sha.slice(0, 12) + "\nthe lead knows: end your turn with the full report\n");
  expect([w.lines().slice(n), w.sent.map((x) => x.to)]).toEqual([["verdict: pass " + sha.slice(0, 12) + ": the tests hold"], [LEAD]]);
  expect(w.senders).toEqual([[r.id, "far"]]);
  // its place does not read: it gives no verdict, no doer gets the reviewer's word, and none loses its own
  const file = join(w.dir, "ledgers", "proj", ".one.reviewer"), kept = readFileSync(file, "utf8"), late = w.lines().length;
  for (const text of ["torn", kept.replace('"version":1', '"version":2')]) {
    writeFileSync(file, text);
    for (const who of [r.id, doer.id, "57a70001-far"]) expect((await verdict(who, "return")).err).toContain("the reviewer's place of " + KEY + " does not read: no verdict until the lead runs mission doer start " + KEY);
    well(await w.app(["note", KEY, "road", "found: it holds"], doer.id));
  }
  expect([w.lines().length, w.sent.length]).toEqual([late + 2, 1]);
  writeFileSync(file, kept);
  rmSync(join(tree, "scratch.test.ts"));
  expect(well(await w.stop(id)).out).toContain("reviewer worktree removed: " + tree + " and its branch one-br-r");
  expect([existsSync(tree), w.reader(), w.places().length, (await verdict()).code]).toEqual([false, [], 1, 1]);
});

test("a reviewer on a linked host whose place is lost: with its label from there it writes nothing, with no such word it is as before; a doer keeps its rights", async () => {
  for (const crew of ["none", "doer", "torn", "gone"]) for (const lost of ["torn", "gone"]) {
    const w = world(), book = join(w.dir, "ledgers", "proj", ".one.reviewer");
    w.merged = true;
    well(await w.app(["leg", KEY, "road", "now", "the work"])); well(await w.app(["leg", KEY, "more", "next", "more work"]));
    const sha = git(w.wt, "rev-parse", "HEAD").trim();
    well(await w.app(["doer", "start", KEY, "review leg road", "--reviewer"]));
    const r = w.agents.find((a) => a.labels.role === "reviewer")!;
    if (crew !== "none") well(await w.start(1));
    if (crew === "torn") writeFileSync(w.book, "torn"); if (crew === "gone") rmSync(w.book);
    if (lost === "torn") writeFileSync(book, "torn"); else rmSync(book);
    const n = w.lines().length, ready = ["note", KEY, "road", "ready for check " + sha];
    for (const argv of [ready, ["leg", KEY, "more", "now"], ["leg", KEY, "more", "now", "ready for check " + sha], ["open", KEY, "s1", "x", "--check", "true", "--leg", "road"], ["log", KEY, "s1", "hello"], ["claim", KEY, "a.txt"]])
      expect({ crew, lost, argv, err: (await w.app(argv, r.id, "reviewer")).err }).toMatchObject({ err: "mission: the reviewer of " + KEY + ' writes only its verdict: the mission tool mission_verdict, or on a linked host mission verdict ' + KEY + ' <leg> pass|return <sha> "<why>"\n' });
    // the word gives no right: no verdict with no place, for it or for a doer that says it
    expect((await w.app(["verdict", KEY, "road", "pass", sha, "the tests hold"], r.id, "reviewer")).err).toContain("no verdict until the lead runs mission doer start");
    well(await w.app(["road", KEY], r.id, "reviewer"));
    expect(w.lines().length).toBe(n);
    if (crew !== "none") {
      well(await w.app(ready, w.doers()[0]!.id));
      expect((await w.app(["doer", "stop", KEY, "x"], w.doers()[0]!.id, "reviewer")).code).toBe(1);
    }
    // a command there from before the word: as it was
    const old = await w.app(ready, r.id);
    expect({ crew, code: old.code }).toEqual({ crew, code: crew === "doer" ? 1 : 0 });
  }
}, 60_000);

test("a reviewer on a linked host: its own commit there, and a log that git there cannot read, get no verdict", async () => {
  const w = world();
  w.merged = true;
  well(await w.app(["leg", KEY, "road", "now", "the work"]));
  writeFileSync(join(w.wt, "a.txt"), "b\n"); git(w.wt, "commit", "-q", "-am", "the work");
  const sha = git(w.wt, "rev-parse", "HEAD").trim(), tree = join(w.dir, "far", "one-br-r");
  well(await w.app(["doer", "start", KEY, "review leg road", "--reviewer"]));
  const r = w.agents.find((a) => a.labels.role === "reviewer")!, n = w.lines().length;
  const verdict = (s: string) => w.app(["verdict", KEY, "road", "pass", s, "the tests hold"], r.id, "reviewer");
  w.cut.git = /log -g/;
  expect((await verdict(sha)).err).toBe("mission: git cannot read the log of " + tree + ": no verdict\n");
  w.mend();
  writeFileSync(join(tree, "a.txt"), "mine\n"); git(tree, "commit", "-q", "-am", "mine");
  const mine = git(tree, "rev-parse", "HEAD").trim();
  git(w.clone, "branch", "taken", mine);
  expect((await verdict(mine)).err).toContain(mine.slice(0, 12) + " was made in " + tree + ": a reviewer gives no verdict on its own commit");
  expect([w.lines().length, w.sent.length]).toEqual([n, 0]);
  git(tree, "reset", "-q", "--hard", sha);
  well(await verdict(sha));
});

test("a linked doer's passing check hands a commit unknown at home to the lead without attesting it", async () => {
  const w = world(), home = join(w.dir, "proj");
  w.merged = true;
  git(home, "init", "-q", "-b", "main");
  well(await w.app(["leg", KEY, "road", "next", "the work"]));
  well(await w.start(1));
  const id = w.doers()[0]!.id;
  const doer = (...argv: string[]) => w.app(argv, id);
  well(await doer("leg", KEY, "road", "now"));
  well(await doer("open", KEY, "road.test", "change", "--leg", "road", "--check", "nice bun test ./change.test.ts"));
  writeFileSync(join(w.wt, "change.test.ts"), 'import { expect, test } from "bun:test"; test("there", async () => expect(await Bun.file("a.txt").text()).toBe("a\\n"));');
  git(w.wt, "add", "change.test.ts");
  git(w.wt, "commit", "-q", "-m", "only on the linked host");
  const sha = git(w.wt, "rev-parse", "HEAD").trim();
  expect(git(w.wt, "status", "--porcelain")).toBe("");
  expect(() => git(home, "rev-parse", "--verify", sha + "^{commit}")).toThrow();
  const handover = () => doer("leg", KEY, "road", "now", "ready for check " + sha);
  const early = await handover();
  expect(early.code).toBe(1);
  expect(early.err).toContain("no passing behavior check since work began");
  expect(early.out).not.toContain("Home cannot see");
  well(await doer("close", KEY, "road.test", sha));
  const rows = () => readFileSync(w.ledger, "utf8").trim().split("\n").map(l => JSON.parse(l));
  const result = rows().at(-1);
  expect(result).toMatchObject({ kind: "result", proof: "behavior", res: "ok" });
  expect(result).not.toHaveProperty("checkedSha");
  const n = rows().length;
  const ready = well(await handover());
  expect(ready.out.trim().split("\n")).toEqual([
    "road proj/one: road now", "Home cannot see this commit. The lead must check it on the linked host.",
  ]);
  expect(rows().slice(n)).toMatchObject([{ kind: "leg", review: "ready", text: "ready for check " + sha }]);
  expect(rows().some(l => l.checkedSha !== undefined)).toBe(false);
});

test("scoped reviewer on a linked host starts on the requested login in its own worktree", async () => {
  const w = world(), file = join(w.dir, "config.json");
  const roleStarts = { missions: { [KEY]: { reviewer: { model: "codex/far-review" } } } };
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), roleStarts }));
  const got = await w.app(["doer", "start", KEY, "review", "--reviewer"]);
  expect(got).toMatchObject({ code: 0, err: "mission: reviewer: Starting on codex/far-review.\n" });
  expect(w.agents.at(-1)?.labels).toMatchObject({ role: "reviewer", startLogin: "codex" });
  expect(w.reader()[0]?.dir).not.toBe(w.wt);
});
