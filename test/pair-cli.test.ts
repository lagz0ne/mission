// pair.2 (mission/mediator-2): mission status and board show the doer beside the lead (DOER, and CTX lead/doer), and
// retire archives the doer with the lead; both cores print the same. Old ledgers and worlds with no doer: "-".
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { type Opener, paseoLink } from "../cmds/link.ts";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { loadConfig } from "../server/core/config.ts";
import { disk } from "../server/disk.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import type { Host, PaseoPort } from "../src/mission/types.ts";
import { type FakeAgent, fakePort, type FakeState } from "./fake-paseo.ts";

const root = mkdtempSync(join(tmpdir(), "pair-cli-")), home = join(root, "home"), proj = join(root, "proj"), state = join(root, "paseo.json");
afterAll(() => rmSync(root, { recursive: true, force: true }));
const NOW = Date.parse("2026-12-21T15:00:00Z");
mkdirSync(join(root, "ph", "agents", "w"), { recursive: true });
mkdirSync(join(home, ".claude", "projects", "p"), { recursive: true });
mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
mkdirSync(join(root, "ledgers", "proj"), { recursive: true });
writeFileSync(join(root, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: join(root, "ledgers"), paseoHome: join(root, "ph"), ctxMax: 100000 }));
const cfg = loadConfig({ HOME: home, MISSION_CONFIG: join(root, "config.json") });

const agent = (id: string, labels: Record<string, string>, status: string, ctx: number): FakeAgent => {
  writeFileSync(join(root, "ph", "agents", "w", id + ".json"), JSON.stringify({ id, labels, persistence: { sessionId: "s-" + id } }));
  writeFileSync(join(home, ".claude", "projects", "p", "s-" + id + ".jsonl"), JSON.stringify({ type: "assistant", message: { model: "m", usage: { input_tokens: ctx } } }) + "\n");
  return { id, title: null, status, labels, metadata: {}, workspaceId: null, cwd: proj, createdAt: "2026-12-21T10:00:00Z", background: false, archivedAt: null };
};
beforeEach(() => {
  for (const s of ["one", "two", "solo"]) writeFileSync(join(root, "ledgers", "proj", s + ".jsonl"), JSON.stringify({ t: "2026-12-21T14:00:00Z", by: "paseo-lead001", kind: "leg", leg: "build", state: "now", text: "the build" }) + "\n");
  // two: its page names a doer that Paseo here does not list (a doer on a far host)
  writeFileSync(join(proj, "docs", "handoff", "two.md"), "# Mission: two\n\nLead: paseo-lead002.\nDoer: ffff1234 (2026-12-21).\n");
  const s: FakeState = { agents: [
    agent("lead001-aaaa", { project: "proj", mission: "one", role: "lead", gen: "1" }, "idle", 120_000),
    agent("doer001-bbbb", { project: "proj", mission: "one", role: "doer", leg: "build" }, "running", 85_000),
    agent("lead002-cccc", { project: "proj", mission: "two", role: "lead", gen: "2" }, "idle", 40_000),
    agent("lead003-dddd", { project: "proj", mission: "solo", role: "lead", gen: "1" }, "idle", 10_000),
  ], workspaces: [], schedules: [], seq: 0, calls: [] };
  writeFileSync(state, JSON.stringify(s));
});

const core = async (argv: string[]) => {
  const r = await runCli(argv, { cfg, cwd: proj, agentId: "", taskActor: "", now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(state, NOW) });
  return { out: r.stdout, err: r.stderr, code: r.code };
};
const app = async (argv: string[]) => {
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (l) => { said.out += l + "\n"; }, err: (t) => { said.err += t; } }) });
  const port: PaseoPort = fakePort(state, NOW);
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
  const a = mission({ cfg: { ...cfg, cacheDir: join(root, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [a] }).ready;
  const code = await live.run(a.main, { input: { argv, agentId: "", taskActor: "", cwd: proj } });
  await live.close();
  return { out: said.out, err: said.err, code };
};

test("status: DOER after the lead's status, and CTX of each (lead/doer); the same in both cores", async () => {
  const a = await core(["status"]), b = await app(["status"]);
  expect(b).toEqual(a);
  const lines = a.out.split("\n");
  expect(lines[0]).toMatch(/^PROJECT MISSION +LEAD +STATUS +DOER +GEN +CTX +AGE-H +ROAD$/);
  expect(a.out).toMatch(/^proj +one +lead001 +idle +doer001 running +1 +120k\/85k +5 +0\/1 ▶build$/m);
  // only the page names it, and Paseo here does not list it: its status is unknown, its context not known
  expect(a.out).toMatch(/^proj +two +lead002 +idle +ffff123 unknown +2 +40k\/- /m);
  expect(a.out).toMatch(/^proj +solo +lead003 +idle +- +1 +10k\/- /m);
});

test("board: DOER after LEAD, CTX lead/doer, a ! on each one near its window; the same in both cores", async () => {
  const a = await core(["board", "proj"]), b = await app(["board", "proj"]);
  expect(b).toEqual(a);
  expect(a.out).toMatch(/^  MISSION +LEAD +DOER +GEN CTX +ROAD +PROVEN LAST LINE$/m);
  expect(a.out).toMatch(/^  proj\/one +lead001 doer001 running 1   120k!\/85k!  /m);
  expect(a.out).toMatch(/^  proj\/two +lead002 ffff123 unknown 2   40k\/-  /m);
  expect(a.out).toMatch(/^  proj\/solo +lead003 - +1   10k\/-  /m);
  expect(a.out).toContain("! = context at 80% of the window");
});

test("retire: the doer is archived with its lead, running or not; the same in both cores", async () => {
  const archived = () => (JSON.parse(readFileSync(state, "utf8")) as FakeState).agents.filter((x) => x.archivedAt !== null).map((x) => x.id).sort();
  const a = await core(["retire", "proj/one"]);
  expect(a.code).toBe(0);
  expect(archived()).toEqual(["doer001-bbbb", "lead001-aaaa"]);
  expect(a.out).toContain("doer001-bbbb");
  const solo = await core(["retire", "proj/solo"]);
  expect(archived()).toEqual(["doer001-bbbb", "lead001-aaaa", "lead003-dddd"]);
  expect(solo.out).not.toContain("doer");
  // the src core, from the same start
  const ledgers = ["one", "solo"].map((s) => readFileSync(join(root, "ledgers", "proj", s + ".jsonl"), "utf8"));
  for (const s of ["one", "two", "solo"]) writeFileSync(join(root, "ledgers", "proj", s + ".jsonl"), JSON.stringify({ t: "2026-12-21T14:00:00Z", by: "paseo-lead001", kind: "leg", leg: "build", state: "now", text: "the build" }) + "\n");
  const st = JSON.parse(readFileSync(state, "utf8")) as FakeState;
  for (const x of st.agents) { x.archivedAt = null; if (x.labels.role === "retired") x.labels.role = x.id.startsWith("doer") ? "doer" : "lead"; }
  st.calls = [];
  writeFileSync(state, JSON.stringify(st));
  const b = await app(["retire", "proj/one"]);
  expect(b.code).toBe(0);
  expect(archived()).toEqual(["doer001-bbbb", "lead001-aaaa"]);
  expect(b.out).toContain("doer001-bbbb");
  expect(ledgers[0]).toContain("retired:");
});
