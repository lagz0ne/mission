// The controller starts the first doer the human asked for with its mission (mission/mediator-2 doer-reconcile, slice 2):
// once, whatever is lost on the way, and it tells the lead once. No app and no browser take part.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCli } from "../server/core/cli.ts";
import { loadConfig } from "../server/core/config.ts";
import { launchStore } from "../server/core/launch-store.ts";
import { flock } from "../server/core/lock.ts";
import type { PaseoPort } from "../server/core/port.ts";
import { portOn } from "../server/daemon-port.ts";
import { keepFirstDoers } from "../server/first-doer.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import { firstDoer } from "../shared/first-doer.ts";
import { BeforeCreate, OldHost } from "../shared/home-launch.ts";
import { fakePort, type FakeState, loadState } from "./fake-paseo.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
type Place = "home" | "srv";
const BOTH: Place[] = ["home", "srv"], KEY = "proj/one", LEAD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** One machine and one linked host, with a mission whose first doer is asked for; its lead is at place. */
async function world(place: Place = "home", o: { ask?: string[]; lead?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "first-keeper-"));
  roots.push(dir);
  const proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), files = { home: join(dir, "home.json"), srv: join(dir, "srv.json") };
  for (const d of [join(proj, "docs", "handoff"), join(ledgers, "proj"), join(dir, "ph", "agents", "w")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: ledgers, paseoHome: join(dir, "ph"), worktrees: { proj: false }, lead: "claude/opus", thinking: "high" }));
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") }), empty: FakeState = { agents: [], workspaces: [], schedules: [], seq: 0, calls: [] };
  for (const f of Object.values(files)) writeFileSync(f, JSON.stringify(empty));
  const seen = new Set<string>(), creations: Record<string, any> = {}, said: string[] = [];
  const w = {
    dir, proj, ledgers, cfg, files, said, seen, creations, now: Date.parse("2026-12-24T09:00:00Z"), listed: true, down: "", opened: 0,
    providers: ["claude", "codex"], full: "", over: { home: {}, srv: {} } as Record<Place, Partial<PaseoPort>>,
    port: (at: Place): PaseoPort => ({
      ...fakePort(files[at], w.now), serverId: async () => (at === "home" ? "srv-home" : "srv"), providers: async () => w.providers, providerBases: async () => ({}),
      usage: async () => w.providers.map((id) => ({ id, status: "available", error: "", windows: [{ id: "5h", usedPct: id === w.full ? 100 : 10, resetsAt: "" }] })),
      creation: async (key) => creations[key] ?? null,
      messageSeen: async (_, id) => seen.has(id),
      ...w.over[at],
    }),
    ports: async () => { w.opened++; return { listed: w.listed, close: async () => {}, ports: [
      { name: "home", id: "home", port: w.port("home") }, w.down ? { name: "srv", error: w.down } : { name: "srv", id: "srv", port: w.port("srv") }] }; },
    keeper: (more: { everyMs?: number; launchMs?: number } = {}) => keepFirstDoers({ cfg: () => cfg, ports: w.ports, say: (l) => said.push(l), now: () => w.now, everyMs: 0, ...more }),
    /** a look of a controller that has just started */
    look: () => w.keeper().look(),
    file: join(ledgers, "proj", ".one.first-doer"),
    record: () => JSON.parse(readFileSync(w.file, "utf8")),
    calls: (at: Place, op: string) => loadState(files[at]).calls.filter((c) => c.op === op),
    runs: () => BOTH.flatMap((at) => w.calls(at, "run")).filter((c) => c.labels.role === "doer"),
    notes: () => BOTH.flatMap((at) => w.calls(at, "send")),
    agents: (at: Place) => loadState(files[at]).agents,
    set: (at: Place, f: (s: FakeState) => void) => { const s = loadState(files[at]); f(s); writeFileSync(files[at], JSON.stringify(s)); },
    ledger: () => { try { return readFileSync(join(ledgers, "proj", "one.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } },
    cli: (argv: string[], id = "") => runCli(argv, { cfg, agentId: id, tty: id === "", cwd: proj, now: () => w.now, paseo: async () => w.port("home"), check: async () => ({ rc: 0, out: "" }), controllerVersion: () => 1 }),
    status: async () => JSON.parse((await w.cli(["doer", "status", KEY, "--json"])).stdout),
    first: () => firstDoer(launchStore, ledgers, { p: "proj", s: "one" }, (l) => { throw new Error(l); }),
  };
  if (o.lead === false) return w;
  if (place === "home") {
    const r = await w.cli(["new", KEY, "make it", "--first-doer", "v1", ...(o.ask ?? [])]);
    expect({ code: r.code, id: w.agents("home").length }).toEqual({ code: 0, id: 1 });
  } else {
    // as mission new --host leaves it: the lead there, its token here, its workspace tagged, the host in the ledger
    const at = new Date(w.now).toISOString();
    w.set("srv", (s) => {
      s.workspaces.push({ id: "ws1", name: "m", dir: "/there/proj", createdAt: at, background: false, archivedAt: null, metadata: { "mission.onHost": KEY, "mission.host": "srv" } });
      s.agents.push({ id: LEAD, title: null, status: "running", labels: { project: "proj", mission: "one", role: "lead", gen: "1" }, metadata: { mission: { key: KEY, project: "proj", slug: "one", gen: "1", prev: "", workspace: "ws1" } },
        workspaceId: "ws1", cwd: "/there/proj", createdAt: at, background: false, archivedAt: null, provider: "codex", model: "gpt" });
    });
    tokenStore(leadTokensFile(ledgers)).mint({ agentId: LEAD, mission: KEY, serverId: "srv", name: "srv" });
    writeFileSync(join(ledgers, "proj", "one.jsonl"), JSON.stringify({ t: at, by: "human", stream: "-", kind: "step", text: "host: srv (main folder /there/proj there; gen 1)" }) + "\n");
    w.first().ask("make it", { model: null, effort: null, mode: null }, at);
    w.first().placed({ leadId: LEAD, serverId: "srv", workspaceId: "ws1" });
  }
  return w;
}
const lead = (w: Awaited<ReturnType<typeof world>>, at: Place) => w.agents(at).find((a) => a.labels.role === "lead")!;

for (const place of BOTH) {
  test(`${place}: one doer beside its lead, its ids on disk before the call, then one notice; a restart starts and says nothing more`, async () => {
    const w = await world(place), real = w.port(place).run, boss = lead(w, place);
    let before: any;
    w.over[place] = { run: async (r) => { before = w.record(); return real(r); } };
    const k = w.keeper();
    await k.look();
    const [run] = w.runs(), s = await w.status(), id = s.doerId;
    expect(before).toMatchObject({ state: "pending", attempts: [{ agentId: run!.birth.agentId, serverId: place === "home" ? "srv-home" : "srv", workspaceId: boss.workspaceId, end: null }] });
    expect(run!.birth).toEqual({ agentId: id, key: before.attempts[0].id, metadata: { mission: { key: KEY, project: "proj", slug: "one", role: "doer", by: boss.id, workspace: boss.workspaceId } } });
    expect(run).toMatchObject({ workspace: boss.workspaceId, title: "d: proj/one", thinking: "high", ...(place === "home" ? { provider: "claude/opus", mode: "auto" } : { provider: "codex/gpt", mode: "auto-review" }),
      labels: { project: "proj", mission: "one", role: "doer", ...(place === "srv" ? { "paseo.parent-agent-id": LEAD } : {}) } });
    expect(run!.prompt).toStartWith("You are the doer.");
    expect(run!.prompt).toEndWith('The goal of proj/one: "make it". Your lead writes the mission page first, at the top of docs/handoff/one.md. Do not change files until your lead sends you the first leg.');
    expect(s).toMatchObject({ state: "confirmed", reason: null, leadId: boss.id, workspaceId: boss.workspaceId, serverId: place === "home" ? "srv-home" : "srv", notified: true, stale: false });
    expect(w.agents(place).map((a) => a.id)).toEqual([boss.id, id]);
    expect(w.notes()).toEqual([{ op: "send", to: boss.id, steer: false, from: "", messageId: w.record().noticeId,
      text: `The human started a doer for this mission: ${id}. Work as mediator: write Doer on the page, and send the doer its first leg when the page is ready.` }]);
    expect(w.ledger().filter((l) => String(l.text).startsWith("decided: doer ")).map((l) => l.text)).toEqual([`decided: doer ${id} start: model ${run!.provider}, effort high, mode ${run!.mode}: asked by the human with the mission`]);
    await k.look();
    await w.look();
    expect([w.runs().length, w.notes().length]).toEqual([1, 1]);
  });

  test(`${place}: a lost reply never starts a second one: a listing that comes late confirms the same doer, told once`, async () => {
    const w = await world(place), real = w.port(place).run;
    let late = (): unknown => undefined, sent = 0;
    w.over[place] = { run: async (r) => { sent++; late = () => real(r); throw new Error("the connection closed"); } };
    for (let i = 0; i < 4; i++) { await w.look(); w.now += 60_000; }
    expect(sent).toBe(1);
    expect(await w.status()).toMatchObject({ state: "pending", reason: { code: "launch_unknown" }, doerId: null, notified: false });
    expect((await w.cli(["doer", "start", KEY, "brief"])).code).toBe(1);
    await late();
    await w.look();
    await w.look();
    expect(await w.status()).toMatchObject({ state: "confirmed", reason: null, doerId: w.record().attempts[0].agentId, notified: true });
    expect([sent, w.runs().length, w.notes().length]).toEqual([1, 1, 1]);
  });
}

test("a reply lost after the daemon made the doer is confirmed from the listing in the same look", async () => {
  const w = await world(), real = w.port("home").run;
  w.over.home = { run: async (r) => { await real(r); throw new Error("the connection closed"); } };
  await w.look();
  expect(await w.status()).toMatchObject({ state: "confirmed", notified: true });
  expect(w.runs().length).toBe(1);
});

test("a controller that ends after its intent, and a call that never answers, leave the launch uncertain: nothing repeats it", async () => {
  const w = await world();
  let sent = 0;
  w.over.home = { run: () => { sent++; return new Promise(() => {}); } };
  await w.keeper({ launchMs: 20 }).look();
  w.over.home = {};
  await w.look();
  expect(sent).toBe(1);
  expect(w.runs()).toEqual([]);
  expect(await w.status()).toMatchObject({ state: "pending", reason: { code: "launch_unknown" } });
});

test("two controllers, two looks and a start by hand at once: one doer, one notice", async () => {
  const w = await world(), k = w.keeper(), real = w.port("home").run;
  w.over.home = { run: async (r) => { await Bun.sleep(50); return real(r); } };
  await Promise.all([k.look(), k.look(), w.look(), w.look(), w.cli(["doer", "start", KEY, "brief", "--why", "by the human, in the app"]), w.cli(["doer", "start", KEY, "brief"], lead(w, "home").id)]);
  await w.look();
  expect([w.runs().length, w.notes().length]).toEqual([1, 1]);
  expect((await w.status()).state).toBe("confirmed");
});

test("the notice is tried again alone, with its one id, and not after the daemon shows it", async () => {
  const w = await world(), tries: string[] = [];
  w.over.home = { send: async (_, __, how) => { tries.push(how.messageId ?? ""); throw new Error("the connection closed"); } };
  await w.look();
  await w.look();
  expect(await w.status()).toMatchObject({ state: "confirmed", notified: false });
  const id = w.record().noticeId;
  expect(tries).toEqual([id, id]);
  w.over.home = { send: async (_, __, how) => { tries.push(how.messageId ?? ""); return { deliveryStatus: "rejected" }; } };
  await w.look();
  expect((await w.status()).notified).toBe(false);
  w.seen.add(id);
  await w.look();
  await w.look();
  expect((await w.status()).notified).toBe(true);
  expect(tries).toEqual([id, id, id]);
  expect(w.runs().length).toBe(1);
});

test("what cannot start is blocked with its reason and no doer; it waits for the human", async () => {
  const other = { title: null, status: "idle", metadata: {}, cwd: "/x", createdAt: "2026-12-24T08:00:00Z", background: false, archivedAt: null };
  const cases: [string, string[], (w: Awaited<ReturnType<typeof world>>) => void][] = [
    ["slot_full", [], (w) => w.set("home", (s) => { s.agents.push({ ...other, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", workspaceId: "x", labels: { project: "proj", mission: "one", role: "doer" } }); })],
    ["permission_refused", ["--doer-mode", "acceptEdits"], (w) => { w.cfg.doerModes = ["auto"]; }],
    ["account_out", ["--doer-model", "gone/model"], () => {}],
    ["account_out", [], (w) => { w.full = "claude"; }],
    ["place_unsupported", [], (w) => { w.over.home = { run: async () => { throw new OldHost("this host's Paseo cannot start a doer once"); } }; }],
    ["launch_refused", [], (w) => { w.over.home = { run: async () => { throw new BeforeCreate("no such workspace"); } }; }],
    // the daemon's own final word that it made none
    ["launch_refused", [], (w) => { w.over.home = { run: async (r) => { w.creations[r.birth!.key] = { phase: "failed", failedStage: "agent", outcomeUnknown: false, agentId: r.birth!.agentId, error: "no such model" }; throw new Error("no such model"); } }; }],
  ];
  for (const [code, ask, change] of cases) {
    const w = await world("home", { ask });
    change(w);
    await w.look();
    const s = await w.status();
    expect({ state: s.state, code: s.reason?.code, doer: s.doerId, runs: w.runs().length, open: w.record().attempts.filter((a: any) => a.end === null).length }, code).toEqual({ state: "blocked", code, doer: null, runs: 0, open: 0 });
    w.over.home = {};
    await w.look();
    expect([w.runs().length, w.notes().length, (await w.status()).revision], code).toEqual([0, 0, s.revision]);
    expect((await w.cli(["doer", "start", KEY, "brief"])).stderr).toContain("the first doer of proj/one is blocked");
  }
});

test("a failure the daemon does not call final, or after the agent was there, stays uncertain", async () => {
  for (const said of [{ phase: "failed", failedStage: "agent", outcomeUnknown: true }, { phase: "failed", failedStage: "prompt" }, { phase: "accepted" }, { phase: "completed" }]) {
    const w = await world();
    w.over.home = { run: async (r) => { w.creations[r.birth!.key] = { ...said, agentId: r.birth!.agentId, error: null }; throw new Error("lost"); } };
    await w.look();
    expect(await w.status(), JSON.stringify(said)).toMatchObject({ state: "pending", reason: { code: "launch_unknown" } });
  }
});

test("no lead that is surely the mission's: nothing starts, and it goes on once there is one", async () => {
  const cases: [Place, (w: Awaited<ReturnType<typeof world>>) => () => void][] = [
    ["home", (w) => { w.set("home", (s) => { s.agents.push({ ...s.agents[0]!, id: LEAD }); }); return () => w.set("home", (s) => { s.agents.pop(); }); }],
    ["home", (w) => { w.listed = false; return () => { w.listed = true; }; }],
    ["srv", (w) => { w.down = "no answer in 20 s"; return () => { w.down = ""; }; }],
    ["srv", (w) => { const t = tokenStore(leadTokensFile(w.ledgers)); t.hold(() => true); return () => { t.release(() => true); }; }],
    ["home", (w) => { const tag = w.agents("home")[0]!.metadata; w.set("home", (s) => { s.agents[0]!.metadata = { mission: { ...tag.mission, workspace: "other" } }; }); return () => w.set("home", (s) => { s.agents[0]!.metadata = tag; }); }],
  ];
  for (const [place, change] of cases) {
    const w = await world(place), back = change(w);
    await w.look();
    expect([w.runs().length, (await w.status()).reason?.code], String(change)).toEqual([0, "lead_unconfirmed"]);
    back();
    await w.look();
    expect([w.runs().length, w.notes().length, (await w.status()).state], String(change)).toEqual([1, 1, "confirmed"]);
  }
});

test("while mission new holds the mission the controller waits; a lead whose reply was lost is found by its launch", async () => {
  const w = await world("home", { lead: false }), real = w.port("home").run;
  w.over.home = { run: async (r) => { if (r.labels.role === "lead") { await w.look(); await real(r); throw new Error("the connection closed"); } return real(r); } };
  expect((await w.cli(["new", KEY, "make it", "--first-doer", "v1"])).code).toBe(1);
  expect([w.runs().length, w.record().revision, w.record().leadId]).toEqual([0, 1, null]);
  await w.look();
  await w.look();
  expect(await w.status()).toMatchObject({ state: "confirmed", leadId: lead(w, "home").id, notified: true });
  expect([w.runs().length, w.notes().length, w.calls("home", "run").length]).toEqual([1, 1, 2]);
});

test("a held mission lock is left alone, and with no request no daemon is asked", async () => {
  const w = await world(), free = await flock(join(w.ledgers, "proj", ".one.lock"), 0, () => { throw new Error("busy"); });
  await w.look();
  expect([w.runs().length, (await w.status()).reason]).toEqual([0, null]);
  await free();
  const none = await world("home", { lead: false });
  await none.look();
  expect(none.opened).toBe(0);
});

test("the controller's own clock does all of it: no command, no app, no browser", async () => {
  const w = await world(), k = w.keeper({ everyMs: 10 });
  for (let i = 0; i < 200 && !w.record().notified; i++) await Bun.sleep(10);
  await k.close();
  expect([w.record().state, w.record().notified, w.runs().length, w.notes().length]).toEqual(["confirmed", true, 1, 1]);
});

test("the daemon port sends the doer's own id, key and tag, refuses an old host before the call, and reads a creation", async () => {
  const asked: any[] = [], features = { creationLifecycle: true, entityMetadata: true } as Record<string, boolean>;
  const client = {
    getLastServerInfoMessage: () => ({ features }), fetchWorkspaces: async () => ({ entries: [{ id: "w", workspaceDirectory: "/w" }] }),
    createAgent: async (r: any) => { asked.push(r); return { id: r.agentId }; },
    sendCorrelatedSessionRequest: async (r: any) => { asked.push(r); return { snapshot: { phase: "accepted", agentId: "a", error: null, extra: 1 }, error: null }; },
  };
  const P = portOn(client), birth = { agentId: "a", key: "k", metadata: { mission: { key: KEY } } }, run = { workspace: "w", provider: "claude/opus", title: "t", labels: { role: "doer" }, prompt: "p", birth };
  expect(await P.run(run)).toBe("a");
  expect(asked.pop()).toMatchObject({ agentId: "a", idempotencyKey: "k", metadata: birth.metadata, workspaceId: "w" });
  expect(await P.creation!("k")).toEqual({ phase: "accepted", agentId: "a", error: null, failedStage: null, outcomeUnknown: false });
  expect(asked.pop()).toMatchObject({ message: { type: "creation.subscribe.request", kind: "agent", idempotencyKey: "k" }, responseType: "creation.subscribe.response" });
  features.entityMetadata = false;
  await expect(P.run(run)).rejects.toBeInstanceOf(OldHost);
  expect(asked).toEqual([]);
});
