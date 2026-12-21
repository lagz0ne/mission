// The goal loop (the human, 12-21: "the loop of a mission should work like /goal or /loop: once given, the mission runs
// on until the goal is achieved or it is retired"). The Stop hook holds the turn of a lead while a leg of its road is
// ready and nothing waits: no worker of the mission runs, and the turn does not end on the human with an ask leg open.
// This file has a world of its own (a temp dir), so it never waits on the fixed world of the golden tests.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Config, loadConfig } from "../server/core/config.ts";
import { stopHook } from "../server/core/hooks.ts";
import { holdSays } from "./hook-cases.ts";

const ROOT = mkdtempSync(join(tmpdir(), "loop-hold-")), HOME = join(ROOT, "home"), LIVE = join(HOME, ".paseo"), OWN = join(ROOT, "own");
const NOW = Date.parse("2026-12-21T09:00:00Z"), ROAD = "mission road\n· road · 12-21 09:00 UTC\n  a leg\n";
const HOLD_LOG = join(HOME, ".cache", "lead-budget", "loop-hold.log"), NUDGE_LOG = join(HOME, ".cache", "lead-budget", "road-nudge.log");
const put = (f: string, text: string): void => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
put(join(ROOT, "config.json"), JSON.stringify({ projects: { alpha: join(ROOT, "proj", "alpha") }, ledgerDir: join(ROOT, "ledgers") }));
const cfg: Config = loadConfig({ HOME, MISSION_CONFIG: join(ROOT, "config.json") });
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

type LegLine = [leg: string, state: string, waits?: string];
let n = 0;
/** an agent as Paseo keeps it on disk; gives its id */
const agent = (labels: Record<string, string>, lastStatus = "idle", home = LIVE, more: Record<string, unknown> = {}): string => {
  const id = `${String(++n).padStart(8, "0")}-0000-4000-8000-000000000000`;
  put(join(home, "agents", "d1", id + ".json"), JSON.stringify({ id, labels, lastStatus, ...more }));
  return id;
};
/** a mission with a road, and its lead; gives the id of the lead */
const mission = (slug: string, road: LegLine[], home = LIVE): string => {
  put(join(ROOT, "ledgers", "alpha", slug + ".jsonl"), road.map(([leg, state, waits], i) =>
    JSON.stringify({ t: new Date(NOW - (road.length - i) * 60_000).toISOString(), by: "human", kind: "leg", leg, state, text: "what " + leg, ...(waits !== undefined ? { waits } : {}) })).join("\n") + "\n");
  return agent({ project: "alpha", mission: slug, role: "lead" }, "running", home);
};
const worker = (slug: string, lastStatus = "running", home = LIVE, more: Record<string, unknown> = {}): string =>
  agent({ project: "alpha", mission: slug, role: "worker", leg: "a", stream: "a.1" }, lastStatus, home, more);
const event = (last: string | undefined, more: Record<string, unknown> = {}): string => JSON.stringify({ hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: last, ...more });
const stop = (lead: string, last: string | undefined, more: Record<string, unknown> = {}, homes?: string[]): string => stopHook(cfg, lead, event(last, more), () => NOW, homes);
/** the reason of a block; "" when the turn may end */
const why = (out: string): string => { if (out === "") return ""; const j = JSON.parse(out); expect(j.decision).toBe("block"); return j.reason; };
const says = (slug: string, legs: string): string => holdSays("alpha/" + slug, legs);

describe("the Stop hook holds the turn of a lead while a leg is ready and nothing waits", () => {
  test("a leg is next, no worker runs: each end of a turn gets one go on", () => {
    const lead = mission("ready", [["a", "done"], ["b", "next"]]);
    // the words, once in full: the other tests take them from holdSays
    expect(why(stop(lead, "I fixed the test."))).toBe('Go on. Ready on your road: b. No worker of alpha/ready runs. Do the next step now. A turn ends only when nothing can move: a leg is ask (WAITING: human - <question, your pick>), a job runs (WAITING: jobs - <what runs>), or each leg is done or cut (WAITING: human - retire). A leg that waits on another leg: mission leg alpha/ready <leg> next "<what>" --waits <leg>.');
    for (const last of ["I fixed the test. Next I run the build.", ROAD + "WAITING: jobs - the build runs", ROAD + "WAITING: human - retire", ROAD + "WAITING: human - which one? my pick: A", "WAITING: jobs - with no road", "", undefined])
      expect({ last, why: why(stop(lead, last)) }).toEqual({ last, why: says("ready", "b") });
  });
  test("a leg that is now and has no worker is ready too; the legs in work come first, four names at most", () => {
    const lead = mission("many", [["a", "next"], ["b", "now"], ["c", "next"], ["d", "now"], ["e", "next"], ["f", "next"]]);
    expect(why(stop(lead, "done for now"))).toBe(says("many", "b, d, a, c and 2 more"));
    expect(why(stop(mission("one-now", [["a", "now"]]), ROAD + "WAITING: jobs - CI runs"))).toBe(says("one-now", "a"));
  });
  test("one block for a turn: the turn that was sent back ends; a helper inside the session is not the lead", () => {
    const lead = mission("once", [["a", "next"]]);
    expect(stop(lead, "WAITING: jobs - a job that is no worker", { stop_hook_active: true })).toBe("");
    expect(stop(lead, "done", { agent_id: "helper-1" })).toBe("");
    expect(why(stop(lead, "done"))).toBe(says("once", "a"));
  });

  test("a worker of the mission runs: the turn ends, with a report or with none", () => {
    const lead = mission("works", [["a", "now"], ["b", "next"]]);
    worker("works");
    for (const last of [ROAD + "WAITING: jobs - the worker of a runs", ROAD + "> WAITING: workers - one runs", "I started the worker."]) expect({ last, out: stop(lead, last) }).toEqual({ last, out: "" });
  });
  test("only a worker of this mission that runs now counts", () => {
    const lead = mission("alone", [["a", "now"]]);
    worker("other-mission");
    worker("alone", "idle");
    worker("alone", "closed");
    worker("alone", "error");
    worker("alone", "running", LIVE, { archivedAt: "2026-12-21T08:00:00.000Z" });
    agent({ project: "beta", mission: "alone", role: "worker" }, "running");
    agent({ project: "alpha", mission: "alone", role: "lead" }, "running");
    agent({ project: "alpha", mission: "alone" }, "running");
    agent({ "paseo.parent-agent-id": lead }, "running");
    put(join(LIVE, "agents", "d1", "broken.json"), '{"labels":{"role":"worker"');
    expect(why(stop(lead, ROAD + "WAITING: jobs - a worker runs"))).toBe(says("alone", "a"));
    worker("alone");
    expect(stop(lead, ROAD + "WAITING: jobs - a worker runs")).toBe("");
  });

  test("an ask leg is open: the turn ends on the human; each other end is held while a leg is ready", () => {
    const lead = mission("asks", [["q", "ask"], ["a", "next"], ["b", "next", "q"]]);
    expect(stop(lead, ROAD + "WAITING: human - q: which one? my pick: A")).toBe("");
    expect(stop(lead, ROAD + "**waiting: Human** - which one?\n\n  \n")).toBe("");
    expect(why(stop(lead, "I asked. Now I stop."))).toBe(says("asks", "a"));
    expect(why(stop(lead, ROAD + "WAITING: jobs - the build runs"))).toBe(says("asks", "a"));
  });
  test("a leg that waits on an open ask, or on a leg that is not done, is not ready", () => {
    // each leg left waits on the ask, straight or through another leg: nothing can move
    const blocked = mission("blocked", [["q", "ask"], ["a", "next", "q"], ["b", "next", "a"], ["c", "now", "x, q"], ["x", "done"]]);
    for (const last of ["I asked. Now I stop.", ROAD + "WAITING: human - q?"]) expect({ last, out: stop(blocked, last) }).toEqual({ last, out: "" });
    // a chain: only its first leg is ready
    expect(why(stop(mission("chain", [["a", "next"], ["b", "next", "a"], ["c", "next", "a,b"]]), "done"))).toBe(says("chain", "a"));
    // legs that are done or cut, and a leg that is not on the road, hold nothing back
    expect(why(stop(mission("past", [["a", "done"], ["x", "cut"], ["b", "next", "a,x,gone"]]), "done"))).toBe(says("past", "b"));
  });
  test("the last --waits wins, an empty one clears it, and a cut ends it", () => {
    expect(why(stop(mission("rewait", [["q", "ask"], ["a", "next", "q"], ["a", "next", ""]]), "done"))).toBe(says("rewait", "a"));
    expect(stop(mission("kept", [["q", "ask"], ["a", "next", "q"], ["a", "now"]]), "done")).toBe("");
    expect(why(stop(mission("again", [["q", "ask"], ["a", "next", "q"], ["a", "cut"], ["a", "next"]]), "done"))).toBe(says("again", "a"));
  });
  test("each leg is done or cut: the turn ends, so WAITING: human - retire passes", () => {
    const lead = mission("met", [["a", "done"], ["b", "cut"], ["c", "done"]]);
    for (const last of [ROAD + "The goal is met: proof in docs/e.txt.\nWAITING: human - retire", "All done."]) expect({ last, out: stop(lead, last) }).toEqual({ last, out: "" });
  });

  test("the road nudge stays, with its log, where the hold says nothing", () => {
    rmSync(NUDGE_LOG, { force: true });
    const met = mission("nudge-met", [["a", "done"]]), asks = mission("nudge-asks", [["q", "ask"], ["a", "next"]]);
    expect(why(stop(met, "All is done.\n\nWAITING: human - retire"))).toBe("Your report to the human has no road. Run: mission road alpha/nudge-met. Then send only the output of mission road alpha/nudge-met, in a code block, and the end line. Do not send the report again: the human has read the news.");
    expect(why(stop(asks, "WAITING: human - q?"))).toContain("Your report to the human has no road. Run: mission road alpha/nudge-asks.");
    const none = mission("nudge-none", []);
    expect(why(stop(none, "WAITING: human - where to start?"))).toContain("Your mission has no road yet.");
    worker("nudge-asks");
    expect(why(stop(asks, ROAD + "WAITING: jobs - a worker runs"))).toContain("Legs on your road wait on the human: q.");
    expect(readFileSync(NUDGE_LOG, "utf8").replace(/^\S+ /gm, "")).toBe(`${met.slice(0, 7)} alpha/nudge-met human no-road-in-report\n${asks.slice(0, 7)} alpha/nudge-asks human no-road-in-report\n`
      + `${none.slice(0, 7)} alpha/nudge-none human no-road\n${asks.slice(0, 7)} alpha/nudge-asks jobs ok-road ask-hidden:q\n`);
  });
  test("each hold is one line in loop-hold.log; the log of the road nudge gets none", () => {
    rmSync(HOLD_LOG, { force: true }); rmSync(NUDGE_LOG, { force: true });
    const lead = mission("logged", [["a", "now"], ["b", "next"]]);
    stop(lead, "WAITING: jobs - no road and no worker");
    stop(lead, "done");
    stop(lead, "done", { stop_hook_active: true });
    expect(readFileSync(HOLD_LOG, "utf8")).toBe(`2026-12-21T09:00:00.000Z ${lead.slice(0, 7)} alpha/logged jobs ready:a,b\n2026-12-21T09:00:00.000Z ${lead.slice(0, 7)} alpha/logged none ready:a,b\n`);
    expect(() => readFileSync(NUDGE_LOG, "utf8")).toThrow();
  });

  test("old ledgers read: legs with no waits, lines that are no JSON, lines of other kinds; a mission with no ledger", () => {
    const lead = mission("old", []);
    put(join(ROOT, "ledgers", "alpha", "old.jsonl"), [
      '{"t":"2026-11-01T00:00:00Z","by":"paseo-1234567","stream":"s1","kind":"open","text":"a stream that says \\"kind\\":\\"leg\\" in its text","check":"true"}',
      '{"t":"2026-11-01T00:01:00Z","by":"human","kind":"leg","leg":"one","state":"done","text":"shipped abc1234"}',
      'not json "kind":"leg"',
      '{"t":"2026-11-01T00:02:00Z","by":"human","kind":"leg","leg":"two","state":"next","text":"the next one","after":"one"}',
      '{"t":"2026-11-01T00:03:00Z","by":"human","kind":"leg","leg":"constructor","state":"next","text":"a leg with the name of a thing each object has","waits":"toString"}',
      "",
    ].join("\n"));
    expect(why(stop(lead, "done"))).toBe(says("old", "two, constructor"));
    expect(stop(agent({ project: "alpha", mission: "no-ledger", role: "lead" }), "done")).toBe("");
  });
  test("who is held: a lead only; a reporter has no road", () => {
    mission("who", [["a", "next"]]);
    put(join(ROOT, "ledgers", "alpha", "reporter.jsonl"), JSON.stringify({ t: "2026-12-21T08:00:00Z", by: "human", kind: "leg", leg: "a", state: "now", text: "a mission of the board" }) + "\n");
    expect(stop(agent({ project: "alpha", mission: "reporter", role: "lead" }), "done")).toBe("");
    expect(stop(agent({ project: "alpha", mission: "who", role: "worker" }, "running"), "done")).toBe("");
    expect(stop(agent({}), "done")).toBe("");
    expect(stop("99999999-0000-4000-8000-000000000000", "done")).toBe("");
    expect(stop("", "done")).toBe("");
    expect(stopHook(cfg, agent({ project: "alpha", mission: "who", role: "lead" }), "not json", () => NOW)).toBe("");
  });
});

describe("a lead of Mission's own daemon: its record, and those of its workers, are in the home of that daemon", () => {
  test("the hook reads each home it is given", () => {
    const lead = mission("far", [["a", "next"]], OWN);
    expect(stop(lead, "done")).toBe("");
    expect(why(stop(lead, "done", {}, [LIVE, OWN]))).toBe(says("far", "a"));
    worker("far", "running", OWN);
    expect(stop(lead, "done", {}, [LIVE, OWN])).toBe("");
    // a worker in the other home counts for a lead of this home, and one home named twice is read once
    const near = mission("near", [["a", "next"]]);
    worker("near", "running", OWN);
    expect(why(stop(near, "done"))).toBe(says("near", "a"));
    expect(stop(near, "done", {}, [LIVE, OWN, LIVE])).toBe("");
  });
  test("the hook bin, as Claude Code starts it, reads the live home and Mission's daemon's home", () => {
    const BIN = join(import.meta.dir, "..", "bin", "mission-hook");
    const run = (id: string, last: string, more: Record<string, string> = {}) => spawnSync(BIN, ["stop"], { input: event(last), encoding: "utf8", cwd: ROOT,
      env: { PATH: process.env.PATH ?? "", HOME, MISSION_CONFIG: join(ROOT, "config.json"), MISSION_SOCKET: "off", MISSION_DAEMON_HOME: OWN, PASEO_AGENT_ID: id, ...more } });
    const lead = mission("bin-far", [["a", "done"], ["b", "next"]], OWN), r = run(lead, ROAD + "WAITING: jobs - nothing runs");
    expect({ why: why(r.stdout), code: r.status }).toEqual({ why: says("bin-far", "b"), code: 0 });
    // the agent's own PASEO_HOME may name either home: the other one is read too
    expect(why(run(lead, "done", { PASEO_HOME: OWN }).stdout)).toBe(says("bin-far", "b"));
    expect(why(run(mission("bin-near", [["a", "next"]]), "done", { PASEO_HOME: OWN }).stdout)).toBe(says("bin-near", "a"));
    worker("bin-far", "running", OWN);
    expect(run(lead, ROAD + "WAITING: jobs - the worker of b runs")).toMatchObject({ stdout: "", status: 0 });
    // a home of some other Paseo (a scratch PASEO_HOME) has no other home beside it
    expect(run(lead, "done", { PASEO_HOME: join(ROOT, "scratch") })).toMatchObject({ stdout: "", status: 0 });
  }, 30_000);
});
