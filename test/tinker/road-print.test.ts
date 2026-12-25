// The road says a thing once (the human, 12-25). A lead changes a leg and prints its road in one script, so in one minute,
// and the header of a road has no seconds. The print keeps what it showed, so the Stop hook knows which road that was: a
// change before it is told, one after it is not. Both cores print; a far lead's print and stop come home.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runCheckProcess } from "../../server/core/check.ts";
import { runCli } from "../../server/core/cli.ts";
import { type Config, loadConfig } from "../../server/core/config.ts";
import { holdReason, stopHook, turnFacts } from "../../server/core/hooks.ts";
import { fakePort } from "../fake-paseo.ts";
import { NOW, STATE } from "../world.ts";
import { runApp } from "./run-app.ts";

const key = "gamma/bgm", LEAD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", DOER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", OTHER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", FAR = "far-lead-1";
const MIN = 60_000, QUIET = "WAITING: human - the pin q, my pick: A", NUDGE = `Your report to the human has no road. Run: mission road ${key}.`;
let root: string, cwd: string, file: string, cache: string, env: Record<string, string>, cfg: Config;
const iso = (sec: number): string => new Date(NOW + sec * 1000).toISOString().slice(0, 19) + "Z";
/** a ledger line, sec seconds after NOW */
const add = (sec: number, line: Record<string, unknown>): void => appendFileSync(file, JSON.stringify({ t: iso(sec), by: "human", ...line }) + "\n");
const change = (sec: number, text: string): void => add(sec, { kind: "leg", leg: "a", state: "next", text, waits: "q" });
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
const here = (sec: number, last: string): string => { const o = stopHook(cfg, LEAD, JSON.stringify({ last_assistant_message: last, session_id: "s1" }), () => NOW + sec * 1000); return o === "" ? "" : JSON.parse(o).reason; };
/** the same for a lead on another host: home judges the facts its shim read from the turn */
const away = (sec: number, last: string): string => holdReason(cfg, { project: "gamma", mission: "bgm" }, { ...turnFacts(last, key), session: "s1" }, FAR, { now: () => NOW + sec * 1000 }) ?? "";

for (const [name, print, end] of [
  ["the command", app, here], ["the plugin", core, here],
  ["a far lead, by the command at home", (s, _id, m) => app(s, FAR, m, { mission: key }), away],
  ["a far lead, by the plugin at home", (s, _id, m) => core(s, FAR, m, { mission: key }), away],
] as [string, Print, (sec: number, last: string) => string][]) describe(`one minute, printed by ${name}`, () => {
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
  test("the print of a minute stays known after more prints; a stop later than the print still finds it", async () => {
    change(5, "build it, then ship");
    const road = await print(10);
    for (const s of [70, 130, 190]) await print(s);
    expect(end(200, road + QUIET)).toBe("");
    expect(end(205, QUIET)).toBe("");
  });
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
  const one = readFileSync(printed(LEAD), "utf8");
  await core(20);
  expect(readFileSync(printed(LEAD), "utf8")).toBe(one);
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
