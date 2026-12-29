// The goal loop (the human, 12-21: "the loop of a mission should work like /goal or /loop: once given, the mission runs
// on until the goal is achieved or it is retired"). The Stop hook holds the turn of a lead while a leg of its road is
// ready and nothing waits: no worker of the mission runs. An ask lets the turn end only when each leg left waits on it.
// This file has a world of its own (a temp dir), so it never waits on the fixed world of the golden tests.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Config, loadConfig } from "../server/core/config.ts";
import { roadNudge, sessionStartHook, stopHook } from "../server/core/hooks.ts";
import { holdSays } from "./hook-cases.ts";

const ROOT = mkdtempSync(join(tmpdir(), "loop-hold-")), HOME = join(ROOT, "home"), LIVE = join(HOME, ".paseo"), OWN = join(ROOT, "own");
const NOW = Date.parse("2026-12-21T09:00:00Z"), ROAD = "mission road\n<key> · road · 12-21 09:00 UTC\n  a leg\n  ◎  end    Done when\n";
const HOLD_LOG = join(HOME, ".cache", "lead-budget", "loop-hold.log"), NUDGE_LOG = join(HOME, ".cache", "lead-budget", "road-nudge.log");
const put = (f: string, text: string): void => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
put(join(ROOT, "config.json"), JSON.stringify({ projects: { alpha: join(ROOT, "proj", "alpha") }, ledgerDir: join(ROOT, "ledgers") }));
const cfg: Config = loadConfig({ HOME, MISSION_CONFIG: join(ROOT, "config.json") });
// the daemons of the two homes "run": the pid file of each names a process that is there (this one)
for (const home of [LIVE, OWN]) put(join(home, "paseo.pid"), JSON.stringify({ pid: process.pid }));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

type LegLine = [leg: string, state: string, waits?: string];
let n = 0;
/** the mission of each agent here, for the header of its road: a text says <key> for it */
const keys = new Map<string, string>(), keyed = (id: string, last: string | undefined): string | undefined => last?.replaceAll("<key>", keys.get(id) ?? "");
/** an agent as Paseo keeps it on disk; gives its id */
const agent = (labels: Record<string, string>, lastStatus = "idle", home = LIVE, more: Record<string, unknown> = {}): string => {
  const id = `${String(++n).padStart(8, "0")}-0000-4000-8000-000000000000`;
  put(join(home, "agents", "d1", id + ".json"), JSON.stringify({ id, labels, lastStatus, ...more }));
  keys.set(id, `${labels.project}/${labels.mission}`);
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
const stop = (lead: string, last: string | undefined, more: Record<string, unknown> = {}, homes?: string[], now = NOW): string => stopHook(cfg, lead, event(keyed(lead, last), more), () => now, homes ? { homes } : {});
/** the reason of a block; "" when the turn may end */
const why = (out: string): string => { if (out === "") return ""; const j = JSON.parse(out); expect(j.decision).toBe("block"); return j.reason; };
const says = (slug: string, legs: string): string => holdSays("alpha/" + slug, legs);

describe("the Stop hook holds the turn of a lead while a leg is ready and nothing waits", () => {
  test("a leg is next, no worker runs: each end of a turn gets one go on", () => {
    const lead = mission("ready", [["a", "done"], ["b", "next"]]);
    // the words, once in full: the other tests take them from holdSays
    expect(why(stop(lead, "I fixed the test."))).toBe('Go on. Ready on your road: b. No doer of alpha/ready runs. Review returned work or assign the next build to a registered Mission doer. If no doer is available or dispatch fails, record the blocker and ask for access. Never implement it yourself or substitute a session subagent. A turn ends only when nothing can move: a leg is ask (WAITING: human - <the pin of the question, or its ask leg when no pin stands, your pick>), a job runs (WAITING: jobs - <what runs>), or each leg is done or cut (WAITING: human - retire). A leg that waits on another leg: mission leg alpha/ready <leg> next "<what>" --waits <leg>.');
    for (const last of ["I fixed the test. Next I run the build.", ROAD + "WAITING: human - retire", ROAD + "WAITING: human - which one? my pick: A", "WAITING: human - with no road", "", undefined])
      expect({ last, why: why(stop(lead, last)) }).toEqual({ last, why: says("ready", "b") });
  });
  // speed.1 (12-21): 15 of 18 holds were turns that ended "WAITING: jobs", each ~37 s longer. The hold text says a
  // running job ends a turn, so the hold trusts that word: "jobs" and the old "workers" pass, with no worker at all.
  test("WAITING: jobs or WAITING: workers ends the turn while a leg is ready and no worker runs; the hold logs no line", () => {
    rmSync(HOLD_LOG, { force: true }); rmSync(NUDGE_LOG, { force: true });
    const lead = mission("trust", [["a", "done"], ["b", "next"], ["c", "now"]]);
    for (const last of [ROAD + "WAITING: jobs - the build runs", ROAD + "> WAITING: workers - two run", ROAD + "**waiting: Jobs** - CI runs\n\n  \n"])
      expect({ last, out: stop(lead, last) }).toEqual({ last, out: "" });
    expect(existsSync(HOLD_LOG)).toBe(false);
    expect(existsSync(NUDGE_LOG)).toBe(false);
    // the same ready road, with no such word: held
    expect(why(stop(lead, ROAD + "WAITING: human - which one? my pick: A"))).toBe(says("trust", "c, b"));
    // past the hold, the road nudge still speaks: a report with no road, an ask that the end line hides
    expect(why(stop(agent({ project: "alpha", mission: "trust", role: "lead" }), "WAITING: jobs - with no road"))).toContain("Your report to the human has no road. Run: mission road alpha/trust.");
    const asks = mission("trust-asks", [["q", "ask"], ["a", "next"]]);
    expect(why(stop(asks, ROAD + "WAITING: workers - one runs"))).toContain("Legs on your road wait on the human: q. Your end line says WAITING: workers");
    expect(why(stop(asks, ROAD + "WAITING: jobs - the build runs"))).toContain("Legs on your road wait on the human: q. Your end line says WAITING: jobs");
    expect(readFileSync(HOLD_LOG, "utf8")).toBe(`2026-12-21T09:00:00.000Z ${lead.slice(0, 7)} alpha/trust human ready:c,b\n`);
  });
  test("a leg that is now and has no worker is ready too; the legs in work come first, four names at most", () => {
    const lead = mission("many", [["a", "next"], ["b", "now"], ["c", "next"], ["d", "now"], ["e", "next"], ["f", "next"]]);
    expect(why(stop(lead, "done for now"))).toBe(says("many", "b, d, a, c and 2 more"));
    expect(why(stop(mission("one-now", [["a", "now"]]), ROAD + "WAITING: human - which one? my pick: A"))).toBe(says("one-now", "a"));
  });
  test("one block for a turn: the turn that was sent back ends; a helper inside the session is not the lead", () => {
    const lead = mission("once", [["a", "next"]]);
    expect(stop(lead, "WAITING: human - which one? my pick: A", { stop_hook_active: true })).toBe("");
    expect(stop(lead, "done", { agent_id: "helper-1" })).toBe("");
    expect(why(stop(lead, "done"))).toBe(says("once", "a"));
  });

  test("a worker of the mission runs: the turn ends, with a report or with none", () => {
    const lead = mission("works", [["a", "now"], ["b", "next"]]);
    worker("works");
    for (const last of [ROAD + "WAITING: human - which one? my pick: A", ROAD + "The worker of a runs.", "I started the worker."]) expect({ last, out: stop(lead, last) }).toEqual({ last, out: "" });
  });
  test("so does a doer, or the reviewer, of the mission that runs", () => {
    for (const role of ["doer", "reviewer"]) {
      const lead = mission("by-" + role, [["a", "next"]]);
      expect(why(stop(lead, ROAD + "It reads a."))).toBe(says("by-" + role, "a"));
      agent({ project: "alpha", mission: "by-" + role, role }, "running");
      expect(stop(lead, ROAD + "It reads a.")).toBe("");
    }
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
    expect(why(stop(lead, ROAD + "WAITING: human - which one? my pick: A"))).toBe(says("alone", "a"));
    worker("alone");
    expect(stop(lead, ROAD + "WAITING: human - which one? my pick: A")).toBe("");
  });

  test("an ask leg is open, and a leg that does not wait on it is ready: each end is held, also the one on the human", () => {
    const lead = mission("asks", [["q", "ask"], ["a", "next"], ["b", "next", "q"]]);
    for (const last of [ROAD + "WAITING: human - q: which one? my pick: A", "I asked. Now I stop.", "WAITING: human - q? with no road"]) expect({ last, why: why(stop(lead, last)) }).toEqual({ last, why: says("asks", "a") });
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
    const met = mission("nudge-met", [["a", "done"]]), asks = mission("nudge-asks", [["q", "ask"], ["a", "next", "q"]]);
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
    stop(lead, "WAITING: human - no road and no worker");
    stop(lead, "done");
    stop(lead, "done", { stop_hook_active: true });
    expect(readFileSync(HOLD_LOG, "utf8")).toBe(`2026-12-21T09:00:00.000Z ${lead.slice(0, 7)} alpha/logged human ready:a,b\n2026-12-21T09:00:00.000Z ${lead.slice(0, 7)} alpha/logged none ready:a,b\n`);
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

// The cross-review of 772ea4fc..8b5b22e2 (dist/mediator-2/review.md, items 2, 6 and 7).
describe("review: what the cross-review found in the hold", () => {
  test("review 2: an ask that no ready leg waits on does not let the turn end on the human", () => {
    const lead = mission("rv-ask", [["q", "ask"], ["a", "next"]]);
    for (const last of [ROAD + "WAITING: human - q: which one? my pick: A", ROAD + "**waiting: Human** - which one?\n\n  \n", "WAITING: human - q? with no road", "I asked. Now I stop."])
      expect({ last, why: why(stop(lead, last)) }).toEqual({ last, why: says("rv-ask", "a") });
    // held once: the turn that was sent back ends
    expect(stop(lead, ROAD + "WAITING: human - q?", { stop_hook_active: true })).toBe("");
    // each ready leg waits on the ask now: nothing can move, the turn ends on the human
    const waits = mission("rv-ask-waits", [["q", "ask"], ["a", "next", "q"], ["b", "now", "a"]]);
    expect(stop(waits, ROAD + "WAITING: human - q?")).toBe("");
    // a worker runs: the lead waits on it, with the ask in its end line
    worker("rv-ask");
    expect(stop(lead, ROAD + "WAITING: human - q?")).toBe("");
  });
  test("review 6: a worker record that says running in the home of a daemon that stopped is no running worker", () => {
    const lead = mission("rv-dead", [["a", "now"]]), last = ROAD + "The worker of a runs.";
    worker("rv-dead", "running", OWN);
    const ask = (live: (home: string) => boolean): string => stopHook(cfg, lead, event(keyed(lead, last)), () => NOW, { homes: [LIVE, OWN], live });
    expect(ask(() => true)).toBe("");
    expect(why(ask((home) => home !== OWN))).toBe(says("rv-dead", "a"));
    // the home of the lead itself is read for its record, whatever is said of its daemon
    expect(why(ask(() => false))).toBe(says("rv-dead", "a"));
    // a worker in a home whose daemon lives still counts
    worker("rv-dead", "running", LIVE);
    expect(ask((home) => home !== OWN)).toBe("");
  });
  test("review 6: the hook bin asks each home for its daemon (paseo.pid): a daemon that stopped, or a home that never had one, gives no worker", () => {
    const BIN = join(import.meta.dir, "..", "bin", "mission-hook");
    const run = (id: string, last: string) => spawnSync(BIN, ["stop"], { input: event(keyed(id, last)), encoding: "utf8", cwd: ROOT,
      env: { PATH: process.env.PATH ?? "", HOME, MISSION_CONFIG: join(ROOT, "config.json"), MISSION_SOCKET: "off", MISSION_DAEMON_HOME: OWN, PASEO_AGENT_ID: id } });
    const lead = mission("rv-bin", [["a", "now"]]), last = ROAD + "The worker of a runs.", pidFile = join(OWN, "paseo.pid"), before = readFileSync(pidFile, "utf8");
    worker("rv-bin", "running", OWN);
    expect(run(lead, last)).toMatchObject({ stdout: "", status: 0 });
    try {
      // the daemon stopped: its pid names no process; then: its socket is gone; then: no pid file at all
      writeFileSync(pidFile, JSON.stringify({ pid: 4_194_304 }));
      expect(why(run(lead, last).stdout)).toBe(says("rv-bin", "a"));
      writeFileSync(pidFile, JSON.stringify({ pid: process.pid, listen: "unix://" + join(OWN, "no-such.sock") }));
      expect(why(run(lead, last).stdout)).toBe(says("rv-bin", "a"));
      rmSync(pidFile);
      expect(why(run(lead, last).stdout)).toBe(says("rv-bin", "a"));
    } finally { writeFileSync(pidFile, before); }
    expect(run(lead, last)).toMatchObject({ stdout: "", status: 0 });
  }, 30_000);
  test("review 7: a ledger written with spaces after its colons has its road too", () => {
    const lead = mission("rv-spaces", []);
    put(join(ROOT, "ledgers", "alpha", "rv-spaces.jsonl"), [
      '{"t": "2026-12-21T08:00:00Z", "by": "human", "kind": "leg", "leg": "a", "state": "done", "text": "shipped"}',
      '{ "t" : "2026-12-21T08:01:00Z", "by" : "human", "kind"  :  "leg", "leg" : "b", "state" : "next", "text" : "the next one", "waits" : "a" }',
      '{"t":"2026-12-21T08:02:00Z","by":"human","kind":\t"leg","leg":"q","state":"ask","text":"which one?"}',
      '{"t": "2026-12-21T08:03:00Z", "by": "human", "stream": "s", "kind": "step", "text": "a step that says \\"kind\\": \\"leg\\" in its text"}',
      "",
    ].join("\n"));
    expect(why(stop(lead, "done"))).toBe(says("rv-spaces", "b"));
    // the road nudge reads the same road: it sees the ask that the end line hides
    worker("rv-spaces");
    expect(why(stop(lead, ROAD + "WAITING: jobs - a worker runs"))).toContain("Legs on your road wait on the human: q.");
  });
});

// "Nothing new: only the end line" (the human's rules on pins, 12-25): a report with no road passes while the road this
// chat showed last is still true. What a chat showed last is one small file for each lead, written at the end of a turn.
describe("a WAITING turn with no road passes only when no leg changed since the last road this chat showed", () => {
  const S1 = { session_id: "s1" }, QUIET = "WAITING: human - the pin q, my pick: A", noRoad = (slug: string): string => `Your report to the human has no road. Run: mission road alpha/${slug}.`;
  const add = (slug: string, ...more: Record<string, unknown>[]): void => { const f = join(ROOT, "ledgers", "alpha", slug + ".jsonl"); writeFileSync(f, readFileSync(f, "utf8") + more.map((l) => JSON.stringify({ t: "2026-12-21T09:01:00Z", by: "human", ...l }) + "\n").join("")); };
  /** the road as mission road prints it at a time (minutes after NOW), and a stop at that time */
  const iso = (min: number): string => new Date(NOW + min * 60_000).toISOString(), road = (min: number, key = "<key>"): string => `${key} · road · ${iso(min).slice(5, 16).replace("T", " ")} UTC\n██░  1 of 3 legs done\n\n  ?  q  ◀ waits on you\n  ◎  end    Done when, in docs/x.md\n`;
  const at = (min: number, lead: string, last: string, more: Record<string, unknown> = S1): string => stop(lead, last, more, undefined, NOW + min * 60_000);
  const asks = (slug: string): string => mission(slug, [["q", "ask"], ["a", "next", "q"]]);

  test("nothing shown yet: asked for the road; shown and nothing changed: the end line alone passes, again and again", () => {
    const lead = asks("quiet");
    expect(why(stop(lead, QUIET, S1))).toStartWith(noRoad("quiet"));
    expect(stop(lead, ROAD + QUIET, S1)).toBe("");
    for (let i = 0; i < 3; i++) expect(stop(lead, QUIET, S1)).toBe("");
    // another lead of the mission showed nothing in its chat
    expect(why(stop(agent({ project: "alpha", mission: "quiet", role: "lead" }), QUIET, S1))).toStartWith(noRoad("quiet"));
  });
  test("hidden lines above the end line alone do not trigger a Stop nudge", () => {
    const lead = asks("marks");
    expect(stop(lead, ROAD + QUIET, S1)).toBe("");
    for (const marks of ["<!-- quiet -->", "<!-- answers: what is ready -->", "<!-- answers: what is ready -->\n<!-- answers: who checked it -->"]) {
      expect(stop(lead, marks + "\n" + QUIET, S1)).toBe("");
      expect(why(stop(lead, marks + "\nNews.\n" + QUIET, S1))).toStartWith(noRoad("marks"));
    }
  });
  test("a leg changed: its state, its text, a new leg, a new ask, an ask answered: the road is asked for, and once shown it is quiet again", () => {
    const lead = asks("moves");
    expect(stop(lead, ROAD + QUIET, S1)).toBe("");
    const moves: [string, Record<string, unknown>[]][] = [
      ["its state", [{ kind: "leg", leg: "a", state: "done", text: "what a" }]],
      ["its text", [{ kind: "leg", leg: "q", state: "ask", text: "another question" }]],
      ["a new leg", [{ kind: "leg", leg: "b", state: "next", text: "b", waits: "q" }]],
      ["a new ask", [{ kind: "leg", leg: "r", state: "ask", text: "r?" }]],
      ["an ask answered", [{ kind: "note", leg: "q", text: "human: A" }]],
      ["what a leg waits on", [{ kind: "leg", leg: "b", state: "next", text: "b", waits: "r" }]],
      ["its place on the road", [{ kind: "leg", leg: "r", state: "ask", text: "r?", after: "q" }]],
      ["the leg it is under", [{ kind: "leg", leg: "b", state: "next", text: "b", under: "a" }]],
      ["asked again with the same words", [{ kind: "leg", leg: "r", state: "next", text: "r?", waits: "q" }, { kind: "leg", leg: "r", state: "ask", text: "r?" }]],
    ];
    let min = 0;
    for (const [what, lines] of moves) {
      min += 2;
      add("moves", ...lines.map((l) => ({ ...l, t: iso(min) })));
      expect({ what, why: why(at(min, lead, QUIET)).slice(0, noRoad("moves").length) }).toEqual({ what, why: noRoad("moves") });
      expect({ what, out: at(min + 1, lead, road(min + 1) + QUIET) }).toEqual({ what, out: "" });
      expect({ what, out: at(min + 1, lead, QUIET) }).toEqual({ what, out: "" });
    }
    // no leg changed: a stream, a note of the lead, a pin, the same leg line again
    add("moves", { kind: "open", stream: "q.1", text: "x" }, { kind: "note", leg: "q", text: "found: x" }, { kind: "pin", pin: "q", text: "Which?", ask: "q" }, { kind: "leg", leg: "b", state: "next", text: "" });
    expect(at(min + 2, lead, QUIET)).toBe("");
  });
  test("a leg that changed after the road was printed, or in the same minute, was not shown: the next quiet turn is asked for the road", () => {
    // a doer's line comes between the print and the stop
    const lead = asks("late");
    add("late", { kind: "leg", leg: "a", state: "now", text: "ready for check abc1234", waits: "q", t: iso(2) });
    expect(at(3, lead, road(1) + QUIET)).toBe("");
    expect(why(at(4, lead, QUIET))).toStartWith(noRoad("late"));
    // the same minute: the header has no seconds, so it is not known
    expect(at(4, lead, road(2) + QUIET)).toBe("");
    expect(why(at(4, lead, QUIET))).toStartWith(noRoad("late"));
    expect(at(5, lead, road(3) + QUIET)).toBe("");
    expect(at(5, lead, QUIET)).toBe("");
    // an old print again after a change takes the record away; the human's answer counts too
    add("late", { kind: "note", leg: "q", text: "human: A", t: iso(6) });
    expect(at(7, lead, road(3) + QUIET)).toBe("");
    expect(why(at(7, lead, QUIET))).toStartWith(noRoad("late"));
    // a line with a time that does not read, or that lies ahead, is never older than the print
    for (const t of ["", iso(60)]) {
      const odd = asks("late-odd");
      add("late-odd", { kind: "leg", leg: "z", state: "done", text: "z", t });
      expect(at(8, odd, road(8) + QUIET)).toBe("");
      expect(why(at(8, odd, QUIET))).toStartWith(noRoad("late-odd"));
    }
  });
  test("the header has no year: a road of last December counts in January; a time ahead of the clock, or no time at all, does not", () => {
    const lead = asks("year"), jan = Date.parse("2027-01-01T00:05:00Z"), then = (last: string, now = jan): string => stop(lead, last, S1, undefined, now);
    const print = (time: string): string => road(0).replace("12-21 09:00", time);
    expect(then(print("12-31 23:58") + QUIET)).toBe("");
    expect(then(QUIET)).toBe("");
    for (const time of ["01-01 00:06", "02-30 10:00", "13-01 10:00"]) {
      expect(then(print(time) + QUIET)).toBe("");
      expect({ time, why: why(then(QUIET)).slice(0, noRoad("year").length) }).toEqual({ time, why: noRoad("year") });
    }
  });
  test("only the whole road of this mission counts as shown: not its words in prose, another mission's, a cut one", () => {
    const lead = asks("own"), later = iso(1);
    expect(stop(lead, ROAD + QUIET, S1)).toBe("");
    add("own", { kind: "leg", leg: "a", state: "now", text: "a moved", t: later });
    // the header alone, as a cut pipe leaves it: the report has a road, but the chat did not show it whole
    const cut = road(3).split("\n").slice(0, 2).join("\n") + "\n";
    expect(at(3, lead, cut + QUIET)).toBe("");
    expect(why(at(3, lead, QUIET))).toStartWith(noRoad("own"));
    // its header, then the end of another road
    expect(at(3, lead, cut + road(3, "alpha/other") + QUIET)).toBe("");
    expect(why(at(3, lead, QUIET))).toStartWith(noRoad("own"));
    // no road of this mission at all: the report itself is sent back
    for (const text of ["I sent the · road · to you.\n", road(3, "alpha/other"), road(3, "alpha/own2"), "see <key> · road · 12-21 09:03 UTC\n", "<key> · road ·\n  ◎  end\n"]) {
      expect({ text, why: why(at(3, lead, text + QUIET)).slice(0, noRoad("own").length) }).toEqual({ text, why: noRoad("own") });
      expect(why(at(3, lead, QUIET))).toStartWith(noRoad("own"));
    }
    // a mission with a name people see has its key after it; a quote mark before it does not matter
    expect(at(3, lead, road(3, "> alpha/shown name (<key>)") + QUIET)).toBe("");
    expect(at(3, lead, QUIET)).toBe("");
  });
  test("only the end line alone goes with no road: a report with news shows it, also when no leg changed", () => {
    const lead = asks("news");
    expect(stop(lead, ROAD + QUIET, S1)).toBe("");
    expect(why(stop(lead, "The build is quicker now.\n\n" + QUIET, S1))).toStartWith(noRoad("news"));
    for (const last of [QUIET, "\n  \n**" + QUIET + "**\n\n"]) expect({ last, out: stop(lead, last, S1) }).toEqual({ last, out: "" });
  });
  test("the other rules stay: an ask that the end line hides, a leg that is ready, a mission with no road, a reporter", () => {
    const lead = asks("stay");
    stop(lead, ROAD + QUIET, S1);
    const hidden = why(stop(lead, "WAITING: jobs - the build runs", S1));
    expect(hidden).toStartWith("Legs on your road wait on the human: q.");
    expect(hidden).toEndWith("Then send only the end line. Do not send the report again: the human has read the news.");
    const ready = mission("stay-ready", [["a", "next"]]);
    stop(ready, ROAD + QUIET, S1);
    expect(why(stop(ready, QUIET, S1))).toBe(says("stay-ready", "a"));
    const none = mission("stay-none", []);
    stop(none, ROAD + QUIET, S1);
    expect(why(stop(none, QUIET, S1))).toContain("Your mission has no road yet.");
    const rep = agent({ project: "alpha", mission: "reporter", role: "lead" });
    expect(stop(rep, "x\n· board ·\n" + QUIET, S1)).toBe("");
    expect(why(stop(rep, QUIET, S1))).toStartWith("Your report to the human has no board.");
  });
  test("a road counts as shown in each turn that shows it: one that was held, and the one a block sent back", () => {
    const lead = mission("shown", [["a", "next"]]);
    expect(why(stop(lead, ROAD + QUIET, S1))).toBe(says("shown", "a"));
    const w = worker("shown");
    expect(stop(lead, QUIET, S1)).toBe("");
    rmSync(join(LIVE, "agents", "d1", w + ".json"));
    const back = asks("back");
    expect(why(stop(back, QUIET, S1))).toStartWith(noRoad("back"));
    expect(stop(back, ROAD + QUIET, { ...S1, stop_hook_active: true })).toBe("");
    expect(stop(back, QUIET, S1)).toBe("");
    // a helper inside the session shows the human nothing
    const helper = asks("helper");
    expect(stop(helper, ROAD + QUIET, { ...S1, agent_id: "h1" })).toBe("");
    expect(why(stop(helper, QUIET, S1))).toStartWith(noRoad("helper"));
  });
  test("a compaction keeps the session: the chat still shows that road; a new session showed none", async () => {
    const lead = asks("session");
    stop(lead, ROAD + QUIET, S1);
    expect(await sessionStartHook(cfg, lead, async (argv) => ({ code: 0, stdout: argv.join(" ") + "\n" }))).toContain("Your context was just compacted.");
    expect(stop(lead, QUIET, S1)).toBe("");
    expect(why(stop(lead, QUIET, { session_id: "s2" }))).toStartWith(noRoad("session"));
    // the first session's road is forgotten, not kept for a way back
    expect(why(stop(lead, QUIET, S1))).toStartWith(noRoad("session"));
  });
  test("with the plugin: the hook alone keeps the record, and the plugin's nudge reads it", () => {
    const lead = asks("plug"), L = { project: "alpha", mission: "plug" }, hold = (last: string, s = S1): string => stopHook(cfg, lead, event(keyed(lead, last), s), () => NOW, { holdOnly: true });
    expect(roadNudge(cfg, L, QUIET, lead, () => NOW)).toStartWith(noRoad("plug"));
    hold(ROAD + QUIET);
    expect(roadNudge(cfg, L, road(0, "alpha/plug") + QUIET, lead, () => NOW)).toBeNull();
    hold(QUIET);
    expect(roadNudge(cfg, L, QUIET, lead, () => NOW)).toBeNull();
    hold(QUIET, { session_id: "s2" });
    expect(roadNudge(cfg, L, QUIET, lead, () => NOW)).toStartWith(noRoad("plug"));
    // an agent of another provider has no Stop hook: the plugin keeps the record itself
    const codex = asks("plug-codex"), C = { project: "alpha", mission: "plug-codex" };
    expect(roadNudge(cfg, C, road(0, "alpha/plug-codex") + QUIET, codex, () => NOW)).toBeNull();
    expect(roadNudge(cfg, C, QUIET, codex, () => NOW)).toBeNull();
  });
  test("a record that does not read, or cannot be written, counts as nothing shown", () => {
    const lead = asks("broken"), dir = join(HOME, ".cache", "lead-budget", "road-shown");
    stop(lead, ROAD + QUIET, S1);
    // written whole by a rename: nothing else is left there
    expect(readdirSync(dir).filter((f) => f.startsWith(lead))).toEqual([lead + ".json"]);
    writeFileSync(join(dir, lead + ".json"), "{");
    expect(why(stop(lead, QUIET, S1))).toStartWith(noRoad("broken"));
  });
});

// Where Paseo loads the mission plugin, the plugin sends the road nudge after the turn. So the setup writes the hook as
// "mission-hook stop --hold-only": the hook holds the turn (only it can), and a lead is not told twice about its road.
describe("plugin loaded: the Stop hook holds the turn and leaves the road nudge to the plugin (--hold-only)", () => {
  const NO_ROAD = "All is done.\n\nWAITING: human - retire";
  test("plugin loaded: the hold stays; the road nudge says nothing and writes no line", () => {
    const holdOnly = (lead: string, last: string): string => stopHook(cfg, lead, event(keyed(lead, last)), () => NOW, { holdOnly: true });
    const ready = mission("po-ready", [["a", "next"]]), met = mission("po-met", [["a", "done"]]), asks = mission("po-asks", [["q", "ask"], ["a", "next", "q"]]), none = mission("po-none", []);
    rmSync(NUDGE_LOG, { force: true });
    expect(why(holdOnly(ready, "WAITING: human - no road and no worker"))).toBe(says("po-ready", "a"));
    expect(why(holdOnly(ready, "done"))).toBe(says("po-ready", "a"));
    // each of these the hook alone sends back: no road in the report, no road at all, an ask that the end line hides
    for (const [lead, last] of [[met, NO_ROAD], [none, "WAITING: human - where to start?"], [asks, "WAITING: human - q?"], [asks, ROAD + "WAITING: jobs - the build runs"]] as const) {
      expect({ last, out: holdOnly(lead, last) }).toEqual({ last, out: "" });
      expect({ last, nudge: why(stop(lead, last)) === "" }).toEqual({ last, nudge: false });
    }
    // the four lines are those of the hook alone
    expect(readFileSync(NUDGE_LOG, "utf8").split("\n").filter((l) => l !== "").length).toBe(4);
    rmSync(NUDGE_LOG, { force: true });
    holdOnly(met, NO_ROAD);
    expect(existsSync(NUDGE_LOG)).toBe(false);
  });
  test("plugin loaded: the hook bin with --hold-only holds, and says nothing of a road; with no such word it nudges", () => {
    const BIN = join(import.meta.dir, "..", "bin", "mission-hook");
    const run = (id: string, last: string, ...words: string[]) => spawnSync(BIN, ["stop", ...words], { input: event(keyed(id, last)), encoding: "utf8", cwd: ROOT,
      env: { PATH: process.env.PATH ?? "", HOME, MISSION_CONFIG: join(ROOT, "config.json"), MISSION_SOCKET: "off", MISSION_DAEMON_HOME: OWN, PASEO_AGENT_ID: id } });
    const ready = mission("pb-ready", [["a", "now"]]), met = mission("pb-met", [["a", "done"]]);
    expect(why(run(ready, "WAITING: human - no road", "--hold-only").stdout)).toBe(says("pb-ready", "a"));
    expect(run(met, NO_ROAD, "--hold-only")).toMatchObject({ stdout: "", status: 0 });
    expect(why(run(met, NO_ROAD).stdout)).toContain("Your report to the human has no road. Run: mission road alpha/pb-met.");
    // a word the hook does not know changes nothing
    expect(why(run(met, NO_ROAD, "--other").stdout)).toContain("Your report to the human has no road.");
  }, 30_000);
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
    const run = (id: string, last: string, more: Record<string, string> = {}) => spawnSync(BIN, ["stop"], { input: event(keyed(id, last)), encoding: "utf8", cwd: ROOT,
      env: { PATH: process.env.PATH ?? "", HOME, MISSION_CONFIG: join(ROOT, "config.json"), MISSION_SOCKET: "off", MISSION_DAEMON_HOME: OWN, PASEO_AGENT_ID: id, ...more } });
    const lead = mission("bin-far", [["a", "done"], ["b", "next"]], OWN), r = run(lead, ROAD + "WAITING: human - which one? my pick: A");
    expect({ why: why(r.stdout), code: r.status }).toEqual({ why: says("bin-far", "b"), code: 0 });
    // the agent's own PASEO_HOME may name either home: the other one is read too
    expect(why(run(lead, "done", { PASEO_HOME: OWN }).stdout)).toBe(says("bin-far", "b"));
    expect(why(run(mission("bin-near", [["a", "next"]]), "done", { PASEO_HOME: OWN }).stdout)).toBe(says("bin-near", "a"));
    worker("bin-far", "running", OWN);
    expect(run(lead, ROAD + "The worker of b runs.")).toMatchObject({ stdout: "", status: 0 });
    // a home of some other Paseo (a scratch PASEO_HOME) has no other home beside it
    expect(run(lead, "done", { PASEO_HOME: join(ROOT, "scratch") })).toMatchObject({ stdout: "", status: 0 });
  }, 30_000);
});

test("a page doer or birth tag alone ends the hold while that agent runs", () => {
  const lead = mission("crew", [["a", "next"]]);
  const idle = agent({}, "idle"), live = agent({}, "initializing"), archived = agent({}, "running", LIVE, { archivedAt: "2026-12-28" });
  const page = join(ROOT, "proj/alpha/docs/handoff/crew.md");
  put(page, "Doer: " + idle + "; second: " + archived + " separate tests");
  expect(why(stop(lead, "I fixed it."))).toBe(says("crew", "a"));
  put(page, "Doer: " + idle + "; second: " + live.slice(0, 8) + " separate tests");
  expect(stop(lead, "I fixed it.")).toBe("");
  put(page, "");
  agent({}, "running", LIVE, { metadata: { mission: { role: "doer", key: "alpha/crew" } } });
  expect(stop(lead, "I fixed it.")).toBe("");
});

test("a page doer cannot be a born lead or override a foreign birth with labels", () => {
  const lead = mission("stale", [["a", "next"]]);
  const other = agent({}, "running", LIVE, { metadata: { mission: { key: "alpha/stale" } } });
  put(join(ROOT, "proj/alpha/docs/handoff/stale.md"), "Doer: " + other);
  expect(why(stop(lead, "I fixed it."))).toBe(says("stale", "a"));
  agent({ project: "alpha", mission: "stale", role: "doer" }, "running", LIVE, { metadata: { mission: { key: "alpha/other", role: "doer" } } });
  expect(why(stop(lead, "I fixed it."))).toBe(says("stale", "a"));
});

for (const role of ["worker", "reviewer"]) test("Stop counts a running " + role + " by birth alone", () => {
  const lead = mission(role, [["a", "next"]]);
  agent({}, "running", LIVE, { metadata: { mission: { role, key: "alpha/" + role } } });
  expect(stop(lead, "I fixed it.")).toBe("");
});
