// Who calls (mission/mediator-2 roles-build.1; docs/research/mediator-2/roles.md "How mission knows who calls"): the
// caller's role from PASEO_AGENT_ID and Paseo's record of it, fixed by birth: mission start tags a lead (its metadata
// names the mission), the page's Doer: line names a doer, or Paseo's labels of a doer that the lead made (role=doer of
// the mission, paseo.parent-agent-id its tagged lead; the lead, 12-22 06:2x). A lead label an agent sets on itself
// proves nothing. No agent id: the human only at a real terminal, else read only. Both cores say the same.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";

import { loadConfig } from "../../server/core/config.ts";
import type { Ctx } from "../../server/core/ctx.ts";
import { pageDoers as corePageDoers, roleOf as coreRoleOf, whoCalls as coreWhoCalls } from "../../server/core/who.ts";
import { caller } from "../../src/mission/deps.ts";
import { pageDoers, roleOf, whoCalls } from "../../src/mission/who.ts";

type Facts = Parameters<typeof coreRoleOf>[0];
const K = "proj/one";
const rec = (labels: Record<string, string>, mission?: Record<string, string>) => ({ id: "x", labels, metadata: mission ? { mission } : {} });
const lead = rec({ project: "proj", mission: "one", role: "lead", gen: "1" }, { key: K, project: "proj", slug: "one", gen: "1" });
const both = async (f: Facts) => {
  const core = coreRoleOf(f);
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  try { expect(await live.run(roleOf, { input: f })).toEqual(core); } finally { await live.close(); }
  return core;
};
const base: Facts = { key: K, id: "", tty: false, record: null, doers: [] };

test("no agent id: the human at a real terminal; else read only, with the next step", async () => {
  expect(await both({ ...base, tty: true })).toEqual({ level: 3, role: "human", why: "the human at a terminal" });
  expect(await both(base)).toEqual({ level: 0, role: "other", why: "no agent id and no terminal: read only. Run it at a terminal, or as an agent of the mission" });
});

test("a lead by birth: mission start tagged it for this mission; a lead label alone, or of another mission, reads only", async () => {
  expect(await both({ ...base, id: "lead-0001", record: lead })).toEqual({ level: 2, role: "lead", why: "the lead of proj/one" });
  const self = await both({ ...base, id: "fake-0001", record: rec({ project: "proj", mission: "one", role: "lead" }) });
  expect(self).toEqual({ level: 0, role: "other", why: "agent fake-00 says it is a lead of proj/one, but mission start did not make it: read only. Ask its lead: mission send proj/one \"...\"" });
  const other = rec({ project: "proj", mission: "two", role: "lead" }, { key: "proj/two" });
  expect((await both({ ...base, id: "lead-0002", record: other })).level).toBe(0);
  // a retired lead keeps its tag, not its role
  expect((await both({ ...base, id: "lead-0001", record: { ...lead, labels: { ...lead.labels, role: "retired" } } })).level).toBe(0);
  // a doer that mission doer start tagged does not become the lead by a label
  expect(await both({ ...base, id: "doer0003-cccc", record: rec({ role: "lead" }, { key: K, role: "doer" }) })).toEqual({ level: 1, role: "doer", why: "a doer of proj/one" });
});

test("the Doer: line names its first id and the one after second:, 7 chars or more, on that line only", async () => {
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  try {
    for (const [page, ids] of [["# one\nDoer: doer0001 (2026-12-22).\n", ["doer0001"]], ["Doer: doer0001 (12-22); second: `doer0002` (12-22) the app leg\n", ["doer0001", "doer0002"]],
      ["Doer: doer0001 (12-22).\nsecond: doer0009 not on the Doer line\n", ["doer0001"]], ["Doer: abc (12-22)", []], ["no doer", []]] as const) {
      expect(corePageDoers(page)).toEqual([...ids]);
      expect(await live.run(pageDoers, { input: page })).toEqual([...ids]);
    }
  } finally { await live.close(); }
});

test("a doer by birth: the page names it, or mission doer start tagged it; a doer label alone reads only", async () => {
  const d = rec({ project: "proj", mission: "one", role: "doer", "paseo.parent-agent-id": "lead-0001" });
  const doer = { level: 1, role: "doer", why: "a doer of proj/one" } as const;
  expect(await both({ ...base, id: "doer0001-aaaa", record: d, doers: ["doer0001-aaaa"] })).toEqual(doer);
  // mission doer start (roles-build.4) tags its doer as start tags a lead
  expect(await both({ ...base, id: "doer0003-cccc", record: rec({ role: "doer" }, { key: K, role: "doer" }) })).toEqual(doer);
  expect((await both({ ...base, id: "doer0009-zzzz", record: d, doers: ["doer0001-aaaa"] })).level).toBe(0);
  // a doer that names no record here (gone, or another host's): not known, read only
  expect((await both({ ...base, id: "doer0001-aaaa", record: null, doers: ["doer0001-aaaa"] })).level).toBe(0);
});

test("a doer its lead made (create_agent): labels role=doer of this mission, and a parent that is the mission's lead", async () => {
  const made = rec({ project: "proj", mission: "one", role: "doer", "paseo.parent-agent-id": "lead-0001" });
  expect(await both({ ...base, id: "doer0005-eeee", record: made, parent: lead })).toEqual({ level: 1, role: "doer", why: "a doer of proj/one, made by its lead" });
  // a parent that is no lead of this mission: one that says it is, another mission's, a retired one; or none
  const others = [rec({ project: "proj", mission: "one", role: "lead" }), rec({ project: "proj", mission: "two", role: "lead" }, { key: "proj/two" }), { ...lead, labels: { ...lead.labels, role: "retired" } }, null];
  for (const parent of others) expect((await both({ ...base, id: "doer0005-eeee", record: made, parent })).level).toBe(0);
  // the labels of another mission, or of a worker
  expect((await both({ ...base, id: "doer0005-eeee", record: rec({ ...made.labels, mission: "two" }), parent: lead })).level).toBe(0);
  expect((await both({ ...base, id: "doer0005-eeee", record: rec({ ...made.labels, role: "worker" }), parent: lead })).level).toBe(0);
});

test("a lead on another host goes by its token: its own mission only", async () => {
  expect(await both({ ...base, id: "far-0001", remote: K })).toEqual({ level: 2, role: "lead", why: "the lead of proj/one, by its token" });
  expect((await both({ ...base, id: "far-0001", remote: "proj/two" })).level).toBe(0);
  // a far doer's call (x-mission-doer) only narrows its lead's token
  expect(await both({ ...base, id: "fardoer-01", remote: K, farDoer: true })).toEqual({ level: 1, role: "doer", why: "a doer of proj/one, by its lead's token" });
  expect((await both({ ...base, id: "fardoer-01", remote: "proj/two", farDoer: true })).level).toBe(0);
});

// the gather step: the caller's record from this host's Paseo, and the page from the mission's checkout
const dir = mkdtempSync(join(tmpdir(), "who-")), proj = join(dir, "proj"), ph = join(dir, "ph");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
mkdirSync(join(ph, "agents", "w"), { recursive: true });
writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: join(dir, "ledgers"), paseoHome: ph }));
writeFileSync(join(proj, "docs", "handoff", "one.md"), "# one\n\nDoer: doer0001 (2026-12-22).\n");
writeFileSync(join(ph, "agents", "w", "lead-0001.json"), JSON.stringify({ ...lead, id: "lead-0001" }));
writeFileSync(join(ph, "agents", "w", "doer0001-aaaa.json"), JSON.stringify({ id: "doer0001-aaaa", labels: { role: "doer" }, metadata: {} }));
// a doer its lead made with create_agent, and one whose parent is no agent here
const madeBy = (parent: string) => ({ project: "proj", mission: "one", role: "doer", "paseo.parent-agent-id": parent });
writeFileSync(join(ph, "agents", "w", "doer0005-eeee.json"), JSON.stringify({ id: "doer0005-eeee", labels: madeBy("lead-0001"), metadata: {} }));
writeFileSync(join(ph, "agents", "w", "doer0006-ffff.json"), JSON.stringify({ id: "doer0006-ffff", labels: madeBy("lead-0404"), metadata: {} }));

test("who calls, from the records and the page, in both cores", async () => {
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
  const m = { p: "proj", s: "one", dir: proj, hd: proj };
  const ctx = (agentId: string, tty = false): Ctx & { tty: boolean } => ({ cfg, cwd: proj, agentId, taskActor: "", tty, now: () => 0, w: () => {}, e: () => {}, check: async () => ({ rc: 0, out: "" }), paseo: async () => { throw new Error("no Paseo here"); } });
  const { mission } = await import("../../src/mission/index.ts");
  const { hostOf } = await import("../../src/mission/deps.ts");
  const { disk } = await import("../../server/disk.ts");
  const { paseoLink } = await import("../../cmds/link.ts");
  const { resource } = await import("@tinkered/core");
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }) => ({ ...disk, out: () => {}, say: () => {}, err: () => {} }) });
  const none = resource({ label: "test.paseo", factory: () => ({ open: async () => { throw new Error("no Paseo here"); } }) });
  const app = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: none }) });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  try {
    for (const [id, tty, level] of [["lead-0001", false, 2], ["doer0001-aaaa", false, 1], ["nobody-0001", false, 0], ["doer0005-eeee", false, 1], ["doer0006-ffff", false, 0], ["", true, 3], ["", false, 0]] as const) {
      live.controller(caller).set({ agentId: id, taskActor: "", cwd: proj, tty });
      const app2 = await live.run(whoCalls, { input: m });
      expect([id, tty, app2.level]).toEqual([id, tty, level]);
      expect(coreWhoCalls(ctx(id, tty), m)).toEqual(app2);
    }
    // a short id that two agents here share names neither
    writeFileSync(join(ph, "agents", "w", "doer0001-bbbb.json"), JSON.stringify({ id: "doer0001-bbbb", labels: { role: "doer" }, metadata: {} }));
    live.controller(caller).set({ agentId: "doer0001-aaaa", taskActor: "", cwd: proj });
    expect((await live.run(whoCalls, { input: m })).level).toBe(0);
    expect(coreWhoCalls(ctx("doer0001-aaaa"), m).level).toBe(0);
    // a record that is JSON null, a number or {} is none, in both cores
    rmSync(join(ph, "agents", "w", "doer0001-bbbb.json"));
    for (const body of ["null", "7", "{}"]) {
      writeFileSync(join(ph, "agents", "w", "doer0001-aaaa.json"), body);
      expect([body, (await live.run(whoCalls, { input: m })).level]).toEqual([body, 0]);
      expect([body, coreWhoCalls(ctx("doer0001-aaaa"), m).level]).toEqual([body, 0]);
    }
  } finally { await live.close(); }
});