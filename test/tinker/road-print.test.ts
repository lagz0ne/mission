// The road says a thing once (the human, 12-25). A lead changes a leg and prints its road in one script, so in one minute,
// and the header of a road has no seconds. The print keeps what it showed, so the Stop hook knows which road that was: a
// change before it is told, one after it is not. Both cores print; a far lead's print and stop come home.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runCheckProcess } from "../../server/core/check.ts";
import { runCli } from "../../server/core/cli.ts";
import { type Config, loadConfig } from "../../server/core/config.ts";
import { holdReason, roadNudge, roadSeen, stopHook, turnFacts } from "../../server/core/hooks.ts";
import { putWhole } from "../../server/core/road-print.ts";
import { fakePort } from "../fake-paseo.ts";
import { NOW, STATE } from "../world.ts";
import { runApp } from "./run-app.ts";

const key = "gamma/bgm", LEAD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", DOER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", OTHER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", FAR = "far-lead-1";
const MIN = 60_000, QUIET = "WAITING: human - the pin q, my pick: A", NUDGE = `Your report to the human has no road. Run: mission road ${key}.`, OLD = `Your report to the human shows an old print of the road: the road changed after it. Run: mission road ${key}.`;
let root: string, cwd: string, file: string, cache: string, env: Record<string, string>, cfg: Config;
const iso = (sec: number): string => new Date(NOW + sec * 1000).toISOString().slice(0, 19) + "Z";
/** a ledger line, sec seconds after NOW */
const add = (sec: number, line: Record<string, unknown>): void => appendFileSync(file, JSON.stringify({ t: iso(sec), by: "human", ...line }) + "\n");
const change = (sec: number, text: string): void => add(sec, { kind: "leg", leg: "a", state: "now", text, waits: "q" });
const agent = (id: string, role: string, mission = "bgm"): void => writeFileSync(join(root, ".paseo", "agents", "d1", id + ".json"), JSON.stringify({ id, labels: { project: "gamma", mission, role }, archivedAt: null }));
const printed = (id: string): string => join(cache, id + ".json");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "road-print-"));
  cwd = join(root, "proj", "gamma"); file = join(root, "ledgers", key + ".jsonl"); cache = join(root, ".cache", "lead-budget", "road-printed");
  env = { HOME: root, MISSION_CONFIG: join(root, "config.json") };
  for (const d of [cwd, dirname(file), join(root, ".paseo", "agents", "d1"), dirname(STATE)]) mkdirSync(d, { recursive: true });
  writeFileSync(env.MISSION_CONFIG!, JSON.stringify({ projects: { gamma: cwd }, ledgerDir: join(root, "ledgers") }));
  writeFileSync(STATE, JSON.stringify({ agents: [], schedules: [], workspaces: [] }));
  cfg = loadConfig(env);
  agent(LEAD, "lead"); agent(DOER, "doer"); agent(OTHER, "lead", "other");
  add(-7200, { kind: "leg", leg: "q", state: "ask", text: "A or B?" });
  change(-7100, "build it");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

type Far = { mission: string; doer?: boolean };
type Print = (sec: number, id?: string, more?: string[], far?: Far) => Promise<string>;
const app: Print = async (sec, id = LEAD, more = [], far) => {
  const r = await runApp({ argv: ["road", key, ...more], ...(id === "" ? {} : { agent: id }), cwd, env }, NOW + sec * 1000, far ? { far } : {});
  expect(r).toMatchObject({ code: 0, stderr: "" });
  return r.stdout;
};
const core: Print = async (sec, id = LEAD, more = [], far) => {
  const r = await runCli(["road", key, ...more], { cwd, agentId: id, cfg, now: () => NOW + sec * 1000, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW), ...(far ? { linkedMission: far.mission } : {}) });
  expect(r).toMatchObject({ code: 0, stderr: "" });
  return r.stdout;
};
/** what the Stop hook says to the turn; "" when it may end */
const here = (sec: number, last: string, again = false): string => { const o = stopHook(cfg, LEAD, JSON.stringify({ last_assistant_message: last, session_id: "s1", stop_hook_active: again }), () => NOW + sec * 1000); return o === "" ? "" : JSON.parse(o).reason; };
/** the same for a lead on another host: home judges the facts its shim read from the turn */
const away = (sec: number, last: string, again = false): string => holdReason(cfg, { project: "gamma", mission: "bgm" }, { ...turnFacts(last, key), session: "s1", ...(again ? { again } : {}) }, FAR, { now: () => NOW + sec * 1000 }) ?? "";

for (const [name, print, end] of [
  ["the command", app, here], ["the plugin", core, here],
  ["a far lead, by the command at home", (s, _id, m) => app(s, FAR, m, { mission: key }), away],
  ["a far lead, by the plugin at home", (s, _id, m) => core(s, FAR, m, { mission: key }), away],
] as [string, Print, (sec: number, last: string, again?: boolean) => string][]) describe(`one minute, printed by ${name}`, () => {
  test("change, then print: the change was told, so a quiet turn passes; the next change is asked for", async () => {
    change(10, "build it, then ship");
    expect(end(30, await print(20) + QUIET)).toBe("");
    expect(end(40, QUIET)).toBe("");
    expect(end(400, QUIET)).toBe("");
    change(410, "ship it");
    expect(end(420, QUIET)).toStartWith(NUDGE);
  });
  test("print, then change: the change was not told, so the quiet turn is asked for the road, once", async () => {
    const road = await print(10);
    change(20, "build it, then ship");
    expect(end(30, road + QUIET)).toBe("");
    expect(end(35, QUIET)).toStartWith(NUDGE);
    expect(end(130, await print(120) + QUIET)).toBe("");
    expect(end(140, QUIET)).toBe("");
  });
  test("two prints of one minute that differ: which one was shown is not known, so the quiet turn is asked", async () => {
    const first = await print(10);
    change(20, "build it, then ship");
    const second = await print(30);
    expect(end(40, first + QUIET)).toBe("");
    expect(end(45, QUIET)).toStartWith(NUDGE);
    expect(end(50, second + QUIET)).toBe("");
    expect(end(55, QUIET)).toStartWith(NUDGE);
  });
  test("two prints of one minute that say the same are one, --all too", async () => {
    change(5, "build it, then ship");
    await print(10);
    expect(end(40, await print(30, LEAD, ["--all"]) + QUIET)).toBe("");
    expect(end(45, QUIET)).toBe("");
  });
  test("a road of an earlier turn that is old now: this turn is asked for the road of now, once", async () => {
    const road = await print(10);
    expect(end(15, road + QUIET)).toBe("");
    change(20, "build it, then ship");
    // in the same minute as the turn that showed it, soon after it, and long after it
    for (const s of [25, 90, 400]) {
      expect(end(s, road + QUIET)).toStartWith(OLD);
      expect(end(s + 5, road + QUIET, true)).toBe("");
    }
    // the turn that was sent back shows the road of now
    expect(end(410, road + QUIET)).toStartWith(OLD);
    expect(end(480, await print(470) + QUIET, true)).toBe("");
    expect(end(485, QUIET)).toBe("");
    // a turn that is no report is not asked
    expect(end(490, road)).toBe("");
  });
  test("a road printed in this turn is never sent back, also when a leg changed after the print: the next quiet turn is asked", async () => {
    end(5, "I look.");
    const road = await print(10);
    change(20, "build it, then ship");
    expect(end(30, road + QUIET)).toBe("");
    expect(end(35, QUIET)).toStartWith(NUDGE);
  });
  test("the end of the turn before is seen late, after the print of this turn: the road is good", async () => {
    const road = await print(10);
    end(40, "I look.");
    change(50, "build it, then ship");
    expect(end(60, road + QUIET)).toBe("");
    expect(end(65, QUIET)).toStartWith(NUDGE);
  });
  test("an end can be seen a minute late: a print from before that is of an earlier turn, also when no turn showed it", async () => {
    for (const [at, says] of [[0, ""], [1000, OLD]] as const) {
      const road = await print(at + 10);
      end(at + (says === "" ? 70 : 71), "I look.");
      change(at + 75, `build it, ${at}`);
      expect(end(at + 80, road + QUIET).slice(0, OLD.length)).toBe(says);
    }
  });
  test("a turn with no road between does not make a road that was shown new again", async () => {
    const road = await print(10);
    expect(end(15, road + QUIET)).toBe("");
    end(20, "I look.");
    change(25, "build it, then ship");
    expect(end(30, road + QUIET)).toStartWith(OLD);
  });
  test("a road that was shown is old also when the end of that turn lies ahead", async () => {
    const road = await print(10);
    expect(end(50, road + QUIET)).toBe("");
    change(20, "build it, then ship");
    expect(end(30, road + QUIET)).toStartWith(OLD);
  });
  test("an end that lies ahead (the clock went back) is no end that is known: the road is good", async () => {
    end(5000, "I look.");
    const road = await print(10);
    change(20, "build it, then ship");
    expect(end(30, road + QUIET)).toBe("");
    // the end of that turn is good again
    expect(end(90, "I look.")).toBe("");
    expect(end(100, road + QUIET)).toStartWith(OLD);
  });
  test("the same road printed again in this turn, in the same minute, is of this turn", async () => {
    expect(end(15, await print(10) + QUIET)).toBe("");
    const road = await print(20);
    change(25, "build it, then ship");
    expect(end(30, road + QUIET)).toBe("");
  });
  test("a road of an earlier turn that still says how the legs are is good", async () => {
    change(5, "build it, then ship");
    const road = await print(10);
    end(15, "I look.");
    expect(end(400, road + QUIET)).toBe("");
    expect(end(405, QUIET)).toBe("");
  });
  test("the print of a minute stays known after more prints; a stop later than the print still finds it", async () => {
    change(5, "build it, then ship");
    const road = await print(10);
    for (const s of [70, 130, 190]) await print(s);
    expect(end(200, road + QUIET)).toBe("");
    expect(end(205, QUIET)).toBe("");
  });
});

// the short road counts the next legs and the older done ones: a change there that it does not show asks for no road
const LONG = "the first look at each file, then the words, then the tests, then the docs of both of them";
for (const [name, print] of [["the command", app], ["the plugin", core]] as [string, Print][]) describe(`what the short road shows, printed by ${name}`, () => {
  const leg = (id: string, state: string, more: Record<string, unknown> = {}) => (sec: number): void => add(sec, { kind: "leg", leg: id, state, text: `the text of ${id}`, ...more });
  const setUp = (): void => {
    for (let i = 0; i < 5; i++) leg("d" + i, "done")(-7000 + i);
    leg("n1", "next")(-6900); leg("n2", "next")(-6900); leg("w1", "now", { text: LONG })(-6900);
  };
  // the road nudge alone: the hold would send the lead on to its next legs
  const nudge = (sec: number, last: string): string => roadNudge(cfg, { project: "gamma", mission: "bgm" }, last, LEAD, () => NOW + sec * 1000) ?? "";
  /** the road before and after a change, with no time in it, and what a quiet turn hears then */
  const tell = async (change: (sec: number) => void): Promise<{ same: boolean; asks: boolean }> => {
    setUp();
    const bare = (s: string): string => s.replace(/ · road · .* UTC/, "").replace(/asked \S+ ago/, ""), road = await print(10);
    expect(nudge(15, road + QUIET)).toBe("");
    expect(nudge(20, QUIET)).toBe("");
    change(25);
    const asks = nudge(30, QUIET).startsWith(NUDGE);
    return { same: bare(await print(90)) === bare(road), asks };
  };
  for (const [what, change] of [
    ["the question of an ask", leg("q", "ask", { text: "A, B or C?" })],
    ["an ask that is answered and goes on", leg("q", "now")],
    ["a new ask", leg("n1", "ask")],
    ["the text of a leg in work", leg("w1", "now")],
    ["a leg in work that stops", leg("w1", "next")],
    ["what waits on a leg in work", leg("n1", "next", { waits: "w1" })],
    ["the text of one of the last 3 done", leg("d3", "done", { text: "other words" })],
    ["an older done leg that is written again: it is one of the last 3", leg("d0", "done")],
    ["a leg that is done", leg("n1", "done")],
    ["a leg more", leg("n3", "next")],
    ["a leg that is cut", leg("n2", "cut")],
  ] as const) test("asks for the road: " + what, async () => { expect(await tell(change)).toEqual({ same: false, asks: true }); });
  // the line of the road is cut, or does not say it: the change is still one the human was not told
  for (const [what, change] of [
    ["the end of a text, past the end of its line", leg("w1", "now", { text: LONG + ", and ship" })],
    ["the human's word on an ask", (sec: number): void => add(sec, { kind: "note", leg: "q", text: "human: A" })],
  ] as const) test("asks for the road: " + what, async () => { expect(await tell(change)).toEqual({ same: true, asks: true }); });
  for (const [what, change] of [
    ["the text of a next leg", leg("n1", "next", { text: "other words" })],
    ["a next leg that waits on another one", leg("n1", "next", { waits: "n2" })],
    ["a note on a next leg", (sec: number): void => add(sec, { kind: "note", leg: "n1", text: "found: more of it" })],
  ] as const) test("asks for nothing: " + what, async () => { expect(await tell(change)).toEqual({ same: true, asks: false }); });
});

test("with the plugin, the hook and the plugin both see one turn end: a road of that turn is not old for the plugin", async () => {
  const L = { project: "gamma", mission: "bgm" }, at = (sec: number) => () => NOW + sec * 1000;
  const hook = (sec: number, last: string): string => stopHook(cfg, LEAD, JSON.stringify({ last_assistant_message: last, session_id: "s1" }), at(sec), { holdOnly: true });
  const end = (sec: number, last: string): string | null => { expect(hook(sec, last)).toBe(""); return roadNudge(cfg, L, last, LEAD, at(sec + 1)); };
  end(5, "I look.");
  const road = await app(10);
  change(20, "build it, then ship");
  expect(end(30, road + QUIET)).toBeNull();
  expect(end(40, road + QUIET)).toStartWith(OLD);
  expect(end(90, "I look.")).toBeNull();
  expect(end(100, road + QUIET)).toStartWith(OLD);
  // the turn of the nudge is not judged, but its end counts: after it, its road is one of an earlier turn
  const next = await app(110);
  roadSeen(cfg, L, next + QUIET, LEAD, at(115));
  change(120, "ship it");
  expect(end(125, next + QUIET)).toStartWith(OLD);
});

test("only the lead of the mission leaves a print: no human, no doer, no other lead, no far doer, no list of the memory", async () => {
  for (const print of [app, core]) {
    for (const id of ["", DOER, OTHER, "../x"]) await print(0, id);
    await print(0, FAR, [], { mission: "gamma/other" });
    await print(0, LEAD, ["--memory"]);
    expect(existsSync(cache)).toBe(false);
  }
  // a doer on another host calls by its lead's token: only the command at home takes such a call
  await app(0, "far-doer", [], { mission: key, doer: true });
  expect(existsSync(cache)).toBe(false);
  await app(0); await core(0, FAR, [], { mission: key });
  expect(readdirSync(cache).sort()).toEqual([LEAD + ".json", FAR + ".json"].sort());
});

test("both cores keep the same print, and the file stays small", async () => {
  await app(0);
  const prints = (): Record<string, unknown>[] => JSON.parse(readFileSync(printed(LEAD), "utf8")).prints, [one] = prints();
  await core(20);
  // one print, with the time of the last one
  expect(prints()).toEqual([{ ...one, t: NOW + 20_000 }]);
  for (let i = 1; i <= 25; i++) await core(i * 60);
  expect(JSON.parse(readFileSync(printed(LEAD), "utf8")).prints).toHaveLength(20);
});

test("a print that cannot be kept prints the same, and the rule of the minute stays: a change in it counts as not shown", async () => {
  const want = await app(0, "");
  mkdirSync(dirname(cache), { recursive: true }); writeFileSync(cache, "no folder");
  change(-3600, "build it");
  expect(await app(0)).toBe(want);
  expect(await core(0)).toBe(await core(0, ""));
  change(5, "build it, then ship");
  expect(here(30, await app(10) + QUIET)).toBe("");
  expect(here(35, QUIET)).toStartWith(NUDGE);
  expect(here(100, await core(80) + QUIET)).toBe("");
  expect(here(105, QUIET)).toBe("");
});

test("with no print kept, a line that could have waited for the lock when the road was read counts as not shown", async () => {
  change(50, "build it, then ship");
  expect(here(70, await app(65, "") + QUIET)).toBe("");
  expect(here(75, QUIET)).toStartWith(NUDGE);
});

test("a small file never goes through a link that lies in its way", () => {
  const f = join(root, "small.json"), other = join(root, "other");
  writeFileSync(other, "mine"); symlinkSync(other, `${f}.${process.pid}.tmp`);
  putWhole(f, "new");
  expect([readFileSync(f, "utf8"), readFileSync(other, "utf8")]).toEqual(["new", "mine"]);
});

test("a kept file that does not read counts as no print", async () => {
  mkdirSync(cache, { recursive: true });
  for (const text of ["{", "null", '{"prints":5}', '{"prints":[null,{"key":"gamma/bgm"}]}']) {
    writeFileSync(printed(LEAD), text);
    change(5, "build it, then ship");
    const road = await app(10, "");
    expect(here(20, road + QUIET)).toBe("");
    expect(here(25, QUIET)).toStartWith(NUDGE);
    await app(10);
    expect(JSON.parse(readFileSync(printed(LEAD), "utf8")).prints).toHaveLength(1);
  }
});
