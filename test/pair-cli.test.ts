// pair.2 (mission/mediator-2): mission status and board show the doer beside the lead (DOER, and CTX lead/doer), and
// retire archives the doer with the lead; both cores print the same. Old ledgers and worlds with no doer: "-".
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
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
  for (const s of ["one", "two", "solo", "three", "four"]) writeFileSync(join(root, "ledgers", "proj", s + ".jsonl"), JSON.stringify({ t: "2026-12-21T14:00:00Z", by: "paseo-lead001", kind: "leg", leg: "build", state: "now", text: "the build" }) + "\n");
  // two: its page names a doer that Paseo here does not list (a doer on a far host)
  writeFileSync(join(proj, "docs", "handoff", "two.md"), "# Mission: two\n\nLead: paseo-lead002.\nDoer: ffff1234 (2026-12-21).\n");
  const s: FakeState = { agents: [
    agent("lead001-aaaa", { project: "proj", mission: "one", role: "lead", gen: "1" }, "idle", 120_000),
    agent("doer001-bbbb", { project: "proj", mission: "one", role: "doer", leg: "build" }, "running", 85_000),
    agent("lead002-cccc", { project: "proj", mission: "two", role: "lead", gen: "2" }, "idle", 40_000),
    agent("lead003-dddd", { project: "proj", mission: "solo", role: "lead", gen: "1" }, "idle", 10_000),
    // three: its doer runs in the background; four: its doer has no role label, its page names it
    agent("lead004-eeee", { project: "proj", mission: "three", role: "lead", gen: "1" }, "idle", 20_000),
    { ...agent("doer004-ffff", { project: "proj", mission: "three", role: "doer" }, "running", 30_000), background: true },
    agent("lead005-gggg", { project: "proj", mission: "four", role: "lead", gen: "1" }, "idle", 20_000),
    agent("doer005-hhhh", { "paseo.parent-agent-id": "lead005-gggg" }, "running", 30_000),
    // a stranger the page of four names too (no label of four, another parent): never archived by four's retire
    agent("strange6-iiii", { "paseo.parent-agent-id": "someone" }, "running", 1_000),
    // a child of four's lead now labelled for two: never four's
    agent("moved07-jjjj", { project: "proj", mission: "two", "paseo.parent-agent-id": "lead005-gggg" }, "running", 1_000),
  ], workspaces: [], schedules: [], seq: 0, calls: [] };
  writeFileSync(join(proj, "docs", "handoff", "four.md"), "# Mission: four\n\nDoer: doer005 (2026-12-21).\n");
  writeFileSync(state, JSON.stringify(s));
});

// how often the daemon's config was asked what the accounts run; it never answers, but for a start, which asks it first
let asked = 0, answers = false;
const never = (): Promise<Record<string, string>> => { asked++; return answers ? Promise.resolve({}) : new Promise(() => {}); };
// what a test does around an archive of one agent
let onArchive: (id: string, archive: () => Promise<string>) => Promise<string> = (_, archive) => archive();
beforeEach(() => { onArchive = (_, archive) => archive(); answers = false; });
const daemon = (): PaseoPort => { const P = fakePort(state, NOW); return { ...P, archiveAgent: (id) => onArchive(id, () => P.archiveAgent(id)), providerBases: never, agentProviderBases: never }; };

const core = async (argv: string[]) => {
  const r = await runCli(argv, { cfg, cwd: proj, agentId: "", taskActor: "", now: () => NOW, check: runCheckProcess, paseo: async () => daemon() });
  return { out: r.stdout, err: r.stderr, code: r.code };
};
const app = async (argv: string[]) => {
  const said = { out: "", err: "" };
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (l) => { said.out += l + "\n"; }, err: (t) => { said.err += t; } }) });
  const port: PaseoPort = daemon();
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

test("status and road: the lines of a mission's agents from its two files, the same in both cores; other missions stay as they were", async () => {
  const at = new Date(NOW - 60_000).toISOString(), dir = join(root, "ledgers", "proj");
  const before = { status: await core(["status"]), road: await core(["road", "proj/one"]) };
  const place = (agentId: string, serverId: string, branch: string) => ({ request: "r-" + agentId, agentId, state: "live", serverId, workspaceId: "w", dir: "", branch, reason: "", how: "start", by: "lead001-aaaa", at });
  const files = [[".one.crew", { version: 1, mission: "proj/one", places: [place("doer001-bbbb", "", ""), place("doer009-kkkk", "srv", "m-d2")] }],
    [".one.strays", { version: 1, mission: "proj/one", at, hosts: { srv: "hosta" }, lost: [], doers: [{ id: "doer001-bbbb", host: "", state: "running" }, { id: "doer009-kkkk", host: "srv", state: "idle" }],
      strays: [{ id: "stray01-llll", host: "srv", state: "running", title: "builder tests", by: "doer009-kkkk", told: true }], chats: [], note: null }]] as const;
  for (const [f, x] of files) writeFileSync(join(dir, f), JSON.stringify(x));
  try {
    const lines = ["doers 2 of 5: doer001 running, home · doer009 idle, hosta on m-d2", 'not registered: stray01 running, hosta, "builder tests", made by doer009',
      'adopt it: mission doer adopt proj/one "<why>" --id stray01 · or end it: mission doer close proj/one "<why>" --id stray01'];
    const s = await core(["status"]), r = await core(["road", "proj/one"]);
    expect([await app(["status"]), await app(["road", "proj/one"])]).toEqual([s, r]);
    const rows = before.status.out.split("\n"), row = rows.findIndex((l) => l.startsWith("proj    one"));
    expect(s.out.split("\n")).toEqual([...rows.slice(0, row + 1), ...lines.map((l) => "        " + l), ...rows.slice(row + 1)]);
    const road = before.road.out.split("\n");
    expect(r.out.split("\n")).toEqual([...road.slice(0, 2), ...lines, ...road.slice(2)]);
    expect((await core(["road", "proj/two"])).out).not.toContain("doers");
  } finally { for (const [f] of files) rmSync(join(dir, f)); }
  expect([await core(["status"]), await core(["road", "proj/one"]), await app(["status"])]).toEqual([before.status, before.road, before.status]);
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

// The context comes from the agent as Paseo lists it: an account with a folder of its own and Codex have no transcript
// below ~/.claude, and showed 0k.
test("CTX: Paseo's own number for each agent, else the transcript, and no other count; the ! at 80%; the same in both cores, with no question to the daemon's config", async () => {
  const s = JSON.parse(readFileSync(state, "utf8")) as FakeState;
  const set = (id: string, o: Partial<FakeAgent>): void => { Object.assign(s.agents.find((x) => x.id === id)!, o); };
  const gone = (id: string): void => rmSync(join(home, ".claude", "projects", "p", "s-" + id + ".jsonl"));
  // an account with a folder of its own: no transcript here, Paseo has the number; 80% of the window is 80k
  set("lead001-aaaa", { provider: "claude-longterm/opus", contextTokens: 80_000 }); gone("lead001-aaaa");
  // Codex, by its own name and by a name of the config
  set("doer001-bbbb", { provider: "codex/gpt", contextTokens: 79_999, inputTokens: 900_000 }); gone("doer001-bbbb");
  set("doer004-ffff", { provider: "codex-work/gpt", contextTokens: 90_000 }); gone("doer004-ffff");
  // Paseo's number goes before an older one of the transcript (40k)
  set("lead002-cccc", { provider: "claude/opus", contextTokens: 55_000 });
  // no number from Paseo: the input tokens are no context size, also Codex's, so the transcript (10k, 20k)
  set("lead003-dddd", { provider: "claude-longterm/opus", inputTokens: 900_000 });
  set("lead004-eeee", { provider: "codex/gpt", inputTokens: 900_000 });
  // a doer on a far host: Paseo's number although its record is not here
  set("doer005-hhhh", { contextTokens: 33_000 }); rmSync(join(root, "ph", "agents", "w", "doer005-hhhh.json"));
  writeFileSync(state, JSON.stringify(s));
  // a config that never answers holds nothing up
  asked = 0;
  const cells = { one: ["80k", "79k"], two: ["55k", "-"], solo: ["10k", "-"], three: ["20k", "90k"], four: ["20k", "33k"] };
  const st = [await core(["status"]), await app(["status"])], bo = [await core(["board", "proj"]), await app(["board", "proj"])];
  expect(st[1]).toEqual(st[0]!); expect(bo[1]).toEqual(bo[0]!);
  const near = (k: string): string => (["80k", "90k"].includes(k) ? k + "!" : k);
  for (const [name, [l, d]] of Object.entries(cells) as [string, [string, string]][]) {
    expect(st[0]!.out).toMatch(new RegExp(`^proj +${name} .* ${l}/${d} +5 `, "m"));
    expect(bo[0]!.out).toMatch(new RegExp(`^  proj/${name} .* ${near(l)}/${near(d)}  `, "m"));
  }
  expect(asked).toBe(0);
});

// A "retired" line wakes the project's chat, so it stands only where the leads are archived.
for (const what of ["pause", "archive"]) test(`retire that Paseo stops at the ${what}: the ledger is as before in both cores; run again, all of it is written, once`, async () => {
  const file = join(root, "ledgers", "proj", "solo.jsonl"), start = readFileSync(state, "utf8");
  const line = (o: object): string => JSON.stringify({ t: "2026-12-21T14:10:00Z", by: "paseo-lead003", ...o }) + "\n";
  const before = readFileSync(file, "utf8") + line({ kind: "claim", files: ["a.ts"] }) + line({ stream: "build.1", kind: "open", text: "the work" });
  const got: string[] = [];
  for (const run of [core, app]) {
    writeFileSync(file, before);
    const s = JSON.parse(start) as FakeState;
    s.schedules = [{ id: "sch_1", name: "watch", cwd: proj, cadence: "every 5m", agentId: "lead003-dddd", status: "active", nextRunAt: null, lastRunAt: null } as unknown as FakeState["schedules"][number]];
    s.fail = { [what]: "refused" }; writeFileSync(state, JSON.stringify(s));
    expect((await run(["retire", "proj/solo"])).code).not.toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);
    const now = JSON.parse(readFileSync(state, "utf8")) as FakeState;
    expect(now.agents.find((x) => x.id === "lead003-dddd")).toMatchObject({ archivedAt: null, labels: { role: "lead" } });
    now.fail = {}; writeFileSync(state, JSON.stringify(now));
    const again = await run(["retire", "proj/solo"]); expect(again.code, again.err).toBe(0);
    const more = readFileSync(file, "utf8").slice(before.length);
    expect(more.match(/parked at retire/g)).toHaveLength(1); expect(more.match(/"kind":"free"/g)).toHaveLength(1); expect(more.match(/"text":"retired: 1 open/g)).toHaveLength(1);
    got.push(more);
  }
  expect(got[1]).toBe(got[0]!);
});

test("retire that Paseo stops at the doer: the ledger is as before in both cores; run again, it is written once, with the files that the lead archived before had edited", async () => {
  const file = join(root, "ledgers", "proj", "three.jsonl"), start = readFileSync(state, "utf8"), before = readFileSync(file, "utf8") + JSON.stringify({ t: "2026-12-21T14:10:00Z", by: "paseo-lead001", kind: "claim", files: ["a.ts"] }) + "\n";
  // lead004 edited a file and wrote no line in the ledger
  spawnSync("git", ["init", "-q", proj]); writeFileSync(join(proj, "dirty.ts"), "x\n");
  writeFileSync(join(home, ".claude", "projects", "p", "s-lead004-eeee.jsonl"), JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", input: { file_path: join(proj, "dirty.ts") } }] } }) + "\n");
  try {
    const got: string[] = [];
    for (const run of [core, app]) {
      writeFileSync(file, before); writeFileSync(state, start);
      onArchive = async (id, archive) => { if (id === "doer004-ffff") throw new Error("refused"); return archive(); };
      const no = await run(["retire", "proj/three"]);
      expect([no.code, no.err]).toEqual([1, expect.stringContaining("could not archive doer doer004")]);
      expect(readFileSync(file, "utf8")).toBe(before);
      const at = (JSON.parse(readFileSync(state, "utf8")) as FakeState).agents.filter((x) => x.archivedAt !== null).map((x) => x.id);
      expect(at).toEqual(["lead004-eeee"]);
      onArchive = (_, archive) => archive();
      const again = await run(["retire", "proj/three"]); expect(again.code, again.err).toBe(0);
      expect(again.out).toContain("uncommitted files its leads edited"); expect(again.out).toContain("\n  dirty.ts\n");
      const more = readFileSync(file, "utf8").slice(before.length);
      expect(more.match(/"kind":"free"/g)).toHaveLength(1); expect(more.match(/"text":"retired: /g)).toHaveLength(1); expect(more).toContain("uncommitted files its leads edited: 1 (dirty.ts )");
      got.push(more);
    }
    expect(got[1]).toBe(got[0]!);
  } finally { for (const x of [".git", "dirty.ts"]) rmSync(join(proj, x), { recursive: true }); }
});

test("retire holds the mission from its start to its end, with no doer there too: a start beside it waits, and what its lead claims then stays; in both cores", async () => {
  const file = join(root, "ledgers", "proj", "solo.jsonl"), start = readFileSync(state, "utf8"), before = readFileSync(file, "utf8");
  writeFileSync(join(proj, "docs", "handoff", "solo.md"), "# Mission: solo\n");
  for (const run of [core, app]) {
    writeFileSync(file, before); writeFileSync(state, start); answers = false;
    let beside: Promise<{ out: string; err: string; code: number }> | null = null, seen = 0;
    onArchive = async (id, archive) => {
      const at = await archive();
      if (id === "lead003-dddd") {
        // the new lead claims as soon as it is there
        answers = true;
        beside = run(["start", "proj/solo"]).then((r) => { writeFileSync(file, readFileSync(file, "utf8") + JSON.stringify({ t: "2026-12-21T15:00:01Z", by: "paseo-new", kind: "claim", files: ["new.ts"] }) + "\n"); return r; });
        await Bun.sleep(400);
        seen = (JSON.parse(readFileSync(state, "utf8")) as FakeState).agents.filter((x) => x.labels.mission === "solo" && x.archivedAt === null).length;
      }
      return at;
    };
    const r = await run(["retire", "proj/solo"]); expect(r.code, r.err).toBe(0);
    expect(seen).toBe(0);
    const s = await beside!; expect(s.code, s.err).toBe(0);
    const kinds = readFileSync(file, "utf8").slice(before.length).trim().split("\n").map((l) => JSON.parse(l) as { kind: string; text?: string }).map((l) => (l.text?.startsWith("retired: ") ? "retired" : l.kind));
    expect(kinds.filter((k) => ["retired", "claim", "free"].includes(k))).toEqual(["retired", "claim"]);
  }
  rmSync(join(proj, "docs", "handoff", "solo.md"));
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

test("a doer in the background is found and archived; one the page names is archived when it is the mission's", async () => {
  const archived = () => (JSON.parse(readFileSync(state, "utf8")) as FakeState).agents.filter((x) => x.archivedAt !== null).map((x) => x.id).sort();
  const s = await core(["status"]);
  expect(s.out).toMatch(/^proj +three +lead004 +idle +doer004 running +1 +20k\/30k /m);
  expect(s.out).toMatch(/^proj +four +lead005 +idle +doer005 running +1 +20k\/30k /m);
  expect((await core(["retire", "proj/three"])).code).toBe(0);
  expect((await core(["retire", "proj/four"])).code).toBe(0);
  expect(archived()).toEqual(["doer004-ffff", "doer005-hhhh", "lead004-eeee", "lead005-gggg"]);
  // the page of four names a stranger: not of four, so not archived
  writeFileSync(join(proj, "docs", "handoff", "four.md"), "# Mission: four\n\nDoer: strange6 (2026-12-21).\n");
  const st = JSON.parse(readFileSync(state, "utf8")) as FakeState;
  for (const x of st.agents) { x.archivedAt = null; if (x.labels.role === "retired") x.labels.role = "lead"; }
  writeFileSync(state, JSON.stringify(st));
  expect((await app(["retire", "proj/four"])).code).toBe(0);
  expect(archived()).toEqual(["lead005-gggg"]);
  expect((await app(["retire", "proj/three"])).code).toBe(0);
  expect(archived()).toEqual(["doer004-ffff", "lead004-eeee", "lead005-gggg"]);
});

test("a named doer labelled for another mission is not taken; a retire run again after a half one still finds its doer", async () => {
  const archived = () => (JSON.parse(readFileSync(state, "utf8")) as FakeState).agents.filter((x) => x.archivedAt !== null).map((x) => x.id).sort();
  writeFileSync(join(proj, "docs", "handoff", "four.md"), "# Mission: four\n\nDoer: moved07 (2026-12-21).\n");
  expect((await core(["retire", "proj/four"])).code).toBe(0);
  expect(archived()).toEqual(["lead005-gggg"]);
  // a half retire: the lead is archived, its doer not; the page names the doer, which has only its parent
  writeFileSync(join(proj, "docs", "handoff", "four.md"), "# Mission: four\n\nDoer: doer005 (2026-12-21).\n");
  expect((await core(["retire", "proj/four"])).code).toBe(0);
  expect(archived()).toEqual(["doer005-hhhh", "lead005-gggg"]);
  const st = JSON.parse(readFileSync(state, "utf8")) as FakeState;
  for (const x of st.agents) if (x.id === "doer005-hhhh") x.archivedAt = null;
  writeFileSync(state, JSON.stringify(st));
  expect((await app(["retire", "proj/four"])).code).toBe(0);
  expect(archived()).toEqual(["doer005-hhhh", "lead005-gggg"]);
});
