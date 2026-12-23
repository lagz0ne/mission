// mission doctor --fix is the human's (level 3; codex 12-22, the lead 11:3x): it tags leads, and a tag makes a lead. An
// agent (its shell or its tool), a far lead's token, or a caller with no terminal gets one line, before Paseo opens; the
// dry run stays open to all. Both cores.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const dir = mkdtempSync(join(tmpdir(), "doctor-fix-")), proj = join(dir, "proj");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
mkdirSync(join(dir, "ph", "agents"), { recursive: true });
writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: join(dir, "ledgers"), paseoHome: join(dir, "ph") }));
const cfg = () => loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
let opened = 0;
/** the agents the made-up Paseo lists */
let listed: PortAgent[] = [];
const empty = (): PaseoPort => {
  opened++;
  const none = async (): Promise<never> => { throw new Error("no change here"); };
  return { agents: async () => listed, workspaces: async () => [], schedules: async () => [], run: none, send: none, updateAgent: none, setAgentMetadata: none, archiveAgent: none,
    createWorkspace: none, setWorkspaceMetadata: none, setWorkspaceTitle: none, archiveWorkspace: none, createWorktree: none, pauseSchedule: none };
};
const app = async (argv: string[], id: string, extra: { tty?: boolean; remote?: boolean; tool?: boolean } = {}): Promise<{ code: number; out: string; err: string }> => {
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (t) => { said.out += t + "\n"; }, err: (t) => { said.err += t; } }) });
  const P = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: empty(), close: async () => {} }) }) });
  const a = missionApp({ cfg: { ...cfg(), cacheDir: join(dir, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: P }) });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), a] }).ready;
  const remote = extra.remote ? { remote: { mission: "proj/one", host: "far", name: "far" } } : {};
  try { const code = await live.run(a.main, { input: { argv, agentId: id, taskActor: "", cwd: proj, tty: extra.tty ?? false, tool: extra.tool ?? false, ...remote } }); return { code: code === 0 ? 0 : 1, ...said }; }
  finally { await live.close(); }
};
const core = async (argv: string[], id: string, extra: { tty?: boolean; remote?: boolean; tool?: boolean } = {}): Promise<{ code: number; out: string; err: string }> => {
  const r = await runCli(argv, { cfg: cfg(), agentId: id, tty: extra.tty ?? false, cwd: proj, now: () => Date.now(), paseo: async () => empty(), check: async () => ({ rc: 0, out: "" }), ...(extra.remote ? { linkedMission: "proj/one" } : {}) });
  return { code: r.code === 0 ? 0 : 1, out: r.stdout, err: r.stderr };
};
const refused = { code: 1, out: "", err: "mission: doctor --fix changes every mission's Paseo records: the human runs it. Add an ask leg.\n" };

test("doctor --fix: an agent, a far lead's token or no terminal gets one line, and Paseo is not opened", async () => {
  for (const [id, extra] of [["lead-0001-aaaa", { tty: true }], ["lead-0001-aaaa", { tool: true }], ["", { tty: false }], ["", { tty: true, remote: true }]] as const) {
    opened = 0;
    expect(await app(["doctor", "--fix"], id, extra)).toEqual(refused);
    expect(await core(["doctor", "--fix"], id, extra)).toEqual(refused);
    expect(opened).toBe(0);
  }
});

test("doctor --fix: the human at a terminal runs it; the dry run is open to an agent", async () => {
  const ok = { code: 0, out: "mission doctor: ok, each mission has one lead and one workspace\nafter the fix:\nmission doctor: ok, each mission has one lead and one workspace\n", err: "" };
  expect(await app(["doctor", "--fix"], "", { tty: true })).toEqual(ok);
  expect(await core(["doctor", "--fix"], "", { tty: true })).toEqual(ok);
  const dry = { code: 0, out: "mission doctor: ok, each mission has one lead and one workspace\n", err: "" };
  expect(await app(["doctor"], "lead-0001-aaaa", { tool: true })).toEqual(dry);
  expect(await core(["doctor"], "lead-0001-aaaa")).toEqual(dry);
});

// a doer at rest (Paseo says closed: its turn ended) is a doer still: mission doctor lists it, in the cap's order; an older
// one labelled for this mission but born in another is not in that order (codex doer-rest round 1)
test("doctor: a doer at rest that who.ts would not know is listed, through the command, in both cores", async () => {
  const ag = (id: string, createdAt: string, metadata: Record<string, unknown> = {}): PortAgent =>
    ({ id, title: null, status: "closed", labels: { project: "proj", mission: "one", role: "doer" }, metadata, workspaceId: null, cwd: proj, createdAt, background: false });
  writeFileSync(join(proj, "docs", "handoff", "one.md"), "# one\n");
  mkdirSync(join(dir, "ph", "agents", "w"), { recursive: true });
  listed = [ag("doer-0002-bbbb", "2026-12-22T00:00:00Z"), ag("doer-0001-aaaa", "2026-12-21T00:00:00Z", { mission: { key: "proj/two" } })];
  for (const a of listed) writeFileSync(join(dir, "ph", "agents", "w", a.id + ".json"), JSON.stringify({ ...a, lastStatus: "closed", archivedAt: null }));
  try {
    const a = await app(["doctor"], "", { tty: true }), c = await core(["doctor"], "", { tty: true });
    expect(a).toEqual(c);
    expect(a.out).toContain("doer doer-00 would read only");
    expect(a.out).toContain('start the Doer: line in docs/handoff/one.md with "Doer: doer-0002-bbbb (<date>)"');
    expect(a.out).not.toContain("doer-0001-aaaa");
  } finally { listed = []; }
});

test("doctor: all three fixes name the key's handoff even with a different shown name", async () => {
  const file = join(proj, "docs", "handoff", "original.md");
  const agents = join(dir, "ph", "agents", "renamed");
  mkdirSync(agents, { recursive: true });
  mkdirSync(cfg().ledgerDir, { recursive: true });
  writeFileSync(join(cfg().ledgerDir, "names.json"), JSON.stringify({ "proj/shown": { key: "proj/original", show: true } }));
  writeFileSync(file, "# original\n");
  listed = ["first000", "second00", "third000"].map((id, i) => ({
    id, title: null, status: "idle", labels: { project: "proj", mission: "original", role: "doer" },
    metadata: {}, workspaceId: null, cwd: proj, createdAt: new Date(i + 1).toISOString(), background: false,
  }));
  for (const a of listed) writeFileSync(join(agents, a.id + ".json"), JSON.stringify({ ...a, lastStatus: "idle", archivedAt: null }));
  try {
    const check = async () => {
      const a = await app(["doctor"], "", { tty: true });
      expect(a).toEqual(await core(["doctor"], "", { tty: true }));
      return a.out;
    };
    const before = await check();
    expect(before.match(/line in docs\/handoff\/original\.md/g)).toHaveLength(3);
    expect(before).not.toContain("shown.md");
    writeFileSync(file, "Doer: first000 (12-23); second: second00 (12-23) tests; third: third000 (12-23) docs\n");
    expect(await check()).not.toContain("would read only");
  } finally { listed = []; }
});
