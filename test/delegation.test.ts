// delegation: per mission, the legs done in a window, the build legs (a stream of the leg closed with a sha), the
// workers its leads started, and the share of build legs that had a worker.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { actorOf, type Agent, delegation, readAgents, readFarLeads, readLedgers, table } from "../scripts/delegation.ts";

const root = mkdtempSync(join(tmpdir(), "delegation-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const T = (d: number, h: number) => new Date(Date.UTC(2026, 11, d, h)).toISOString().replace(".000", "");
const L = (x: Record<string, unknown>) => JSON.stringify(x);

// two missions of project p: a (a mediator: workers on two of three build legs) and b (no workers)
const ledgers = join(root, "ledgers"), home = join(root, "home"), other = join(root, "other");
mkdirSync(join(ledgers, "p"), { recursive: true });
mkdirSync(join(ledgers, "q"), { recursive: true });
writeFileSync(join(ledgers, "p", "a.jsonl"), [
  L({ t: T(10, 1), by: "human", stream: "-", kind: "step", text: "worktree: /w on m-a" }),
  // x: built by worker w1 (its labels name the leg), closed with a sha, done in the window
  L({ t: T(15, 1), by: "paseo-lead111", stream: "x.1", kind: "open", text: "build x", leg: "x", check: "bun test" }),
  L({ t: T(15, 2), by: "paseo-lead111", stream: "x.1", kind: "close", text: "shipped a1b2c3d4 (x)" }),
  L({ t: T(15, 2), by: "mission", stream: "x.1", kind: "result", res: "ok", rc: 0 }),
  L({ t: T(15, 3), by: "paseo-lead111", kind: "leg", leg: "x", state: "done", text: "x done" }),
  // y: closed with a sha; its worker has no leg label, the ledger names it in a worker step
  L({ t: T(16, 1), by: "paseo-lead111", stream: "y.1", kind: "open", text: "build y", leg: "y" }),
  L({ t: T(16, 1), by: "paseo-lead111", stream: "y.1", kind: "step", text: "worker w2222222 src/y.ts started next: review diff" }),
  L({ t: T(16, 2), by: "paseo-lead111", stream: "y.1", kind: "close", text: "commit 9f8e7d6c5b" }),
  L({ t: T(16, 3), by: "paseo-lead111", kind: "leg", leg: "y", state: "done", text: "y done" }),
  // z: the lead built it alone (a sha, no worker)
  L({ t: T(17, 1), by: "paseo-lead111", stream: "z", kind: "open", text: "build z", leg: "z" }),
  L({ t: T(17, 2), by: "paseo-lead111", stream: "z", kind: "close", text: "landed cafe1234 on main" }),
  L({ t: T(17, 3), by: "paseo-lead111", kind: "leg", leg: "z", state: "done", text: "z" }),
  // page: done, no sha (no build leg); mail lines are no work; a bad line is skipped
  L({ t: T(17, 4), by: "paseo-lead111", stream: "page.r", kind: "open", text: "review", leg: "page" }),
  L({ t: T(17, 4), by: "paseo-lead111", stream: "page.r", kind: "close", text: "agreed, 1234567 chars" }),
  L({ t: T(17, 5), by: "paseo-lead111", kind: "leg", leg: "page", state: "done", text: "page" }),
  L({ t: T(17, 5), by: "x", kind: "msg", leg: "page", state: "done", text: "deadbeef1" }),
  "not json",
  // old: done before the window
  L({ t: T(1, 1), by: "paseo-lead111", stream: "old", kind: "open", text: "old", leg: "old" }),
  L({ t: T(1, 2), by: "paseo-lead111", stream: "old", kind: "close", text: "shipped abcdef12" }),
  L({ t: T(1, 3), by: "paseo-lead111", kind: "leg", leg: "old", state: "done", text: "old" }),
  // x done twice: counted once
  L({ t: T(18, 1), by: "paseo-lead111", kind: "leg", leg: "x", state: "done", text: "x again" }),
].join("\n") + "\n");
// an old bash ledger: no leg on the open line, the stream names the leg (q.1 is leg q)
writeFileSync(join(ledgers, "p", "b.jsonl"), [
  L({ t: T(15, 1), by: "paseo-lead222", stream: "q.1", kind: "open", text: "q" }),
  L({ t: T(15, 2), by: "paseo-lead222", stream: "q.1", kind: "close", text: "shipped 0a1b2c3" }),
  L({ t: T(15, 3), by: "paseo-lead222", kind: "leg", leg: "q", state: "done", text: "q" }),
].join("\n") + "\n");
writeFileSync(join(ledgers, "q", "c.jsonl"), "");

const rec = (dir: string, d: string, r: Record<string, unknown>) => { mkdirSync(join(dir, "agents", d), { recursive: true }); writeFileSync(join(dir, "agents", d, String(r.id) + ".json"), JSON.stringify(r)); };
rec(home, "wa", { id: "lead1111-aaaa", createdAt: T(14, 0), labels: { project: "p", mission: "a", role: "lead", gen: "1" } });
rec(home, "wa", { id: "w1111111-bbbb", createdAt: T(15, 1), labels: { project: "p", mission: "a", role: "worker", leg: "x", stream: "x.1", "paseo.parent-agent-id": "lead1111-aaaa" } });
// a child of the lead, no labels of its own but the parent: a worker of mission a
rec(home, "wa", { id: "w2222222-cccc", createdAt: T(16, 1), labels: { "paseo.parent-agent-id": "lead1111-aaaa" } });
// a reviewer: a worker of a, no leg
rec(other, "wb", { id: "w3333333-dddd", createdAt: T(16, 5), archivedAt: T(16, 6), labels: { project: "p", mission: "a", role: "worker" } });
// started before the window: not counted as started, but its leg still had a worker
rec(other, "wb", { id: "w4444444-eeee", createdAt: T(1, 1), labels: { project: "p", mission: "a", role: "worker", leg: "old" } });
rec(home, "wb", { id: "lead2222-ffff", createdAt: T(14, 0), labels: { project: "p", mission: "b", role: "lead" } });
// a child of an agent that is no lead: none of ours
rec(home, "wb", { id: "w5555555-gggg", createdAt: T(15, 1), labels: { "paseo.parent-agent-id": "nobody" } });
mkdirSync(join(home, "agents", "wc"), { recursive: true });
writeFileSync(join(home, "agents", "wc", "bad.json"), "{not json");
writeFileSync(join(home, "agents", "wc", ".hidden.json"), "{}");

describe("historical delegation", () => {
  const time = (h: number) => Date.parse(T(15, h));
  const open = (h: number, stream: string, leg?: string) => ({ t: T(15, h), kind: "open", stream, leg });
  const step = (h: number, stream: string, text: string) => ({ t: T(15, h), kind: "step", stream, text });
  const close = (h: number, stream: string) => ({ t: T(15, h), kind: "close", stream, text: "shipped abc1234" });
  const state = (h: number, leg: string, state = "done") => ({ t: T(15, h), kind: "leg", leg, state });
  const worker = (h: number, labels: Record<string, string>) => ({
    id: "abc12345", created: time(h), labels: { project: "p", mission: "a", role: "worker", ...labels },
  });
  const report = (lines: Record<string, unknown>[], agents: ReturnType<typeof worker>[] = []) =>
    delegation([{ key: "p/a", lines }], agents, time(2), time(10)).missions[0];
  const assignment = "worker 5c2bb236 src/a.ts started next: review diff";
  const solo = [open(1, "job", "a"), close(3, "job"), state(4, "a")];

  test("review: opens, steps and closes at or after until cannot rewrite a build", () => {
    const before = report([...solo, state(5, "b")]);
    for (const future of [open(10, "job", "b"), step(11, "job", assignment), close(12, "b.1")])
      expect(report([...solo, state(5, "b"), future])).toEqual(before);
  });

  test("review: a future worker record cannot delegate a past build", () => {
    expect(report(solo, [worker(10, { leg: "a" })])).toEqual(report(solo));
  });

  test("review: stream labels use the explicit leg at launch, even before since and before reuse", () => {
    const row = report([...solo, open(5, "job", "b"), close(6, "job"), state(7, "b")], [worker(1, { stream: "job" })]);
    expect(row.workers).toBe(0);
    expect(row.legs).toEqual({ done: ["a", "b"], build: ["a", "b"], withWorker: ["a"], byDoer: [] });
  });

  test("review: a worker stream label follows open --leg instead of the stream name", () => {
    expect(report(solo, [worker(2, { stream: "job" })]).legs.withWorker).toEqual(["a"]);
  });

  test("review: legacy stream names preserve the longest dotted leg", () => {
    const row = report([open(1, "a.b.1"), close(3, "a.b.1"), state(4, "a"), state(5, "a.b")], [worker(2, { stream: "a.b.1" })]);
    expect(row.legs.build).toEqual(["a.b"]);
    expect(row.legs.withWorker).toEqual(["a.b"]);
  });

  test("review: assignments stay in the leg lifetime where they were made", () => {
    const lines = [open(0, "job", "a"), step(1, "job", assignment), state(2, "a", "cut"), state(3, "a", "now"),
      open(4, "job", "a"), close(5, "job"), state(6, "a"), step(7, "job", assignment)];
    expect(report(lines).legs.withWorker).toEqual([]);
  });

  test("review: reopening a completed leg cannot give its earlier build a worker", () => {
    const row = report([...solo, open(5, "job", "a")], [worker(6, { stream: "job" })]);
    expect(row.legs.withWorker).toEqual([]);
  });

  test("review: count assignment IDs, skip prose and malformed tokens", () => {
    const assigned = (text: string) => report([solo[0], step(2, "job", text), ...solo.slice(1)]).legs.withWorker;
    expect(assigned(assignment)).toEqual(["a"]);
    expect(assigned("worker w2222222 src/a.ts started next: review diff")).toEqual(["a"]);
    expect(assigned("worker 64d5b05a-51e7-4a76-954b-7ac6b06e4d86 started next: review diff")).toEqual(["a"]);
    for (const text of ["worker unavailable, built solo", "worker unavailable", "worker unavailable started next: review diff", "worker 5c2bb236! started"])
      expect(assigned(text)).toEqual([]);
  });

  test("rereview: a worker launched after the leg is done cannot credit the finished run", () => {
    expect(report(solo, [worker(5, { leg: "a" })]).legs.withWorker).toEqual([]);
    expect(report([...solo, open(5, "job", "a")], [worker(5, { leg: "a" })]).legs.withWorker).toEqual([]);
  });

  test("rereview: a worker launched after the leg is done counts for its next lifetime", () => {
    const again = [...solo, open(6, "job2", "a"), close(7, "job2"), state(8, "a")];
    expect(report(again, [worker(5, { leg: "a" })]).legs.withWorker).toEqual(["a"]);
    expect(report([...again.slice(0, 3), state(5, "a", "cut"), ...again.slice(3)], [worker(4, { leg: "a" })]).legs.withWorker).toEqual([]);
  });

  test("rereview: reopening a stream without --leg keeps its last explicit leg", () => {
    const paused = { t: T(15, 2), kind: "close", stream: "job", text: "paused" };
    const row = report([open(1, "job", "a"), paused, open(3, "job"), close(5, "job"), state(6, "a")], [worker(4, { stream: "job" })]);
    expect(row.legs).toEqual({ done: ["a"], build: ["a"], withWorker: ["a"], byDoer: [] });
  });
});

describe("delegation", () => {
  test("legs done, build legs, workers and the share, per mission", () => {
    const agents = readAgents([home, other, home]);
    expect(agents.map((a) => a.id).sort()).toEqual(["lead1111-aaaa", "lead2222-ffff", "w1111111-bbbb", "w2222222-cccc", "w3333333-dddd", "w4444444-eeee", "w5555555-gggg"]);
    const ls = readLedgers(ledgers, ["p", "q", "none"]);
    expect(ls.map((l) => l.key)).toEqual(["p/a", "p/b", "q/c"]);
    const r = delegation(ls, agents, Date.parse(T(14, 0)), Date.parse(T(20, 0)));
    expect(r.missions).toEqual([
      { mission: "p/a", legsDone: 4, buildLegs: 3, workers: 3, buildWithWorker: 2, share: 2 / 3, buildByDoer: 0, doerShare: 0, legs: { done: ["x", "y", "z", "page"], build: ["x", "y", "z"], withWorker: ["x", "y"], byDoer: [] } },
      { mission: "p/b", legsDone: 1, buildLegs: 1, workers: 0, buildWithWorker: 0, share: 0, buildByDoer: 0, doerShare: 0, legs: { done: ["q"], build: ["q"], withWorker: [], byDoer: [] } },
    ]);
    expect(r.total).toEqual({ mission: "all", legsDone: 5, buildLegs: 4, workers: 3, buildWithWorker: 2, share: 0.5, buildByDoer: 0, doerShare: 0 });
    // a window with the old leg only: its worker started in it too; p/b did nothing then, so it is left out
    const old = delegation(ls, agents, Date.parse(T(1, 0)), Date.parse(T(3, 0)));
    expect(old.missions.map((m) => [m.mission, m.legsDone, m.buildLegs, m.workers, m.buildWithWorker])).toEqual([["p/a", 1, 1, 1, 1]]);
  });
  test("a table, and no build legs gives a dash", () => {
    const r = delegation(readLedgers(ledgers, ["p"]), [], Date.parse(T(14, 0)), Date.parse(T(20, 0)));
    const out = table(r);
    expect(out.split("\n")[0]).toMatch(/^mission\s+legs done\s+build legs\s+workers\s+build w\/ worker\s+share\s+by doer\s+doer share$/);
    expect(out).toContain("p/a");
    // with no agent records, the ledger's worker step still names leg y
    expect(out).toMatch(/all\s+5\s+4\s+0\s+1\s+25%\s+0\s+0%$/);
    expect(table(delegation([], [], 0, 1))).toMatch(/all\s+0\s+0\s+0\s+0\s+-\s+0\s+-$/);
  });
});

describe("by a doer", () => {
  const at = (h: number) => T(21, h);
  const build = (leg: string, h: number, by: string) => [
    { t: at(h), by, stream: leg + ".1", kind: "open", text: leg, leg },
    { t: at(h), by, stream: leg + ".1", kind: "close", text: "shipped " + "abc1234".replace("abc", leg.slice(0, 1) === "a" ? "abc" : "def") },
    { t: at(h), by: "paseo-lead777", kind: "leg", leg, state: "done", text: leg },
  ];
  const agents: Agent[] = [
    { id: "lead777-0000", created: Date.parse(at(1)), labels: { project: "p", mission: "a", role: "lead" } },
    { id: "doer888-0000", created: Date.parse(at(1)), labels: { project: "p", mission: "a", role: "doer", "paseo.parent-agent-id": "lead777-0000" } },
    { id: "work999-0000", created: Date.parse(at(1)), labels: { project: "p", mission: "a", role: "worker" } },
  ];
  const farLeads = new Map([["p/a", new Set(["far1111-aaaa-bbbb"])]]);
  const run = (lines: Record<string, unknown>[], o = { farLeads }) => delegation([{ key: "p/a", lines }], agents, Date.parse(at(0)), Date.parse(at(20)), o).missions[0];

  test("a build closed by a local doer, a far doer, the lead, a far lead, a worker, the tool", () => {
    const r = run([...build("loc", 2, "paseo-doer888"), ...build("far", 3, "paseo-feed123@vibea"), ...build("lead", 4, "paseo-lead777"),
      ...build("farlead", 5, "paseo-far1111@vibea"), ...build("wrk", 6, "paseo-work999"), ...build("tool", 7, "mission")]);
    expect(r?.legs.build).toEqual(["loc", "far", "lead", "farlead", "wrk", "tool"]);
    expect(r?.legs.byDoer).toEqual(["loc", "far"]);
    expect(r?.buildByDoer).toBe(2);
    expect(r?.doerShare).toBe(2 / 6);
  });
  test("a far lead named in a step (lead <id7>) is no doer; with no tokens file a far lead counts as a doer", () => {
    const named = [{ t: at(1), by: "human", stream: "-", kind: "step", text: "gen 3 lead feed123 on vibea" }, ...build("far", 3, "paseo-feed123@vibea")];
    expect(run(named)?.legs.byDoer).toEqual([]);
    expect(run(build("farlead", 5, "paseo-far1111@vibea"), { farLeads: new Map() })?.legs.byDoer).toEqual(["farlead"]);
  });
  test("a close with no sha is no build; a doer's close before since does not count", () => {
    const nosha = [{ t: at(2), by: "paseo-doer888", stream: "n.1", kind: "open", text: "n", leg: "n" }, { t: at(2), by: "paseo-doer888", stream: "n.1", kind: "close", text: "done, no commit" }, { t: at(2), by: "paseo-lead777", kind: "leg", leg: "n", state: "done", text: "n" }];
    expect(run(nosha)?.legs).toMatchObject({ done: ["n"], build: [], byDoer: [] });
    const before = build("old", 2, "paseo-doer888").map((l) => ({ ...l, t: T(20, 2) }));
    expect(run(before)?.legs).toEqual({ done: [], build: [], withWorker: [], byDoer: [] });
  });
  test("all: a row for each ledger, even with nothing done", () => {
    const r = delegation([{ key: "p/a", lines: [] }, { key: "p/z", lines: [] }], [], Date.parse(at(0)), Date.parse(at(20)), { all: true });
    expect(r.missions.map((m) => [m.mission, m.legsDone, m.buildByDoer, m.doerShare])).toEqual([["p/a", 0, 0, null], ["p/z", 0, 0, null]]);
  });
  test("actors, and the far leads of a tokens file", () => {
    expect(actorOf("paseo-abc1234")).toEqual({ id7: "abc1234", host: "" });
    expect(actorOf("paseo-abc1234@vibea")).toEqual({ id7: "abc1234", host: "vibea" });
    expect(actorOf("mission")).toBeNull();
    expect(actorOf("human")).toBeNull();
    const f = join(root, "tokens.json");
    writeFileSync(f, JSON.stringify({ version: 1, leads: [{ mission: "p/a", agentId: "far1111-x", hash: "h" }, { mission: "", agentId: "sender-t", kind: "sender", to: ["p/a"] }, { mission: "p/a", agentId: "far2222-y" }, null] }));
    expect([...(readFarLeads(f).get("p/a") ?? [])]).toEqual(["far1111-x", "far2222-y"]);
    // as the store writes it: by the token's hash
    writeFileSync(f, JSON.stringify({ version: 1, leads: { h1: { mission: "p/a", agentId: "far3333-z", serverId: "s", at: 1 }, h2: { mission: "p/b", agentId: "far4444-w" } } }));
    expect([...(readFarLeads(f).get("p/a") ?? [])]).toEqual(["far3333-z"]);
    expect(readFarLeads(join(root, "none.json")).size).toBe(0);
    // a parked lead (its archive waits) is a lead still; a file that does not read is an error, not "no leads"
    writeFileSync(f, JSON.stringify({ version: 1, leads: {}, parked: [{ mission: "p/a", agentId: "far5555-p", serverId: "s" }] }));
    expect([...(readFarLeads(f).get("p/a") ?? [])]).toEqual(["far5555-p"]);
    writeFileSync(f, "{not json");
    expect(() => readFarLeads(f)).toThrow(/does not read/);
  });
});
