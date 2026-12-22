// mission doer start|stop|set (roles-build.4; roles.md level 2; the lead's shape, 12-22 09:0x): the lead runs its doer's
// life inside the grants, through its mission tool. Both cores say the same: the mission command (src/mission) on
// proj/one, the plugin's core (server/core) on proj/two, each step in both, against one made-up Paseo that keeps a log.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { type Opener, paseoLink } from "../../cmds/link.ts";
import { runCli } from "../../server/core/cli.ts";
import { loadConfig } from "../../server/core/config.ts";
import type { PaseoPort, PortAgent } from "../../server/core/port.ts";
import { disk } from "../../server/disk.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission as missionApp } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";

const dir = mkdtempSync(join(tmpdir(), "doer-cmd-")), proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), ph = join(dir, "ph");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cfg = () => loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });

/** A made-up Paseo: the agents it holds, and a log of each change, by mission. */
const agents: PortAgent[] = [], log: string[] = [];
const made: Record<string, number> = {};
let canSet = true, canCancel = true;
const ag = (id: string, labels: Record<string, string>, metadata: Record<string, unknown> = {}, createdAt = "2026-12-22T00:00:00Z"): PortAgent =>
  ({ id, title: null, status: "idle", labels, metadata, workspaceId: null, cwd: proj, createdAt, background: false, model: "m0", mode: "auto", thinking: "high" });
const fake = (): PaseoPort => ({
  agents: async () => agents.filter((a) => a.status !== "archived"),
  workspaces: async () => ["one", "two"].map((s) => ({ id: `ws-${s}`, name: `m: proj/${s}`, dir: proj, createdAt: "2026-12-01T00:00:00Z", metadata: { mission: { key: `proj/${s}`, project: "proj", slug: s } }, background: false })),
  run: async (r) => {
    const n = (made[r.labels.mission ?? ""] = (made[r.labels.mission ?? ""] ?? 0) + 1), id = `${r.labels.mission}-${n}doer-aaaa`;
    agents.push(ag(id, r.labels, {}, `2026-12-22T00:00:0${n}Z`));
    log.push(`run ${r.workspace} ${r.provider} ${r.mode} ${r.thinking} ${r.title} ${JSON.stringify(r.labels)} ${r.prompt}`);
    return id;
  },
  send: async () => ({}),
  updateAgent: async (id, ch) => { log.push(`update ${id} ${JSON.stringify(ch)}`); },
  setAgentMetadata: async (id, md) => { log.push(`tag ${id} ${JSON.stringify(md)}`); },
  archiveAgent: async (id) => { log.push(`archive ${id}`); const a = agents.find((x) => x.id === id); if (a) a.status = "archived"; return "2026-12-22T01:00:00Z"; },
  ...(canCancel ? { cancelAgent: async (id: string) => { log.push(`cancel ${id}`); } } : {}),
  ...(canSet ? { setAgent: async (id: string, ch: object) => { log.push(`set ${id} ${JSON.stringify(ch)}`); } } : {}),
  createWorkspace: async () => "ws-new", setWorkspaceMetadata: async () => {}, setWorkspaceTitle: async () => {}, archiveWorkspace: async () => "",
  createWorktree: async () => ({ id: "", dir: "" }), schedules: async () => [], pauseSchedule: async () => ({ id: "", name: null, cadence: "", target: "", status: "", nextRunAt: null }),
});

/** The mission command as cmds/mission.ts runs it, in this process so its exits count. */
const app = async (argv: string[], id: string, extra: { tool?: boolean; tty?: boolean; remote?: boolean; far?: boolean } = {}): Promise<{ code: number; out: string; err: string }> => {
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (t) => { said.out += t + "\n"; }, err: (t) => { said.err += t; }, ...(extra.far ? { farLeadOf: (k: string) => (k === "proj/one" ? { agentId: "far-lead", serverId: "srv", name: "far" } : null) } : {}) }) });
  const P = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: fake(), close: async () => {} }) }) });
  const a = missionApp({ cfg: { ...cfg(), cacheDir: join(dir, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: P }) });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), a] }).ready;
  const remote = extra.remote ? { remote: { mission: "proj/one", host: "far", name: "far" } } : {};
  try { const code = await live.run(a.main, { input: { argv, agentId: id, taskActor: "", cwd: proj, tty: extra.tty ?? false, tool: extra.tool ?? id.endsWith("-lead"), ...remote } }); return { code: code === 0 ? 0 : 1, ...said }; }
  finally { await live.close(); }
};
/** The plugin's core, on the twin mission. */
const core = async (argv: string[], id: string, extra: { tty?: boolean; remote?: boolean; far?: boolean } = {}): Promise<{ code: number; out: string; err: string }> => {
  const r = await runCli(argv, { cfg: cfg(), agentId: id, tty: extra.tty ?? false, cwd: proj, now: () => Date.now(), paseo: async () => fake(), check: async () => ({ rc: 0, out: "" }), ...(extra.remote ? { linkedMission: "proj/two" } : {}), ...(extra.far ? { farLeadOf: (k: string) => (k === "proj/two" ? "far-lead" : null) } : {}) });
  return { code: r.code === 0 ? 0 : 1, out: r.stdout, err: r.stderr };
};
const twin = (s: string): string => s.replaceAll("proj/one", "proj/two").replaceAll("one-", "two-").replaceAll("ws-one", "ws-two").replaceAll('"mission":"one"', '"mission":"two"').replaceAll('"slug":"one"', '"slug":"two"');
const back = (s: string): string => s.replaceAll("proj/two", "proj/one").replaceAll("two-", "one-").replaceAll("ws-two", "ws-one").replaceAll('"mission":"two"', '"mission":"one"').replaceAll('"slug":"two"', '"slug":"one"');
/** One step in both cores: the same code, output, and changes to Paseo. */
const both = async (who: string, argv: string[], extra: { tty?: boolean; remote?: boolean; far?: boolean } = {}): Promise<{ code: number; out: string; err: string; calls: string[] }> => {
  const at = log.length, a = await app(argv, who, extra), calls = log.slice(at), at2 = log.length, b = await core(argv.map(twin), twin(who), extra), calls2 = log.slice(at2);
  expect({ argv, ...a, calls }).toEqual({ argv, code: b.code, out: back(b.out), err: back(b.err), calls: calls2.map(back) });
  return { ...a, calls };
};
const said = async (who: string, argv: string[], line: string, extra: { tty?: boolean; remote?: boolean; far?: boolean } = {}): Promise<void> => {
  expect(await both(who, argv, extra)).toEqual({ code: 1, out: "", err: `mission: ${line}\n`, calls: [] });
};
const lines = (s: string): Record<string, unknown>[] => readFileSync(join(ledgers, "proj", s + ".jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const decided = (s: string): string[] => lines(s).filter((l) => l.stream === "-" && String(l.text).startsWith("decided: ")).map((l) => String(l.text));

beforeAll(() => {
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
  mkdirSync(join(ph, "agents", "w"), { recursive: true });
  mkdirSync(join(ledgers, "proj"), { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: ledgers, paseoHome: ph }));
  for (const s of ["one", "two"]) {
    writeFileSync(join(proj, "docs", "handoff", s + ".md"), `# ${s}\n`);
    const rec = (id: string, labels: Record<string, string>, metadata: Record<string, unknown> = {}) => writeFileSync(join(ph, "agents", "w", id + ".json"), JSON.stringify({ id, labels, metadata, createdAt: "2026-12-22T00:00:00Z", archivedAt: null }));
    rec(`${s}-lead`, { project: "proj", mission: s, role: "lead", gen: "1" }, { mission: { key: `proj/${s}`, project: "proj", slug: s, gen: "1" } });
    rec(`${s}-help`, { "paseo.parent-agent-id": `${s}-lead` });
    agents.push(ag(`${s}-lead`, { project: "proj", mission: s, role: "lead" }, { mission: { key: `proj/${s}` } }));
    // labels say a doer of this mission, its birth tag says the other one: not this mission's doer
    agents.push(ag(`${s}-0stray`, { project: "proj", mission: s, role: "doer" }, { mission: { key: `proj/${s === "one" ? "two" : "one"}`, role: "doer" } }));
    writeFileSync(join(ledgers, "proj", s + ".jsonl"), "");
  }
});

test("only its lead, through its mission tool; the words of the command first", async () => {
  expect(await app(["doer", "start", "proj/one", "brief"], "one-lead", { tool: false })).toEqual({ code: 1, out: "", err: "mission: an agent's shell cannot start a doer of proj/one: use the mission tool mission_doer.\n" });
  await said("one-help", ["doer", "start", "proj/one", "brief"], "only its lead may start a doer of proj/one; agent one-hel is not the lead or a doer of proj/one: read only. Ask its lead: mission send proj/one \"...\"");
  const use = "usage: mission doer start <project>/<slug> \"<brief>\" [--model <provider/model>] [--effort <effort>] [--mode <mode>] [--second \"<why>\"] [--why \"<why>\"] | mission doer stop <project>/<slug> [\"<why>\"] [--id <id>] | mission doer set <project>/<slug> [--model <model>] [--effort <effort>] [--mode <mode>] [--id <id>] [--why \"<why>\"]";
  await said("one-lead", ["doer"], use);
  await said("one-lead", ["doer", "start"], "give <project>/<slug>: mission doer start <project>/<slug>");
  await said("one-lead", ["doer", "start", "proj/one", "b", "--bogus", "x"], "unknown: --bogus");
  await said("one-lead", ["doer", "start", "proj/one", "b", "--mode"], "give a value after --mode");
  await said("one-lead", ["doer", "start", "proj/one", "b", "c"], "unknown: c");
  await said("one-lead", ["doer", "set", "proj/one", "c"], "unknown: c");
  await said("one-lead", ["doer", "start", "proj/one"], "give the brief: mission doer start proj/one \"<brief>\"");
  await said("one-lead", ["doer", "set", "proj/one"], "give --model, --effort or --mode: mission doer set proj/one --mode <mode>");
  await said("one-lead", ["doer", "stop", "proj/one"], "proj/one has no live doer");
  await said("one-lead", ["doer", "start", "proj/one", "b", "--second", "why"], "proj/one has no doer: start the first without --second");
});

test("a mode above the doer cap is the human's; a far mission's doer is not started here", async () => {
  await said("one-lead", ["doer", "start", "proj/one", "b", "--mode", "bypassPermissions"], "mode bypassPermissions is above the doer cap (auto, acceptEdits, auto-review): it is the human's. Add an ask leg: mission leg proj/one ask-mode ask \"doer mode bypassPermissions: <why>\"");
  await said("far-lead", ["doer", "start", "proj/one", "b"], "the lead of proj/one runs on another host: mission doer runs a doer at home only for now. Start the doer there with Paseo, and name it on the page's Doer: line.", { remote: true });
  // its lead's token is in the tokens file here: the lead runs there, even when the caller here is the home lead's record
  await said("one-lead", ["doer", "start", "proj/one", "b"], "the lead of proj/one runs on another host: mission doer runs a doer at home only for now. Start the doer there with Paseo, and name it on the page's Doer: line.", { far: true });
});

test("start: a doer tagged by birth, in the mission's workspace, inside the cap; a second only with its reason; never a third", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const one = await both("one-lead", ["doer", "start", "proj/one", "build the app, from the page"]);
  expect(one.out).toBe(`doer one-1doer-aaaa of proj/one: model claude/claude-opus-5-5, effort high, mode auto\nPut on the page: Doer: one-1doer-aaaa (${day})\nHear each turn end: subscribe with Paseo's subscribe_agent (agentId one-1doer-aaaa).\n`);
  expect(one.calls).toEqual([
    'run ws-one claude/claude-opus-5-5 auto high d: proj/one {"project":"proj","mission":"one","role":"doer"} build the app, from the page',
    'tag one-1doer-aaaa {"mission":{"key":"proj/one","project":"proj","slug":"one","role":"doer","by":"one-lead","workspace":"ws-one"}}',
  ]);
  for (const bad of ["  ", "<why>", "x", "123"]) await said("one-lead", ["doer", "start", "proj/one", "more", "--second", bad], "give the reason of the second: mission doer start proj/one \"<brief>\" --second \"<why>\"");
  await said("one-lead", ["doer", "start", "proj/one", "more"], "proj/one has a doer (one-1do): stop it first: mission doer stop proj/one, or start a second with --second \"<why>\"");
  const two = await both("one-lead", ["doer", "start", "proj/one", "the phone app", "--second", "the phone app is its own leg", "--model", "codex/gpt-5", "--effort", "medium", "--mode", "auto-review", "--why", "two legs at once"]);
  expect(two.out.split("\n")[1]).toBe(`Put on the page: Doer: one-1doer-aaaa (2026-12-22); second: one-2doer-aaaa (${day}) the phone app is its own leg`);
  await said("one-lead", ["doer", "start", "proj/one", "a third", "--second", "x"], "proj/one has 2 doers (one-1do, one-2do): at most 2. Stop one first: mission doer stop proj/one --id <id>");
  expect(decided("one")).toEqual([
    "decided: doer one-1doer-aaaa start: model claude/claude-opus-5-5, effort high, mode auto: by the lead",
    "decided: doer one-2doer-aaaa start: model codex/gpt-5, effort medium, mode auto-review; second: the phone app is its own leg: two legs at once",
  ]);
});

test("set: the doer's model, effort or mode; with two, name one", async () => {
  await said("one-lead", ["doer", "set", "proj/one", "--mode", "acceptEdits"], "proj/one has 2 doers (one-1do, one-2do): name one with --id <id>");
  await said("one-lead", ["doer", "set", "proj/one", "--mode", "acceptEdits", "--id", "zz"], "proj/one has no live doer zz. Its doers: one-1do, one-2do");
  const r = await both("one-lead", ["doer", "set", "proj/one", "--id", "one-1", "--mode", "acceptEdits", "--effort", "low", "--why", "edits only now"]);
  expect(r.out).toBe("doer one-1doer-aaaa of proj/one: model m0, effort low, mode acceptEdits\n");
  expect(r.calls).toEqual(['set one-1doer-aaaa {"thinking":"low","mode":"acceptEdits"}']);
  await said("one-lead", ["doer", "set", "proj/one", "--id", "one-1", "--model", "codex/gpt-5"], "give the model without its provider: mission doer set proj/one --model <model>");
  canSet = false;
  try { await said("one-lead", ["doer", "set", "proj/one", "--id", "one-1", "--model", "m1"], "this link to Paseo cannot set a doer's model, effort or mode"); } finally { canSet = true; }
  expect(decided("one").at(-1)).toBe("decided: doer one-1doer-aaaa set: model m0, effort low, mode acceptEdits: edits only now");
});

test("stop: each open stream of the doer's legs gets a line, then its turn ends, it is revoked and archived", async () => {
  // the doer took leg a and opened a stream on it; the lead's own stream is not its
  for (const s of ["one", "two"]) {
    const me = `paseo-${s}-1do`, t = "2026-12-22T00:10:00Z";
    for (const l of [{ t, by: "human", kind: "leg", leg: "a", state: "next", text: "a" }, { t, by: me, kind: "leg", leg: "a", state: "now", text: "a" },
      { t, by: me, stream: "a.1", kind: "open", text: "build a", leg: "a" }, { t, by: `paseo-${s}-lea`, stream: "l.1", kind: "open", text: "the lead's" },
      { t, by: `paseo-${s}-lea`, stream: "a.2", kind: "open", text: "the lead's on leg a" }, { t, by: me, stream: "x.1", kind: "open", text: "a probe" }, { t, by: `paseo-${s}-lea`, stream: "x.1", kind: "step", text: "the lead looked" }])
      appendFileSync(join(ledgers, "proj", s + ".jsonl"), JSON.stringify(l) + "\n");
  }
  canCancel = false;
  try { await said("one-lead", ["doer", "stop", "proj/one", "--id", "one-1"], "this link to Paseo cannot end a doer's turn"); } finally { canCancel = true; }
  const r = await both("one-lead", ["doer", "stop", "proj/one", "--id", "one-1", "the leg moved"]);
  expect(r.out).toBe("doer one-1doer-aaaa of proj/one stopped: 3 open streams logged, revoked, archived\nTake it off the page's Doer: line: one-1doer-aaaa\n");
  expect(r.calls).toEqual(["cancel one-1doer-aaaa", "archive one-1doer-aaaa", 'update one-1doer-aaaa {"labels":{"role":"retired"}}', 'tag one-1doer-aaaa {"mission":{"key":"proj/one","project":"proj","slug":"one","role":"retired"}}']);
  expect(lines("one").filter((l) => l.stream === "a.1").map((l) => l.text)).toEqual(["build a", "stopped by the lead: the leg moved"]);
  expect(lines("one").filter((l) => l.stream === "l.1").length).toBe(1);
  expect(lines("one").filter((l) => l.stream === "x.1").map((l) => l.text)).toEqual(["a probe", "the lead looked", "stopped by the lead: the leg moved"]);
  // the one left: no --id needed
  const r2 = await both("one-lead", ["doer", "stop", "proj/one"]);
  expect(r2.out.split("\n")[0]).toBe("doer one-2doer-aaaa of proj/one stopped: 0 open streams logged, revoked, archived");
  expect(decided("one").slice(-2)).toEqual(["decided: doer one-1doer-aaaa stop: the leg moved", "decided: doer one-2doer-aaaa stop: by the lead"]);
});
