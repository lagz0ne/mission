// Doers under control (mission/mediator-2 doer-cap; the human, 12-23: up to three doers): one doer by default; a
// second only with a reason on the page's Doer line; a third with its own reason. Among the doers of a mission that are not archived
// (one at rest, closed by Paseo when its turn ended, counts), oldest first, a write of the first goes, of the second only when the Doer line says
// "second: <its id> ... <why>", of a third with its own reason. Both cores say the same; the mission command refuses at the door.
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
  expect(core).toContain("\nStart with one doer. Each additional doer needs its own worktree and a reason: Doer: <id> (<date>); second: <id> (<date>) <why>; third: <id> (<date>) <why>.\nmission refuses a fourth doer's writes.\n");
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

test("third doer needs an independent reason, a fourth cannot write", async () => {
  const D = { id: "ddddddd4", created: "2099-01-01" };
  const allowed = page("Doer: aaaaaaa1 (12-22); second: bbbbbbb2 (12-22) app; third: ccccccc3 (12-22) tests");
  const check = (me: string, text: string) => both({ key: "proj/one", doers: [C, B, A, A, D], me, page: text });
  expect(await check(C.id, allowed)).toBe("");
  expect(await check(C.id, allowed.replace("tests", "<why>"))).toContain("third");
  expect(await check(B.id, allowed.replace(" app;", ";"))).toContain("second");
  expect(await check(D.id, allowed)).toContain("at most 3");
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
  writeFileSync(join(lph, "agents", "w", id + ".json"), JSON.stringify({ id, labels, createdAt, lastStatus: "idle", archivedAt: null, ...more }));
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
  agent("helper-four", { project:"proj",mission:"one",role:"helper" }, "2026-12-22T04:00:00Z");
  handoff("Doer: helper-four (12-22); second: doer-one2 (12-22) app; third: doer-one3 (12-22) CLI");
  expect(() => gate(ctx("helper-four"),m,{cmd:"note",leg:"build"})).toThrow("at most 3");
  expect((await mission(["note","proj/one","build","found: fourth"],"helper-four")).stderr).toContain("at most 3");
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

import { pageIds, priorReason, startRefusal, survivorLine } from "../../shared/doer-slots.ts";
type AgentSlot = { id: string; createdAt: string };
test("page-only grants need independent reasons and surviving agents are renumbered", () => {
  const [a,b,c] = ["aaaaaaa1","bbbbbbb2","ccccccc3"].map(id => ({ id, createdAt: "2026-12-22" })) as [AgentSlot,AgentSlot,AgentSlot];
  const line = "Doer: aaaaaaa1, second: bbbbbbb2 (12-22) build UI; third: ccccccc3 (12-22) ";
  for (const why of ["", "<why>", "Build   ui"]) expect(pageIds(line + why)).toEqual([a.id,b.id,""]);
  expect(startRefusal("p/m",[a,b],undefined,"Build UI","build ui")).toContain("distinct");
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
  expect(startRefusal("p/m",local.map(x=>({...x,createdAt:x.created})),undefined,"third: docs")).toContain("reason");
  expect(mixedCap([...local,{ id:"ddddddd4", created:"" }], far, page, "ddddddd4")).toContain("at most 3");
  expect(managementRefusal(far, "stop", "cccc")).toContain("own host");
});
