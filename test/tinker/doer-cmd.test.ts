import { DOER_ROLE } from "../../shared/doer-brief.ts";
import { manyPort } from "../../server/many-port.ts";
// mission doer start|stop|set|answer (roles-build.4, 4b; roles.md level 2; the lead's shape, 12-22 09:0x): the lead runs its doer's
// life inside the grants, through its mission tool. Both cores say the same: the mission command (src/mission) on
// proj/one, the plugin's core (server/core) on proj/two, each step in both, against one made-up Paseo that keeps a log.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from "node:fs";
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
import { TOOLS } from "../../server/tools.ts";
import { ORDINALS } from "../../shared/doer-slots.ts";

const dir = mkdtempSync(join(tmpdir(), "doer-cmd-")), proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), ph = join(dir, "ph");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cfg = () => loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });

/** A made-up Paseo: the agents it holds, and a log of each change, by mission. */
const agents: PortAgent[] = [], log: string[] = [];
const made: Record<string, number> = {};
let canSet = true, canCancel = true, canAnswer = true;
/** what Paseo does on the end of an agent's turn, or on its archive: it throws. And the daemons that did not answer the last list */
let onCancel: ((id: string) => void) | undefined, onArchive: ((id: string) => void) | undefined, away: string[] = [];
/** the agents that silent was asked about */
const asked: string[] = [];
/** Which daemon holds a workspace, for a port of several. */
let atHost: ((id: string) => Promise<string>) | null = null;
/** git in a folder of the test; it throws on a failure. */
const git = (cwd: string, ...args: string[]): string => {
  const g = spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  if (g.status !== 0) throw new Error(`git ${args.join(" ")}: ${g.stderr}`);
  return g.stdout;
};
type Space = Awaited<ReturnType<PaseoPort["workspaces"]>>[number];
const spaces: (Space & { gone?: boolean })[] = ["one", "two"].map((s) => ({ id: `ws-${s}`, name: `m: proj/${s}`, dir: proj, createdAt: "2026-12-01T00:00:00Z", metadata: { mission: { key: `proj/${s}`, project: "proj", slug: s } }, background: false }));
const ag = (id: string, labels: Record<string, string>, metadata: Record<string, unknown> = {}, createdAt = "2026-12-22T00:00:00Z"): PortAgent =>
  ({ id, title: null, status: "idle", labels, metadata, workspaceId: null, cwd: proj, createdAt, background: false, model: "m0", mode: "auto", thinking: "high" });
/** doer-far: the hosts this command's port reaches, and the host each agent runs on (none: this machine) */
const hosts = new Set(["far", "srv"]), onHost = new Map<string, string>();
/** the tags each host's daemon was sent ("<host> <id> <role>"), and the calls a host fails (its daemon errs) */
const tagsOn: string[] = [], failOn = new Set<string>();
/** a host's own daemon in the port (server/many-port.ts host): its agents and its far workspaces; a run there is its */
const hostView = (sid: string): PaseoPort => {
  const base = fake();
  const no = (what: string): void => { if (failOn.has(what)) throw new Error(`${what}: the daemon of ${sid} erred`); };
  // what the host's daemon lists: a start there is judged by it
  const providerModels = async () => ["claude-far-1", "gpt-5"].map((id) => ({ id, label: "" }));
  return { ...base, providerModels, workspacePort: async (id) => ({ ...await base.workspacePort!(id), providerModels }), providerBases: async () => ({ review: "claude", farCodex: "codex" }), agents: async () => { no("agents"); return (await base.agents("all")).filter((a) => onHost.get(a.id) === sid); }, workspaces: async () => (await base.workspaces("all")).filter((w) => w.metadata["mission.host"] === sid),
    run: async (r) => { const id = await base.run(r); onHost.set(id, sid); return id; },
    setAgentMetadata: async (id, md) => { tagsOn.push(`${sid} ${id} ${JSON.stringify(md).match(/"role":"(\w+)"/)?.[1] ?? "?"}`); return base.setAgentMetadata(id, md); },
    setAgent: async (id, ch) => { no("setAgent"); return base.setAgent?.(id, ch); } };
};
let failProfile = false;
const fake = (): PaseoPort => ({
  providerBases: async () => { if (failProfile) throw new Error("offline"); return { review: "codex", local: "claude", farCodex: "claude", loop: "loop" }; },
  workspacePort: async (id) => ({ ...fake(), providerBases: async () => ({ review: id.endsWith("-d2") ? "claude" : "codex" }) }),
  host: async (sid: string) => { if (!hosts.has(sid)) throw new Error(`no host ${sid} is connected to this daemon`); return hostView(sid); },
  agents: async () => agents.filter((a) => a.status !== "archived"),
  workspaces: async () => spaces.filter((w) => w.gone !== true),
  run: async (r) => {
    const n = (made[r.labels.mission ?? ""] = (made[r.labels.mission ?? ""] ?? 0) + 1), id = `${r.labels.mission}-${n}doer-aaaa`;
    agents.push({ ...ag(id, r.labels, {}, `2026-12-22T00:00:${String(n).padStart(2, "0")}Z`), workspaceId: r.workspace, cwd: spaces.find((w) => w.id === r.workspace)?.dir ?? proj });
    log.push(`run ${r.workspace} ${r.provider} ${r.mode} ${r.thinking} ${r.title} ${JSON.stringify(r.labels)} ${r.prompt}`);
    return id;
  },
  send: async () => ({}),
  updateAgent: async (id, ch) => { if (failOn.delete("labels")) throw new Error("the daemon is busy"); log.push(`update ${id} ${JSON.stringify(ch)}`); for (const a of agents) if (a.id === id) a.labels = { ...a.labels, ...ch.labels }; },
  setAgentMetadata: async (id, md) => { if (failOn.delete("tag")) throw new Error("the daemon is away"); log.push(`tag ${id} ${JSON.stringify(md)}`); for (const a of agents) if (a.id === id) a.metadata = md; },
  silent: async (id) => { asked.push(back(id)); return [...away]; },
  archiveAgent: async (id) => { onArchive?.(id); log.push(`archive ${id}`); const a = agents.find((x) => x.id === id); if (a) a.status = "archived"; return "2026-12-22T01:00:00Z"; },
  ...(canCancel ? { cancelAgent: async (id: string) => { onCancel?.(id); log.push(`cancel ${id}`); } } : {}),
  ...(atHost ? { workspaceHost: atHost } : {}),
  ...(canSet ? { setAgent: async (id: string, ch: object) => { log.push(`set ${id} ${JSON.stringify(ch)}`); } } : {}),
  ...(canAnswer ? { answerAgent: async (id: string, rid: string, x: object) => { log.push(`answer ${id} ${rid} ${JSON.stringify(x)}`); } } : {}),
  createWorkspace: async (at, name) => { const id = `ws-${at.split("/").pop() ?? ""}`; spaces.push({ id, name, dir: at, createdAt: "2026-12-22T00:00:00Z", metadata: {}, background: false }); log.push(`workspace ${at} ${name}`); return id; },
  setWorkspaceMetadata: async (id, md) => { log.push(`meta ${id} ${JSON.stringify(md)}`); for (const w of spaces) if (w.id === id) w.metadata = md; }, setWorkspaceTitle: async (id, name) => { log.push(`title ${id} ${name}`); },
  archiveWorkspace: async (id) => { log.push(`archive-ws ${id}`); for (const w of spaces) if (w.id === id) w.gone = true; return "2026-12-22T01:00:00Z"; },
  // a worktree as Paseo makes it: a new branch off the base, or the branch there is
  createWorktree: async (r) => {
    const to = join(dir, r.branch), id = `ws-${r.branch}`;
    git(r.repo, "worktree", "add", "-q", ...(r.fresh ? ["-b", r.branch, to, r.base] : [to, r.branch]));
    spaces.push({ id, name: r.branch, dir: to, createdAt: "2026-12-22T00:00:00Z", metadata: {}, background: false });
    log.push(`worktree ${r.repo} ${r.branch} from ${r.base} ${r.fresh ? "fresh" : "checkout"}`);
    return { id, dir: to };
  }, schedules: async () => [], pauseSchedule: async () => ({ id: "", name: null, cadence: "", target: "", status: "", nextRunAt: null }),
});

/** The mission command as cmds/mission.ts runs it, in this process so its exits count. */
const app = async (argv: string[], id: string, extra: { registration?: Host["farLeadOf"]; locked?: () => void; merged?: boolean; tool?: boolean; tty?: boolean; remote?: boolean; far?: boolean } = {}): Promise<{ code: number; out: string; err: string }> => {
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk,
    flock: async (...args) => {
      const release = await disk.flock(...args);
      if (release !== "busy") extra.locked?.();
      return release;
    },
    farLeadOf: extra.registration,
    out: (t) => { said.out += t; }, say: (t) => { said.out += t + "\n"; }, err: (t) => { said.err += t; }, ...(extra.far ? { farLeadOf: (k: string) => (k === "proj/one" ? { agentId: "far-lead", serverId: "srv", name: "far" } : null) } : {}) }) });
  const P = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: extra.merged ? manyPort(fake(), [{name:"far",serverId:"srv",strict:true,port:{ ...fake(), agents:async () => ["withdrawn","surviving"].map(id=>ag(id,{project:"proj",mission:"one",role:"doer"})) }}]).port : fake(), close: async () => {} }) }) });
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
  const timed = (c: string): string => c.replace(/"since":"[^"]+"/, '"since":""');
  expect({ argv, ...a, calls: calls.map(timed) }).toEqual({ argv, code: b.code, out: back(b.out), err: back(b.err), calls: calls2.map(back).map(timed) });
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
  }
  // the project is a git repo; each mission works in its own worktree, on its own branch (roles.md Worktrees)
  git(proj, "init", "-q", "-b", "main");
  git(proj, "add", "-A");
  git(proj, "commit", "-q", "-m", "base");
  for (const s of ["one", "two"]) {
    git(proj, "worktree", "add", "-q", "-b", `${s}-br`, join(dir, `${s}-wt`));
    writeFileSync(join(ledgers, "proj", s + ".jsonl"), JSON.stringify({ t: "2026-12-22T00:00:00Z", by: "human", stream: "-", kind: "step", text: `worktree: ${join(dir, `${s}-wt`)} on ${s}-br` }) + "\n");
  }
});

test("only its lead, through its mission tool; the words of the command first", async () => {
  expect(await app(["doer", "start", "proj/one", "brief"], "one-lead", { tool: false })).toEqual({ code: 1, out: "", err: "mission: an agent's shell cannot start a doer of proj/one: use the mission tool mission_doer.\n" });
  await said("one-help", ["doer", "start", "proj/one", "brief"], "only its lead may start a doer of proj/one; agent one-hel is not the lead or a doer of proj/one: read only. Ask its lead: mission send proj/one \"...\"");
  const use = "usage: mission doer start <project>/<slug> \"<brief>\" [--model <provider/model>] [--effort <effort>] [--mode <mode>] [--second \"<why>\" | --third \"<why>\" | --fourth \"<why>\" | --fifth \"<why>\"] [--why \"<why>\"] | mission doer stop <project>/<slug> [\"<why>\"] [--id <id>] | mission doer set <project>/<slug> [--model <model>] [--effort <effort>] [--mode <mode>] [--id <id>] [--why \"<why>\"] | mission doer answer <project>/<slug> allow|deny \"<why>\" [--id <id>] [--ask <id>] | mission doer start|adopt <project>/<slug> … --reviewer | mission doer adopt <project>/<slug> \"<why>\" --id <id> [--second \"<why>\" | --third \"<why>\" | --fourth \"<why>\" | --fifth \"<why>\"] | mission doer close <project>/<slug> \"<why>\" --id <id> | mission doer status <project>/<slug> --json | mission doer retry <project>/<slug> --request <requestId> --revision <revision> --json | mission doer cancel <project>/<slug> --request <requestId> --revision <revision> --json | mission doer release <project>/<slug> --request <requestId> --revision <revision> --accept-late-risk --json | mission doer capabilities --json";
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

test("a mapped Codex mode still has to fit the doer cap", async () => {
  const file = join(dir, "config.json"), original = readFileSync(file, "utf8");
  try {
    writeFileSync(file, JSON.stringify({ ...JSON.parse(original), doerModes: ["auto", "acceptEdits"] }));
    const r = await both("one-lead", ["doer", "start", "proj/one", "build", "--model", "codex/gpt-5"]);
    expect(r.err).toContain("mode auto-review is above the doer cap");
    expect(r.calls.some(x => x.startsWith("run "))).toBe(false);
  } finally { writeFileSync(file, original); }
});

test("a mode above the doer cap is the human's; the plugin's core starts no far mission's doer", async () => {
  await said("one-lead", ["doer", "start", "proj/one", "b", "--mode", "bypassPermissions"], "mode bypassPermissions is above the doer cap (auto, acceptEdits, auto-review): it is the human's. Add an ask leg: mission leg proj/one ask-mode ask \"doer mode bypassPermissions: <why>\"");
  // the plugin's port has no host in it (doer-far): its core refuses, by the lead's token or its lead on another host here.
  // The mission command starts it there (the last test of this file)
  const far = "mission: the lead of proj/two runs on another host: from here mission doer runs a doer at home only. Its lead starts the doer there with its doer tool. Tell it: mission send proj/two \"<the work>\"\n";
  const at = log.length;
  expect(await core(["doer", "start", "proj/two", "b"], "far-lead", { remote: true })).toEqual({ code: 1, out: "", err: far });
  expect(await core(["doer", "start", "proj/two", "b"], "two-lead", { far: true })).toEqual({ code: 1, out: "", err: far });
  expect(log.slice(at)).toEqual([]);
});

test("start: a doer tagged by birth, in the mission's workspace, inside the cap; a second only with its reason; a third with its own reason", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const one = await both("one-lead", ["doer", "start", "proj/one", "build the app, from the page"]);
  expect(one.out).toBe(`doer one-1doer-aaaa of proj/one: model claude/claude-opus-5-6, effort high, mode auto\nPut on the page: Doer: one-1doer-aaaa (${day})\nHear each turn end: subscribe with Paseo's subscribe_agent (agentId one-1doer-aaaa).\n`);
  expect(one.calls[0]).toContain("ready for check <sha>");
  expect(one.calls[0]).toContain("Never mark a leg done or use mission send");
  expect(one.calls).toEqual([
    'run ws-one claude/claude-opus-5-6 auto high d: proj/one {"project":"proj","mission":"one","role":"doer"} ' + DOER_ROLE + 'build the app, from the page',
    'tag one-1doer-aaaa {"mission":{"key":"proj/one","project":"proj","slug":"one","role":"doer","by":"one-lead","workspace":"ws-one","place":true}}',
  ]);
  for (const bad of ["  ", "<why>", "x", "123"]) await said("one-lead", ["doer", "start", "proj/one", "more", "--second", bad], "give the reason of the second: mission doer start proj/one \"<brief>\" --second \"<why>\"");
  await said("one-lead", ["doer", "start", "proj/one", "more"], "proj/one has a doer (one-1do): stop it first: mission doer stop proj/one, or start a second with --second \"<why>\"");
  // a second doer works on a branch of its own beside the mission's: a mission with no worktree has no branch to start it from
  const gone = (s: string, text: string) => appendFileSync(join(ledgers, "proj", s + ".jsonl"), JSON.stringify({ t: "2026-12-22T00:01:00Z", by: "human", stream: "-", kind: "step", text }) + "\n");
  for (const s of ["one", "two"]) gone(s, `worktree gone: ${join(dir, `${s}-wt`)}`);
  await said("one-lead", ["doer", "start", "proj/one", "more", "--second", "a leg of its own"], "proj/one has no worktree of its own: a second doer works on a branch beside the mission's branch (roles.md Worktrees). Go on with one doer");
  for (const s of ["one", "two"]) gone(s, `worktree: ${join(dir, `${s}-wt`)} on ${s}-br`);
  const file = join(dir, "config.json"), original = readFileSync(file, "utf8");
  try {
    writeFileSync(file, JSON.stringify({ ...JSON.parse(original), doerModes: ["auto"] }));
    const denied = await both("one-lead", ["doer", "start", "proj/one", "the phone app", "--second", "parallel work", "--model", "review/gpt-5"]);
    expect(denied.err).toContain("mode auto-review is above the doer cap");
    expect(denied.calls).toEqual([]);
    failProfile = true;
    try {
      const failed = await both("one-lead", ["doer", "start", "proj/one", "app", "--second", "parallel work", "--model", "review/gpt-5"]);
      expect(failed.err).toContain("cannot check the doer mode");
      expect(failed.calls).toEqual([]);
    } finally { failProfile = false; }
    expect(existsSync(join(dir, "one-br-d2"))).toBe(false);
  } finally { writeFileSync(file, original); }
  const two = await both("one-lead", ["doer", "start", "proj/one", "the phone app", "--second", "the phone app is its own leg", "--model", "review/gpt-5", "--effort", "medium", "--why", "two legs at once"]);
  expect(two.out.split("\n").slice(0, 2)).toEqual([`doer one-2doer-aaaa of proj/one: model review/gpt-5, effort medium, mode auto-review; its worktree: ${join(dir, "one-br-d2")} on one-br-d2 (new, from one-br)`,
    `Put on the page: Doer: one-1doer-aaaa (2026-12-22); second: one-2doer-aaaa (${day}) the phone app is its own leg`]);
  expect(two.calls).toEqual([`worktree ${join(dir, "one-wt")} one-br-d2 from refs/heads/one-br fresh`, 'meta ws-one-br-d2 {"doerTree":{"key":"proj/one","branch":"one-br-d2"}}', "title ws-one-br-d2 d2: proj/one",
    'run ws-one-br-d2 review/gpt-5 auto-review medium d: proj/one {"project":"proj","mission":"one","role":"doer"} ' + DOER_ROLE + 'the phone app',
    'tag one-2doer-aaaa {"mission":{"key":"proj/one","project":"proj","slug":"one","role":"doer","by":"one-lead","workspace":"ws-one-br-d2","place":true}}']);
  expect(git(join(dir, "one-br-d2"), "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("one-br-d2");
  expect(lines("one").at(-2)?.text).toBe(`doer worktree: ${join(dir, "one-br-d2")} on one-br-d2 for one-2doer-aaaa`);
  for (const flags of [["--second", "wrong slot"], ["--third", "<why>"], ["--second", "app", "--third", "docs"], ["--third"], []]) {
    const bad = await both("one-lead", ["doer", "start", "proj/one", "another", ...flags]);
    expect(bad.code).toBe(1);
    expect(bad.calls).toEqual([]);
  }
  expect(decided("one")).toEqual([
    "decided: doer one-1doer-aaaa start: model claude/claude-opus-5-6, effort high, mode auto: by the lead",
    "decided: doer one-2doer-aaaa start: model review/gpt-5, effort medium, mode auto-review; second: the phone app is its own leg: two legs at once",
  ]);
});

test("a third, fourth and fifth start on trees of their own with distinct reasons; the wrong flag and a sixth are refused; a middle one stops and starts again", async () => {
  const start = (...flags: string[]) => both("one-lead", ["doer", "start", "proj/one", "docs", ...flags]);
  const no = (line: string, ...flags: string[]) => said("one-lead", ["doer", "start", "proj/one", "docs", ...flags], line);
  const tree = (n: number) => join(dir, `one-br-d${n}`), day = new Date().toISOString().slice(0, 10);
  const page = (r: { out: string }) => r.out.split("\n").find((l) => l.startsWith("Put on the page: "))?.slice("Put on the page: ".length);
  const who = (n: number, why = "") => `one-${n}doer-aaaa (${"2026-12-22"})${why && " " + why}`;
  await no('proj/one has two doers: start a third with --third "<why>"');
  await no("give a distinct reason for the third doer", "--third", "The  phone app is its own LEG");
  await no("proj/one needs three active doers before --fourth", "--fourth", "tests");
  const three = await start("--third", "docs are independent");
  expect(three.code, three.err).toBe(0);
  expect(page(three)).toBe(`Doer: ${who(1)}; second: ${who(2, "the phone app is its own leg")}; third: one-3doer-aaaa (${day}) docs are independent`);
  expect(decided("one").at(-1)).toContain("; third: docs are independent");
  for (const flags of [[], ["--second", "tests"], ["--third", "tests"]]) await no('proj/one has three doers: start a fourth with --fourth "<why>"', ...flags);
  await no("proj/one needs four active doers before --fifth", "--fifth", "tests");
  await no("give only one of --third and --fourth", "--fourth", "tests", "--third", "tests");
  await no("give a value after --fourth", "--fourth");
  await no("give a value after --fifth", "--fifth", "--why");
  await no('give the reason of the fourth: mission doer start proj/one "<brief>" --fourth "<why>"', "--fourth", "<why>");
  for (const same of ["the phone app is its own leg", "Docs are  independent"]) await no("give a distinct reason for the fourth doer", "--fourth", same);
  const four = await start("--fourth", "tests of the port");
  expect(four.code, four.err).toBe(0);
  await no('proj/one has four doers: start a fifth with --fifth "<why>"', "--fourth", "bench");
  await no("give a distinct reason for the fifth doer", "--fifth", "tests of the port");
  const five = await start("--fifth", "the bench");
  expect(page(five)).toBe(`Doer: ${who(1)}; second: ${who(2, "the phone app is its own leg")}; third: ${who(3, "docs are independent")}; fourth: ${who(4, "tests of the port")}; fifth: one-5doer-aaaa (${day}) the bench`);
  expect(decided("one").at(-1)).toContain("; fifth: the bench");
  for (const n of [2, 3, 4, 5]) expect(git(tree(n), "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe(`one-br-d${n}`);
  for (const flags of [[], ["--fifth", "more work"], ["--second", "more work"]])
    await no("proj/one has 5 doers (one-1do, one-2do, one-3do, one-4do, one-5do): at most 5. Stop one first: mission doer stop proj/one --id <id>", ...flags);

  // a middle one stops: only its tree goes, the line names the others in order; the next start takes the free tree
  const stop = await both("one-lead", ["doer", "stop", "proj/one", "--id", "one-3"]);
  expect(stop.code, stop.err).toBe(0);
  expect([2, 3, 4, 5].map((n) => existsSync(tree(n)))).toEqual([true, false, true, true]);
  expect(page(stop)).toBe(`Doer: ${who(1)}; second: ${who(2, "the phone app is its own leg")}; third: ${who(4, "tests of the port")}; fourth: ${who(5, "the bench")}`);
  await no("give a distinct reason for the fifth doer", "--fifth", "the bench");
  const again = await start("--fifth", "docs again");
  expect(again.out).toContain(`its worktree: ${tree(3)} on one-br-d3 (new, from one-br)`);
  expect(page(again)).toEndWith(`; fourth: ${who(5, "the bench")}; fifth: one-6doer-aaaa (${day}) docs again`);
  // a tree a stop kept (work not committed) is found again on -d4
  for (const s of ["one", "two"]) writeFileSync(join(dir, `${s}-br-d4`, "notes.txt"), "half done\n");
  expect((await both("one-lead", ["doer", "stop", "proj/one", "--id", "one-4"])).out).toContain(`doer worktree kept: ${tree(4)} on one-br-d4`);
  expect((await start("--fifth", "the port again")).out).toContain(`its worktree: ${tree(4)} on one-br-d4 (there already)`);
  for (const s of ["one", "two"]) rmSync(join(dir, `${s}-br-d4`, "notes.txt"));
  for (const n of [7, 6, 5]) expect((await both("one-lead", ["doer", "stop", "proj/one", "--id", `one-${n}`])).code).toBe(0);
  expect([2, 3, 4, 5].map((n) => existsSync(tree(n)))).toEqual([true, false, false, false]);
  for (let i = agents.length - 1; i >= 0; i--) if (/-[3-7]doer-aaaa$/.test(agents[i]!.id)) agents.splice(i, 1);
  made.one = made.two = 2;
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
  expect(r.out).toBe("doer one-1doer-aaaa of proj/one stopped: 3 open streams logged, revoked, archived\nTake it off the page's Doer: line: one-1doer-aaaa\nPut on the page: Doer: one-2doer-aaaa (2026-12-22) the phone app is its own leg\n");
  expect(r.calls).toEqual(["cancel one-1doer-aaaa", "archive one-1doer-aaaa", 'update one-1doer-aaaa {"labels":{"role":"retired"}}', 'tag one-1doer-aaaa {"mission":{"key":"proj/one","project":"proj","slug":"one","role":"retired"}}']);
  expect(lines("one").filter((l) => l.stream === "a.1").map((l) => l.text)).toEqual(["build a", "stopped by the lead: the leg moved"]);
  expect(lines("one").filter((l) => l.stream === "l.1").length).toBe(1);
  expect(lines("one").filter((l) => l.stream === "x.1").map((l) => l.text)).toEqual(["a probe", "the lead looked", "stopped by the lead: the leg moved"]);
  // the one left: no --id needed. Its worktree holds a change not committed: it stays, for a next second doer
  for (const s of ["one", "two"]) writeFileSync(join(dir, `${s}-br-d2`, "notes.txt"), "half done\n");
  const r2 = await both("one-lead", ["doer", "stop", "proj/one"]);
  expect(r2.out.split("\n").slice(0, 2)).toEqual(["doer one-2doer-aaaa of proj/one stopped: 0 open streams logged, revoked, archived",
    `doer worktree kept: ${join(dir, "one-br-d2")} on one-br-d2 (1 uncommitted change): a next second doer goes on there`]);
  expect(r2.calls.filter((x) => x.startsWith("archive-ws"))).toEqual([]);
  expect(existsSync(join(dir, "one-br-d2", "notes.txt"))).toBe(true);
  expect(decided("one").slice(-2)).toEqual(["decided: doer one-1doer-aaaa stop: the leg moved", "decided: doer one-2doer-aaaa stop: by the lead"]);
});

test("review mode answer: the doer's open prompt, allowed or denied with a reason; the lead decides only verified review tool prompts; allow does not answer a question", async () => {
  const how = "give allow or deny: mission doer answer proj/one allow|deny \"<why>\"";
  await said("one-lead", ["doer", "answer", "proj/one"], how);
  await said("one-lead", ["doer", "answer", "proj/one", "yes", "fine"], how);
  for (const bad of [[], [""], ["<why>"], ["x"]]) await said("one-lead", ["doer", "answer", "proj/one", "deny", ...bad], "give the reason: mission doer answer proj/one deny \"<why>\"");
  await said("one-lead", ["doer", "answer", "proj/one", "deny", "no", "more"], "unknown: more");
  await said("one-lead", ["doer", "answer", "proj/one", "deny", "no", "--why", "w"], "unknown: --why");
  await said("one-help", ["doer", "answer", "proj/one", "allow", "ok"], "only its lead may answer a doer's prompt of proj/one; agent one-hel is not the lead or a doer of proj/one: read only. Ask its lead: mission send proj/one \"...\"");
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok"], "proj/one has no live doer");
  const asks = [{ id: "perm-a1", name: "Bash", kind: "tool", title: "bun test" }];
  // labels say a doer of the mission, but no tag and no Doer: line: who.ts does not know it
  for (const s of ["one", "two"]) agents.push({ ...ag(`${s}-4label-aaaa`, { project: "proj", mission: s, role: "doer" }), asks });
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok"], "agent one-4la of proj/one is no doer who.ts knows (no tag, no Doer: line): name it on the page's Doer: line first");
  for (const a of agents) if (a.id.endsWith("-4label-aaaa")) a.status = "archived";
  // a doer tagged by birth (its record here says so)
  for (const s of ["one", "two"]) {
    const id = `${s}-3doer-aaaa`, metadata = { mission: { key: `proj/${s}`, project: "proj", slug: s, role: "doer" } };
    writeFileSync(join(ph, "agents", "w", id + ".json"), JSON.stringify({ id, labels: { project: "proj", mission: s, role: "doer" }, metadata, createdAt: "2026-12-22T00:00:00Z", archivedAt: null }));
    agents.push({ ...ag(id, { project: "proj", mission: s, role: "doer" }, metadata), asks: [] });
  }
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok"], "doer one-3do of proj/one has no open prompt");
  // one prompt: no --ask needed
  for (const a of agents) if (a.id.endsWith("-3doer-aaaa")) a.asks = [{ id: "perm-z0", name: "Bash", kind: "tool", title: "rm -rf dist" }];
  expect((await both("one-lead", ["doer", "answer", "proj/one", "deny", "keep dist for the check"])).calls).toEqual(['answer one-3doer-aaaa perm-z0 {"allow":false,"why":"keep dist for the check"}']);
  // a link inside its folder that points out of it
  mkdirSync(join(dir, "outside"), { recursive: true });
  if (!existsSync(join(proj, "linked"))) symlinkSync(join(dir, "outside"), join(proj, "linked"));
  // a link to a file not made yet: a write through it makes the file outside
  symlinkSync(join(dir, "outside", "new.txt"), join(proj, "dangle"));
  const all = [{ id: "perm-a1", name: "Bash", kind: "tool", title: "bun test" }, { id: "perm-b2", name: "ExitPlanMode", kind: "plan" }, { id: "perm-c3", name: "AskUserQuestion", kind: "question" },
    { id: "perm-d4", name: "setMode", kind: "mode" }, { id: "perm-e5", name: "Edit", kind: "tool", paths: [`${proj}-other/a.ts`] }, { id: "perm-f6", name: "Write", kind: "tool", paths: ["src/a.ts", `${proj}/b.ts`] },
    { id: "perm-g7", name: "Write", kind: "tool", paths: ["../x.ts"] }, { id: "perm-h8", name: "Write", kind: "tool", paths: ["linked/a.ts"] },
    { id: "perm-i9", name: "Write", kind: "tool", paths: ["dangle"] }, { id: "perm-j0", name: "CodexFileChange", kind: "tool", paths: ["a.ts"], unsure: true }];
  for (const a of agents) if (a.id.endsWith("-3doer-aaaa")) a.asks = all;
  const list = "perm-a1 (bun test), perm-b2 (ExitPlanMode), perm-c3 (AskUserQuestion), perm-d4 (setMode), perm-e5 (Edit), perm-f6 (Write), perm-g7 (Write), perm-h8 (Write), perm-i9 (Write), perm-j0 (CodexFileChange)";
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok"], `doer one-3do of proj/one has 10 open prompts (${list}): name one with --ask <id>`);
  // the whole id: a start of one could name a newer prompt once the one meant went
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-a"], `doer one-3do of proj/one has no open prompt perm-a. Its prompts: ${list}`);
  const human = (what: string, name: string) => `doer one-3do asks ${what} (${name}): that is the human's. Add an ask leg: mission leg proj/one ask-doer ask \"doer prompt ${name}: <why>\"`;
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-b2"], human("to leave plan mode", "ExitPlanMode"));
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-d4"], human("for a mode change", "setMode"));
  const doers = agents.filter(a => a.id.endsWith("-3doer-aaaa"));
  // Decision B covers every path shape, only for an explicitly answered tool request.
  for (const [provider, mode] of [
    ["claude", "auto"], ["codex", "auto-review"], ["review-profile", "auto-review"], ["review", "auto"],
  ] as const) {
    for (const a of doers) { a.provider = provider; a.mode = mode; a.workspaceId = "beside-d2"; }
    for (const prompt of ["perm-e5", "perm-g7", "perm-h8", "perm-i9", "perm-j0"]) {
      const answer = await both("one-lead", ["doer", "answer", "proj/one", "allow", "reviewed the build inputs", "--ask", prompt]);
      expect(answer.code).toBe(0);
      expect(answer.calls).toEqual([`answer one-3doer-aaaa ${prompt} {"allow":true,"why":"reviewed the build inputs"}`]);
      for (const slug of ["one", "two"]) expect(decided(slug).at(-1)).toContain("reviewed the build inputs");
    }
    const denied = await both("one-lead", ["doer", "answer", "proj/one", "deny", "outside this brief", "--ask", "perm-h8"]);
    expect(denied.calls).toEqual(['answer one-3doer-aaaa perm-h8 {"allow":false,"why":"outside this brief"}']);
    await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-b2"], human("to leave plan mode", "ExitPlanMode"));
    await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-d4"], human("for a mode change", "setMode"));
    await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-c3"], "doer one-3do asks a question (AskUserQuestion): allow does not answer it. Answer it in Paseo's question view; deny only dismisses it");
  }
  for (const provider of ["codex", "review", "opencode", "loop", undefined, "local"]) {
    for (const a of doers) { a.provider = provider; a.mode = "auto"; a.workspaceId = null; }
    failProfile = provider === "local";
    try {
      await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-h8"], human("for linked/a.ts, outside its folder " + proj, "Write"));
      await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-i9"], human("for dangle, outside its folder " + proj, "Write"));
      await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-e5"], human(`for ${proj}-other/a.ts, outside its folder ${proj}`, "Edit"));
      await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-j0"], human("for a change whose files mission cannot read in full", "CodexFileChange"));
    } finally { failProfile = false; }
  }
  // A manual or unknown mode keeps the existing path checks.
  for (const a of doers) a.mode = null;
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-e5"], human(`for ${proj}-other/a.ts, outside its folder ${proj}`, "Edit"));
  for (const a of doers) a.mode = "acceptEdits";
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-g7"], human(`for ../x.ts, outside its folder ${proj}`, "Write"));
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-h8"], human(`for linked/a.ts, outside its folder ${proj}`, "Write"));
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-i9"], human(`for dangle, outside its folder ${proj}`, "Write"));
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-j0"], human("for a change whose files mission cannot read in full", "CodexFileChange"));
  for (const a of doers) a.mode = "auto-review";
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-c3"], "doer one-3do asks a question (AskUserQuestion): allow does not answer it. Answer it in Paseo's question view; deny only dismisses it");
  canAnswer = false;
  try { await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-a1"], "this link to Paseo cannot answer a doer's prompt"); } finally { canAnswer = true; }
  const r = await both("one-lead", ["doer", "answer", "proj/one", "allow", "a routine test run", "--ask", "perm-a1", "--id", "one-3"]);
  expect(r).toEqual({ code: 0, out: "doer one-3doer-aaaa of proj/one: allow bun test (perm-a1)\n", err: "", calls: ['answer one-3doer-aaaa perm-a1 {"allow":true,"why":"a routine test run"}'] });
  const w = await both("one-lead", ["doer", "answer", "proj/one", "allow", "files of its own", "--ask", "perm-f6"]);
  expect(w.calls).toEqual(['answer one-3doer-aaaa perm-f6 {"allow":true,"why":"files of its own"}']);
  // a deny of a plan, of a mode change or of a question is the lead's
  const n = await both("one-lead", ["doer", "answer", "proj/one", "deny", "stay in plan mode", "--ask", "perm-b2"]);
  expect(n.calls).toEqual(['answer one-3doer-aaaa perm-b2 {"allow":false,"why":"stay in plan mode"}']);
  expect(decided("one").slice(-3)).toEqual(["decided: doer one-3doer-aaaa answer allow bun test: a routine test run", "decided: doer one-3doer-aaaa answer allow Write: files of its own", "decided: doer one-3doer-aaaa answer deny ExitPlanMode: stay in plan mode"]);
  // the plugin's tool: the verdict and the why go as words
  const spec = TOOLS.find((t) => t.name === "mission_doer");
  expect(spec?.argv({ mission: "proj/one", action: "answer", answer: "deny", why: "not on main", ask: "perm-a1", id: "", model: "m" })).toEqual(["answer", "proj/one", "deny", "not on main", "--ask", "perm-a1"]);
  expect(spec?.argv({ mission: "proj/one", action: "adopt", id: "abc", why: "it builds", third: "tests", model: "m" })).toEqual(["adopt", "proj/one", "it builds", "--third", "tests", "--id", "abc"]);
  expect(spec?.argv({ mission: "proj/one", action: "close", id: "abc", why: "not needed", second: "x" })).toEqual(["close", "proj/one", "not needed", "--id", "abc"]);
  for (const o of ORDINALS) expect(spec?.argv({ mission: "proj/one", action: "start", brief: "b", [o]: "its own leg" })).toEqual(["start", "proj/one", "b", `--${o}`, "its own leg"]);
});

test("a second doer's worktree: one doer at a time in it; kept while its branch is not merged; removed when it holds nothing of its own", async () => {
  for (const a of agents) if (a.id.endsWith("-3doer-aaaa")) a.status = "archived";
  made.one = made.two = 5;
  const d2 = join(dir, "one-br-d2");
  await both("one-lead", ["doer", "start", "proj/one", "lead work"]);
  // the worktree a stop kept: the next second doer goes on there
  const file = join(dir, "config.json"), original = readFileSync(file, "utf8");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(original), doerModes: ["auto"] }));
  const two = await both("one-lead", ["doer", "start", "proj/one", "the phone app", "--second", "the phone app is its own leg", "--model", "review/opus"]).finally(() => writeFileSync(file, original));
  expect(two.out.split("\n")[0]).toBe(`doer one-7doer-aaaa of proj/one: model review/opus, effort high, mode auto; its worktree: ${d2} on one-br-d2 (there already)`);
  expect(two.calls[0]).toBe('run ws-one-br-d2 review/opus auto high d: proj/one {"project":"proj","mission":"one","role":"doer"} ' + DOER_ROLE + 'the phone app');
  // the first stops; the one left works in the second's worktree: no new second goes there while it works
  await both("one-lead", ["doer", "stop", "proj/one", "--id", "one-6"]);
  // (a first doer again would be refused as the one left counts: the cap says one more only with --second)
  made.one = made.two = 37;
  const replacement = await both("one-lead", ["doer", "start", "proj/one", "x", "--second", "a leg of its own"]);
  expect(replacement.out).toContain("one-br-d3");
  expect((await both("one-lead", ["doer", "stop", "proj/one", "--id", "one-38"])).code).toBe(0);
  expect(existsSync(d2)).toBe(true);
  made.one = made.two = 7;
  // its work committed, not merged into the mission's branch: kept
  for (const s of ["one", "two"]) { git(join(dir, `${s}-br-d2`), "add", "-A"); git(join(dir, `${s}-br-d2`), "commit", "-q", "-m", "notes"); }
  const kept = await both("one-lead", ["doer", "stop", "proj/one"]);
  expect(kept.out.split("\n")[1]).toBe(`doer worktree kept: ${d2} on one-br-d2 (its branch is not merged into one-br or origin/main): merge it, or a next second doer goes on there`);
  // merged: a stop removes it, and its branch, when it holds nothing of its own and nothing else uses it
  for (const s of ["one", "two"]) git(join(dir, `${s}-wt`), "merge", "-q", "--ff-only", `${s}-br-d2`);
  await both("one-lead", ["doer", "start", "proj/one", "lead work"]);
  const second = async (): Promise<void> => { await both("one-lead", ["doer", "start", "proj/one", "the phone app", "--second", "the phone app is its own leg"]); };
  const stop = async (id: string): Promise<string> => (await both("one-lead", ["doer", "stop", "proj/one", "--id", id])).out.split("\n")[1] ?? "";
  // another agent works in a folder inside it
  await second();
  for (const s of ["one", "two"]) { mkdirSync(join(dir, `${s}-br-d2`, "pkg")); agents.push(ag(`${s}-5nest-aaaa`, {}, {}, "2026-12-22T00:00:00Z")); }
  for (const a of agents) if (a.id.endsWith("-5nest-aaaa")) a.cwd = join(dir, `${a.id.slice(0, 3)}-br-d2`, "pkg");
  expect(await stop("one-9")).toBe(`doer worktree kept: ${d2} on one-br-d2 (agent one-5ne works there)`);
  for (const a of agents) if (a.id.endsWith("-5nest-aaaa")) a.status = "archived";
  // an .env file: git ignores it, so no copy of it is kept anywhere
  await second();
  writeFileSync(join(proj, ".git", "info", "exclude"), ".env*\n");
  for (const s of ["one", "two"]) writeFileSync(join(dir, `${s}-br-d2`, ".env.local"), "KEY=1\n");
  expect(await stop("one-10")).toBe(`doer worktree kept: ${d2} on one-br-d2 (it holds .env files, which git does not keep): a next second doer goes on there`);
  for (const s of ["one", "two"]) rmSync(join(dir, `${s}-br-d2`, ".env.local"));
  // a HEAD off its branch: a commit there is on no branch, and no next second doer starts elsewhere while it is so
  await second();
  for (const s of ["one", "two"]) git(join(dir, `${s}-br-d2`), "checkout", "-q", "--detach");
  expect(await stop("one-11")).toBe(`doer worktree kept: ${d2} on one-br-d2 (its HEAD is not on one-br-d2): save its commits on a branch, put it back on one-br-d2, then a next second doer goes on there`);
  await said("one-lead", ["doer", "start", "proj/one", "x", "--second", "a leg of its own"], `the worktree ${d2} that a doer of proj/one left is not on one-br-d2: save its commits on a branch (git -C ${d2} branch <name>), then put it back (git -C ${d2} switch one-br-d2), or remove it when nothing in it is needed; then start again`);
  for (const s of ["one", "two"]) git(join(dir, `${s}-br-d2`), "checkout", "-q", `${s}-br-d2`);
  await second();
  const gone = await both("one-lead", ["doer", "stop", "proj/one", "--id", "one-12"]);
  expect(gone.out.split("\n")[1]).toBe(`doer worktree removed: ${d2} and its branch one-br-d2`);
  expect(gone.calls).toContain("archive-ws ws-one-br-d2");
  expect(existsSync(d2)).toBe(false);
  expect(git(proj, "branch", "--list", "one-br-d2")).toBe("");
  // a checkout on that branch that no doer of the mission left is not taken, even when a ledger note names it (its
  // workspace has no doerTree tag); nor a branch of that name with no worktree
  for (const s of ["one", "two"]) {
    git(proj, "worktree", "add", "-q", "-b", `${s}-br-d2`, join(dir, `${s}-own`), `${s}-br`);
    appendFileSync(join(ledgers, "proj", s + ".jsonl"), JSON.stringify({ t: "2026-12-22T01:30:00Z", by: `paseo-${s}-8do`, stream: "-", kind: "step", text: `doer worktree: ${join(dir, `${s}-own`)} on ${s}-br-d2 for ${s}-0stray` }) + "\n");
  }
  await said("one-lead", ["doer", "start", "proj/one", "x", "--second", "a leg of its own"], `the worktree ${join(dir, "one-own")} on one-br-d2 is not one a doer of proj/one left: a second doer does not go there. Move it, or remove it when nothing in it is needed`);
  for (const s of ["one", "two"]) git(proj, "worktree", "remove", join(dir, `${s}-own`));
  await said("one-lead", ["doer", "start", "proj/one", "x", "--second", "a leg of its own"], "branch one-br-d2 is there with no worktree: a second doer does not take a branch it did not make. Rename it, or delete it when nothing on it is needed");
  for (const s of ["one", "two"]) git(proj, "branch", "-D", `${s}-br-d2`);
  const note = (s: string, n: string, text: string) => appendFileSync(join(ledgers, "proj", s + ".jsonl"), JSON.stringify({ t: "2026-12-22T02:00:00Z", by: `paseo-${s}-${n}do`, stream: "-", kind: "step", text }) + "\n");
  // merged only into origin/main: the folder and the branch go (git branch -d would ask the mission's branch, and refuse)
  await second();
  for (const s of ["one", "two"]) { writeFileSync(join(dir, `${s}-br-d2`, `${s}.txt`), "x\n"); git(join(dir, `${s}-br-d2`), "add", "-A"); git(join(dir, `${s}-br-d2`), "commit", "-q", "-m", "x"); }
  git(proj, "merge", "-q", "--no-edit", "one-br-d2", "two-br-d2");
  git(proj, "update-ref", "refs/remotes/origin/main", "HEAD");
  expect(await stop("one-13")).toBe(`doer worktree removed: ${d2} and its branch one-br-d2`);
  // the tag names its branch: a note that names another branch for the same folder and doer moves nothing
  await second();
  for (const s of ["one", "two"]) { git(join(dir, `${s}-br-d2`), "switch", "-q", "-c", `${s}-other`); note(s, "14", `doer worktree: ${join(dir, `${s}-br-d2`)} on ${s}-other for ${s}-14doer-aaaa`); }
  expect(await stop("one-14")).toBe(`doer worktree kept: ${d2} on one-other (no workspace of a second doer of the mission holds it)`);
  expect(git(proj, "branch", "--list", "one-other").trim()).not.toBe("");
  // back on its branch, the last ledger line still names the other: not taken again
  for (const s of ["one", "two"]) git(join(dir, `${s}-br-d2`), "switch", "-q", `${s}-br-d2`);
  await said("one-lead", ["doer", "start", "proj/one", "x", "--second", "a leg of its own"], `the worktree ${d2} on one-br-d2 is not one a doer of proj/one left: a second doer does not go there. Move it, or remove it when nothing in it is needed`);
  // a ledger note is free text: one for the first doer that names a folder not there touches no branch
  for (const s of ["one", "two"]) note(s, "8", `doer worktree: ${join(dir, "nowhere")} on ${s}-br for ${s}-8doer-aaaa`);
  expect(await stop("one-8")).toBe(`doer worktree gone already: ${join(dir, "nowhere")} (its branch one-br is left as it is)`);
  expect(git(proj, "branch", "--list", "one-br").trim()).not.toBe("");
  // nor one that names the mission's own worktree
  await both("one-lead", ["doer", "start", "proj/one", "lead work"]);
  for (const s of ["one", "two"]) note(s, "15", `doer worktree: ${join(dir, `${s}-wt`)} on ${s}-br for ${s}-15doer-aaaa`);
  const own = await both("one-lead", ["doer", "stop", "proj/one"]);
  expect(own.out.split("\n")[1]).toBe(`doer worktree kept: ${join(dir, "one-wt")} on one-br (it is the mission's own worktree)`);
  expect(own.calls.filter((x) => x.startsWith("archive-ws"))).toEqual([]);
  expect(existsSync(join(dir, "one-wt"))).toBe(true);
  expect(lines("one").filter((l) => String(l.text).startsWith("doer worktree")).map((l) => String(l.text))).toEqual([
    `doer worktree: ${d2} on one-br-d2 for one-2doer-aaaa`,
    ...[[3, 3], [4, 4], [5, 5], [3], [3, 6], [4, 7], [4], [3], [5]].map(([d, n]) => n === undefined ? `doer worktree gone: ${join(dir, `one-br-d${d}`)}` : `doer worktree: ${join(dir, `one-br-d${d}`)} on one-br-d${d} for one-${n}doer-aaaa`),
    `doer worktree: ${d2} on one-br-d2 for one-7doer-aaaa`,
    `doer worktree: ${join(dir, "one-br-d3")} on one-br-d3 for one-38doer-aaaa`, `doer worktree gone: ${join(dir, "one-br-d3")}`,
    ...["9", "10", "11", "12"].map((n) => `doer worktree: ${d2} on one-br-d2 for one-${n}doer-aaaa`), `doer worktree gone: ${d2}`, `doer worktree: ${join(dir, "one-own")} on one-br-d2 for one-0stray`,
    `doer worktree: ${d2} on one-br-d2 for one-13doer-aaaa`, `doer worktree gone: ${d2}`, `doer worktree: ${d2} on one-br-d2 for one-14doer-aaaa`, `doer worktree: ${d2} on one-other for one-14doer-aaaa`,
    `doer worktree: ${join(dir, "nowhere")} on one-br for one-8doer-aaaa`, `doer worktree gone: ${join(dir, "nowhere")}`,
    `doer worktree: ${join(dir, "one-wt")} on one-br for one-15doer-aaaa`]);
}, 30_000);

test("a doer at rest (Paseo says closed: its turn ended) is still there until it is archived: start refuses a second; set, answer and stop find it", async () => {
  for (const s of ["one", "two"]) {
    const id = `${s}-16rest-aaaa`, metadata = { mission: { key: `proj/${s}`, project: "proj", slug: s, role: "doer" } };
    writeFileSync(join(ph, "agents", "w", id + ".json"), JSON.stringify({ id, labels: { project: "proj", mission: s, role: "doer" }, metadata, createdAt: "2026-12-22T03:00:00Z", archivedAt: null, lastStatus: "closed" }));
    agents.push({ ...ag(id, { project: "proj", mission: s, role: "doer" }, metadata, "2026-12-22T03:00:00Z"), status: "closed", asks: [] });
  }
  await said("one-lead", ["doer", "start", "proj/one", "more"], "proj/one has a doer (one-16r): stop it first: mission doer stop proj/one, or start a second with --second \"<why>\"");
  const set = await both("one-lead", ["doer", "set", "proj/one", "--effort", "low"]);
  expect(set.out).toBe("doer one-16rest-aaaa of proj/one: model m0, effort low, mode auto\n");
  expect(set.calls).toEqual(['set one-16rest-aaaa {"thinking":"low"}']);
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok"], "doer one-16r of proj/one has no open prompt");
  const stop = await both("one-lead", ["doer", "stop", "proj/one"]);
  expect(stop.out.split("\n")[0]).toBe("doer one-16rest-aaaa of proj/one stopped: 0 open streams logged, revoked, archived");
  // no turn to end: a Paseo that has not loaded it since says that there is no such agent
  expect(stop.calls.slice(0, 2)).toEqual(["archive one-16rest-aaaa", 'update one-16rest-aaaa {"labels":{"role":"retired"}}']);
  // archived: gone for each of them
  await said("one-lead", ["doer", "set", "proj/one", "--effort", "low"], "proj/one has no live doer");
  await said("one-lead", ["doer", "stop", "proj/one"], "proj/one has no live doer");
  await said("one-lead", ["doer", "answer", "proj/one", "allow", "ok"], "proj/one has no live doer");
});

/** A doer of each mission with a place in its file and one open stream; there: whether Paseo lists it. */
const placed = (names: string[], o: { there?: boolean; status?: string; serverId?: string } = {}): void => {
  for (const s of ["one", "two"]) {
    const ids = names.map((n) => `${s}-${n}-aaaa`), metadata = { mission: { key: `proj/${s}`, project: "proj", slug: s, role: "doer", place: true } };
    if (o.there !== false) for (const id of ids) agents.push({ ...ag(id, { project: "proj", mission: s, role: "doer" }, metadata, "2026-12-22T04:00:00Z"), status: o.status ?? "idle" });
    writeFileSync(join(ledgers, "proj", `.${s}.crew`), JSON.stringify({ version: 1, mission: `proj/${s}`, places: ids.map((id) => ({ request: "r-" + id, agentId: id, state: "live", serverId: o.serverId ?? "", workspaceId: "", dir: "", branch: "", reason: "", how: "start", by: "", at: "2026-12-22T04:00:00Z" })) }) + "\n");
    for (const id of ids) appendFileSync(join(ledgers, "proj", s + ".jsonl"), JSON.stringify({ t: "2026-12-22T04:00:00Z", by: `paseo-${id.slice(0, 7)}`, stream: `s-${id}`, kind: "open", text: "its work" }) + "\n");
  }
};
const heldIn = (s: string): string[] => JSON.parse(readFileSync(join(ledgers, "proj", `.${s}.crew`), "utf8")).places.map((p: { agentId: string }) => back(p.agentId));
/** the last words of a doer's stream in both ledgers */
const lastOf = (id: string): string[] => ["one", "two"].map((s) => String(lines(s).filter((l) => l.stream === `s-${s === "two" ? twin(id) : id}`).at(-1)?.text));
const drop = (id: string): void => { agents.splice(0, agents.length, ...agents.filter((a) => a.id !== id)); };
const close = (id: string): void => { for (const a of agents) if (a.id === id) a.status = "closed"; };

test("stop: Paseo says it has no such agent. Its list says what is so: closed or gone frees the place, one that runs keeps it", async () => {
  const none = (id: string): never => { throw new Error(`Agent ${id} not found`); }, other = (id: string): never => { throw new Error(`Agent not found: ${id}`); };
  // the words of an archive (Paseo 0.21.0 and 0.22.3)
  const unknown = (id: string): never => { throw new Error(`Unknown agent '${id}'`); };
  const stop = (id: string) => both("one-lead", ["doer", "stop", "proj/one", "it is over", "--id", id]);
  try {
    // it was closed after the list: no turn to end, and the rest as ever
    placed(["17a"]);
    onCancel = (id) => { close(id); none(id); };
    const shut = await stop("one-17a");
    expect(shut.err).toBe("");
    expect(shut.out.split("\n").slice(0, 2)).toEqual(["Paseo has doer one-17a-aaaa closed: no turn to end", "doer one-17a-aaaa of proj/one stopped: 1 open stream logged, revoked, archived"]);
    expect(shut.calls.slice(0, 1)).toEqual(["archive one-17a-aaaa"]);
    expect(heldIn("one")).toEqual([]);
    // it is in no list any more, on the word of the cancel, or of the archive
    for (const how of ["cancel", "archive"]) {
      placed(["17b"]);
      onCancel = how === "cancel" ? (id) => { drop(id); other(id); } : undefined;
      onArchive = how === "archive" ? (id) => { drop(id); unknown(id); } : undefined;
      const gone = await stop("one-17b");
      expect({ how, err: gone.err, first: gone.out.split("\n")[0], calls: gone.calls }).toEqual({ how, err: "", first: "the place of doer one-17b-aaaa of proj/one is free: Paseo lists it no more; 1 open stream logged", calls: how === "cancel" ? [] : ["cancel one-17b-aaaa"] });
      expect(heldIn("one")).toEqual([]);
      expect(lastOf("one-17b-aaaa")).toEqual(["stopped by the lead: it is over", "stopped by the lead: it is over"]);
      expect(decided("one").at(-1)).toBe("decided: doer one-17b-aaaa stop: it is over");
    }
    // closed, and Paseo does not archive it: revoked, and the line does not say archived
    placed(["17c"], { status: "closed" });
    onCancel = undefined; onArchive = unknown;
    expect((await stop("one-17c")).out.split("\n")[0]).toBe("doer one-17c-aaaa of proj/one stopped: 1 open stream logged, revoked, closed in Paseo, which does not archive it");
    expect(heldIn("one")).toEqual([]);
    for (const s of ["one", "two"]) drop(`${s}-17c-aaaa`);
    // Paseo keeps a record of it at rest, or of its error, and has not loaded it since a restart: the archive takes it
    for (const status of ["idle", "error"]) {
      placed(["17e"], { status });
      onCancel = none; onArchive = undefined;
      const rest = await stop("one-17e");
      expect({ status, err: rest.err, out: rest.out.split("\n").slice(0, 2), first: rest.calls[0] }).toEqual({ status, err: "", first: "archive one-17e-aaaa", out: ["Paseo has doer one-17e-aaaa at rest: no turn to end", "doer one-17e-aaaa of proj/one stopped: 1 open stream logged, revoked, archived"] });
      expect(heldIn("one")).toEqual([]);
      for (const s of ["one", "two"]) drop(`${s}-17e-aaaa`);
    }
    // it runs, or the error is another one: nothing changed. So too one at rest that the archive does not know
    placed(["17d"]);
    const failing: [string, (id: string) => void, string][] = [["runs", none, "Agent one-17d-aaaa not found"], ["at rest, and the archive does not know it", unknown, "Unknown agent 'one-17d-aaaa'"], ["no answer, and not in the list", (id) => { drop(id); throw new Error("timeout: no answer"); }, "timeout: no answer"]];
    for (const [how, fail, line] of failing) for (const at of ["cancel", "archive"]) {
      if (fail === unknown && at === "cancel") continue;
      for (const s of ["one", "two"]) drop(`${s}-17d-aaaa`);
      placed(["17d"], { status: how === "runs" ? "running" : "idle" });
      onCancel = at === "cancel" ? fail : undefined; onArchive = at === "archive" ? fail : undefined;
      const r = await stop("one-17d");
      expect({ how, at, code: r.code, out: r.out, err: r.err }).toEqual({ how, at, code: 1, out: "", err: `Error: ${line}\n` });
      expect([heldIn("one"), lastOf("one-17d-aaaa")]).toEqual([["one-17d-aaaa"], ["its work", "its work"]]);
    }
  } finally { onCancel = undefined; onArchive = undefined; for (const s of ["one", "two"]) drop(`${s}-17d-aaaa`); }
});

test("stop: a place whose doer no daemon lists comes free, once every daemon has answered; five of them, and a start fits", async () => {
  const five = ["18a", "18b", "18c", "18d", "18e"], id = (n: string): string => `one-${n}`, stop = (...more: string[]) => ["doer", "stop", "proj/one", "it is over", ...more];
  placed(five, { there: false });
  // a doer that may live keeps its place
  away = ["host far"];
  try {
    await said("one-lead", stop("--id", id("18a")), "doer one-18a of proj/one may still run: host far does not answer. Its place is kept: run the stop again when it answers. Gone for good? A host: the human moves the mission with mission start. A Paseo daemon: start it once for this stop");
    // the port is asked about that doer, so a daemon that never had it holds up nothing
    expect(asked.at(-1)).toBe("one-18a-aaaa");
    away = ["host far", "host two"];
    await said("one-lead", stop("--id", id("18a")), "doer one-18a of proj/one may still run: host far, host two do not answer. Its place is kept: run the stop again when they answer. Gone for good? A host: the human moves the mission with mission start. A Paseo daemon: start it once for this stop");
  } finally { away = []; }
  expect([heldIn("one").length, lastOf("one-18a-aaaa")]).toEqual([5, ["its work", "its work"]]);
  // more than one, and none named
  await said("one-lead", stop(), `proj/one has 5 doers that Paseo lists no more (${five.map(id).join(", ")}): name one with --id <id>`);
  for (const n of five.slice(0, 4)) {
    const r = await both("one-lead", stop("--id", id(n)));
    expect({ code: r.code, err: r.err, calls: r.calls, first: r.out.split("\n")[0] }).toEqual({ code: 0, err: "", calls: [], first: `the place of doer ${id(n)}-aaaa of proj/one is free: Paseo lists it no more; 1 open stream logged` });
    expect(lastOf(id(n) + "-aaaa")).toEqual(["stopped by the lead: it is over", "stopped by the lead: it is over"]);
  }
  // the last one needs no name
  expect((await both("one-lead", stop())).out).toContain("the place of doer one-18e-aaaa of proj/one is free");
  expect([heldIn("one"), heldIn("two")]).toEqual([[], []]);
  await said("one-lead", stop(), "proj/one has no live doer");
  // a place on the host that the lead has left: that host is asked too, whoever else answers
  placed(["18f"], { there: false, serverId: "gone-srv" });
  await said("one-lead", stop("--id", id("18f")), "doer one-18f of proj/one may still run: host gone-srv does not answer. Its place is kept: run the stop again when it answers. Gone for good? A host: the human moves the mission with mission start. A Paseo daemon: start it once for this stop");
  placed(["18g"], { there: false, serverId: "srv" });
  expect((await both("one-lead", stop("--id", id("18g")))).out).toContain("the place of doer one-18g-aaaa of proj/one is free");
  // five that are closed, in a Paseo that has none of them loaded (the live case, 12-25): each stop frees its place, and a start fits
  placed(five.map((n) => n.replace("18", "19")), { status: "closed" });
  expect((await both("one-lead", ["doer", "start", "proj/one", "more", "--second", "more hands"])).err).toContain("proj/one has 5 doers");
  onCancel = (x) => { throw new Error(`Agent ${x} not found`); };
  try { for (const n of five) expect((await both("one-lead", stop("--id", id(n.replace("18", "19"))))).err).toBe(""); } finally { onCancel = undefined; }
  expect((await both("one-lead", ["doer", "start", "proj/one", "more"])).code).toBe(0);
  const last = heldIn("one");
  expect(last.length).toBe(1);
  expect((await both("one-lead", stop())).err).toBe("");
});

test("the places of the doers at home (crew-far): both cores keep the file, refuse a start when it is lost and write it anew from the doers there", async () => {
  const book = (s: string) => join(ledgers, "proj", `.${s}.crew`), places = (s: string) => JSON.parse(readFileSync(book(s), "utf8")).places.map((p: { agentId: string; state: string; serverId: string; dir: string }) => [back(p.agentId), p.state, p.serverId, p.dir.replace(`/${s}-br`, "/one-br")]);
  // the worktree an earlier test left on that branch
  for (const s of ["one", "two"]) if (existsSync(join(dir, `${s}-br-d2`))) { git(proj, "worktree", "remove", "--force", join(dir, `${s}-br-d2`)); git(proj, "branch", "-D", `${s}-br-d2`); }
  expect((await both("one-lead", ["doer", "start", "proj/one", "first"])).code).toBe(0);
  expect((await both("one-lead", ["doer", "start", "proj/one", "docs", "--second", "the docs of the port"])).err).toBe("");
  const was = places("one"), ids = agents.filter((a) => a.labels.mission === "one" && a.labels.role === "doer" && a.status !== "archived" && a.id !== "one-0stray").map((a) => a.id);
  expect(was).toEqual([[ids[0], "live", "", ""], [ids[1], "live", "", join(dir, "one-br-d2")]]);
  expect(places("two")).toEqual(was);
  for (const lose of [(s: string) => rmSync(book(s)), (s: string) => writeFileSync(book(s), "[]")]) {
    for (const s of ["one", "two"]) lose(s);
    const at = log.length, a = await app(["doer", "start", "proj/one", "more", "--third", "tests"], "one-lead"), b = await core(["doer", "start", "proj/two", "more", "--third", "tests"], "two-lead");
    expect(a.code).toBe(1);
    expect(a.err).toContain(`written anew from its live doers (${ids.map((x) => x.slice(0, 7)).join(", ")}), which go on`);
    expect({ ...b, err: back(b.err).replaceAll(".two.crew", ".one.crew") }).toEqual(a);
    expect(log.length).toBe(at);
    expect([places("one"), places("two")]).toEqual([was, was]);
  }
  for (const id of ids) expect((await both("one-lead", ["doer", "stop", "proj/one", "--id", id.slice(0, 7)])).err).toBe("");
  expect([places("one"), places("two")]).toEqual([[], []]);
});

test("a model at its limit on the account: no doer starts on it there before the reset, one on another model does", async () => {
  const file = join(ledgers, ".account-memory.json"), found = Date.now(), until = found + 86_400_000, at = log.length;
  writeFileSync(file, JSON.stringify({ version: 1, outs: [], known: [], asks: [], told: [], models: [{ host: "home", id: "claude", model: "fable", until, at: found }, { host: "srv", id: "claude", model: "opus", until, at: found }] }));
  try {
    const no = await both("one-lead", ["doer", "start", "proj/one", "work", "--model", "claude/claude-fable-5-2"]);
    expect([no.code, no.err]).toEqual([1, `mission: the account claude is at its fable limit until ${new Date(until).toISOString().slice(0, 19)}Z: no doer of proj/one starts on that model there. Name another with --model <provider/model>, or start it then\n`]);
    expect(log.length).toBe(at);
    const yes = await both("one-lead", ["doer", "start", "proj/one", "work", "--model", "claude/claude-opus-5-6"]);
    expect([yes.code, yes.err]).toEqual([0, ""]);
    expect((await both("one-lead", ["doer", "stop", "proj/one"])).code).toBe(0);
  } finally { rmSync(file, { force: true }); }
});

test("doer host: a far mission (doer-far): the mission command starts its doer on the lead's host, in its workspace there, as a child of that lead, on its provider; set and stop find it", async () => {
  const day = new Date().toISOString().slice(0, 10);
  // the far lead as its host lists it: on that host's account, in the workspace hostStart made there
  const lead = { ...ag("far-lead", { project: "proj", mission: "one", role: "lead" }), provider: "claude", model: "claude-far-1", workspaceId: "ws-far" };
  agents.push(lead);
  onHost.set("far-lead", "far");
  const farWs = (id: string, host: string): Space => ({ id, name: "m: proj/one", dir: join(dir, id), createdAt: "2026-12-23T00:00:00Z", metadata: { "mission.host": host, "mission.onHost": "proj/one" }, background: false });
  const app1 = (argv: string[], extra: { remote?: boolean; far?: boolean; tty?: boolean }, id = "far-lead") => app(argv, id, extra);
  const gone = (h: string) => `mission: host ${h} does not list a workspace of proj/one: it is offline, or its lead was not started there (mission start proj/one --host ${h})\n`;
  try {
    expect(await app1(["doer", "start", "proj/one", "build it"], { remote: true })).toEqual({ code: 1, out: "", err: gone("far") });
    // a tagged workspace that is not the lead's there (an older one), and one with the tags on this machine, are not it
    spaces.push(farWs("ws-old", "far"), { ...farWs("ws-here", "far"), id: "ws-here", metadata: { "mission.onHost": "proj/one" } });
    expect((await app1(["doer", "start", "proj/one", "build it"], { remote: true })).err).toBe(gone("far"));
    spaces.push(farWs("ws-far", "far"));
    // the host is not in this command's port (offline): no start, and no read here stands for it
    hosts.delete("far");
    expect(await app1(["doer", "start", "proj/one", "build it"], { remote: true })).toEqual({ code: 1, out: "", err: gone("far") });
    hosts.add("far");
    const registration = { agentId: lead.id, serverId: "far", name: "far" };
    let live = true;
    const before = log.length;
    const stale = await app(["doer", "start", "proj/one", "build it"], lead.id, {
      remote: true, registration: () => live ? registration : null, locked: () => { live = false; },
    });
    expect(stale.err).toBe(gone("far"));
    expect(log.slice(before)).toEqual([]);
    made.one = 20;
    // Remote callers supply the binding directly. The first lookup under lock
    // succeeds, but the registration is gone by dispatch.
    let reads = 0;
    const withdrawn = await app(["doer", "start", "proj/one", "build it"], lead.id, {
      remote: true, registration: () => ++reads === 1 ? registration : null,
    });
    expect(withdrawn.err).toBe(gone("far"));
    expect(log.slice(before)).toEqual([]);
    const at = log.length, s = await app(["doer", "start", "proj/one", "build it"], lead.id, { remote: true, registration: () => registration });
    expect(s).toEqual({ code: 0, err: "", out: `doer one-21doer-aaaa of proj/one: model claude/claude-far-1, effort high, mode auto\nPut on the page: Doer: one-21doer-aaaa (${day})\nHear each turn end: subscribe with Paseo's subscribe_agent (agentId one-21doer-aaaa).\n` });
    expect(log.slice(at)).toEqual([
      'run ws-far claude/claude-far-1 auto high d: proj/one {"project":"proj","mission":"one","role":"doer","paseo.parent-agent-id":"far-lead"} ' + DOER_ROLE + 'build it',
      'tag one-21doer-aaaa {"mission":{"key":"proj/one","project":"proj","slug":"one","role":"doer","by":"far-lead","workspace":"ws-far","place":true}}',
    ]);
    expect(onHost.get("one-21doer-aaaa")).toBe("far");
    // its birth tag goes to its host's daemon, not by the merged list (an agent not listed yet there would go home)
    expect(tagsOn).toEqual(["far one-21doer-aaaa doer"]);
    expect(decided("one").at(-1)).toBe("decided: doer one-21doer-aaaa start: model claude/claude-far-1, effort high, mode auto: by the lead");
    // a first again is refused as at home; a second there: crew-far.test.ts
    expect((await app1(["doer", "start", "proj/one", "more"], { remote: true })).err).toBe("mission: proj/one has a doer (one-21d): stop it first: mission doer stop proj/one, or start a second with --second \"<why>\"\n");
    // a start runs under the mission's start lock: one that another start holds is refused (the lock waits 5 s for a
    // send, so the holder holds it longer)
    const held = Bun.spawn(["flock", "-x", "-o", join(ledgers, "proj", ".one.lock"), "sleep", "30"], { stdio: ["ignore", "ignore", "ignore"] });
    try {
      for (let i = 0; i < 40 && !(spawnSync("flock", ["-n", join(ledgers, "proj", ".one.lock"), "true"]).status === 1); i++) await Bun.sleep(50);
      expect(await app1(["doer", "start", "proj/one", "more"], { remote: true })).toEqual({ code: 1, out: "", err: "mission: another start of proj/one runs now. Wait a minute, then: mission status proj/one\n" });
      for (const action of ["start","stop"]) expect((await core(["doer",action,"proj/one","more"],"one-lead")).err).toContain("another start");
    } finally {
      held.kill();
      await held.exited;
    }
    // its host errs: a read is line 1 for stop, set and answer, a change says Paseo's error, as at home
    failOn.add("agents");
    for (const argv of [["stop", "proj/one"], ["set", "proj/one", "--effort", "low"], ["answer", "proj/one", "allow", "ok"]]) expect(await app1(["doer", ...argv], { remote: true })).toEqual({ code: 1, out: "", err: gone("far") });
    failOn.delete("agents");
    failOn.add("setAgent");
    expect(await app1(["doer", "set", "proj/one", "--effort", "low"], { remote: true })).toEqual({ code: 1, out: "", err: "Error: setAgent: the daemon of far erred\n" });
    failOn.delete("setAgent");
    // set and stop find it in its host's list; their calls go by its id
    const set = log.length;
    expect((await app1(["doer", "set", "proj/one", "--effort", "low"], { remote: true })).out).toBe("doer one-21doer-aaaa of proj/one: model m0, effort low, mode auto\n");
    expect(log.slice(set)).toEqual(['set one-21doer-aaaa {"thinking":"low"}']);
    const stop = log.length, r = await app1(["doer", "stop", "proj/one", "the leg moved"], { remote: true });
    expect(r.out).toBe("doer one-21doer-aaaa of proj/one stopped: 0 open streams logged, revoked, archived\nTake it off the page's Doer: line: one-21doer-aaaa\nPut on the page: Doer:\n");
    expect(tagsOn.at(-1)).toBe("far one-21doer-aaaa retired");
    expect(log.slice(stop)).toEqual(["cancel one-21doer-aaaa", "archive one-21doer-aaaa", 'update one-21doer-aaaa {"labels":{"role":"retired"}}', 'tag one-21doer-aaaa {"mission":{"key":"proj/one","project":"proj","slug":"one","role":"retired"}}']);
    // the human at home: its lead on another host (the tokens file here names it on host srv); the far lead's id is the parent
    onHost.set("far-lead", "srv");
    lead.workspaceId = "ws-srv";
    spaces.push(farWs("ws-srv", "srv"));
    const h = log.length, byHuman = await app1(["doer", "start", "proj/one", "build it", "--model", "codex/gpt-5"], { far: true, tty: true }, "");
    expect(byHuman.out.split("\n")[0]).toBe("doer one-22doer-aaaa of proj/one: model codex/gpt-5, effort high, mode auto-review");
    expect(log.slice(h)).toEqual([
      'run ws-srv codex/gpt-5 auto-review high d: proj/one {"project":"proj","mission":"one","role":"doer","paseo.parent-agent-id":"far-lead"} ' + DOER_ROLE + 'build it',
      'tag one-22doer-aaaa {"mission":{"key":"proj/one","project":"proj","slug":"one","role":"doer","by":"","workspace":"ws-srv","place":true}}',
    ]);
    // an agent here is not the far lead, even a lead's record of this mission left here: none of the four
    for (const [sub, rest2] of [["start", ["x"]], ["stop", []], ["set", ["--effort", "low"]], ["answer", ["allow", "ok"]]] as const) {
      const what = { start: "start a doer", stop: "stop a doer", set: "set a doer's model, effort or mode", answer: "answer a doer's prompt" }[sub];
      expect(await app(["doer", sub, "proj/one", ...rest2], "one-lead", { far: true })).toEqual({ code: 1, out: "", err: `mission: only its lead may ${what} of proj/one; agent one-lea is not the lead or a doer of proj/one: read only. Ask its lead: mission send proj/one "..."\n` });
    }
    expect((await app1(["doer", "stop", "proj/one"], { far: true, tty: true }, "")).code).toBe(0);
  } finally {
    agents.splice(agents.indexOf(lead), 1);
    for (const w of spaces) if (w.metadata["mission.onHost"] !== undefined) w.gone = true;
  }
}, 30_000);

test("review mode on a far mission's doer (doer-far): answer finds it on the lead's host by its tag, not by its labels; the lead decides review file prompts; a doer here is not the far lead's", async () => {
  const lead = { ...ag("far-lead", { project: "proj", mission: "one", role: "lead" }), provider: "claude", model: "claude-far-1" };
  agents.push(lead);
  onHost.set("far-lead", "far");
  const app1 = (argv: string[]) => app(argv, "far-lead", { remote: true });
  const asks = [
    { id: "perm-w1", name: "Write", kind: "tool", paths: ["src/a.ts"] },
    { id: "outside", name: "Edit", kind: "tool", paths: ["/elsewhere/file"] },
    { id: "unsure", name: "CodexFileChange", kind: "tool", unsure: true },
    { id: "perm-b1", name: "Bash", kind: "tool", title: "bun test" },
    { id: "plan", name: "ExitPlanMode", kind: "plan" },
    { id: "mode", name: "setMode", kind: "mode" },
    { id: "question", name: "AskUserQuestion", kind: "question" },
  ];
  const doer = (id: string, labels: Record<string, string>, metadata: Record<string, unknown>, host = "far"): PortAgent => {
    if (host !== "") onHost.set(id, host);
    return { ...ag(id, { project: "proj", mission: "one", role: "doer", ...labels }, metadata), cwd: join(dir, "ws-far"), asks };
  };
  try {
    // a doer of the mission on this machine, tagged by its birth: the far lead's answer does not reach it
    const here = doer("one-29here-aaaa", {}, { mission: { key: "proj/one", project: "proj", slug: "one", role: "doer" } }, "");
    agents.push(here);
    expect(await app1(["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-b1"])).toEqual({ code: 1, out: "", err: "mission: proj/one has no live doer\n" });
    here.status = "archived";
    // no tag: who.ts here has no record of it, so it is no doer this command knows, also when the far lead made it (crew-door)
    for (const labels of [{}, { "paseo.parent-agent-id": "far-lead" }] as Record<string, string>[]) {
      const bare = doer("one-30far-aaaa", labels, {});
      agents.push(bare);
      expect((await app1(["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-b1"])).err).toBe("mission: agent one-30f of proj/one is no doer who.ts knows (no tag, no Doer: line): name it on the page's Doer: line first\n");
      bare.status = "archived";
    }
    for (const [n, x] of [["31", doer("one-31far-aaaa", {}, { mission: { key: "proj/one", project: "proj", slug: "one", role: "doer", by: "far-lead" } })], ["32", doer("one-32far-aaaa", { "paseo.parent-agent-id": "far-lead" }, { mission: { key: "proj/one", role: "doer", place: true } })]] as const) {
      agents.push(x);
      x.mode = "auto";
      for (const provider of ["codex", "farCodex", "missing"]) {
        x.provider = provider;
        const before = log.length;
        expect((await app1(["doer", "answer", "proj/one", "allow", "ok", "--ask", "unsure"])).err).toContain("cannot read in full");
        expect((await app1(["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-w1"])).err).toContain("on host far");
        expect(log.length).toBe(before);
      }
      x.provider = n === "31" ? "review" : "farCodex";
      x.mode = n === "31" ? "auto" : "auto-review";
      for (const prompt of ["perm-w1", "outside", "unsure"]) {
        const at = log.length;
        const allowFile = await app1(["doer", "answer", "proj/one", "allow", "reviewed this edit", "--ask", prompt]);
        expect(allowFile.code).toBe(0);
        expect(log.slice(at)).toEqual([`answer one-${n}far-aaaa ${prompt} {"allow":true,"why":"reviewed this edit"}`]);
      }
      const before = log.length;
      for (const prompt of ["plan", "mode", "question"]) {
        expect((await app1(["doer", "answer", "proj/one", "allow", "ok", "--ask", prompt])).code).toBe(1);
      }
      expect(log.length).toBe(before);
      await app1(["doer", "answer", "proj/one", "deny", "outside the brief", "--ask", "outside"]);
      expect(log.at(-1)).toBe(`answer one-${n}far-aaaa outside {"allow":false,"why":"outside the brief"}`);
      x.mode = "acceptEdits";
      await expect(app1(["doer", "answer", "proj/one", "allow", "ok", "--ask", "perm-w1"])).resolves.toEqual({ code: 1, out: "", err: `mission: doer one-${n}f asks for src/a.ts on host far, where mission cannot read its links (Write): that is the human's. Add an ask leg: mission leg proj/one ask-doer ask "doer prompt Write: <why>"\n` });
      const at = log.length, ok = await app1(["doer", "answer", "proj/one", "allow", "a routine test run", "--ask", "perm-b1"]);
      expect(ok).toEqual({ code: 0, err: "", out: `doer one-${n}far-aaaa of proj/one: allow bun test (perm-b1)\n` });
      // a deny goes as at home
      await app1(["doer", "answer", "proj/one", "deny", "not that file", "--ask", "perm-w1"]);
      expect(log.slice(at)).toEqual([`answer one-${n}far-aaaa perm-b1 {"allow":true,"why":"a routine test run"}`, `answer one-${n}far-aaaa perm-w1 {"allow":false,"why":"not that file"}`]);
      x.status = "archived";
    }
  } finally { agents.splice(agents.indexOf(lead), 1); }
});

test("the CLI never manages a withdrawn doer still visible on a connected host", async () => {
  const duplicate = ag("withdrawn",{project:"proj",mission:"one",role:"doer"});
  for (const mirrored of [false,true]) {
    if (mirrored) agents.push(duplicate);
    for (const args of [["stop","proj/one"],["set","proj/one","--mode","auto"],["answer","proj/one","deny","not allowed"]]) {
      const r = await app(["doer",...args,"--id","withdrawn"],"one-lead",{merged:true});
      expect(r.err).toContain("manage a remote doer on its own host");
    }
    if (mirrored) agents.splice(agents.indexOf(duplicate),1);
  }
});

for (const path of ["app", "plugin"]) {
  test(`doer host: ${path} rejects an obsolete home workspace after revocation until explicit return`, async () => {
    const slug = "stranded-" + path, key = "proj/" + slug;
    const file = join(ledgers, "proj", slug + ".jsonl");
    const note = { t: "2026-12-22T00:00:00Z", by: "human", stream: "-", kind: "step", text: "host: far (worktree /remote there; gen 2)" };
    const lead = { ...ag(slug + "-lead", { project: "proj", mission: slug, role: "lead" }), workspaceId: "remote-stranded" };
    const from = agents.length, space = spaces.length;
    agents.push(lead);
    onHost.set(lead.id, "srv");
    spaces.push({ id: "old-here", name: "m: " + key, dir: proj, createdAt: note.t, metadata: { mission: { key, project: "proj", slug } }, background: false });
    const run = () => (path === "app" ? app : core)(["doer", "start", key, "build it", "--why", "by the human, in the app"], "", { tty: true });
    // Failed archive leaves the remote lead visible but without a registration.
    writeFileSync(file, JSON.stringify(note) + "\n" + JSON.stringify({ ...note, stream: "other", text: "host: here" }) + "\n");
    const before = log.length;
    try {
      const result = await run();
      expect(log.slice(before)).toEqual([]);
      expect(result.code).toBe(1);
      expect(result.err).toContain("host far does not list a workspace of " + key);
      expect(result.err).toContain("mission start " + key + " --host here");
      lead.status = "archived";
      appendFileSync(file, JSON.stringify({ ...note, text: "host: here" }) + "\n");
      const home = await run();
      expect(home.code, home.err).toBe(0);
      expect(log[before]).toStartWith("run old-here ");
    } finally {
      rmSync(file, { force: true });
      spaces.splice(space);
      onHost.delete(lead.id);
      agents.splice(from);
    }
  });
}

test("doer host: recheck registration after locking, even if the selected far lead and workspace still answer", async () => {
  const key = "proj/changed", file = join(ledgers, "proj", "changed.jsonl");
  const binding = { agentId: "old-lead", serverId: "srv", name: "far" };
  const from = agents.length, space = spaces.length;
  agents.push({ ...ag(binding.agentId, { project: "proj", mission: "changed", role: "lead" }), workspaceId: "remote-changed" });
  onHost.set(binding.agentId, binding.serverId);
  spaces.push({ id: "remote-changed", name: "m: " + key, dir: "/remote", createdAt: "", metadata: { "mission.host": "srv", "mission.onHost": key }, background: false });
  try {
    for (const [prior, next] of [
      [binding, null], [binding, { ...binding, agentId: "replacement" }],
      [binding, { ...binding, serverId: "other" }], [null, binding],
    ] as const) {
      let locked = false;
      const before = log.length;
      const result = await app(["doer", "start", key, "build it"], "", {
        tty: true, registration: () => locked ? next : prior,
        locked: () => { locked = true; },
      });
      expect(locked).toBe(true);
      expect(log.slice(before)).toEqual([]);
      expect(result.code).toBe(1);
      expect(result.err).toContain("host far");
    }
  } finally {
    rmSync(file, { force: true });
    agents.splice(from);
    spaces.splice(space);
    onHost.delete(binding.agentId);
  }
});

test("a kept limit of a model is read as the controller reads it, on the daemon that holds the mission's workspace", async () => {
  // the tests before this one made more doers of one mission than of its twin: count both from the same number
  for (const s of ["one", "two"]) made[s] = 90;
  const file = join(ledgers, ".account-memory.json"), now = Date.now(), week = 7 * 86_400_000, until = now + 86_400_000;
  const keep = (...models: object[]): void => { writeFileSync(file, JSON.stringify({ version: 1, models: models.map((x) => ({ host: "home", id: "claude", model: "fable", until, at: now - 60_000, ...x })) })); };
  const start = () => both("one-lead", ["doer", "start", "proj/one", "work", "--model", "claude/claude-fable-5-2"]), says = (ms: number): string => `is at its fable limit until ${new Date(ms).toISOString().slice(0, 19)}Z`;
  const starts = async (): Promise<void> => { const r = await start(); expect([r.code, r.err]).toEqual([0, ""]); expect((await both("one-lead", ["doer", "stop", "proj/one"])).code).toBe(0); };
  try {
    // a week at most from when it was found, also for a number no clock has
    for (const wild of [now + 30 * 86_400_000, 1e18]) { keep({ until: wild }); const r = await start(); expect(r.code).toBe(1); expect(r.err).toContain(says(now - 60_000 + week)); }
    // found ahead of now, no time of it, long ago, no model: none of them holds
    keep({ at: now + 3_600_000 }, { at: undefined }, { at: 0, until: 1e18 }, { at: -1e300, until: 1e300 }, { model: "" });
    await starts();
    // the workspace on another daemon of this machine, on a host, and on one that cannot be asked
    keep({});
    atHost = async () => "";
    await starts();
    atHost = async () => { throw new Error("no workspace"); };
    await starts();
    keep({ host: "srv" });
    atHost = async (id) => (id.startsWith("ws-") ? "srv" : "");
    expect((await start()).err).toContain(says(until));
  } finally { atHost = null; rmSync(file, { force: true }); }
});

test("a workspace of a linked host on the same path: a second doer's start and its stop at home take home's own", async () => {
  for (const s of ["one", "two"]) made[s] = 140;
  const d2 = join(dir, "one-br-d2"), start = () => both("one-lead", ["doer", "start", "proj/one", "the phone app", "--second", "the phone app is its own leg"]);
  // that host lists first, with a tag of its own mission, an agent and a tag that looks like this mission's
  const twins = (id: string, metadata: (s: string) => Record<string, unknown>): void => { for (const s of ["one", "two"]) spaces.unshift({ id: `far-${s}-${id}`, name: "x", dir: join(dir, `${s}-br-d2`), createdAt: "", metadata: metadata(s), background: false }); };
  const rid = (): void => { for (let i = spaces.length - 1; i >= 0; i--) if (spaces[i]!.id.startsWith("far-")) spaces.splice(i, 1); for (let i = agents.length - 1; i >= 0; i--) if (agents[i]!.workspaceId?.startsWith("far-")) agents.splice(i, 1); };
  atHost = async (id) => { if (id.endsWith("-mute")) throw new Error("no answer"); return id.startsWith("far-") ? "srv" : "home"; };
  try {
    await both("one-lead", ["doer", "start", "proj/one", "lead work"]);
    twins("m", () => ({ mission: { key: "proj/other" } }));
    twins("d", (s) => ({ doerTree: { key: `proj/${s}`, branch: `${s}-br-d2` } }));
    for (const s of ["one", "two"]) agents.push({ ...ag(`${s}-far-aaaa`, {}, {}, "2026-12-22T00:00:00Z"), workspaceId: `far-${s}-m`, cwd: join(dir, `${s}-br-d2`) });
    const first = await start();
    expect([first.code, first.err]).toEqual([0, ""]);
    // kept with a change, so the next start looks for it by its path
    for (const s of ["one", "two"]) writeFileSync(join(dir, `${s}-br-d2`, "left.txt"), "x\n");
    expect((await both("one-lead", ["doer", "stop", "proj/one", "--id", "one-142"])).out).toContain(`doer worktree kept: ${d2} on one-br-d2 (1 uncommitted change)`);
    const again = await start();
    expect(again.out).toContain(`its worktree: ${d2} on one-br-d2 (there already)`);
    expect(again.calls[0]).toStartWith("run ws-one-br-d2 ");
    for (const s of ["one", "two"]) rmSync(join(dir, `${s}-br-d2`, "left.txt"));
    // a workspace whose daemon does not say where it is counts as one that uses the folder
    twins("mute", () => ({}));
    expect((await both("one-lead", ["doer", "stop", "proj/one", "--id", "one-143"])).out).toContain(`doer worktree kept: ${d2} on one-br-d2 (workspace far-one-mute is there too)`);
    rid();
    twins("m", () => ({ mission: { key: "proj/other" } }));
    expect((await start()).out).toContain("(there already)");
    const gone = await both("one-lead", ["doer", "stop", "proj/one", "--id", "one-144"]);
    expect(gone.out).toContain(`doer worktree removed: ${d2} and its branch one-br-d2`);
    expect(gone.calls.filter((c) => c.startsWith("archive-ws"))).toEqual(["archive-ws ws-one-br-d2"]);
    // the branch there with home's own workspace gone: the far one is not taken for it
    for (const s of ["one", "two"]) git(proj, "worktree", "add", "-q", "-b", `${s}-br-d2`, join(dir, `${s}-br-d2`), `${s}-br`);
    rid();
    twins("d", (s) => ({ doerTree: { key: `proj/${s}`, branch: `${s}-br-d2` } }));
    for (const s of ["one", "two"]) appendFileSync(join(ledgers, "proj", s + ".jsonl"), JSON.stringify({ t: "2026-12-22T03:00:00Z", by: "human", stream: "-", kind: "step", text: `doer worktree: ${join(dir, `${s}-br-d2`)} on ${s}-br-d2 for ${s}-144doer-aaaa` }) + "\n");
    await said("one-lead", ["doer", "start", "proj/one", "x", "--second", "a leg of its own"], `the worktree ${d2} on one-br-d2 is not one a doer of proj/one left: a second doer does not go there. Move it, or remove it when nothing in it is needed`);
  } finally {
    atHost = null; rid();
    for (const s of ["one", "two"]) if (existsSync(join(dir, `${s}-br-d2`))) { git(proj, "worktree", "remove", "--force", join(dir, `${s}-br-d2`)); git(proj, "branch", "-D", `${s}-br-d2`); }
    await both("one-lead", ["doer", "stop", "proj/one"]);
  }
});

/** An agent in both missions, with the ids of its mission; its folder and workspace are its own when own is given. */
const joins = (name: string, labels: (s: string) => Record<string, string>, x: Partial<PortAgent> = {}, own = false): void => {
  for (const s of ["one", "two"]) {
    const cwd = own ? join(dir, `${s}-${name}`) : proj;
    if (own) mkdirSync(cwd, { recursive: true });
    agents.push({ ...ag(`${s}-${name}`, labels(s)), workspaceId: own ? `ws-${s}-${name}` : null, cwd, ...x });
  }
};
const child = (s: string): Record<string, string> => ({ "paseo.parent-agent-id": `${s}-lead` });
const placesOf = (s: string): Record<string, unknown>[] => JSON.parse(readFileSync(join(ledgers, "proj", `.${s}.crew`), "utf8")).places;
/** What the controller saw, for both missions (server/crew-see.ts). */
const sees = (names: string[], host = ""): void => {
  for (const s of ["one", "two"]) writeFileSync(join(ledgers, "proj", `.${s}.strays`), JSON.stringify({ version: 1, mission: `proj/${s}`, at: new Date().toISOString(), hosts: { away: "vibes" }, lost: host === "" ? [] : [host], doers: [], strays: names.map((n) => ({ id: `${s}-${n}`, host, state: "idle", title: "", by: "", told: true })), chats: [], note: null }) + "\n");
};
const seenIds = (): string[] => JSON.parse(readFileSync(join(ledgers, "proj", ".one.strays"), "utf8")).strays.map((x: { id: string }) => x.id);
const day0 = (): string => new Date().toISOString().slice(0, 10);

test("adopt: an agent with no place takes the next free one; it keeps its session and folder, and the same adopt again changes nothing", async () => {
  const from = agents.length;
  for (const s of ["one", "two"]) made[s] = 40;
  const adopt = (id: string, ...more: string[]) => both("one-lead", ["doer", "adopt", "proj/one", "it builds the tests", "--id", id, ...more]), no = (line: string, id: string, ...more: string[]) => said("one-lead", ["doer", "adopt", "proj/one", "it builds the tests", "--id", id, ...more], line);
  try {
    await said("one-lead", ["doer", "adopt", "proj/one", "why so"], 'name the agent: mission doer adopt proj/one "<why>" --id <id>. mission status proj/one shows each one that has no place');
    for (const why of [[], ["<why>"], ["x"]]) await said("one-lead", ["doer", "adopt", "proj/one", ...why, "--id", "one-a1w"], 'give the reason: mission doer adopt proj/one "<why>" --id one-a1w');
    expect(await app(["doer", "adopt", "proj/one", "why so", "--id", "one-a1w"], "one-lead", { tool: false })).toEqual({ code: 1, out: "", err: "mission: an agent's shell cannot adopt an agent as a doer of proj/one: use the mission tool mission_doer.\n" });
    joins("a1worker", child, {}, true);
    joins("a2samedir", child);
    joins("a3chat", (s) => ({ ...child(s), for: "human" }));
    joins("a4other", () => ({}));
    joins("a5bypass", child, { mode: "bypassPermissions" }, true);
    joins("a6nomode", child, { mode: null }, true);
    await no("Paseo lists no agent nobody1", "nobody1");
    await no("6 agents have an id that starts with one-a: give more of it", "one-a");
    await no("one-a3c is a chat for the human, or one that it started: it does no work of proj/one, so it gets no place", "one-a3c");
    await no("one-a4o does not work for proj/one: not by its labels, and not by the agents that made it", "one-a4o");
    await no("one-lea does not work for proj/one: not by its labels, and not by the agents that made it", "one-lead");
    await no("one-a5b runs in mode bypassPermissions, above the doer cap (auto, acceptEdits, auto-review): set it to one of these in Paseo first, or close it", "one-a5b");
    await no("one-a6n runs in a mode that Paseo does not say, so not known to be inside the doer cap (auto, acceptEdits, auto-review): set it to one of these in Paseo first, or close it", "one-a6n");
    await no("proj/one has no doer: adopt the first without --second", "one-a1w", "--second", "tests are apart");
    expect((await both("one-lead", ["doer", "start", "proj/one", "build"])).code).toBe(0);
    await no("one-41d is a doer of proj/one already", "one-41d");
    await no('proj/one has a doer (one-41d): stop it first: mission doer stop proj/one, or adopt a second with --second "<why>"', "one-a1w");
    await no('give the reason of the second: mission doer adopt proj/one "<why>" --id one-a1w --second "<why>"', "one-a1w", "--second", "<why>");
    await no(`one-a2s works in the same folder as doer one-41d (${proj}): each doer needs one of its own. Stop one of the two, or close one-a2s and start a doer`, "one-a2s", "--second", "tests are apart");
    // a folder inside the doer's git checkout is the same tree
    mkdirSync(join(proj, "docs", "sub"), { recursive: true });
    for (const s of ["one", "two"]) agents.find((a) => a.id === `${s}-a2samedir`)!.cwd = join(proj, "docs", "sub");
    expect((await adopt("one-a2s", "--second", "tests are apart")).err).toContain("works in the same folder as doer one-41d");
    expect(placesOf("one")).toHaveLength(1);
    // the tag fails, then the labels: its place is kept, and the same adopt goes on
    sees(["a1worker", "a5bypass"]);
    for (const what of ["tag", "labels"]) {
      const before = decided("one").length, part = async (f: () => Promise<{ code: number; err: string }>): Promise<void> => { failOn.add(what); const r = await f(); expect(r.code).toBe(1); expect(r.err).toMatch(/Paseo did not take the tag and labels of (one|two)-a1w as a doer of proj\/(one|two): its place is kept. Run the same adopt again/); };
      const argv = ["doer", "adopt", "proj/one", "it builds the tests", "--id", "one-a1w", "--second", "tests are apart"];
      await part(() => app(argv, "one-lead"));
      await part(() => core(argv.map(twin), "two-lead"));
      expect(placesOf("one").map((p) => [p.agentId, p.how, p.state])).toEqual([["one-41doer-aaaa", "start", "live"], ["one-a1worker", "adopt", "live"]]);
      expect(decided("one")).toHaveLength(before);
    }
    const done = await adopt("one-a1w", "--second", "tests are apart");
    expect(done.err).toBe("");
    expect(done.out).toBe([`doer one-a1worker of proj/one: model ?/m0, effort high, mode auto (adopted: it keeps its session, its work and its folder ${join(dir, "one-a1worker")})`,
      `Put on the page: Doer: one-41doer-aaaa (2026-12-22); second: one-a1worker (${day0()}) tests are apart`,
      "Mission told it nothing: give it its leg and the doer rules yourself.",
      "Hear each turn end: subscribe with Paseo's subscribe_agent (agentId one-a1worker).", ""].join("\n"));
    const place = placesOf("one")[1]!;
    expect(done.calls).toEqual([expect.stringMatching(/^tag one-a1worker .*"role":"doer","by":"one-lead","workspace":"ws-one-a1worker","since":"[^"]+","place":true/), 'update one-a1worker {"labels":{"project":"proj","mission":"one","role":"doer"}}']);
    expect(done.calls[0]).toContain(`"since":"${String(place.at)}"`);
    expect(place).toMatchObject({ agentId: "one-a1worker", state: "live", serverId: "", workspaceId: "ws-one-a1worker", dir: "", branch: "", reason: "tests are apart", how: "adopt", by: "one-lead" });
    expect(decided("one").at(-1)).toBe("decided: doer one-a1worker adopt: model ?/m0, effort high, mode auto; second: tests are apart: it builds the tests");
    expect(seenIds()).toEqual(["one-a5bypass"]);
    const n = lines("one").length, again = await adopt("one-a1w", "--second", "tests are apart");
    expect([again.code, again.out]).toEqual([0, done.out]);
    expect(lines("one")).toHaveLength(n);
    expect(placesOf("one")).toHaveLength(2);
    // it is a doer as any other: a third needs another reason, and a stop leaves its folder
    joins("a7third", child, {}, true);
    await no("give a distinct reason for the third doer", "one-a7t", "--third", "Tests are  apart");
    const stop = await both("one-lead", ["doer", "stop", "proj/one", "done", "--id", "one-a1w"]);
    expect(stop.code, stop.err).toBe(0);
    expect(stop.out).not.toContain("worktree");
    expect(placesOf("one").map((p) => p.agentId)).toEqual(["one-41doer-aaaa"]);
  } finally { failOn.clear(); for (const s of ["one", "two"]) { rmSync(join(ledgers, "proj", `.${s}.strays`), { force: true }); } for (const s of ["one", "two"]) await app(["doer", "stop", `proj/${s}`], `${s}-lead`); agents.splice(from); }
});

test("adopt: refused with the reason when all places are taken, and while the places are not known", async () => {
  const from = agents.length;
  for (const s of ["one", "two"]) made[s] = 50;
  const adopt = (id: string, ...more: string[]) => both("one-lead", ["doer", "adopt", "proj/one", "it builds the tests", "--id", id, ...more]);
  try {
    for (const [i, o] of [undefined, ...ORDINALS].entries()) {
      joins(`b${9 - i}worker`, child, {}, true);
      const r = await adopt(`one-b${9 - i}w`, ...(o === undefined ? [] : [`--${o}`, `leg ${"abcde"[i]}${"abcde"[i]}`]));
      expect(r.err).toBe("");
    }
    // each came after the one before it, also when all came in one second
    expect(placesOf("one").map((p) => p.agentId)).toEqual([9, 8, 7, 6, 5].map((i) => `one-b${i}worker`));
    joins("b1worker", child, {}, true);
    const ids = [9, 8, 7, 6, 5].map((i) => `one-b${i}w`).join(", ");
    await said("one-lead", ["doer", "adopt", "proj/one", "it builds the tests", "--id", "one-b1w", "--fifth", "one more"], `proj/one has 5 doers (${ids}): at most 5. one-b1w is not adopted. Stop one first: mission doer stop proj/one --id <id>`);
    for (const s of ["one", "two"]) writeFileSync(join(ledgers, "proj", `.${s}.crew`), "{");
    const lost = await app(["doer", "adopt", "proj/one", "it builds the tests", "--id", "one-b1w"], "one-lead");
    expect(lost.err).toContain("written anew from its live doers");
    expect(lost.err).toContain("Nothing was adopted. Look first: mission status proj/one. Then run the same adopt again");
    expect((await core(["doer", "adopt", "proj/two", "it builds the tests", "--id", "two-b1w"], "two-lead")).err).toContain("Nothing was adopted.");
    expect(placesOf("one").map((p) => p.agentId)).toEqual([9, 8, 7, 6, 5].map((i) => `one-b${i}worker`));
  } finally { for (const s of ["one", "two"]) for (let i = 5; i < 10; i++) await app(["doer", "stop", `proj/${s}`, "--id", `${s}-b${i}w`], `${s}-lead`); agents.splice(from); }
});

test("close: only an agent with no place; its turn ends and it is archived, its files stay; on a host that is away the controller does it", async () => {
  const from = agents.length, close = (id: string) => both("one-lead", ["doer", "close", "proj/one", "not needed", "--id", id]), no = (line: string, id: string) => said("one-lead", ["doer", "close", "proj/one", "not needed", "--id", id], line);
  for (const s of ["one", "two"]) made[s] = 54;
  try {
    await said("one-lead", ["doer", "close", "proj/one", "not needed"], 'name the agent: mission doer close proj/one "<why>" --id <id>. mission status proj/one shows each one that has no place');
    await said("one-lead", ["doer", "close", "proj/one", "--id", "one-c1w"], 'give the reason: mission doer close proj/one "<why>" --id one-c1w');
    await said("one-help", ["doer", "close", "proj/one", "not needed", "--id", "one-c1w"], 'only its lead may close an agent with no place of proj/one; agent one-hel is not the lead or a doer of proj/one: read only. Ask its lead: mission send proj/one "..."');
    expect((await both("one-lead", ["doer", "start", "proj/one", "build"])).code).toBe(0);
    joins("c1worker", child, { status: "running" }, true);
    joins("c2rests", child, { status: "closed" }, true);
    joins("c5rests", child, { status: "closed" });
    joins("c3chat", (s) => ({ ...child(s), for: "human" }));
    joins("c4other", () => ({}));
    await no("one-55d is a doer of proj/one: mission doer stop proj/one --id one-55d", "one-55d");
    await no("one-c3c is a chat for the human, or one that it started: the human closes it in Paseo", "one-c3c");
    await no("one-c4o does not work for proj/one: not by its labels, and not by the agents that made it", "one-c4o");
    await no("one-lea does not work for proj/one: not by its labels, and not by the agents that made it", "one-lead");
    await no("Paseo lists no agent nobody1", "nobody1");
    sees(["c1worker", "c2rests", "c9gone"]);
    const one = await close("one-c1w");
    expect(one).toEqual({ code: 0, err: "", out: `agent one-c1worker of proj/one closed: its turn ended, archived. Its files stay as they are: ${join(dir, "one-c1worker")}\n`,
      calls: ["cancel one-c1worker", "archive one-c1worker", 'update one-c1worker {"labels":{"role":"retired"}}'] });
    expect(existsSync(join(dir, "one-c1worker"))).toBe(true);
    expect(decided("one").at(-1)).toBe("decided: agent one-c1worker close: not needed");
    // at rest: there is no turn to end
    expect((await close("one-c2r")).calls).toEqual(["archive one-c2rests", 'update one-c2rests {"labels":{"role":"retired"}}']);
    // also one that the controller did not see at work
    expect((await close("one-c5r")).code).toBe(0);
    // at rest, and Paseo has not loaded it since it started: it says it has no such agent, and an archive takes its record
    joins("c6idle", child, { status: "idle" }, true);
    joins("c7error", child, { status: "error" }, true);
    joins("c8works", child, { status: "running" }, true);
    onCancel = (id) => { throw new Error(`Agent ${id} not found`); };
    for (const id of ["one-c6idle", "one-c7error"]) expect(await close(id)).toEqual({ code: 0, err: "", out: `agent ${id} of proj/one closed: its turn ended, archived. Its files stay as they are: ${join(dir, id)}\n`,
      calls: [`archive ${id}`, `update ${id} {"labels":{"role":"retired"}}`] });
    // one that runs is not archived on that word, and neither is one at rest on another error
    expect(await close("one-c8works")).toMatchObject({ code: 1, out: "", err: expect.stringContaining("Agent one-c8works not found"), calls: [] });
    // it began to work while its turn was asked to end: the list is read again, and it is not archived
    joins("cawakes", child, { status: "idle" }, true);
    onCancel = (id) => { for (const [i, a] of agents.entries()) if (a.id === id) agents[i] = { ...a, status: "running" }; throw new Error(`Agent ${id} not found`); };
    expect(await close("one-cawakes")).toMatchObject({ code: 1, out: "", err: expect.stringContaining("Agent one-cawakes not found"), calls: [] });
    onCancel = () => { throw new Error("the connection closed"); };
    joins("c0idle", child, { status: "idle" }, true);
    expect(await close("one-c0idle")).toMatchObject({ code: 1, out: "", err: expect.stringContaining("the connection closed"), calls: [] });
    onCancel = undefined;
    // it ended by itself since the controller saw it
    expect(await close("one-c9g")).toEqual({ code: 0, err: "", out: "agent one-c9gone of proj/one had ended already\n", calls: [] });
    expect(seenIds()).toEqual([]);
    sees(["d1far"], "away");
    for (let i = 0; i < 2; i++) expect(await close("one-d1f")).toEqual({ code: 0, err: "", out: "agent one-d1far of proj/one: its host vibes does not answer. The controller closes it when that host is back\n", calls: [] });
    const end = JSON.parse(readFileSync(join(ledgers, "proj", ".one.strays"), "utf8")).strays[0].end;
    expect(end).toMatchObject({ by: "one-lead", why: "not needed" });
    expect(decided("one").filter((l) => l.includes("one-d1far"))).toEqual(["decided: agent one-d1far close: not needed"]);
    expect((await both("one-lead", ["doer", "adopt", "proj/one", "it is good", "--id", "one-d1f"])).err).toBe('mission: one-d1f runs on another host than the lead of proj/one. A doer runs where its lead runs: let it end its work, close it (mission doer close proj/one "<why>" --id one-d1f), and start a doer\n');
  } finally { onCancel = undefined; for (const s of ["one", "two"]) { await app(["doer", "stop", `proj/${s}`], `${s}-lead`); rmSync(join(ledgers, "proj", `.${s}.strays`), { force: true }); } agents.splice(from); }
});

test("adopt and close leave another mission's agents alone, and an agent with no workspace; what they cannot end they point to", async () => {
  const from = agents.length, space = spaces.length;
  const no = (verb: string, line: string, id: string, ...more: string[]) => said("one-lead", ["doer", verb, "proj/one", "it is good", "--id", id, ...more], line);
  for (const s of ["one", "two"]) made[s] = 60;
  try {
    expect((await both("one-lead", ["doer", "start", "proj/one", "build"])).code).toBe(0);
    // a doer of the other mission by its birth, that says it is of this one
    joins("e1other", (s) => ({ ...child(s), project: "proj", mission: s, role: "doer" }), {}, true);
    for (const s of ["one", "two"]) agents.find((a) => a.id === `${s}-e1other`)!.metadata = { mission: { key: "proj/three", role: "doer", place: true } };
    sees(["e1other"]);
    for (const verb of ["adopt", "close"]) await no(verb, "one-e1o is of proj/three by its birth, whatever its labels say: only that mission may take or end it", "one-e1o");
    // its folder is another mission's: the workspace of the mission, or of a doer of it
    joins("e2guest", child, {}, true);
    joins("e3guest", child, {}, true);
    joins("e4mine", child, {}, true);
    for (const s of ["one", "two"]) {
      spaces.push({ id: `ws-${s}-e2guest`, name: "x", dir: join(dir, `${s}-e2guest`), createdAt: "", metadata: { mission: { key: "proj/three", project: "proj", slug: "three" } }, background: false });
      spaces.push({ id: `ws-${s}-e3guest`, name: "x", dir: join(dir, `${s}-e3guest`), createdAt: "", metadata: { doerTree: { key: "proj/three", branch: "b-d2" } }, background: false });
      spaces.push({ id: `ws-${s}-e4mine`, name: "x", dir: join(dir, `${s}-e4mine`), createdAt: "", metadata: { mission: { key: `proj/${s}`, project: "proj", slug: s } }, background: false });
    }
    for (const g of ["one-e2g", "one-e3g"]) await no("adopt", `${g} works in a workspace of proj/three: a doer of proj/one works in one of its own. Close ${g} and start a doer`, g, "--second", "tests are apart");
    joins("e5nows", child, { cwd: dir });
    await no("adopt", "one-e5n has no workspace in Paseo, so its account could not be changed. Close one-e5n and start a doer", "one-e5n", "--second", "tests are apart");
    expect(placesOf("one")).toHaveLength(1);
    expect((await both("one-lead", ["doer", "adopt", "proj/one", "it is good", "--id", "one-e4m", "--second", "tests are apart"])).err).toBe("");
    // a doer by its labels, with no place: stop knows its legs and streams
    joins("e6label", (s) => ({ ...child(s), project: "proj", mission: s, role: "doer" }), {}, true);
    await no("close", 'one-e6l is labelled as a doer of proj/one: mission doer stop proj/one "<why>" --id one-e6l also ends its streams', "one-e6l");
    // what a chat for the human started
    joins("e7chat", (s) => ({ ...child(s), for: "human" }));
    joins("e8kid", (s) => ({ "paseo.parent-agent-id": `${s}-e7chat` }), {}, true);
    await no("close", "one-e8k is a chat for the human, or one that it started: the human closes it in Paseo", "one-e8k");
    await no("adopt", "one-e8k is a chat for the human, or one that it started: it does no work of proj/one, so it gets no place", "one-e8k");
    expect((await both("one-lead", ["doer", "stop", "proj/one", "done", "--id", "one-e6l"])).code).toBe(0);
  } finally {
    for (const s of ["one", "two"]) for (const d of [`${s}-e4m`, ""]) await app(["doer", "stop", `proj/${s}`, "done", ...(d === "" ? [] : ["--id", d])], `${s}-lead`);
    for (const s of ["one", "two"]) rmSync(join(ledgers, "proj", `.${s}.strays`), { force: true });
    spaces.splice(space);
    agents.splice(from);
  }
});

test("a far mission: close ends a labelled agent that a stop does not find, as its far lead and as the human; one on the lead's host is the stop's", async () => {
  const from = agents.length;
  agents.push({ ...ag("far-lead", { project: "proj", mission: "one", role: "lead" }), provider: "claude", model: "claude-far-1", workspaceId: "ws-far" });
  onHost.set("far-lead", "far"); onHost.set("srv-lead", "srv");
  try {
    for (const [who, extra, at] of [["far-lead", { remote: true }, "far"], ["", { far: true, tty: true }, "srv"]] as const) {
      writeFileSync(join(ledgers, "proj", ".one.crew"), JSON.stringify({ version: 1, mission: "proj/one", places: [] }) + "\n");
      const labelled = (id: string): void => { agents.push({ ...ag(id, { project: "proj", mission: "one", role: "doer", "paseo.parent-agent-id": "one-lead" }, { mission: { key: "proj/one", role: "doer", by: "one-lead", place: true } }), workspaceId: "ws-" + id }); };
      const close = (id: string) => app(["doer", "close", "proj/one", "left from before", "--id", id], who, extra);
      // left at home, or on a third host, when the lead went to that one
      labelled(at + "-home"); labelled(at + "-third"); labelled(at + "-there");
      onHost.set(at + "-third", at === "far" ? "srv" : "far"); onHost.set(at + "-there", at);
      expect(await close(at + "-there")).toEqual({ code: 1, out: "", err: `mission: ${at}-the is labelled as a doer of proj/one: mission doer stop proj/one "<why>" --id ${at}-the also ends its streams\n` });
      // that host gives no list: not known is not "not there", for the one there and for one elsewhere
      failOn.add("agents");
      for (const id of [at + "-there", at + "-home"]) {
        expect(await close(id)).toEqual({ code: 1, out: "", err: expect.stringMatching(new RegExp(`^mission: ${id.slice(0, 7)} is labelled as a doer of proj/one, and the lead's host \\S+ does not answer, so a stop may be the one to end it. Nothing is changed: run it again when that host answers\n$`)) });
        expect(agents.find((a) => a.id === id)).toMatchObject({ status: "idle", labels: { role: "doer" } });
      }
      failOn.delete("agents");
      for (const id of [at + "-home", at + "-third"]) {
        expect((await app(["doer", "stop", "proj/one", "left from before", "--id", id], who, extra)).err).toContain("proj/one has no live doer");
        expect(await close(id)).toMatchObject({ code: 0, err: "", out: expect.stringContaining(`agent ${id} of proj/one closed`) });
        expect(agents.find((a) => a.id === id)?.status).toBe("archived");
      }
    }
  } finally { failOn.clear(); agents.splice(from); for (const id of [...onHost.keys()].filter((x) => /^(far|srv)-/.test(x))) onHost.delete(id); for (const f of [".one.crew", ".one.strays"]) rmSync(join(ledgers, "proj", f), { force: true }); }
});

test("an adopt that was cut keeps its place when another start comes: that start counts it, and the same adopt goes on with it", async () => {
  const from = agents.length;
  for (const s of ["one", "two"]) made[s] = 68;
  try {
    // one with a doer's labels (as a far lead's own start gives) and one with none; and an agent for the reviewer's place
    const says = (s: string) => ({ ...child(s), project: "proj", mission: s, role: "doer" });
    for (const [who, labels, hand, what] of [["g1says", says, "", "tag"], ["g2says", says, "", "labels"], ["g3bare", child, "", "tag"], ["g4bare", child, "", "labels"], ["g5reads", child, "--reviewer", "tag"], ["g6reads", child, "--reviewer", "labels"]] as const) {
      joins(who, labels, {}, true);
      const more = hand === "" ? [] : [hand], file = hand === "" ? "crew" : "reviewer", adopt = ["doer", "adopt", "proj/one", "it is good", "--id", `one-${who}`, ...more];
      const places = (s: string): any[] => JSON.parse(readFileSync(join(ledgers, "proj", `.${s}.${file}`), "utf8")).places;
      for (const run of [() => app(adopt, "one-lead"), () => core(adopt.map(twin), "two-lead")]) { failOn.add(what); expect((await run()).code).toBe(1); }
      const was = ["one", "two"].map(places);
      expect(was.map((p) => p.map((x) => [x.agentId, x.how]))).toEqual([[[`one-${who}`, "adopt"]], [[`two-${who}`, "adopt"]]]);
      await said("one-lead", ["doer", "start", "proj/one", "build", ...more], hand === "" ? `proj/one has a doer (one-${who.slice(0, 3)}): stop it first: mission doer stop proj/one, or start a second with --second "<why>"` : `proj/one has a reviewer (one-${who.slice(0, 3)}): one at most. Give that one the work, or stop it first: mission doer stop proj/one --id one-${who.slice(0, 3)}`);
      expect(["one", "two"].map(places)).toEqual(was);
      const done = await both("one-lead", adopt); expect([done.code, done.err]).toEqual([0, ""]);
      expect(["one", "two"].map(places)).toEqual(was);
      expect((await both("one-lead", ["doer", "stop", "proj/one", "done", "--id", `one-${who}`])).code).toBe(0);
    }
  } finally { failOn.clear(); agents.splice(from); for (const s of ["one", "two"]) for (const f of ["crew", "reviewer"]) rmSync(join(ledgers, "proj", `.${s}.${f}`), { force: true }); }
});

test("an adopt that was cut: close and stop both say to run it again, and then a stop ends it", async () => {
  const from = agents.length;
  for (const s of ["one", "two"]) made[s] = 64;
  try {
    joins("f1cut", child, { status: "running" }, true);
    for (const what of ["tag", "labels"]) {
      for (const run of [() => app(["doer", "adopt", "proj/one", "it is good", "--id", "one-f1c"], "one-lead"), () => core(["doer", "adopt", "proj/two", "it is good", "--id", "two-f1c"], "two-lead")]) { failOn.add(what); expect((await run()).code).toBe(1); }
      for (const verb of ["close", "stop"]) await said("one-lead", ["doer", verb, "proj/one", "not needed", "--id", "one-f1c"], 'the adopt of one-f1c as a doer of proj/one was cut before Paseo had its labels: run it again: mission doer adopt proj/one "<why>" --id one-f1c. Then mission doer stop proj/one --id one-f1c can end it');
    }
    expect((await both("one-lead", ["doer", "adopt", "proj/one", "it is good", "--id", "one-f1c"])).err).toBe("");
    expect((await both("one-lead", ["doer", "stop", "proj/one", "not needed", "--id", "one-f1c"])).code).toBe(0);
    expect(placesOf("one")).toEqual([]);
  } finally { failOn.clear(); agents.splice(from); for (const s of ["one", "two"]) rmSync(join(ledgers, "proj", `.${s}.crew`), { force: true }); }
});
