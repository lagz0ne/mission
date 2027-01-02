// The controller starts the first doer the human asked for with its mission (mission/mediator-2 doer-reconcile, slice 2):
// once, whatever is lost on the way, and it tells the lead once. No app and no browser take part.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { type Opener, paseoLink } from "../cmds/link.ts";
import { accountMemory } from "../server/account-memory.ts";
import { runCli } from "../server/core/cli.ts";
import { loadConfig } from "../server/core/config.ts";
import { launchStore } from "../server/core/launch-store.ts";
import { flock } from "../server/core/lock.ts";
import type { PaseoPort } from "../server/core/port.ts";
import { portOn } from "../server/daemon-port.ts";
import { disk } from "../server/disk.ts";
import { keepFirstDoers } from "../server/first-doer.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import { firstDoer } from "../shared/first-doer.ts";
import { BeforeCreate, OldHost } from "../shared/home-launch.ts";
import type { Limit } from "../src/mission/accounts.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission as missionApp } from "../src/mission/index.ts";
import type { Host } from "../src/mission/types.ts";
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
    dir, proj, ledgers, cfg, files, said, seen, creations, now: Date.parse("2026-12-24T09:00:00Z"), listed: true, down: "", opened: 0, version: 1 as number | undefined,
    providers: ["claude", "codex"], full: "", scoped: "", live: null as null | { id: string; usedPct: number; resetsAt: string }[], models: [] as Limit[], kept: [] as Limit[], over: { home: {}, srv: {} } as Record<Place, Partial<PaseoPort>>,
    port: (at: Place): PaseoPort => ({
      ...fakePort(files[at], w.now), serverId: async () => (at === "home" ? "srv-home" : "srv"), providers: async () => w.providers, providerBases: async () => ({}),
      // each login lists what these cases run: a doer that takes its lead's login is asked (shared/start-gate.ts)
      moveModels: async () => ["opus", "gpt", "any", "claude-fable-5-2", "claude-opus-5-6"].map((id) => ({ id, names: [], efforts: [] })),
      usage: async () => w.providers.map((id) => ({ id, status: "available", error: "", windows: w.live ?? [{ id: "5h", usedPct: id === w.full ? 100 : 10, resetsAt: "" }, ...(w.scoped ? [{ id: w.scoped, usedPct: 100, resetsAt: "" }] : [])] })),
      creation: async (key) => creations[key] ?? null,
      messageSeen: async (_, id) => seen.has(id),
      ...w.over[at],
    }),
    ports: async () => { w.opened++; return { listed: w.listed, close: async () => {}, ports: [
      { name: "home", id: "home", port: w.port("home") }, w.down ? { name: "srv", error: w.down } : { name: "srv", id: "srv", port: w.port("srv") }] }; },
    keeper: (more: { everyMs?: number; launchMs?: number; full?: Parameters<typeof keepFirstDoers>[0]["full"] } = {}) => keepFirstDoers({ cfg: () => cfg, ports: w.ports, models: (host) => (host === "home" ? w.models : []), full: (host) => (host === "home" ? w.kept : []), say: (l) => said.push(l), now: () => w.now, everyMs: 0, ...more }),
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
    cli: (argv: string[], id = "") => runCli(argv, { cfg, agentId: id, tty: id === "", cwd: proj, now: () => w.now, paseo: async () => w.port("home"), check: async () => ({ rc: 0, out: "" }), controllerVersion: () => w.version }),
    status: async () => JSON.parse((await w.cli(["doer", "status", KEY, "--json"])).stdout),
    /** a human's move as the app sends it, on what status says now (or on an older status) */
    move: async (sub: string, o: { on?: any; id?: string; risk?: boolean } = {}) => {
      const s = o.on ?? await w.status();
      return w.cli(["doer", sub, KEY, "--request", s.requestId, "--revision", String(s.revision), ...(sub === "release" && o.risk !== false ? ["--accept-late-risk"] : []), "--json"], o.id ?? "");
    },
    can: async () => { const s = await w.status(); return [s.canRetry, s.canCancel, s.canRelease, s.stale]; },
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

test("a far lead gets no first doer of a profile of the login layer, and no other account takes it", async () => {
  const w = await world("srv"), file = join(w.dir, "config.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), roleStarts: { missions: { [KEY]: { doer: { model: "layer-trial/gpt" } } } } }));
  Object.assign(w.cfg, loadConfig({ HOME: w.dir, MISSION_CONFIG: file }));
  await w.look();
  expect(await w.status()).toMatchObject({ state: "blocked", reason: { code: "account_out", message: "layer-trial takes no doer of proj/one now: the lead of the mission runs on another host, and a profile starts only on this machine for now. No doer was started" } });
  expect(w.runs()).toEqual([]);
});

for (const place of BOTH) {
  test(`${place}: one doer beside its lead, its ids on disk before the call, then one notice; a restart starts and says nothing more`, async () => {
    const w = await world(place), real = w.port(place).run, boss = lead(w, place);
    let before: any;
    w.over[place] = { run: async (r) => { before = w.record(); return real(r); } };
    const k = w.keeper();
    await k.look();
    const [run] = w.runs(), s = await w.status(), id = s.doerId;
    expect(before).toMatchObject({ state: "pending", attempts: [{ agentId: run!.birth.agentId, serverId: place === "home" ? "srv-home" : "srv", workspaceId: boss.workspaceId, end: null }] });
    expect(run!.birth).toEqual({ agentId: id, key: before.attempts[0].id, metadata: { mission: { key: KEY, project: "proj", slug: "one", role: "doer", by: boss.id, workspace: boss.workspaceId, place: true } } });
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

for (const place of BOTH)
  test(`${place}: the place the controller writes for its doer is the one the command writes: the command keeps it, finds it and frees it`, async () => {
    const w = await world(place), boss = lead(w, place), book = join(w.ledgers, "proj", ".one.crew");
    const places = () => (existsSync(book) ? JSON.parse(readFileSync(book, "utf8")).places : []);
    // a lead at home is known by its record in Paseo's home
    if (place === "home") writeFileSync(join(w.dir, "ph", "agents", "w", boss.id + ".json"), JSON.stringify({ id: boss.id, labels: boss.labels, metadata: boss.metadata, createdAt: boss.createdAt, archivedAt: null }));
    /** the mission command as this lead's mission tool calls it */
    const command = async (argv: string[]): Promise<{ code: number; text: string }> => {
      let text = "";
      const said = (t: string): void => { text += t + "\n"; }, tokens = tokenStore(leadTokensFile(w.ledgers));
      const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, farLeadOf: (k: string) => { const b = tokens.has((x) => x.mission === k); return b ? { agentId: b.agentId, serverId: b.serverId, name: b.name ?? b.serverId } : null; }, out: said, say: said, err: said }) });
      const on = (x: Place): PaseoPort => ({ ...w.port(x), startsOnce: async () => true, cancelAgent: async () => {} }), port: PaseoPort = { ...on("home"), host: async () => on("srv") };
      const P = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
      const a = missionApp({ cfg: { ...w.cfg, cacheDir: join(w.dir, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: P }) });
      const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), a] }).ready;
      try { return { code: Number(await live.run(a.main, { input: { argv, agentId: boss.id, taskActor: "", cwd: w.proj, tty: false, tool: true, ...(place === "srv" ? { remote: { mission: KEY, host: "srv", name: "srv" } } : {}) } })), text }; } finally { await live.close(); }
    };
    await w.look();
    const [by] = places();
    expect([places().length, by.agentId, by.state]).toEqual([1, (await w.status()).doerId, "live"]);
    // the command looks at each place first; one that is written for another daemon it would give free here
    const no = await command(["doer", "start", KEY, "more"]);
    expect(no.code).not.toBe(0);
    expect(no.text).toContain(by.agentId.slice(0, 7));
    expect(places()).toEqual([by]);
    expect(await command(["doer", "stop", KEY, "done"])).toMatchObject({ code: 0 });
    expect(places()).toEqual([]);
    expect((await command(["doer", "start", KEY, "more"])).code).toBe(0);
    const [own] = places();
    expect(own.agentId).not.toBe(by.agentId);
    const of = (p: any) => [p.serverId, p.dir, p.branch, p.state, p.how];
    expect(of(own)).toEqual(of(by));
    expect(own.serverId).toBe(place === "home" ? "" : "srv");
  });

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

test("probe, the first doer keeps the allowed plan mode: no start in review, and the refusal is its reason", async () => {
  const w = await world("srv");
  Object.assign(w.cfg, { doerMode: "plan", doerModes: ["auto", "plan", "auto-review"] });
  await w.look();
  const s = await w.status();
  expect([s.state, s.reason?.code, w.runs().length]).toEqual(["blocked", "launch_refused", 0]);
  expect(s.reason.message).toContain("that mode gives more rights than plan");
});

test("what cannot start is blocked with its reason and no doer; it waits for the human", async () => {
  const other = { title: null, status: "idle", metadata: {}, cwd: "/x", createdAt: "2026-12-24T08:00:00Z", background: false, archivedAt: null };
  const cases: [string, string[], (w: Awaited<ReturnType<typeof world>>) => void][] = [
    ["slot_full", [], (w) => w.set("home", (s) => { s.agents.push({ ...other, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", workspaceId: "x", labels: { project: "proj", mission: "one", role: "doer" }, metadata: { mission: { key: KEY, role: "doer" } } }); })],
    ["permission_refused", ["--doer-mode", "acceptEdits"], (w) => { w.cfg.doerModes = ["auto"]; }],
    ["account_out", ["--doer-model", "gone/model"], () => {}],
    ["account_out", [], (w) => { w.full = "claude"; }],
    // its model is at its limit there, by the weekly window or by the controller's memory
    ["account_out", ["--doer-model", "claude/claude-fable-5-2"], (w) => { w.scoped = "weekly_model_fable"; }],
    // which model it will be is not known: any full window of a model counts, and one of a family we do not know for all
    ["account_out", ["--doer-model", "claude"], (w) => { w.scoped = "weekly_model_opus"; }],
    ["account_out", ["--doer-model", "claude/claude-opus-5-6"], (w) => { w.scoped = "weekly_model_omelette"; }],
    ["account_out", ["--doer-model", "claude/claude-fable-5-2"], (w) => { w.models = [{ id: "claude", model: "fable", until: w.now + 3_600_000 }]; }],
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
    expect([s.canRetry, s.canCancel, s.canRelease], code).toEqual([true, true, false]);
    w.over.home = {};
    await w.look();
    expect([w.runs().length, w.notes().length, (await w.status()).revision], code).toEqual([0, 0, s.revision]);
    // a click goes at once: what surely made nothing needs no other look
    expect(await w.can(), code).toEqual([true, true, false, false]);
    expect((await w.cli(["doer", "start", KEY, "brief"])).stderr).toContain("the first doer of proj/one is blocked");
  }
});

test("the first doer takes the config's own effort and mode of a doer; what the human asked for goes first; a word that is not used is said", async () => {
  type W = Awaited<ReturnType<typeof world>>;
  const cap = "the config's doerMode plan is above the doer cap (auto, acceptEdits, auto-review): not used", kind = "the config's doerThinking and doerMode are for accounts of the same kind as claude; codex, where the doer starts, is not known to be one: not used";
  const cases: [Place, string[], (w: W) => void, unknown[], string][] = [
    ["home", [], (w) => Object.assign(w.cfg, { doerThinking: "low", doerMode: "acceptEdits" }), ["claude/opus", "acceptEdits", "low"], ""],
    ["home", ["--doer-mode", "auto", "--doer-effort", "max"], (w) => Object.assign(w.cfg, { doerThinking: "low", doerMode: "acceptEdits" }), ["claude/opus", "auto", "max"], ""],
    ["srv", [], (w) => Object.assign(w.cfg, { doer: "work/any", doerThinking: "low", doerMode: "auto" }), ["codex/gpt", "auto-review", "low"], ""],
  ];
  for (const [place, ask, change, want, said] of cases) {
    const w = await world(place, { ask });
    change(w);
    // what an account is built on is asked at home for the config's doer, and on the lead's host for the one that starts
    w.over.home = { ...w.over.home, providerBases: async () => ({ work: "codex" }) };
    w.over.srv = { ...w.over.srv, providerBases: async () => ({ work: "claude" }) };
    await w.look();
    const [run] = w.runs();
    expect([run?.provider, run?.mode, run?.thinking], JSON.stringify([place, ask, want])).toEqual(want);
    const id = (await w.status()).doerId, line = w.ledger().map((l) => String(l.text)).find((l) => l.startsWith("decided: doer "));
    expect(line).toBe(`decided: doer ${id} start: model ${want[0]}, effort ${want[2]}, mode ${want[1]}: asked by the human with the mission${said ? "; " + said : ""}`);
    expect(w.said.filter((l) => l.includes("the config's doer"))).toEqual(said ? [`first doer: ${KEY}: ${said}`] : []);
  }
  // a word that is not used, and what would run instead gives more: no doer, and both are said
  const wider: [Place, string[], object, string, string][] = [
    ["home", [], { doerMode: "plan" }, "plan", cap],
    ["home", ["--doer-model", "codex/gpt"], { doerThinking: "low", doerMode: "acceptEdits" }, "acceptEdits", kind],
    // its lead there is on codex: the words are for the kind of the config's doer
    ["srv", [], { doerThinking: "low", doerMode: "acceptEdits" }, "acceptEdits", kind],
  ];
  for (const [place, ask, words, mode, said] of wider) {
    const w = await world(place, { ask });
    Object.assign(w.cfg, words);
    await w.look();
    const s = await w.status();
    expect([w.runs().length, s.state, s.reason?.message.includes("gives more rights than " + mode)], said).toEqual([0, "blocked", true]);
    expect(w.said.filter((l) => l.includes(said))).toEqual([`first doer: ${KEY}: ${said}`]);
  }
});

test("the first doer on a host whose accounts do not read: not known to be of the doer's kind, so the config's words are not used", async () => {
  const w = await world("srv");
  Object.assign(w.cfg, { doer: "work/any", doerThinking: "low", doerMode: "acceptEdits" });
  w.set("srv", (s) => { Object.assign(s.agents[0]!, { provider: "work" }); });
  w.providers = ["claude", "codex", "work"];
  w.over.home = { providerBases: async () => ({ work: "claude" }) };
  w.over.srv = { providerBases: async () => { throw new Error("offline"); } };
  await w.look();
  // its mode is asked with the same read: it waits, and takes nothing from home's list
  expect([w.runs().length, w.said.filter((l) => l.includes("the config's doer")).length]).toEqual([0, 0]);
  w.cfg.doerModes = ["acceptEdits", "auto"];
  w.now += 60_000;
  await w.look();
  expect(w.runs().map((r) => [r.provider, r.mode, r.thinking])).toEqual([["work/gpt", "acceptEdits", "high"]]);
  expect(w.said.filter((l) => l.includes("the config's doer"))).toEqual([`first doer: ${KEY}: the config's doerThinking and doerMode are for accounts of the same kind as work; work, where the doer starts, is not known to be one: not used`]);
});

test("an agent that has only a doer's labels takes no place, so the first doer comes; one that the page names has it (crew-door)", async () => {
  const labels = { project: "proj", mission: "one", role: "doer" }, id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  for (const named of [false, true]) {
    const w = await world();
    w.set("home", (s) => { s.agents.push({ title: null, status: "idle", metadata: {}, cwd: "/x", createdAt: "2026-12-24T08:00:00Z", background: false, archivedAt: null, id, workspaceId: "x", labels }); });
    if (named) writeFileSync(join(w.proj, "docs", "handoff", "one.md"), `# one\n\nDoer: ${id} (2026-12-24)\n`);
    await w.look();
    expect([named, w.runs().length, (await w.status()).reason?.code ?? null]).toEqual(named ? [true, 0, "slot_full"] : [false, 1, null]);
  }
});

test("a place from before the crew door that its agent has for its labels alone does not hold up the first doer; one of an adopt does", async () => {
  const labels = { project: "proj", mission: "one", role: "doer" }, id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  for (const how of ["old", "adopt"]) {
    const w = await world();
    w.set("home", (s) => { s.agents.push({ title: null, status: "idle", metadata: {}, cwd: "/x", createdAt: "2026-12-24T08:00:00Z", background: false, archivedAt: null, id, workspaceId: "x", labels }); });
    writeFileSync(join(w.ledgers, "proj", ".one.crew"), JSON.stringify({ version: 1, mission: KEY, places: [{ request: id, agentId: id, state: "live", serverId: "", workspaceId: "x", dir: "", branch: "", reason: "", how, by: "", at: "2026-12-24T08:00:00Z" }] }));
    await w.look();
    expect([how, w.runs().length, (await w.status()).reason?.code ?? null]).toEqual(how === "old" ? ["old", 1, null] : ["adopt", 0, "slot_full"]);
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
    ["home", (w) => { w.set("home", (s) => { s.agents[0]!.archivedAt = "2026-12-24T09:00:00Z"; s.agents.push({ ...s.agents[0]!, id: LEAD, archivedAt: null }); }); return () => w.set("home", (s) => { s.agents.pop(); s.agents[0]!.archivedAt = null; }); }],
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

/** A first launch whose answer was lost; late() lets its doer appear after all. */
async function lostWorld(place: Place = "home") {
  const w = await world(place), real = w.port(place).run, l = { sent: 0, late: async (): Promise<unknown> => undefined };
  w.over[place] = { run: async (r) => { if (l.sent++ === 0) { l.late = () => real(r); throw new Error("the connection closed"); } return real(r); } };
  await w.look();
  return { w, l };
}
const NO = [false, false, false, false];

for (const place of BOTH) {
  test(`${place}: a lost launch may be released after 90 s on a full look, never launches by itself, and a retry starts one`, async () => {
    const { w, l } = await lostWorld(place);
    for (const s of [30, 59]) { w.now += s * 1000; await w.look(); expect(await w.can()).toEqual(NO); }
    expect((await w.move("release")).stderr).toContain("release of the first doer of proj/one is refused: its launch is less than 90 s old");
    w.now += 5_000;
    expect(await w.can()).toEqual([false, false, true, false]);
    const before = await w.status(), bare = await w.move("release", { risk: false });
    expect(bare).toMatchObject({ code: 1, stdout: "", stderr: "mission: The original doer could still appear. Releasing may create a duplicate if you retry. To go on, add --accept-late-risk\n" });
    for (const sub of ["retry", "cancel"]) expect((await w.move(sub)).code, sub).toBe(1);
    expect((await w.move("release", { id: before.leadId })).code).toBe(1);
    expect(await w.status()).toEqual(before);
    const did = await w.move("release"), s = await w.status();
    expect(did.code).toBe(0);
    expect(JSON.parse(did.stdout)).toEqual(s);
    expect(s).toMatchObject({ state: "blocked", reason: { code: "released_unknown" }, canRetry: true, canCancel: false, canRelease: false, revision: before.revision + 1, requestId: before.requestId });
    // the same click again does nothing, and no look launches
    expect((await w.move("release", { on: before })).code).toBe(1);
    for (let i = 0; i < 3; i++) { w.now += 60_000; await w.look(); }
    expect([l.sent, (await w.status()).revision]).toEqual([1, s.revision]);
    expect((await w.move("retry")).code).toBe(0);
    expect((await w.move("retry", { on: s })).stderr).toContain("it changed since");
    expect(l.sent).toBe(1);
    await w.look();
    await w.look();
    const [old, again] = w.record().attempts;
    expect(await w.status()).toMatchObject({ state: "confirmed", doerId: again.agentId, notified: true });
    expect([l.sent, w.runs().length, w.notes().length, old.end]).toEqual([2, 1, 1, "released"]);
    expect(w.ledger().filter((x) => String(x.text).startsWith("decided: first doer ")).map((x) => x.text)).toEqual([
      `decided: first doer release: request ${s.requestId}, with the risk that its first launch still makes a doer: by the human`, `decided: first doer retry: request ${s.requestId}: by the human`]);
  });

  test(`${place}: the released doer that comes before the retry, or before its launch, is the one doer`, async () => {
    for (const retried of [false, true]) {
      const { w, l } = await lostWorld(place);
      w.now += 91_000;
      await w.look();
      await w.move("release");
      if (retried) await w.move("retry");
      await l.late();
      // a retry sees the doers of this machine itself; one on a host is found by the look before the launch
      if (!retried && place === "home") expect((await w.move("retry")).stderr).toContain("is there");
      await w.look();
      await w.look();
      expect(await w.status()).toMatchObject({ state: "confirmed", doerId: w.record().attempts[0].agentId, notified: true, reason: null });
      expect([l.sent, w.runs().length, w.notes().length]).toEqual([1, 1, 1]);
    }
  });

  test(`${place}: a late doer beside the retried one is reported, gets nothing, and the lead hears once`, async () => {
    const { w, l } = await lostWorld(place);
    w.now += 91_000;
    await w.look();
    await w.move("release");
    await w.move("retry");
    await w.look();
    await l.late();
    w.now += 60_000;
    await w.look();
    await w.look();
    const s = await w.status(), [late, doer] = w.record().attempts;
    expect(s).toMatchObject({ state: "confirmed", doerId: doer.agentId, notified: true, reason: { code: "late_doer" }, canRetry: false, canCancel: false, canRelease: false });
    expect(s.reason.message).toContain(late.agentId.slice(0, 7));
    expect([l.sent, w.notes().length, w.agents(place).filter((a) => a.archivedAt === null).length]).toEqual([2, 1, 3]);
  });
}

test("a late doer before the notice holds the notice; when the human stops one, the lead hears of the other", async () => {
  const { w, l } = await lostWorld();
  w.now += 91_000;
  await w.look();
  await w.move("release");
  await w.move("retry");
  const run = w.over.home.run!;
  w.over.home = { run, send: async () => { throw new Error("the connection closed"); } };
  await w.look();
  await l.late();
  w.over.home = { run };
  await w.look();
  expect(await w.status()).toMatchObject({ state: "confirmed", notified: false, reason: { code: "late_doer" } });
  w.over.home = { run, cancelAgent: async () => {} };
  expect((await w.cli(["doer", "stop", KEY, "--id", w.record().attempts[0].agentId])).code).toBe(0);
  await w.look();
  expect(await w.status()).toMatchObject({ state: "confirmed", notified: true, reason: null, doerId: w.record().attempts[1].agentId });
  expect(w.notes().length).toBe(1);
});

test("a launch that surely made nothing: one retry a click, or a cancel that frees the place", async () => {
  const w = await world();
  w.over.home = { run: async () => { throw new BeforeCreate("no such model"); } };
  await w.look();
  const s = await w.status();
  expect([s.canRetry, s.canCancel, s.canRelease]).toEqual([true, true, false]);
  expect((await w.move("retry", { id: s.leadId })).code).toBe(1);
  expect((await w.move("retry", { on: { ...s, requestId: "other" } })).code).toBe(1);
  // two clicks at once: one takes
  expect((await Promise.all([w.move("retry", { on: s }), w.move("retry", { on: s })])).map((r) => r.code).sort()).toEqual([0, 1]);
  await w.look();
  const again = await w.status();
  expect(again).toMatchObject({ state: "blocked", requestId: s.requestId, revision: s.revision + 2 });
  expect(w.record().attempts.map((a: any) => a.end)).toEqual(["no_create", "no_create"]);
  expect((await w.move("cancel")).code).toBe(0);
  expect(await w.status()).toMatchObject({ state: "cancelled", canRetry: false, canCancel: false, stale: false, leadId: s.leadId });
  expect((await w.move("cancel", { on: again })).code).toBe(1);
  w.over.home = {};
  await w.look();
  expect(w.runs()).toEqual([]);
  expect((await w.cli(["doer", "start", KEY, "brief"])).code).toBe(0);
  expect(lead(w, "home").archivedAt).toBeNull();
});

test("no move goes on what is old, on a host that does not answer, or while the launch may still run", async () => {
  const refused = async (w: Awaited<ReturnType<typeof world>>, name: string): Promise<void> => {
    const s = await w.status();
    expect([s.canRetry, s.canCancel, s.canRelease], name).toEqual([false, false, false]);
    for (const sub of ["retry", "cancel", "release"]) expect((await w.move(sub)).code, name + " " + sub).toBe(1);
    expect(await w.status(), name).toEqual(s);
  };
  const blocked = async () => { const w = await world(); w.over.home = { run: async () => { throw new BeforeCreate("no such model"); } }; await w.look(); return w; };
  const down = await blocked();
  down.down = "no answer in 20 s";
  await down.look();
  await refused(down, "offline");
  expect((await down.status()).stale).toBe(true);
  down.down = "";
  await down.look();
  expect((await down.status()).canRetry).toBe(true);
  const old = await blocked();
  old.now += 151_000;
  await refused(old, "old look");
  expect((await old.status()).stale).toBe(true);
  for (const phase of ["accepted", "workspace_ready", "agent_ready", "prompt_started", ""]) {
    const { w } = await lostWorld();
    w.now += 100_000;
    if (phase) w.creations[w.record().attempts[0].id] = { phase, agentId: null, error: null, failedStage: null, outcomeUnknown: false };
    else w.over.home = { creation: async () => { throw new Error("no answer"); } };
    await w.look();
    await refused(w, phase || "no word of the creation");
    // not for good
    w.now += 24 * 3_600_000;
    await w.look();
    expect((await w.status()).canRelease, phase).toBe(true);
  }
  // a doer the daemon lists stops a release, also when no look has seen it yet
  const { w, l } = await lostWorld();
  w.now += 91_000;
  await w.look();
  await l.late();
  expect((await w.move("release")).stderr).toContain("is there");
});

for (const place of BOTH) {
  test(`${place}: a request taken back while its launch is unknown holds the place until the daemon says; its doer gets no work`, async () => {
    for (const end of ["late", "none", "release"]) {
      const { w, l } = await lostWorld(place), a = w.record().attempts[0];
      w.first().stopped([], new Date(w.now).toISOString(), true);
      expect(await w.status()).toMatchObject({ state: "cancelled" });
      expect(w.first().hold(1), end).toContain("may still make a doer");
      if (end === "late") await l.late();
      if (end === "none") w.creations[a.id] = { phase: "failed", failedStage: "agent", outcomeUnknown: false, agentId: a.agentId, error: "no such model" };
      w.now += 91_000;
      await w.look();
      if (end === "release") { expect((await w.status()).canRelease).toBe(true); expect((await w.move("release")).code).toBe(0); }
      expect([w.record().state, w.record().attempts[0].end, w.first().hold(1), w.notes().length, l.sent], end).toEqual(["cancelled", end === "late" ? "late" : end === "none" ? "no_create" : "released", "", 0, 1]);
      expect(w.record().reason?.code ?? null).toBe(end === "late" ? "late_doer" : null);
    }
  });
}

test("a doer that is gone before its lead heard of it: the lead hears nothing", async () => {
  for (const how of ["stop", "archive"]) {
    const w = await world();
    w.over.home = { cancelAgent: async () => {}, send: async () => { throw new Error("the connection closed"); } };
    await w.look();
    const id = (await w.status()).doerId;
    if (how === "stop") expect((await w.cli(["doer", "stop", KEY])).code).toBe(0);
    else await w.port("home").archiveAgent(id);
    w.over.home = {};
    await w.look();
    expect(await w.status(), how).toMatchObject({ state: "cancelled", notified: false, reason: how === "stop" ? null : { code: "doer_gone" } });
    expect(w.notes(), how).toEqual([]);
    expect(w.record().attempts[0].end).toBe("stopped");
  }
});

test("a new request waits for the lost launch of the one before it, then counts its doer", async () => {
  const { w, l } = await lostWorld();
  const iso = new Date(w.now).toISOString();
  w.first().stopped([], iso, true);
  w.first().ask("again", { model: null, effort: null, mode: null }, iso);
  w.first().placed({ leadId: lead(w, "home").id, serverId: "srv-home", workspaceId: lead(w, "home").workspaceId! });
  await w.look();
  expect(await w.status()).toMatchObject({ state: "pending", reason: { code: "launch_unknown" } });
  await l.late();
  await w.look();
  await w.look();
  expect(await w.status()).toMatchObject({ state: "blocked", reason: { code: "slot_full" }, doerId: null });
  expect([l.sent, w.notes().length]).toEqual([1, 0]);
});

/** Two launches whose answers were lost, the first released, then the first one's doer comes: it is the one doer, and the
 *  second launch has no end yet. */
async function twoLost(place: Place = "home") {
  const w = await world(place), real = w.port(place).run, late: (() => Promise<unknown>)[] = [];
  w.over[place] = { run: async (r) => { if (late.length < 2) { late.push(() => real(r)); throw new Error("the connection closed"); } return real(r); }, cancelAgent: async () => {} };
  await w.look();
  w.now += 91_000;
  await w.look();
  await w.move("release");
  await w.move("retry");
  await w.look();
  await late[0]!();
  await w.look();
  await w.look();
  const [a, b] = w.record().attempts;
  expect([w.record().state, w.record().doerId, a.end, b.end, w.notes().length]).toEqual(["confirmed", a.agentId, "confirmed", null, 1]);
  return { w, late, a, b, code: async () => (await w.status()).reason?.code ?? null };
}
for (const place of BOTH) {
  test(`${place}: a lost launch beside a confirmed doer is still looked at: its doer is reported, a final no ends it, the human may release it`, async () => {
    const came = await twoLost(place);
    expect(came.w.first().hold(1)).toContain("may still make a doer");
    await came.late[1]!();
    await came.w.look();
    await came.w.look();
    expect(await came.w.status()).toMatchObject({ state: "confirmed", doerId: came.a.agentId, notified: true, reason: { code: "late_doer" } });
    expect((await came.w.status()).reason.message).toContain(came.b.agentId.slice(0, 7));
    expect([came.w.record().attempts[1].end, came.w.first().hold(1), came.w.notes().length]).toEqual(["late", "", 1]);
    // the word goes with the doer it is about
    await came.w.port(place).archiveAgent(came.b.agentId);
    came.w.now += 60_000;
    await came.w.look();
    expect([await came.code(), (await came.w.status()).stale]).toEqual([null, false]);

    const none = await twoLost(place);
    none.w.creations[none.b.id] = { phase: "failed", failedStage: "agent", outcomeUnknown: false, agentId: none.b.agentId, error: "no such model" };
    await none.w.look();
    expect([none.w.record().state, none.w.record().attempts[1].end, none.w.first().hold(1), await none.code()]).toEqual(["confirmed", "no_create", "", null]);

    const given = await twoLost(place), g = given.w;
    expect((await g.move("release")).stderr).toContain("less than 90 s old");
    g.now += 91_000;
    await g.look();
    expect(await g.can()).toEqual([false, false, true, false]);
    expect((await g.move("release", { id: (await g.status()).leadId })).code).toBe(1);
    expect(JSON.parse((await g.move("release")).stdout)).toMatchObject({ state: "confirmed", doerId: given.a.agentId, notified: true, canRelease: false });
    expect([g.record().attempts[1].end, g.first().hold(1)]).toEqual(["released", ""]);
    await given.late[1]!();
    g.now += 60_000;
    await g.look();
    expect([await given.code(), g.notes().length]).toEqual(["late_doer", 1]);
  });
}

test("a lost launch beside a confirmed doer holds nothing for good: after a rollback, and after a retire and a new mission", async () => {
  const back = (await twoLost()).w;
  back.now += 200_000;
  back.version = 0;
  expect((await back.move("release")).code).toBe(0);
  expect(back.first().hold(0)).toBe("");
  for (const plain of [true, false]) {
    const { w, late, b } = await twoLost();
    w.set("home", (s) => { for (const a of s.agents) a.status = "idle"; });
    expect((await w.cli(["retire", KEY])).code).toBe(0);
    expect((await w.cli(["new", KEY, "again", ...(plain ? [] : ["--first-doer", "v1"])])).code).toBe(0);
    expect((await w.cli(["doer", "start", KEY, "brief"])).stderr).toContain("first doer of proj/one");
    w.now += 91_000;
    await w.look();
    expect((await w.can())[2], String(plain)).toBe(true);
    expect((await w.move("release")).code).toBe(0);
    if (plain) expect((await w.cli(["doer", "start", KEY, "brief"])).code).toBe(0);
    else expect(await w.status()).toMatchObject({ state: "blocked", canRetry: true });
    // it comes after all: the human hears of it, whatever became of its request
    w.set("home", (s) => { for (const x of s.workspaces) x.archivedAt = null; });
    await late[1]!();
    await w.look();
    await w.look();
    expect(w.agents("home").some((x) => x.id === b.agentId && x.archivedAt === null)).toBe(true);
    if (plain) expect((await w.status()).reason.code).toBe("late_doer");
  }
});

test("the word of a late doer goes when the human stops that doer, also after the notice", async () => {
  const { w, l } = await lostWorld();
  w.now += 91_000;
  await w.look();
  await w.move("release");
  await w.move("retry");
  await w.look();
  await l.late();
  await w.look();
  expect(await w.status()).toMatchObject({ notified: true, reason: { code: "late_doer" } });
  w.over.home = { cancelAgent: async () => {} };
  expect((await w.cli(["doer", "stop", KEY, "--id", w.record().attempts[0].agentId])).code).toBe(0);
  await w.look();
  expect(await w.status()).toMatchObject({ state: "confirmed", reason: null, stale: false });
});

test("no retry while the daemon says a released creation still runs, and none is sent beside it; its final no ends it", async () => {
  const { w, l } = await lostWorld(), a = w.record().attempts[0], said = (o: object) => { w.creations[a.id] = { agentId: a.agentId, error: null, failedStage: null, outcomeUnknown: false, ...o }; };
  w.now += 91_000;
  await w.look();
  await w.move("release");
  expect((await w.status()).canRetry).toBe(true);
  said({ phase: "accepted" });
  await w.look();
  expect(await w.can()).toEqual([false, false, false, false]);
  expect((await w.move("retry")).stderr).toContain("may still be running");
  said({ phase: "failed", outcomeUnknown: true });
  await w.look();
  expect((await w.move("retry")).code).toBe(0);
  // it began again between the click and the look
  said({ phase: "accepted" });
  await w.look();
  expect([l.sent, (await w.status()).state, (await w.status()).reason?.code]).toEqual([1, "pending", "launch_unknown"]);
  said({ phase: "failed", failedStage: "agent", error: "no such model" });
  await w.look();
  expect([l.sent, w.record().attempts[0].end]).toEqual([1, "no_create"]);
  await w.look();
  expect([l.sent, w.runs().length, (await w.status()).state]).toEqual([2, 1, "confirmed"]);
  // before the human asks again, the daemon's final no opens the cancel too
  const two = await lostWorld(), b = two.w.record().attempts[0];
  two.w.now += 91_000;
  await two.w.look();
  await two.w.move("release");
  expect(await two.w.can()).toEqual([true, false, false, false]);
  two.w.creations[b.id] = { phase: "failed", failedStage: "agent", outcomeUnknown: false, agentId: b.agentId, error: "no such model" };
  await two.w.look();
  expect(await two.w.status()).toMatchObject({ state: "blocked", reason: { code: "launch_refused", message: "no such model" }, canRetry: true, canCancel: true });
});

test("a lost launch on a host that is linked no more may be released after a day", async () => {
  const { w } = await lostWorld("srv"), ports = w.ports;
  w.ports = async () => { const x = await ports(); return { ...x, ports: x.ports.slice(0, 1) }; };
  w.now += 100_000;
  await w.look();
  expect(await w.can()).toEqual([false, false, false, false]);
  w.now += 24 * 3_600_000;
  await w.look();
  expect(await w.can()).toEqual([false, false, true, false]);
});

test("the day of watching a released launch counts from its release: one released late is still reported", async () => {
  const { w, late, b, code } = await twoLost();
  w.creations[b.id] = { phase: "accepted", agentId: null, error: null, failedStage: null, outcomeUnknown: false };
  w.now += 25 * 3_600_000;
  await w.look();
  expect((await w.move("release")).code).toBe(0);
  expect(w.first().hold(1)).toBe("");
  w.now += 23 * 3_600_000;
  await w.look();
  expect((await w.status()).stale).toBe(false);
  await late[1]!();
  await w.look();
  expect([await code(), w.notes().length]).toEqual(["late_doer", 1]);
  // its word is kept true for a day from there
  w.now += 23 * 3_600_000;
  await w.port("home").archiveAgent(b.agentId);
  await w.look();
  expect(await code()).toBe(null);
  // a record from before the time was written still reads, and counts from its launch
  const old = await twoLost(), r = old.w.record();
  writeFileSync(old.w.file, JSON.stringify({ ...r, attempts: r.attempts.map(({ endAt: _, ...a }: any) => ({ ...a, end: a.end ?? "released" })) }));
  expect(await old.w.status()).toMatchObject({ state: "confirmed", stale: false });
  old.w.now += 25 * 3_600_000;
  const opened = old.w.opened;
  await old.w.look();
  expect(old.w.opened).toBe(opened);
});

test("an open request whose released launch went to a host that is linked no more waits a day from the release; its doer is found when the host is back", async () => {
  const { w, l } = await lostWorld("srv"), ports = w.ports, away = async () => { const x = await ports(); return { ...x, ports: x.ports.slice(0, 1) }; };
  w.ports = away;
  w.now += 25 * 3_600_000;
  await w.look();
  expect((await w.move("release")).code).toBe(0);
  w.now += 23 * 3_600_000;
  await w.look();
  expect(await w.can()).toEqual([false, false, false, false]);
  w.now += 3_600_000;
  await w.look();
  expect(await w.can()).toEqual([true, false, false, false]);
  w.ports = ports;
  await l.late();
  await w.look();
  await w.look();
  expect(await w.status()).toMatchObject({ state: "confirmed", doerId: w.record().attempts[0].agentId, notified: true });
  expect(l.sent).toBe(1);
});

test("a controller that is not known to be gone is not gone: a release does not pass a look of just now", async () => {
  const { w } = await lostWorld();
  w.now += 91_000;
  w.creations[w.record().attempts[0].id] = { phase: "accepted", agentId: null, error: null, failedStage: null, outcomeUnknown: false };
  await w.look();
  for (const v of [undefined, 0]) {
    w.version = v;
    expect((await w.move("release")).stderr, String(v)).toContain("release of the first doer of proj/one is refused");
    expect((await w.status()).stale).toBe(true);
  }
  // the look is old and no controller runs: a rollback
  w.now += 151_000;
  w.version = undefined;
  expect((await w.move("release")).code).toBe(1);
  expect((await w.cli(["doer", "start", KEY, "brief"])).stderr).not.toContain("no controller");
  w.version = 0;
  expect((await w.move("release")).code).toBe(0);
});

test("the lead is the agent the request knows, at rest too, and no other agent with a lead's labels gets the doer, the tag or the notice", async () => {
  const w = await world(), boss = lead(w, "home"), odd = { ...boss, id: LEAD, metadata: {}, status: "running", labels: { ...boss.labels, launch: "33333333-3333-4333-8333-333333333333" } };
  w.set("home", (s) => { s.agents[0]!.status = "closed"; s.agents.push(odd); });
  await w.look();
  await w.look();
  expect(await w.status()).toMatchObject({ state: "confirmed", leadId: boss.id, notified: true });
  expect(w.agents("home").find((a) => a.id === LEAD)!.metadata).toEqual({});
  expect(w.notes().map((x) => x.to)).toEqual([boss.id]);
  expect(w.runs()[0]!.birth.metadata.mission.by).toBe(boss.id);
});

test("a lead whose launch answer was lost is known by its launch label alone, also after another command saw it first", async () => {
  const w = await world("home", { lead: false }), real = w.port("home").run;
  w.over.home = { run: async (r) => { if (r.labels.role === "lead") { await real(r); throw new Error("the connection closed"); } return real(r); } };
  expect((await w.cli(["new", KEY, "make it", "--first-doer", "v1"])).code).toBe(1);
  // this one clears the launch's own file
  expect((await w.cli(["new", KEY, "make it"])).code).toBe(1);
  const boss = lead(w, "home"), odd = { ...boss, id: LEAD, metadata: {}, labels: { ...boss.labels, launch: "33333333-3333-4333-8333-333333333333" } };
  // the lead is not listed yet, an agent that only says it is one is: it gets nothing
  w.set("home", (s) => { s.agents = [odd]; });
  await w.look();
  expect([w.runs().length, w.agents("home")[0]!.metadata, (await w.status()).reason?.code]).toEqual([0, {}, "lead_unconfirmed"]);
  w.set("home", (s) => { s.agents = [odd, { ...boss, metadata: {} }]; });
  await w.look();
  expect(await w.status()).toMatchObject({ state: "confirmed", leadId: boss.id, notified: true });
  expect(w.agents("home").find((a) => a.id === boss.id)!.metadata.mission).toMatchObject({ key: KEY, slug: "one" });
  expect(w.agents("home").find((a) => a.id === LEAD)!.metadata).toEqual({});
});

test("a look asks again at once after the human's retry, not at the end of its pause", async () => {
  const w = await world(), k = w.keeper({ everyMs: 10 });
  w.over.home = { run: async () => { throw new BeforeCreate("no such model"); } };
  for (let i = 0; i < 1500 && w.record().state !== "blocked"; i++) await Bun.sleep(10);
  await Bun.sleep(60);
  // its clock stands still here, so a pause never ends by itself
  w.over.home = {};
  expect((await w.move("retry")).code).toBe(0);
  for (let i = 0; i < 1500 && !w.record().notified; i++) await Bun.sleep(10);
  await k.close();
  expect(w.record()).toMatchObject({ state: "confirmed", notified: true });
});

test("a retry met while its command still holds the lock is no look: the next one takes it up, with no pause", async () => {
  const w = await world();
  w.over.home = { run: async () => { throw new BeforeCreate("no such model"); } };
  const k = w.keeper({ everyMs: 10 });
  for (let i = 0; i < 1500 && w.record().state !== "blocked"; i++) await Bun.sleep(10);
  w.over.home = {};
  // the retry's command as it stands between its write and its end: the lock held, the record changed
  const free = await flock(join(w.ledgers, "proj", ".one.lock"), 10, () => { throw new Error("busy"); });
  writeFileSync(w.file, JSON.stringify({ ...w.record(), state: "pending", reason: null }));
  const looks = w.opened;
  for (let i = 0; i < 1500 && w.opened < looks + 3; i++) await Bun.sleep(10);
  await free();
  for (let i = 0; i < 1500 && !w.record().notified; i++) await Bun.sleep(10);
  await k.close();
  expect(w.record()).toMatchObject({ state: "confirmed", notified: true });
}, 40_000);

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
  for (let i = 0; i < 1500 && !w.record().notified; i++) await Bun.sleep(10);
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
  const session = { agentId: "a", systemPrompt: "", mcpServers: { mission: { type: "stdio" as const, command: "/bin/mission", args: ["mcp"], env: { PASEO_AGENT_ID: "a" } } } };
  await P.run({ ...run, session });
  const created = asked.pop();
  expect(created.labels).toEqual({ role: "doer", missionTools: "mcp" });
  expect(created.mcpServers).toEqual(session.mcpServers);
  expect(created.initialPrompt).toContain("report the missing tools");
  expect(created.systemPrompt).toBeUndefined();
  await expect(P.run({ ...run, session: { ...session, agentId: "other" } })).rejects.toThrow("differs from the birth id");
  expect(asked).toHaveLength(0);
  expect(await P.creation!("k")).toEqual({ phase: "accepted", agentId: "a", error: null, failedStage: null, outcomeUnknown: false });
  expect(asked.pop()).toMatchObject({ message: { type: "creation.subscribe.request", kind: "agent", idempotencyKey: "k" }, responseType: "creation.subscribe.response" });
  const gone = portOn({ ...client, sendCorrelatedSessionRequest: async () => ({ snapshot: null, error: "Previously created agent no longer exists" }) });
  expect(await gone.creation!("k")).toMatchObject({ phase: "completed", agentId: null });
  // the connection goes after the send: the client would never settle its call, so the port says it at once
  let tell = (_: { status: string }): void => {}, listening = 0;
  const cut = portOn({ ...client, createAgent: () => new Promise(() => {}), subscribeConnectionStatus: (f: typeof tell) => { listening++; tell = f; f({ status: "connected" }); return () => { listening--; }; } });
  const lost = cut.run(run).catch((e) => e);
  await Bun.sleep(5);
  tell({ status: "disconnected" });
  const said = await Promise.race([lost, Bun.sleep(1000)]);
  expect(said).toBeInstanceOf(Error);
  expect(said).not.toBeInstanceOf(BeforeCreate);
  expect([said.message, listening]).toEqual(["Failed to create agent: the connection to the daemon went away before its answer", 0]);
  asked.length = 0;
  features.entityMetadata = false;
  await expect(P.run(run)).rejects.toBeInstanceOf(OldHost);
  expect(asked).toEqual([]);
});

test("a limit of another model, or on another account or host, does not hold the first doer back", async () => {
  for (const [scoped, model] of [["weekly_model_fable", { id: "claude", model: "fable" }], ["", { id: "codex", model: "opus" }]] as const) {
    const w = await world("home", { ask: ["--doer-model", "claude/claude-opus-5-6"] });
    w.scoped = scoped;
    w.models = [{ ...model, until: w.now + 3_600_000 }];
    await w.look();
    expect([scoped, (await w.status()).state, w.runs().length]).toEqual([scoped, "confirmed", 1]);
  }
});

test("a first doer does not start on an account that another keeper read full after its own reading was asked for", async () => {
  for (const between of [false, true]) {
    const w = await world("home", { ask: ["--doer-model", "claude/claude-opus-5-6"] }), memory = accountMemory(() => w.now);
    const says = (usedPct: number) => [{ id: "claude", status: "available", error: "", windows: [{ id: "weekly", usedPct, resetsAt: new Date(w.now + 82 * 3_600_000 - w.now % 60_000).toISOString() }] }];
    w.over.home.usage = async () => { const mine = says(10); w.now += 1000; if (between) memory.full("home", says(100), 100); w.now += 1000; return mine; };
    await w.keeper({ full: (host, usage, asked) => memory.full(host, usage, 100, false, asked) }).look();
    expect([between, (await w.status()).state]).toEqual([between, between ? "blocked" : "confirmed"]);
  }
});

test("an account whose window was last read empty of room, with nothing newer, takes no first doer; one of another model or account holds nothing back", async () => {
  for (const [kept, state] of [[{ id: "claude" }, "blocked"], [{ id: "claude", model: "opus" }, "blocked"], [{ id: "claude", model: "fable" }, "confirmed"], [{ id: "codex" }, "confirmed"]] as const) {
    const w = await world("home", { ask: ["--doer-model", "claude/claude-opus-5-6"] });
    w.kept = [{ ...kept, until: w.now + 3_600_000, why: "weekly was at 100 % when it was last read" }];
    await w.look();
    const s = await w.status();
    expect([kept, s.state, s.reason?.code ?? null]).toEqual([kept, state, state === "blocked" ? "account_out" : null]);
    if (state === "blocked") expect(s.reason.message).toBe("the account claude has no room left (weekly was at 100 % when it was last read, back at " + new Date(w.now + 3_600_000).toISOString() + ")");
  }
  // of two, the one that ends later says until when
  const w = await world("home", { ask: ["--doer-model", "claude/claude-opus-5-6"] });
  w.kept = [1, 3, 2].map((h) => ({ id: "claude", until: w.now + h * 3_600_000, why: h + " h" }));
  await w.look();
  expect((await w.status()).reason.message).toBe("the account claude has no room left (3 h, back at " + new Date(w.now + 3 * 3_600_000).toISOString() + ")");
  // the same with those that are full in the reading of now; one whose reset has passed is over
  const at = (h: number): string => new Date(v.now + h * 3_600_000).toISOString(), row = (id: string, h: number) => ({ id, usedPct: 100, resetsAt: at(h) });
  let v = await world("home", { ask: ["--doer-model", "claude/claude-opus-5-6"] });
  for (const [live, kept, says] of [[[row("5h", 1)], 3, () => "kept, back at " + at(3)], [[row("5h", 1), row("weekly", 5)], 3, () => "weekly, back at " + at(5)], [[row("5h", -1)], 0, null]] as const) {
    v = await world("home", { ask: ["--doer-model", "claude/claude-opus-5-6"] });
    v.live = [...live];
    v.kept = kept ? [{ id: "claude", until: v.now + kept * 3_600_000, why: "kept" }] : [];
    await v.look();
    const s = await v.status();
    expect([s.state, s.reason?.message ?? null]).toEqual(says ? ["blocked", `the account claude has no room left (${says()})`] : ["confirmed", null]);
  }
});

test("the controller gives its first doer one agent-bound server without a lead credential", async () => {
  for (const place of BOTH) {
    const w = await world(place);
    writeFileSync(join(w.cfg.paseoHome, ".mission-daemon"), "");
    w.cfg.self = ["/installed/mission"];
    await w.look();
    const r = w.runs()[0]!, id = r.birth.agentId;
    expect(r.session?.agentId).toBe(id);
    const m = r.session.mcpServers.mission;
    expect(m.type).toBe("stdio");
    expect(m.env).toEqual({ PASEO_AGENT_ID: id, MISSION_TOOL_ROLE: "doer", ...(place === "home" ? { PASEO_HOME: w.cfg.paseoHome } : {}) });
    if (place === "home") expect(m.command).toBe("/installed/mission");
    else expect(JSON.stringify(m)).not.toContain(w.dir);
  }
});

for (const place of BOTH) test(place + ": a scoped first doer whose usage read gets no answer waits, says it once, and starts once the daemon answers", async () => {
  const w = await world(place), usage = w.port(place).usage;
  w.cfg.rotation = { accounts: ["claude", "codex"], switchAt: 95 };
  w.cfg.roleStarts = { missions: { [KEY]: { doer: { model: "claude/opus" } } } };
  w.over[place] = { providerModes: async () => ({ claude: ["auto"] }), usage: () => Promise.reject(Object.assign(new Error("No response to provider.usage.list.request after 60000ms"), { code: "DAEMON_REQUEST_TIMEOUT" })) };
  for (let i = 0; i < 3; i++) { await w.look(); w.now += 60_000; }
  const s = await w.status();
  const silence = "not started: the daemon's config does not read: try again in a minute";
  expect([w.runs().length, s.state, s.reason.code, s.reason.message.includes(silence), w.said]).toEqual([0, "pending", "lead_unconfirmed", true, ["first doer: " + KEY + ": " + silence]]);
  w.over[place] = { providerModes: async () => ({ claude: ["auto"] }), usage };
  await w.look();
  expect([w.runs().length, (await w.status()).state]).toEqual([1, "confirmed"]);
});

for (const place of BOTH) test(place + ": with rotation a first doer with no roleStarts waits on a usage read with no answer, says it once, and starts later", async () => {
  const w = await world(place), usage = w.port(place).usage, silence = "not started: the daemon's config does not read: try again in a minute";
  w.cfg.rotation = { accounts: ["claude", "codex"], switchAt: 95 };
  w.over[place] = { usage: (pick) => (pick ? Promise.reject(Object.assign(new Error("No response to provider.usage.list.request after 60000ms"), { code: "DAEMON_REQUEST_TIMEOUT" })) : usage!()) };
  for (let i = 0; i < 3; i++) { await w.look(); w.now += 60_000; }
  const s = await w.status();
  expect([w.runs().length, s.state, s.reason?.message, w.said]).toEqual([0, "pending", silence, ["first doer: " + KEY + ": " + silence]]);
  w.over[place] = { usage };
  await w.look();
  // a daemon that answers in time: no start that goes on without a reading
  expect([w.runs().length, (await w.status()).state, w.said.some((l) => l.includes("no longer waits"))]).toEqual([1, "confirmed", false]);
});

for (const place of BOTH) for (const roles of [false, true]) test(place + ": with rotation a first doer " + (roles ? "with" : "with no") + " roleStarts waits at most 10 minutes for a usage read, then goes as before", async () => {
  const w = await world(place), silence = "not started: the daemon's config does not read: try again in a minute";
  w.cfg.rotation = { accounts: ["claude", "codex"], switchAt: 95 };
  if (roles) w.cfg.roleStarts = { missions: { [KEY]: { doer: { model: "claude/opus" } } } };
  w.over[place] = { providerModes: async () => ({ claude: ["auto"] }), usage: () => Promise.reject(Object.assign(new Error("No response to provider.usage.list.request after 60000ms"), { code: "DAEMON_REQUEST_TIMEOUT" })) };
  // each look is a controller that has just started: the time of the first silence is on disk
  for (let i = 0; i < 10; i++) { await w.look(); w.now += 60_000; }
  expect([w.runs().length, (await w.status()).state, (await w.status()).reason?.message.includes(silence)]).toEqual([0, "pending", true]);
  const waited = () => w.said.filter((l) => l === "first doer: " + KEY + ": 10 minutes with no usage reading: its start no longer waits for one").length;
  expect(waited()).toBe(0);
  await w.look();
  await w.look();
  expect([w.runs().length, (await w.status()).state, waited()]).toEqual([1, "confirmed", 1]);
});

const mute = () => Promise.reject(Object.assign(new Error("No response to the read after 60000ms"), { code: "DAEMON_REQUEST_TIMEOUT" }));

for (const place of BOTH) test(place + ": a model list with no answer is not a wait for usage: the start says no 10 minutes with no usage reading", async () => {
  const w = await world(place), answers = w.port(place).usage!;
  w.cfg.rotation = { accounts: ["claude", "codex"], switchAt: 95 };
  w.cfg.roleStarts = { missions: { [KEY]: { doer: { model: "claude/opus" } } } };
  const over = { providerModes: async () => ({ claude: ["auto"] }), moveModels: async () => [{ id: "opus", names: [], efforts: [] }] };
  // silent once on usage, then usage answers while the model list is silent
  w.over[place] = { ...over, usage: mute };
  await w.look();
  w.over[place] = { ...over, usage: answers, moveModels: mute };
  for (let i = 0; i < 12; i++) { w.now += 60_000; await w.look(); }
  expect([w.runs().length, (await w.status()).state]).toEqual([0, "pending"]);
  // the answered reading ended that wait: a usage read that is silent again is waited for again
  w.over[place] = { ...over, usage: mute };
  await w.look();
  expect([w.runs().length, w.said.some((l) => l.includes("no usage reading"))]).toEqual([0, false]);
  w.over[place] = { ...over, usage: answers };
  await w.look();
  expect([w.runs().length, (await w.status()).state, w.said.some((l) => l.includes("no usage reading"))]).toEqual([1, "confirmed", false]);
});

for (const place of BOTH) test(place + ": token names with no answer hold a first doer at most 10 minutes, as a usage read does", async () => {
  const w = await world(place);
  w.cfg.rotation = { accounts: ["claude", "codex"], switchAt: 95 };
  w.cfg.roleStarts = { missions: { [KEY]: { doer: { model: "claude/opus" } } } };
  w.over[place] = { providerModes: async () => ({ claude: ["auto"] }), moveModels: async () => [{ id: "opus", names: [], efforts: [] }], rotationProfiles: mute };
  for (let i = 0; i < 10; i++) { await w.look(); w.now += 60_000; }
  expect([w.runs().length, (await w.status()).state]).toEqual([0, "pending"]);
  await w.look();
  expect([w.runs().length, (await w.status()).state]).toEqual([1, "confirmed"]);
});

for (const place of BOTH) test(place + ": scoped first doer uses the requested login on the lead's daemon once", async () => {
  const w = await world(place);
  w.cfg.roleStarts = { missions: { [KEY]: { doer: { model: "claude/next" } } } };
  w.over[place] = {
    moveModels: async () => [{ id: "next", names: [], efforts: ["high"] }],
    providerModes: async () => ({ claude: ["auto"] }),
  };
  await w.look();
  w.cfg.roleStarts = {};
  await w.look();
  expect(w.runs()).toHaveLength(1);
  expect(w.runs()[0]).toMatchObject({ provider: "claude/next", labels: { startLogin: "claude" } });
});


// codex-vibea: a start that Paseo answers with "the program did not come up in time" and no agent gets one more try, an
// attempt of its own that the next look sends
const COLD = { phase: "failed", failedStage: "agent", outcomeUnknown: false, error: "Timed out initializing Codex app-server" };
const ONE_MORE = "did not start in time (Timed out initializing Codex app-server), and Paseo made no agent: one more try";
/** The first `times` starts end as Paseo ends such a start, with its record of the key; the ones after as `then` has it. Gives
 *  what each start sent. */
function coldRuns(w: Awaited<ReturnType<typeof world>>, times = 1, then?: PaseoPort["run"]): Parameters<PaseoPort["run"]>[0][] {
  const real = w.port("home").run, sent: Parameters<PaseoPort["run"]>[0][] = [];
  w.over.home = { startsOnce: async () => true, run: async (r) => {
    sent.push(r);
    if (sent.length > times) return (then ?? real)(r);
    w.creations[r.birth!.key] = { ...COLD, agentId: r.birth!.agentId };
    throw new Error("Failed to create agent: " + COLD.error);
  } };
  return sent;
}
const births = (sent: Parameters<PaseoPort["run"]>[0][]) => [new Set(sent.map((r) => r.birth!.key)).size, new Set(sent.map((r) => r.birth!.agentId)).size];

// each look is a controller of its own, as after a restart
test("the first doer's start that timed out in Paseo gets one more attempt, with its own key and id, from the next look", async () => {
  const w = await world(), sent = coldRuns(w);
  await w.look();
  expect([sent.length, w.runs().length, (await w.status()).state, (await w.status()).canRetry]).toEqual([1, 0, "pending", false]);
  expect(w.said.filter((l) => l.includes(ONE_MORE))).toEqual([`first doer: ${KEY}: the doer ${ONE_MORE}`]);
  await w.look();
  await w.look();
  expect([sent.length, births(sent), w.runs().length, (await w.status()).state]).toEqual([2, [2, 2], 1, "confirmed"]);
});

test("the first doer's second timeout blocks it: no third, and a retry by the human gets no more of its own", async () => {
  const w = await world(), sent = coldRuns(w, 9);
  for (let i = 0; i < 4; i++) await w.look();
  const at = await w.status();
  expect([sent.length, at.state, at.reason?.code, at.canRetry]).toEqual([2, "blocked", "launch_refused", true]);
  expect((await w.cli(["doer", "retry", KEY, "--request", at.requestId!, "--revision", String(at.revision), "--json"])).code).toBe(0);
  for (let i = 0; i < 3; i++) await w.look();
  expect([sent.length, births(sent), (await w.status()).state]).toEqual([3, [3, 3], "blocked"]);
});

// the reviewer's case: the second send is delayed past the timer while the first record still shows
test("the first doer's second attempt with no answer opens no retry and is not sent again; it counts when it comes", async () => {
  let late = async (): Promise<unknown> => "";
  const w = await world(), real = w.port("home").run;
  const sent = coldRuns(w, 1, (r) => { late = () => real(r); return new Promise(() => {}); });
  await w.look();
  await w.keeper({ launchMs: 20 }).look();
  await w.look();
  const at = await w.status();
  expect([sent.length, at.state, at.reason?.code, at.canRetry, w.runs().length]).toEqual([2, "pending", "launch_unknown", false, 0]);
  await late();
  await w.look();
  await w.look();
  expect([sent.length, w.runs().length, (await w.status()).state]).toEqual([2, 1, "confirmed"]);
});

test("the first doer: a lost first answer gets the one more attempt on the key's own record; another failure gets none", async () => {
  const w = await world(), real = w.port("home").run;
  let tries = 0;
  w.over.home = { startsOnce: async () => true, run: async (r) => { if (++tries > 1) return real(r); w.creations[r.birth!.key] = { ...COLD, agentId: r.birth!.agentId }; throw new Error("the connection closed"); } };
  for (let i = 0; i < 3; i++) await w.look();
  expect([tries, w.runs().length, (await w.status()).state]).toEqual([2, 1, "confirmed"]);
  const other = await world();
  let asks = 0;
  other.over.home = { run: async (r) => { asks++; other.creations[r.birth!.key] = { ...COLD, error: "no such model", agentId: r.birth!.agentId }; throw new Error("Failed to create agent: no such model"); } };
  await other.look();
  await other.look();
  expect([asks, (await other.status()).state]).toEqual([1, "blocked"]);
});

test("the first doer's retry by the human uses up the one more try: when it times out, no third is sent", async () => {
  const w = await world(), sent: Parameters<PaseoPort["run"]>[0][] = [];
  w.over.home = { startsOnce: async () => true, run: async (r) => {
    sent.push(r);
    const error = sent.length === 1 ? "no such model" : COLD.error;
    w.creations[r.birth!.key] = { ...COLD, error, agentId: r.birth!.agentId };
    throw new Error("Failed to create agent: " + error);
  } };
  await w.look();
  await w.look();
  const at = await w.status();
  expect([sent.length, at.state, at.canRetry]).toEqual([1, "blocked", true]);
  expect((await w.cli(["doer", "retry", KEY, "--request", at.requestId!, "--revision", String(at.revision), "--json"])).code).toBe(0);
  for (let i = 0; i < 3; i++) await w.look();
  expect([sent.length, (await w.status()).state]).toEqual([2, "blocked"]);
});
