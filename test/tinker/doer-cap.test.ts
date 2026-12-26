// Doers under control (mission/mediator-2 doer-cap; the human, 12-24: up to five doers): one doer by default; a
// second only with a reason on the page's Doer line; each further one with a reason of its own. Among the doers of a mission that are not archived
// (one at rest, closed by Paseo when its turn ended, counts), oldest first, a write of the first goes, of the second only when the Doer line says
// "second: <its id> ... <why>", of a third to fifth with its own reason. Both cores say the same; the mission command refuses at the door.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { type Opener, paseoLink } from "../../cmds/link.ts";
import { disk } from "../../server/disk.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission as missionApp } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";

import { loadConfig } from "../../server/core/config.ts";
import { type Ctx, scope } from "../../server/core/ctx.ts";
import { doerCapSays } from "../../server/core/pair.ts";
import { rulesLead } from "../../server/core/texts.ts";
import { gate } from "../../server/core/who.ts";
import { doerCap } from "../../src/mission/doer-cap.ts";
import { rulesLead as appRulesLead } from "../../src/mission/texts.ts";

const A = { id: "aaaaaaa1-0000", created: "2026-12-22T01:00:00Z" }, B = { id: "bbbbbbb2-0000", created: "2026-12-22T02:00:00Z" };
const C = { id: "ccccccc3-0000", created: "2026-12-22T03:00:00Z" };
const app = async (input: Parameters<typeof doerCapSays>[0]): Promise<string> => {
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  try { return await live.run(doerCap, { input }); } finally { await live.close(); }
};
const both = async (input: Parameters<typeof doerCapSays>[0]): Promise<string> => {
  const core = doerCapSays(input);
  expect(await app(input)).toBe(core);
  return core;
};
const page = (line: string): string => `# Mission: one\n\nLead: x.\n${line}\n\n## Mission\nsecond: bbbbbbb2 is not on the Doer line\n`;

test("the lead rules say it, the same in both cores: one doer, a second with a reason on the Doer line, a third with its own reason", async () => {
  const v = { p: "gamma", s: "busy", dir: "/p/gamma", hd: "/p/gamma", id: "", wt: "/w/busy", br: "m-busy" };
  const live = createScope({});
  await live.ready;
  const app = await live.run(appRulesLead, { input: v });
  await live.close();
  const core = rulesLead(v);
  expect(app).toBe(core);
  expect(core).toContain("\nStart with one doer. Each additional doer needs its own worktree and a reason: Doer: <id> (<date>); second: <id> (<date>) <why>; third: <id> (<date>) <why>. Go on with fourth: and fifth:.\nmission refuses the writes of any doer past 5.\n");
  expect(core).toContain("\nReuse an idle doer. A closed turn can still occupy a slot. Before replacement, reconcile its work, stop it through mission_doer and record the new id on the page.\n");
});

test("the first doer writes; one with no doer list (a lead, a plain agent) writes", async () => {
  expect(await both({ key: "proj/one", doers: [A], me: A.id, page: "" })).toBe("");
  expect(await both({ key: "proj/one", doers: [B, A], me: A.id, page: "" })).toBe("");
  expect(await both({ key: "proj/one", doers: [], me: A.id, page: "" })).toBe("");
});

test("a second doer writes only with its id and a reason after second: on the Doer line", async () => {
  const no = await both({ key: "proj/one", doers: [A, B], me: B.id, page: page("Doer: aaaaaaa1 (2026-12-22).") });
  expect(no).toBe("proj/one has a doer (aaaaaaa). A second (bbbbbbb) needs a reason on the page's Doer line: Doer: aaaaaaa1 (<date>); second: bbbbbbb2 (<date>) <why>. Ask the lead to write it.");
  // another id after second:, or the id with no reason: no
  expect(await both({ key: "proj/one", doers: [A, B], me: B.id, page: page("Doer: aaaaaaa1 (2026-12-22); second: ccccccc3 (2026-12-22) the app leg") })).toBe(no);
  expect(await both({ key: "proj/one", doers: [A, B], me: B.id, page: page("Doer: aaaaaaa1 (2026-12-22); second: bbbbbbb2 (2026-12-22)") })).toBe(no);
  // in the right place: its id and why
  expect(await both({ key: "proj/one", doers: [B, A], me: B.id, page: page("Doer: aaaaaaa1 (2026-12-22); second: bbbbbbb2 (2026-12-22) the app leg while aaaaaaa1 runs the suite") })).toBe("");
  expect(await both({ key: "proj/one", doers: [A, B], me: B.id, page: page("Doer: `aaaaaaa1` (2026-12-22); Second: `bbbbbbb2-0000` because the suite takes an hour") })).toBe("");
  // a reason in brackets, or in any letters, is a reason; a date alone is not (codex, doer-cap review)
  expect(await both({ key: "proj/one", doers: [A, B], me: B.id, page: page("Doer: aaaaaaa1; second: bbbbbbb2 (parallel CI)") })).toBe("");
  expect(await both({ key: "proj/one", doers: [A, B], me: B.id, page: page("Doer: aaaaaaa1; second: bbbbbbb2 (2026-12-22) 修复构建") })).toBe("");
  expect(await both({ key: "proj/one", doers: [A, B], me: B.id, page: page("Doer: aaaaaaa1; second: bbbbbbb2 (12-22 03:00)") })).toBe(no);
  expect(await both({ key: "proj/one", doers: [A, B], me: B.id, page: page("Doer: aaaaaaa1; second: bbbbbbb2 (2026-12-22, parallel CI)") })).toBe("");
  expect(await both({ key: "proj/one", doers: [A, B], me: B.id, page: page("Doer: aaaaaaa1; second: bbbbbbb2 (2026-12-22) जाँच") })).toBe("");
  // the rules' own words are no reason
  expect(await both({ key: "proj/one", doers: [A, B], me: B.id, page: page("Doer: aaaaaaa1 (<date>); second: bbbbbbb2 (<date>) <why>.") })).toBe(no);
});

test("the third to the fifth each need a reason of their own on the line; a sixth cannot write; an old line of three stays valid", async () => {
  const all = ["aaaaaaa1", "bbbbbbb2", "ccccccc3", "ddddddd4", "eeeeeee5", "fffffff6"].map((id, i) => ({ id, created: `2026-12-2${i}` }));
  const parts = ["Doer: aaaaaaa1 (12-22)", "second: bbbbbbb2 (12-22) app", "third: ccccccc3 (12-22) tests", "fourth: ddddddd4 (12-22) docs", "fifth: eeeeeee5 (12-22) bench"];
  const check = (n: number, i: number, text: string) => both({ key: "proj/one", doers: [...all.slice(0, n)].reverse(), me: all[i]!.id, page: page(text) });
  for (let n = 1; n <= 5; n++) for (let i = 0; i < n; i++) expect(await check(n, i, parts.slice(0, n).join("; "))).toBe("");
  // without its part of the line: the line to write, with each doer before it
  expect(await check(3, 2, parts.slice(0, 2).join("; "))).toBe("proj/one has 2 other doers. A third (ccccccc) needs a reason on the page's Doer line: Doer: aaaaaaa1 (<date>); second: bbbbbbb2 (<date>) <why>; third: ccccccc3 (<date>) <why>. Ask the lead to write it.");
  expect(await check(5, 3, parts.slice(0, 3).join("; "))).toBe("proj/one has 3 other doers. A fourth (ddddddd) needs a reason on the page's Doer line: Doer: aaaaaaa1 (<date>); second: bbbbbbb2 (<date>) <why>; third: ccccccc3 (<date>) <why>; fourth: ddddddd4 (<date>) <why>. Ask the lead to write it.");
  expect(await check(5, 4, parts.slice(0, 4).join("; "))).toContain("has 4 other doers. A fifth (eeeeeee)");
  // an old line of three: its three write on, beside a fourth it does not name
  for (const i of [0, 1, 2]) expect(await check(4, i, parts.slice(0, 3).join("; "))).toBe("");
  // a reason that is missing, the rules' own word, or one an earlier doer has
  const line = parts.join("; ");
  expect(await check(5, 1, line.replace(" app;", ";"))).toContain("A second");
  for (const why of ["", "<why>", "APP", "tests", "docs"]) expect(await check(5, 4, line.replace("bench", why))).toContain("A fifth");
  for (const why of ["<why>", "app", "Tests"]) expect(await check(5, 3, line.replace("docs", why))).toContain("A fourth");
  expect(await check(6, 5, line)).toBe("proj/one has 5 doers: at most 5. One more (fffffff) writes nothing here. Ask the lead to close one first.");
});

// the mission command, as cmds/mission.ts runs it for a local agent (src/mission), in this process so its exits count;
// the plugin's core (server/core) at its own gate
const dir = mkdtempSync(join(tmpdir(), "doer-cap-")), proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), lph = join(dir, "lph");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const mission = async (argv: string[], id: string): Promise<{ status: number; stderr: string }> => {
  const said = { err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: () => {}, say: () => {}, err: (t) => { said.err += t; } }) });
  const none = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => { throw new Error("no Paseo here"); } }) });
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
  const app = missionApp({ cfg: { ...cfg, cacheDir: join(dir, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: none }) });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  // the lead shapes the road through its mission tool (roles-build.3); a doer runs from its shell
  try { return { status: await live.run(app.main, { input: { argv, agentId: id, taskActor: "", cwd: proj, tool: id.startsWith("lead") } }), stderr: said.err }; } finally { await live.close(); }
};
const agent = (id: string, labels: Record<string, string>, createdAt: string, more: Record<string, unknown> = {}): void => {
  mkdirSync(join(lph, "agents", "w"), { recursive: true });
  writeFileSync(join(lph, "agents", "w", id + ".json"), JSON.stringify({ id, labels, createdAt, lastStatus: "idle", archivedAt: null, ...(labels.role === "doer" ? { metadata: { mission: { key: "proj/one", role: "doer" } } } : {}), ...more }));
};
const doer = { project: "proj", mission: "one", role: "doer", "paseo.parent-agent-id": "lead-one1" };
const handoff = (line: string): void => writeFileSync(join(proj, "docs", "handoff", "one.md"), `# one\n\n${line}\n`);

beforeAll(() => {
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main", proj]);
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: ledgers, paseoHome: lph }));
  handoff("Doer: doer-one1 (2026-12-22).");
  agent("lead-one1", { project: "proj", mission: "one", role: "lead" }, "2026-12-22T00:00:00Z", { metadata: { mission: { key: "proj/one" } } });
  // older doers that no longer count: archived (one of them was at rest when it was archived)
  agent("doer-gone", doer, "2026-12-21T00:00:00Z", { archivedAt: "2026-12-21T12:00:00Z", lastStatus: "closed" });
  agent("doer-shut", doer, "2026-12-21T01:00:00Z", { archivedAt: "2026-12-21T13:00:00Z", lastStatus: "idle" });
  agent("doer-one1", doer, "2026-12-22T01:00:00Z", { lastStatus: "running" });
  agent("doer-one2", doer, "2026-12-22T02:00:00Z");
  agent("doer-one3", doer, "2026-12-22T03:00:00Z");
  // a file that is no JSON, with the same 7 chars as the doers' ids: no doer, and it hides none of them
  writeFileSync(join(lph, "agents", "w", "doer-onX.json"), "{ not json");
});

test("the mission command: the first doer writes; a second needs its reason on the page; a third is refused", async () => {
  handoff("Doer: doer-one1 (2026-12-22).");
  expect((await mission(["leg", "proj/one", "build", "now", "the build"], "lead-one1")).status).toBe(0);
  const first = await mission(["note", "proj/one", "build", "found: x"], "doer-one1");
  expect(first.stderr).toBe("");
  expect(first.status).toBe(0);
  // a second copy of the first doer's record (another workspace folder): one doer, not two
  mkdirSync(join(lph, "agents", "w2"), { recursive: true });
  writeFileSync(join(lph, "agents", "w2", "doer-one1.json"), readFileSync(join(lph, "agents", "w", "doer-one1.json"), "utf8"));
  const second = await mission(["note", "proj/one", "build", "found: y"], "doer-one2");
  expect(second.status).not.toBe(0);
  expect(second.stderr).toContain("proj/one has a doer (doer-on). A second (doer-on) needs a reason on the page's Doer line");
  handoff("Doer: doer-one1 (2026-12-22); second: doer-one2 (2026-12-22) the app leg while doer-one1 runs the suite");
  const now = await mission(["note", "proj/one", "build", "found: y"], "doer-one2");
  expect(now.stderr).toBe("");
  expect(now.status).toBe(0);
  const third = await mission(["note", "proj/one", "build", "found: z"], "doer-one3");
  expect(third.status).not.toBe(0);
  expect(third.stderr).toContain("A third (doer-on) needs a reason");
  rmSync(join(lph, "agents", "w2"), { recursive: true, force: true });
  // the lead is no doer: it writes
  expect((await mission(["note", "proj/one", "build", "found: lead"], "lead-one1")).status).toBe(0);
  const by = readFileSync(join(ledgers, "proj", "one.jsonl"), "utf8").trim().split("\n").map((l) => (JSON.parse(l) as { by: string }).by);
  expect(by).toEqual(["paseo-lead-on", "paseo-doer-on", "paseo-doer-on", "paseo-lead-on"]);
});

test("the plugin's core refuses the same at its gate", async () => {
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
  const ctx = (agentId: string): Ctx => ({ cfg, cwd: proj, agentId, taskActor: "", now: () => 0, w: () => {}, e: () => {}, check: async () => ({ rc: 0, out: "" }), paseo: async () => { throw new Error("no Paseo here"); } });
  const m = { p: "proj", s: "one", dir: proj, hd: proj };
  handoff("Doer: doer-one1 (2026-12-22).");
  expect(() => scope(ctx("doer-one1"), m)).not.toThrow();
  expect(() => scope(ctx("doer-one2"), m)).toThrow("needs a reason on the page's Doer line");
  handoff("Doer: doer-one1 (2026-12-22); second: doer-one2 (2026-12-22) the app leg");
  expect(() => scope(ctx("doer-one2"), m)).not.toThrow();
  // two copies of the first doer's record are one doer here too (codex round 2)
  mkdirSync(join(lph, "agents", "w2"), { recursive: true });
  writeFileSync(join(lph, "agents", "w2", "doer-one1.json"), readFileSync(join(lph, "agents", "w", "doer-one1.json"), "utf8"));
  expect(() => scope(ctx("doer-one2"), m)).not.toThrow();
  rmSync(join(lph, "agents", "w2"), { recursive: true, force: true });
  expect(() => scope(ctx("doer-one3"), m)).toThrow("A third");
  handoff("Doer: doer-one1 (2026-12-22); second: doer-one2 (2026-12-22) the app leg; third: doer-one3 (2026-12-22) CLI work");
  expect(() => scope(ctx("doer-one3"), m)).not.toThrow();
  expect((await mission(["note", "proj/one", "build", "found: third"], "doer-one3")).status).toBe(0);
  expect(() => scope(ctx("lead-one1"), m)).not.toThrow();
  // the fourth and the fifth, at both gates: not without their part of the line, then with it
  const parts = ["Doer: doer-one1 (2026-12-22); second: doer-one2 (2026-12-22) the app leg; third: doer-one3 (2026-12-22) CLI work", "fourth: doer-one4 (2026-12-22) docs", "fifth: doer-one5 (2026-12-22) bench"];
  for (const [i, id] of (["doer-one4", "doer-one5"] as const).entries()) {
    agent(id, doer, `2026-12-22T0${i + 4}:00:00Z`);
    handoff(parts.slice(0, i + 1).join("; "));
    const want = `A ${["fourth", "fifth"][i]} (doer-on) needs a reason`;
    expect(() => scope(ctx(id), m)).toThrow(want);
    expect((await mission(["note", "proj/one", "build", "found: no"], id)).stderr).toContain(want);
    handoff(parts.slice(0, i + 2).join("; "));
    expect(() => scope(ctx(id), m)).not.toThrow();
    expect((await mission(["note", "proj/one", "build", "found: yes"], id)).stderr).toBe("");
  }
  agent("doer-one6", doer, "2026-12-22T06:00:00Z");
  expect(() => scope(ctx("doer-one6"), m)).toThrow("at most 5");
  expect((await mission(["note", "proj/one", "build", "found: sixth"], "doer-one6")).stderr).toContain("at most 5");
  for (const id of ["doer-one4", "doer-one5", "doer-one6"]) rmSync(join(lph, "agents", "w", id + ".json"));
  agent("helper-four", { project:"proj",mission:"one",role:"helper" }, "2026-12-22T04:00:00Z");
  handoff("Doer: helper-four (12-22); second: doer-one2 (12-22) app; third: doer-one3 (12-22) CLI");
  expect(() => gate(ctx("helper-four"),m,{cmd:"note",leg:"build"})).toThrow("at most 5");
  expect((await mission(["note","proj/one","build","found: fourth"],"helper-four")).stderr).toContain("at most 5");
});

test("a doer at rest (Paseo says closed: its turn ended) keeps its place until it is archived, in both cores", async () => {
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
  const ctx = (agentId: string): Ctx => ({ cfg, cwd: proj, agentId, taskActor: "", now: () => 0, w: () => {}, e: () => {}, check: async () => ({ rc: 0, out: "" }), paseo: async () => { throw new Error("no Paseo here"); } });
  const m = { p: "proj", s: "one", dir: proj, hd: proj };
  handoff("Doer: doer-one1 (2026-12-22).");
  agent("doer-rest", doer, "2026-12-21T02:00:00Z", { lastStatus: "closed" });
  try {
    expect(() => scope(ctx("doer-one1"), m)).toThrow("proj/one has a doer (doer-re). A second (doer-on) needs a reason on the page's Doer line");
    const app = await mission(["note", "proj/one", "build", "found: rest"], "doer-one1");
    expect(app.status).not.toBe(0);
    expect(app.stderr).toContain("proj/one has a doer (doer-re). A second (doer-on) needs a reason on the page's Doer line");
    agent("doer-rest", doer, "2026-12-21T02:00:00Z", { lastStatus: "closed", archivedAt: "2026-12-22T04:00:00Z" });
    expect(() => scope(ctx("doer-one1"), m)).not.toThrow();
    expect((await mission(["note", "proj/one", "build", "found: rest gone"], "doer-one1")).status).toBe(0);
  } finally { rmSync(join(lph, "agents", "w", "doer-rest.json"), { force: true }); }
});

test("an agent with a doer's labels alone takes no place from the doers there are, and writes nothing, in both cores (crew-door)", async () => {
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
  const ctx = (agentId: string): Ctx => ({ cfg, cwd: proj, agentId, taskActor: "", now: () => 0, w: () => {}, e: () => {}, check: async () => ({ rc: 0, out: "" }), paseo: async () => { throw new Error("no Paseo here"); } });
  const m = { p: "proj", s: "one", dir: proj, hd: proj }, act = { cmd: "note", leg: "build" } as const;
  handoff("Doer: doer-one1 (2026-12-22).");
  // older than each of them, so it was the first by the labels
  agent("bare-one0", doer, "2026-12-20T00:00:00Z", { metadata: {} });
  try {
    expect(() => scope(ctx("doer-one1"), m)).not.toThrow();
    expect((await mission(["note", "proj/one", "build", "found: a"], "doer-one1")).stderr).toBe("");
    const no = 'only its lead or a doer may write a note of proj/one; agent bare-on is not the lead or a doer of proj/one: read only. Ask its lead: mission send proj/one "..."';
    // the plugin's core has no note command: another write there
    expect(gate(ctx("bare-one0"), m, act).level).toBe(0);
    expect(() => gate(ctx("bare-one0"), m, { cmd: "claim", leg: "build" })).toThrow(no.replace("write a note", "claim files"));
    expect((await mission(["note", "proj/one", "build", "found: a"], "bare-one0")).stderr).toBe(`mission: ${no}\n`);
    // the page gives it the first place: it writes, and the one after it needs a reason
    handoff("Doer: bare-one0 (2026-12-20).");
    expect(gate(ctx("bare-one0"), m, act).level).toBe(1);
    expect((await mission(["note", "proj/one", "build", "found: a"], "bare-one0")).stderr).toBe("");
    expect(() => scope(ctx("doer-one1"), m)).toThrow("needs a reason on the page's Doer line");
    // news and card of a project's chat ask only the scope: no place, no write there too
    agent("bare-rep0", { ...doer, mission: "reporter" }, "2026-12-20T00:00:00Z", { metadata: {} });
    const line = "proj/reporter gave agent bare-re no place: it writes nothing here. Its doers: none. Ask the lead";
    expect(() => scope(ctx("bare-rep0"), { p: "proj", s: "reporter" })).toThrow(line);
    expect((await mission(["news", "proj", "--mark"], "bare-rep0")).stderr).toContain(line);
  } finally { for (const id of ["bare-one0", "bare-rep0"]) rmSync(join(lph, "agents", "w", id + ".json"), { force: true }); }
});

import { pageIds, priorReason, startRefusal, survivorLine } from "../../shared/doer-slots.ts";
type AgentSlot = { id: string; createdAt: string };
test("page-only grants need independent reasons and surviving agents are renumbered", () => {
  const [a,b,c] = ["aaaaaaa1","bbbbbbb2","ccccccc3"].map(id => ({ id, createdAt: "2026-12-22" })) as [AgentSlot,AgentSlot,AgentSlot];
  const line = "Doer: aaaaaaa1, second: bbbbbbb2 (12-22) build UI; third: ccccccc3 (12-22) ";
  for (const why of ["", "<why>", "Build   ui"]) expect(pageIds(line + why)).toEqual([a.id,b.id,"","",""]);
  expect(startRefusal("p/m",[a,b],{ third: "Build UI" },["build ui"])).toContain("distinct");
  for (const x of [a,b]) expect(survivorLine([x,c],"2026-12-22",line + "docs",[])).toContain("Doer: " + x.id + " (2026-12-22)" + (x===b ? " build UI" : "") + "; second: ccccccc3 (2026-12-22) docs");
  const record = { kind: "step", stream: "-", text: "decided: doer bbbbbbb2 start: mode auto; second: build UI: ship: ready now", slotReason: "build UI" };
  expect(priorReason(b,"",[record,{...record, kind:"note",slotReason:"wrong"}])).toBe("build UI");
});

import { stopLine, mixedCap, remoteSlots, managementRefusal } from "../../shared/doer-slots.ts";
test("a registered remote assignment counts once at home and cannot be managed there", () => {
  const b = { mission:"p/m", serverId:"srv-test",agentId:"ccccccc3-1111-4111-8111-111111111111",at:"2026-12-23" };
  const far = remoteSlots(JSON.stringify({ leads: { first:b, second:b } }), "p/m");
  expect(far).toEqual([{id:b.agentId,created:b.at}]);
  const page = "Doer: aaaaaaa1; second: bbbbbbb2 app; third: ccccccc3 docs";
  const local = ["aaaaaaa1","bbbbbbb2"].map(id => ({id,created:"2026-12-22"}));
  expect(() => remoteSlots(JSON.stringify({ leads: { first:b, second:{...b,serverId:"other"} } }),"p/m")).toThrow("conflicting");
  expect(mixedCap(local.map(a=>({...a,created:""})),far,page,local[0]!.id)).toContain("at most");
  expect(stopLine([],far,"2026-12-23",page,[])).toContain("unavailable");
  expect(mixedCap(local, far, page, local[0]!.id)).toBe("");
  expect(mixedCap(local, far, page.replace("aaaaaaa1","ccccccc3"),local[0]!.id)).toContain("at most");
  expect(mixedCap(local, [...far,local[0]!],page,local[0]!.id)).toContain("at most");
  expect(startRefusal("p/m",local.map(x=>({...x,createdAt:x.created})),{ third: "third: docs" })).toContain("reason");
  expect(mixedCap([...local,{ id:"ddddddd4", created:"" }], far, page, "ddddddd4")).toContain("at most 5");
  expect(managementRefusal(far, "stop", "cccc")).toContain("own host");
});

import { exactRoster, MAX_DOERS, ORDINALS, siblingSlot } from "../../shared/doer-slots.ts";
test("one limit and one list of places: local and remote doers count together up to it, and any survivors get a valid line", () => {
  expect([MAX_DOERS, ORDINALS.length + 1]).toEqual([5, 5]);
  const whys = ["", " app", " docs", " tests", " bench", " extra"], ids = ["aaaaaaa1", "bbbbbbb2", "ccccccc3", "ddddddd4", "eeeeeee5", "fffffff6"];
  const all = ids.map((id, i) => ({ id, created: `2026-12-2${i}`, createdAt: `2026-12-2${i}` }));
  const line = (n: number) => all.slice(0, n).map((a, i) => `${i ? ORDINALS[i - 1] ?? "sixth" : "Doer"}: ${a.id}${whys[i]}`).join("; ");
  for (let n = 2; n <= 5; n++) for (const far of [[1], [n - 1], all.slice(1, n).map((_, i) => i + 1)]) {
    const local = all.slice(0, n).filter((_, i) => !far.includes(i)), remote = all.slice(0, n).filter((_, i) => far.includes(i));
    expect(mixedCap(local, remote, line(n), ids[0]!)).toBe("");
    expect(mixedCap(local, remote, line(n - 1), ids[0]!)).toContain("at most 5");
  }
  expect(mixedCap(all.slice(0, 3), all.slice(3), line(6), ids[0]!)).toContain("at most 5");
  // any one of five stops: the line printed is one the gate takes, and the free tree goes to the next
  for (const gone of all.slice(0, 5)) {
    const left = all.slice(0, 5).filter((a) => a !== gone), said = survivorLine(left, "2026-12-29", line(5), []).slice("Put on the page: ".length);
    expect(exactRoster(left, said)).toBe(true);
    expect(said.match(/\b(?:Doer|second|third|fourth|fifth):/g)).toEqual(["Doer:", "second:", "third:", "fourth:"]);
  }
  const trees = new Map(all.slice(1, 5).map((a, i) => [`/d${i + 2}`, { br: `b-d${i + 2}`, id: a.id }]));
  expect(all.slice(0, 5).map((gone) => siblingSlot(all.slice(0, 5).filter((a) => a !== gone), trees, "b"))).toEqual([1, 2, 3, 4, 5]);
});

test("an adopted doer comes after the doers of its time, also when it was made before them: in both cores its place is the one of its adoption", async () => {
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
  const ctx = (agentId: string): Ctx => ({ cfg, cwd: proj, agentId, taskActor: "", now: () => 0, w: () => {}, e: () => {}, check: async () => ({ rc: 0, out: "" }), paseo: async () => { throw new Error("no Paseo here"); } });
  const m = { p: "proj", s: "one", dir: proj, hd: proj };
  const tag = (since?: string) => ({ metadata: { mission: { key: "proj/one", role: "doer", ...(since ? { since } : {}) } } });
  handoff("Doer: doer-one1 (2026-12-22); second: doer-one2 (2026-12-22) the app leg; third: doer-one3 (2026-12-22) CLI; fourth: doer-adopted (2026-12-22) tests");
  agent("doer-adopted", doer, "2026-12-01T00:00:00Z", tag("2026-12-22T09:00:00.000Z"));
  try {
    for (const id of ["doer-one1", "doer-adopted"]) {
      expect(() => scope(ctx(id), m)).not.toThrow();
      expect((await mission(["note", "proj/one", "build", "found: a"], id)).stderr).toBe("");
    }
    // with no time of adoption, or one that is none, its birth counts
    for (const since of [undefined, "soon"]) {
      agent("doer-adopted", doer, "2026-12-01T00:00:00Z", tag(since));
      expect(() => scope(ctx("doer-one1"), m)).toThrow("needs a reason on the page's Doer line");
      expect((await mission(["note", "proj/one", "build", "found: a"], "doer-one1")).stderr).toContain("needs a reason on the page's Doer line");
    }
  } finally { rmSync(join(lph, "agents", "w", "doer-adopted.json"), { force: true }); }
});

test("the words for an adopted doer: its reason, its day on the line, and a refusal that names adopt", () => {
  const a = { id: "aaaaaaa1", createdAt: "2026-12-20" }, b = { id: "bbbbbbb2", createdAt: "2026-12-01", metadata: { mission: { since: "2026-12-22T01:00:00.000Z" } } };
  const record = { kind: "step", stream: "-", text: "decided: doer bbbbbbb2 adopt: mode auto; second: build UI: ship: ready now" };
  for (const r of [record, { ...record, slotReason: "build UI" }]) expect(survivorLine([a, b], "2026-12-23", "", [r])).toBe("Put on the page: Doer: aaaaaaa1 (2026-12-20); second: bbbbbbb2 (2026-12-22) build UI");
  expect(startRefusal("p/m", [a, b], {}, [], "ccccccc")).toBe('p/m has two doers: adopt a third with --third "<why>"');
  expect(stopLine([a, b], [{ id: b.id, created: "2026-12-22T01:00:00.000Z" }], "2026-12-23", "", [])).toContain("Put on the page");
});
