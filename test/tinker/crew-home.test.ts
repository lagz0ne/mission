// A doer at home whose Paseo makes an agent once for a key (mission/mediator-2 crew-far): one lost reply has one outcome, asked for
// through the lead's mission tool (server/core, which hands doer start and stop to the command) or by the command itself.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { type Opener, paseoLink } from "../../cmds/link.ts";
import { runCli } from "../../server/core/cli.ts";
import { loadConfig } from "../../server/core/config.ts";
import type { PaseoPort, PortAgent } from "../../server/core/port.ts";
import { disk } from "../../server/disk.ts";
import { startPlugin } from "../../server/plugin.ts";
import type { Place } from "../../shared/crew.ts";
import { BeforeCreate, type Creation } from "../../shared/home-launch.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission as missionApp } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";

const tops: string[] = [], KEY = "proj/two", LEAD = "two-lead";
afterAll(() => { for (const d of tops) rmSync(d, { recursive: true, force: true }); });
const git = (cwd: string, ...args: string[]): void => {
  const g = spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  if (g.status !== 0) throw new Error("git " + args.join(" ") + ": " + g.stderr);
};
type Said = { code: number; out: string; err: string };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "crew-home-")), proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), ph = join(dir, "ph");
  tops.push(dir);
  for (const x of [join(proj, "docs", "handoff"), join(ph, "agents", "w"), join(ledgers, "proj")]) mkdirSync(x, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: ledgers, paseoHome: ph }));
  writeFileSync(join(proj, "docs", "handoff", "two.md"), "# two\n");
  writeFileSync(join(ph, "agents", "w", LEAD + ".json"), JSON.stringify({ id: LEAD, labels: { project: "proj", mission: "two", role: "lead", gen: "1" }, metadata: { mission: { key: KEY, project: "proj", slug: "two", gen: "1" } }, createdAt: "2026-12-22T00:00:00Z", archivedAt: null }));
  git(proj, "init", "-q", "-b", "main");
  git(proj, "add", "-A");
  git(proj, "commit", "-q", "-m", "base");
  writeFileSync(join(ledgers, "proj", "two.jsonl"), JSON.stringify({ t: "2026-12-22T00:00:00Z", by: "human", stream: "-", kind: "step", text: "mission: two" }) + "\n");
  const ag = (id: string, labels: Record<string, string>, metadata: Record<string, unknown>, workspaceId: string | null): PortAgent =>
    ({ id, title: null, status: "idle", labels, metadata, workspaceId, cwd: proj, createdAt: "2026-12-22T00:00:00Z", background: false, model: "m0", mode: "auto", thinking: "high" });
  const agents = [ag(LEAD, { project: "proj", mission: "two", role: "lead" }, { mission: { key: KEY } }, null)], creations = new Map<string, Creation>();
  const spaces = [{ id: "ws-two", name: "m: " + KEY, dir: proj, createdAt: "2026-12-01T00:00:00Z", metadata: { mission: { key: KEY, project: "proj", slug: "two" } }, background: false }];
  // not sent: refused before the daemon is asked to create; births: the key and id each run was sent under
  const w = { how: "ok" as "ok" | "lost reply" | "lost request" | "not sent", list: true, sent: 0, then: undefined as (() => void) | undefined, births: [] as { key: string; agentId: string }[], creations };
  const port = {
    providerBases: async () => ({}), schedules: async () => [], workspaces: async () => { const then = w.then; w.then = undefined; then?.(); return spaces; }, startsOnce: async () => true,
    agents: async () => { if (!w.list) throw new Error("the list did not come"); return agents.filter((a) => a.status !== "archived"); },
    creation: async (key: string) => creations.get(key) ?? null,
    run: async (r: Parameters<PaseoPort["run"]>[0]) => {
      w.sent++;
      const how = w.how, away = (): never => { throw new Error("Failed to create agent: the connection to the daemon went away before its answer"); };
      w.births.push({ key: r.birth!.key, agentId: r.birth!.agentId });
      if (how === "not sent") throw new BeforeCreate("Failed to create agent: workspace list unavailable");
      if (how === "lost request") return away();
      const id = r.birth!.agentId;
      if (!creations.has(r.birth!.key)) {
        agents.push(ag(id, r.labels, r.birth!.metadata, r.workspace));
        creations.set(r.birth!.key, { phase: "completed", agentId: id, error: null, failedStage: null, outcomeUnknown: false });
      }
      if (how === "lost reply") { w.list = false; return away(); }
      return id;
    },
    send: async () => ({}), updateAgent: async () => {}, setAgentMetadata: async () => {}, cancelAgent: async () => {},
    archiveAgent: async (id: string) => { for (const a of agents) if (a.id === id) a.status = "archived"; return "2026-12-23T01:00:00Z"; },
    setWorkspaceMetadata: async () => {}, setWorkspaceTitle: async () => {},
  } as unknown as PaseoPort;
  const cfg = () => ({ ...loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") }), cacheDir: join(dir, "cache") });
  /** the mission tool of the lead: the plugin's core */
  const tool = async (argv: string[]): Promise<Said> => {
    const r = await runCli(argv, { cfg: cfg(), agentId: LEAD, tty: false, cwd: proj, now: () => Date.now(), paseo: async () => port, check: async () => ({ rc: 0, out: "" }) });
    return { code: r.code === 0 ? 0 : 1, out: r.stdout, err: r.stderr };
  };
  const command = async (argv: string[]): Promise<Said> => {
    const said = { out: "", err: "" };
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (t) => { said.out += t; }, say: (t) => { said.out += t + "\n"; }, err: (t) => { said.err += t; } }) });
    const P = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
    const a = missionApp({ cfg: cfg(), host: hostOf({ backend: host }), paseo: paseoLink({ opener: P }) });
    const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), a] }).ready;
    try { const code = await live.run(a.main, { input: { argv, agentId: LEAD, taskActor: "", cwd: proj, tty: false, tool: true } }); return { code: code === 0 ? 0 : 1, ...said }; } finally { await live.close(); }
  };
  const book = join(ledgers, "proj", ".two.crew"), places = (): Place[] => (existsSync(book) ? JSON.parse(readFileSync(book, "utf8")).places : []);
  /** what was said, with the ids that differ from world to world out */
  const same = (r: Said): Said => { const t = (x: string): string => x.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>").replace(/\b[0-9a-f]{7}\b/g, "<id>").replaceAll(dir, "<dir>"); return { code: r.code, out: t(r.out), err: t(r.err) }; };
  /** the mission tool as the plugin gives it to an agent. Its link is several daemons: only the one of the workspace starts an agent once */
  const plugin = async (input: Record<string, string>): Promise<{ text: string; isError: boolean }> => {
    const hooks: Record<string, (x: unknown) => Promise<{ tools: { name: string; execute: (i: unknown, c: unknown) => Promise<{ text: string; isError: boolean }> }[] }>> = {};
    const link = { ...port, startsOnce: async () => false, workspacePort: async () => port } as PaseoPort;
    const stop = startPlugin({ addHook: ((name: string, fn: never) => { hooks[name] = fn; return () => {}; }) as never, handle: (() => {}) as never },
      { HOME: dir, MISSION_CONFIG: join(dir, "config.json"), MISSION_SOCKET: join(dir, "m.sock") }, async () => ({ port: link, close: async () => {}, alive: () => true, double: false }));
    try {
      const got = await hooks["agent.open.before"]!({ request: { purpose: "interactive", cwd: proj, tools: [], labels: {} } });
      return await got.tools.find((x) => x.name === "mission_doer")!.execute({ mission: KEY, ...input }, { agent: { id: LEAD } });
    } finally { stop(); }
  };
  return Object.assign(w, { ledgers, plugin, tool, command, places, same, doers: () => agents.filter((a) => a.labels.role === "doer" && a.status !== "archived"), mend: () => { w.how = "ok"; w.list = true; } });
}
const BY = ["tool", "command"] as const;

test("a reply that is lost: the place is kept, and the same start goes on with that doer; by the tool and by the command alike", async () => {
  const said: Said[][] = [];
  for (const by of BY) {
    const w = world(), go = async (...a: string[]): Promise<Said> => w.same(await w[by](["doer", ...a]));
    w.how = "lost reply";
    const no = await go("start", KEY, "build");
    expect(no.err).toContain("Paseo did not say whether the doer of " + KEY + " started: its place is kept (<id>). Run the same start again");
    expect(w.places().map((p) => [p.agentId, p.state, p.serverId])).toEqual([[w.doers()[0]!.id, "starting", ""]]);
    w.mend();
    const again = await go("start", KEY, "build");
    expect(again).toMatchObject({ code: 0, err: "" });
    expect(w.places().map((p) => [p.agentId, p.state])).toEqual([[w.doers()[0]!.id, "live"]]);
    const stop = await go("stop", KEY, "done");
    expect(stop).toMatchObject({ code: 0, err: "" });
    expect([w.doers().length, w.places().length]).toEqual([0, 0]);
    said.push([no, again, stop]);
  }
  expect(said[0]).toEqual(said[1]!);
});

test("a request that never came: the same start sends it again under the same key; a stop with its id gives the place back; alike in both", async () => {
  const said: Said[][] = [];
  for (const by of BY) {
    const w = world(), go = async (...a: string[]): Promise<Said> => w.same(await w[by](["doer", ...a]));
    w.how = "lost request";
    const no = await go("start", KEY, "build"), [p] = w.places();
    expect([no.code, p!.state, w.doers().length]).toEqual([1, "starting", 0]);
    const free = await go("stop", KEY, "not now", "--id", p!.agentId.slice(0, 7));
    expect(free.out).toBe("the place of doer <id> of " + KEY + " is free: its start was not finished\n");
    expect(w.places()).toEqual([]);
    const two = await go("start", KEY, "build"), [q] = w.places();
    w.mend();
    const ok = await go("start", KEY, "build");
    expect(ok).toMatchObject({ code: 0, err: "" });
    expect(w.doers().map((a) => a.id)).toEqual([q!.agentId]);
    expect(w.sent).toBe(3);
    said.push([no, free, two, ok]);
  }
  expect(said[0]).toEqual(said[1]!);
});

test("the plugin's own link says which daemon starts an agent once: a lost request keeps the place, and the same start makes that doer", async () => {
  const w = world();
  w.how = "lost request";
  const no = await w.plugin({ action: "start", brief: "build" }), [p] = w.places();
  expect(no.isError).toBe(true);
  expect(no.text).toContain("Paseo did not say whether the doer of " + KEY + " started: its place is kept");
  expect([p?.state, w.sent]).toEqual(["starting", 1]);
  w.mend();
  const ok = await w.plugin({ action: "start", brief: "build" });
  expect(ok.isError).toBe(false);
  expect(w.doers().map((a) => a.id)).toEqual([p!.agentId]);
});

test("the mission moves to another host between the tool's look and the start: no doer is made at home", async () => {
  const w = world();
  w.then = () => { writeFileSync(join(w.ledgers, ".lead-tokens.json"), JSON.stringify({ leads: { x: { mission: KEY, agentId: "far-lead", serverId: "far", name: "far", at: "2026-12-24T00:00:00Z" } } })); };
  const no = await w.tool(["doer", "start", KEY, "build"]);
  expect(no.code).toBe(1);
  expect([w.doers().length, w.sent, w.places().length]).toEqual([0, 0, 0]);
});

test("a retry that fails before the create keeps the place of a lost request: the start after it sends the same key and id", async () => {
  const said: Said[][] = [];
  for (const by of BY) {
    const w = world(), go = async (...a: string[]): Promise<Said> => w.same(await w[by](["doer", ...a]));
    w.how = "lost request";
    await go("start", KEY, "build");
    const [p] = w.places();
    w.how = "not sent";
    const no = await go("start", KEY, "build");
    expect(no.code).toBe(1);
    expect(no.err).toContain("Paseo did not say whether the doer of " + KEY + " started: its place is kept (<id>). Run the same start again");
    expect(w.places()).toEqual([p!]);
    w.mend();
    const ok = await go("start", KEY, "build");
    expect(ok).toMatchObject({ code: 0, err: "" });
    expect([w.births.at(-1), w.doers().map((a) => a.id)]).toEqual([{ key: p!.request, agentId: p!.agentId }, [p!.agentId]]);
    said.push([no, ok]);
  }
  expect(said[0]).toEqual(said[1]!);
});

test("a creation that Paseo ended without knowing whether it made an agent keeps its place, and only the stop by its id frees it", async () => {
  const said: Said[][] = [];
  for (const by of BY) {
    const w = world(), go = async (...a: string[]): Promise<Said> => w.same(await w[by](["doer", ...a]));
    w.how = "lost request";
    await go("start", KEY, "build");
    const [p] = w.places(), stop = ["stop", KEY, "--id", p!.agentId.slice(0, 7)];
    // still being made: protected, by the stop too
    w.creations.set(p!.request, { phase: "creating", agentId: null, error: null, failedStage: null, outcomeUnknown: false });
    expect((await go(...stop)).err).toContain("is starting now. Stop it in a minute");
    w.creations.set(p!.request, { phase: "failed", agentId: null, error: "interrupted", failedStage: null, outcomeUnknown: true });
    // an ordinary retry keeps the place and sends nothing
    const sent = w.sent;
    // and names the stop that frees it: "run again in a minute" would never end
    const again = await go("start", KEY, "build");
    expect([again.code, again.err]).toEqual([1, "mission: the start of doer <id> of " + KEY + " failed, and Paseo does not know whether an agent was made: its place is kept, and no second one is started. Free it with mission doer stop " + KEY + " --id <id>, then run the same start again\n"]);
    expect([w.places(), w.sent]).toEqual([[p!], sent]);
    // the list read after Paseo's word fails: the place stays
    const word = w.creations.get.bind(w.creations);
    w.creations.get = (key) => { w.list = false; return word(key); };
    expect((await go(...stop)).code).toBe(1);
    expect(w.places()).toEqual([p!]);
    w.creations.get = word;
    w.list = true;
    const freed = await go(...stop);
    expect(freed).toMatchObject({ code: 0, err: "" });
    expect(freed.out).toContain("is free: its start failed, and Paseo does not know whether an agent was made");
    expect([w.places(), w.sent]).toEqual([[], sent]);
    w.mend();
    expect((await go("start", KEY, "build")).code).toBe(0);
    expect(w.births.at(-1)!.key).not.toBe(p!.request);
    said.push([freed]);
  }
  expect(said[0]).toEqual(said[1]!);
});

test("a first try that fails before the create frees its place, and so does a retry once the daemon says none was made", async () => {
  for (const by of BY) {
    const w = world(), go = async (): Promise<Said> => w.same(await w[by](["doer", "start", KEY, "build"]));
    w.how = "not sent";
    expect((await go()).err).toContain("paseo run failed for the doer of " + KEY);
    expect(w.places()).toEqual([]);
    w.how = "lost request";
    await go();
    const [p] = w.places();
    w.creations.set(p!.request, { phase: "failed", agentId: null, error: "refused", failedStage: "agent", outcomeUnknown: false });
    w.how = "not sent";
    await go();
    // the daemon's word frees it: the next start is a new one
    expect(w.places()).toEqual([]);
    w.mend();
    expect((await go()).code).toBe(0);
    expect(w.births.at(-1)!.key).not.toBe(p!.request);
  }
});
