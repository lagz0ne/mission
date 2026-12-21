// delegation: per mission, the legs done in a window, the build legs (a stream of the leg closed with a sha), the
// workers its leads started, and the share of build legs that had a worker.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { delegation, readAgents, readLedgers, table } from "../scripts/delegation.ts";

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
rec(other, "wb", { id: "w4444444-eeee", createdAt: T(2, 1), labels: { project: "p", mission: "a", role: "worker", leg: "old" } });
rec(home, "wb", { id: "lead2222-ffff", createdAt: T(14, 0), labels: { project: "p", mission: "b", role: "lead" } });
// a child of an agent that is no lead: none of ours
rec(home, "wb", { id: "w5555555-gggg", createdAt: T(15, 1), labels: { "paseo.parent-agent-id": "nobody" } });
mkdirSync(join(home, "agents", "wc"), { recursive: true });
writeFileSync(join(home, "agents", "wc", "bad.json"), "{not json");
writeFileSync(join(home, "agents", "wc", ".hidden.json"), "{}");

describe("delegation", () => {
  test("legs done, build legs, workers and the share, per mission", () => {
    const agents = readAgents([home, other, home]);
    expect(agents.map((a) => a.id).sort()).toEqual(["lead1111-aaaa", "lead2222-ffff", "w1111111-bbbb", "w2222222-cccc", "w3333333-dddd", "w4444444-eeee", "w5555555-gggg"]);
    const ls = readLedgers(ledgers, ["p", "q", "none"]);
    expect(ls.map((l) => l.key)).toEqual(["p/a", "p/b", "q/c"]);
    const r = delegation(ls, agents, Date.parse(T(14, 0)), Date.parse(T(20, 0)));
    expect(r.missions).toEqual([
      { mission: "p/a", legsDone: 4, buildLegs: 3, workers: 3, buildWithWorker: 2, share: 2 / 3, legs: { done: ["x", "y", "z", "page"], build: ["x", "y", "z"], withWorker: ["x", "y"] } },
      { mission: "p/b", legsDone: 1, buildLegs: 1, workers: 0, buildWithWorker: 0, share: 0, legs: { done: ["q"], build: ["q"], withWorker: [] } },
    ]);
    expect(r.total).toEqual({ mission: "all", legsDone: 5, buildLegs: 4, workers: 3, buildWithWorker: 2, share: 0.5 });
    // a window with the old leg only: its worker started in it too; p/b did nothing then, so it is left out
    const old = delegation(ls, agents, Date.parse(T(1, 0)), Date.parse(T(3, 0)));
    expect(old.missions.map((m) => [m.mission, m.legsDone, m.buildLegs, m.workers, m.buildWithWorker])).toEqual([["p/a", 1, 1, 1, 1]]);
  });
  test("a table, and no build legs gives a dash", () => {
    const r = delegation(readLedgers(ledgers, ["p"]), [], Date.parse(T(14, 0)), Date.parse(T(20, 0)));
    const out = table(r);
    expect(out.split("\n")[0]).toMatch(/^mission\s+legs done\s+build legs\s+workers\s+build w\/ worker\s+share$/);
    expect(out).toContain("p/a");
    // with no agent records, the ledger's worker step still names leg y
    expect(out).toMatch(/all\s+5\s+4\s+0\s+1\s+25%/);
    expect(table(delegation([], [], 0, 1))).toMatch(/all\s+0\s+0\s+0\s+0\s+-/);
  });
});
