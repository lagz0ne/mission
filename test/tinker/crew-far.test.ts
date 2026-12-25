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
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: ledgers, paseoHome: join(dir, "ph") }));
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
    termLeft: Infinity, cut: {} as { tree?: "before" | "after"; run?: "before" | "after" | "never" | "refused"; read?: boolean },
    creations: new Map<string, Creation & { agent?: PortAgent }>(),
    doers: () => agents.filter((a) => a.labels.role === "doer" && a.status !== "archived"),
    trees: () => git(clone, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("branch ")).map((l) => l.slice("branch refs/heads/".length)).filter((b) => /-d\d$/.test(b)),
    dirOf: (n: number) => join(dir, "far", "one-br-d" + n),
    places: (): Place[] => (existsSync(book) ? JSON.parse(readFileSync(book, "utf8")).places : []),
    book, ledger,
    lines: (): string[] => readFileSync(ledger, "utf8").trim().split("\n").map((l) => String(JSON.parse(l).text)),
  };
  const lost = (what: string): never => { throw new Error("the connection to the daemon went away before its answer (" + what + ")"); };
  const port: PaseoPort = {
    providerBases: async () => ({}), schedules: async () => [], pauseSchedule: async () => ({ id: "", name: null, cadence: "", target: "", status: "", nextRunAt: null }),
    agents: async () => { if (w.cut.read) lost("agents"); return agents.filter((a) => a.status !== "archived"); },
    workspaces: async () => { if (w.cut.read) lost("workspaces"); return spaces.filter((x) => x.gone !== true); },
    startsOnce: async () => w.once,
    creation: async (key) => { if (w.cut.read) lost("creation"); return w.creations.get(key) ?? null; },
    run: async (r) => {
      w.calls.push("run " + r.workspace);
      if (w.cut.run === "refused") { w.creations.set(r.birth!.key, { phase: "failed", agentId: null, error: "no", failedStage: "agent", outcomeUnknown: false }); throw new Error("no"); }
      if (w.cut.run === "before") throw new BeforeCreate("no link");
      if (w.cut.run === "never") { w.cut.read = true; return lost("create"); }
      // the daemon makes it once for a key
      const id = r.birth?.agentId ?? crypto.randomUUID();
      if (!r.birth || !w.creations.has(r.birth.key)) {
        const a = listed(id, r.labels, r.birth?.metadata ?? {}, r.workspace, agents.length);
        agents.push(a);
        if (r.birth) w.creations.set(r.birth.key, { phase: "completed", agentId: id, error: null, failedStage: null, outcomeUnknown: false });
      }
      if (w.cut.run === "after") { w.cut.read = true; return lost("create"); }
      return id;
    },
    send: async () => ({}), updateAgent: async (id, ch) => { const a = agents.find((x) => x.id === id); if (a) Object.assign(a.labels, ch.labels); },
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
  const home: PaseoPort = { ...port, agents: async () => [], workspaces: async () => [], host: async (sid: string) => { if (sid !== "far") throw new Error("no host " + sid); return port; } };
  const termOn: Host["termOn"] = async () => ({
    run: async (script, args) => {
      if (w.termLeft-- <= 0) throw new Error("the terminal went away");
      const r = spawnSync("sh", ["-c", script, "sh", ...args], { encoding: "utf8" });
      return { code: r.status, out: r.stdout.split("\n").map((l) => l.trimEnd()).filter((l) => l !== "").join("\n") };
    },
    close: async () => {},
  });
  /** The mission command as the lead there calls it; me: a doer there, by its lead's token. */
  const app = async (argv: string[], me = ""): Promise<{ code: number; out: string; err: string }> => {
    const said = { out: "", err: "" };
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, termOn, farLeadOf: (k: string) => (k === KEY ? { agentId: LEAD, serverId: "far", name: "far" } : null),
      out: (t) => { said.out += t; }, say: (t) => { said.out += t + "\n"; }, err: (t) => { said.err += t; } }) });
    const P = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: home, close: async () => {} }) }) });
    const a = missionApp({ cfg: { ...loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") }), cacheDir: join(dir, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: P }) });
    const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), a] }).ready;
    try {
      const code = await live.run(a.main, { input: { argv, agentId: me || LEAD, taskActor: "", cwd: proj, tty: false, tool: true, remote: { mission: KEY, host: "far", name: "far" }, ...(me ? { farDoer: true } : {}) } });
      return { code: code === 0 ? 0 : 1, ...said };
    } finally { await live.close(); }
  };
  const start = (n: number, why = WHYS[n - 1]!) => app(["doer", "start", KEY, "work", ...(n > 1 ? [FLAGS[n - 1]!, why] : [])]);
  const stop = (id = "") => app(["doer", "stop", KEY, "done with it", ...(id ? ["--id", id] : [])]);
  /** the link is back */
  const mend = () => { w.cut = {}; w.termLeft = Infinity; };
  return Object.assign(w, { app, start, stop, mend, port });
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

test("two starts at once on a linked host give one doer", async () => {
  const w = world();
  const r = await Promise.all([w.start(1), w.start(1)]);
  expect(r.map((x) => x.code).sort()).toEqual([0, 1]);
  expect(w.doers().length).toBe(1);
  expect(w.places().length).toBe(1);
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
