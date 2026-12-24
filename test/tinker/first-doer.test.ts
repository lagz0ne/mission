// The first doer the human asks for with a mission (mission/mediator-2 doer-reconcile): one owner of its launch, fixed at
// mission new --first-doer v1, on disk before the lead is dispatched. Both cores, on a made-up Paseo.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { runCommand } from "../../bin/run.ts";
import { type Opener, paseoLink } from "../../cmds/link.ts";
import { runCli } from "../../server/core/cli.ts";
import { loadConfig } from "../../server/core/config.ts";
import type { PaseoPort } from "../../server/core/port.ts";
import { tryFlock } from "../../server/core/lock.ts";
import { disk } from "../../server/disk.ts";
import { controllerVersion } from "../../server/lead-state.ts";
import { BeforeCreate } from "../../shared/home-launch.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission as missionApp } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";
import { fakePort, type FakeState, loadState } from "../fake-paseo.ts";

const root = mkdtempSync(join(tmpdir(), "first-doer-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const CORES = ["command", "plugin"] as const;
let n = 0;

/** One machine: a project, its ledgers, a made-up Paseo; each call is a new process as far as the core can tell. */
function world(core: (typeof CORES)[number], over: Partial<PaseoPort> = {}) {
  const dir = join(root, String(++n)), proj = join(dir, "proj"), ledgers = join(dir, "ledgers"), paseo = join(dir, "paseo.json"), file = join(ledgers, "proj", ".one.first-doer");
  for (const d of [join(proj, "docs", "handoff"), join(ledgers, "proj"), join(dir, "ph", "agents", "w")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj }, ledgerDir: ledgers, paseoHome: join(dir, "ph"), worktrees: { proj: false } }));
  const state: FakeState = { agents: [], workspaces: [], schedules: [], seq: 0, calls: [] };
  writeFileSync(paseo, JSON.stringify(state));
  const cfg = loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "config.json") });
  const w = {
    ledgers, file, paseoFile: paseo, over, version: 1 as number | undefined, now: Date.parse("2026-12-24T09:00:00Z"),
    port: (): PaseoPort => ({ ...fakePort(paseo, w.now), serverId: async () => "srv-home", ...w.over }),
    paseo: () => loadState(paseo),
    runs: (role: string) => loadState(paseo).calls.filter((c) => c.op === "run" && c.labels.role === role),
    record: () => JSON.parse(readFileSync(file, "utf8")),
    status: async (key = "proj/one") => { const r = await w.run(["doer", "status", key, "--json"], { tty: false }); expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: "" }); return JSON.parse(r.out); },
    run: async (argv: string[], o: { id?: string; tty?: boolean } = {}): Promise<{ code: number; out: string; err: string }> => {
      const id = o.id ?? "", tty = o.tty ?? id === "", said = { out: "", err: "" };
      if (core === "plugin") {
        const r = await runCli(argv, { cfg, agentId: id, tty, cwd: proj, now: () => w.now, paseo: async () => w.port(), check: async () => ({ rc: 0, out: "" }), controllerVersion: () => w.version });
        return { code: r.code, out: r.stdout, err: r.stderr };
      }
      const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, controllerVersion: () => w.version,
        out: (t) => { said.out += t; }, say: (t) => { said.out += t + "\n"; }, err: (t) => { said.err += t; } }) });
      const P = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: w.port(), close: async () => {} }) }) });
      const a = missionApp({ cfg: { ...cfg, cacheDir: join(dir, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: P }) });
      const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), a] }).ready;
      try { return { code: await live.run(a.main, { input: { argv, agentId: id, taskActor: "", cwd: proj, tty, tool: id !== "" } }), ...said }; }
      finally { await live.close(); }
    },
  };
  return w;
}
const ASK = ["new", "proj/one", "make it", "--first-doer", "v1"];
const NONE = { version: 1, mission: "proj/one", state: "none", reason: null, leadId: null, doerId: null, serverId: null, workspaceId: null, notified: false, requestId: null, revision: null, canRetry: false, canCancel: false, canRelease: false, since: null, stale: false };

for (const core of CORES) {
  test(`${core}: the request is on disk before the lead is dispatched, and says where the lead is after it`, async () => {
    const w = world(core);
    let before: Record<string, unknown> | undefined;
    const real = w.port().run;
    w.over = { run: async (r) => { before = await w.status(); return real(r); } };
    const r = await w.run([...ASK, "--doer-model", "claude/claude-opus-5-6", "--doer-effort", "high", "--doer-mode", "auto"]);
    expect(r.code).toBe(0);
    const id = w.paseo().agents[0]!.id;
    expect(r.out).toBe(id + "\n");
    expect(before).toMatchObject({ state: "pending", leadId: null, doerId: null, revision: 1, notified: false, stale: false });
    const s = await w.status();
    expect(s).toEqual({ ...NONE, state: "pending", leadId: id, serverId: "srv-home", workspaceId: w.paseo().agents[0]!.workspaceId, requestId: before!.requestId, revision: 1, since: before!.since });
    expect(s.since).toMatch(/^20\d\d-\d\d-\d\dT[\d:.]+Z$/);
    expect(s.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(w.record()).toMatchObject({ goal: "make it", model: "claude/claude-opus-5-6", effort: "high", mode: "auto", attempts: [] });
    expect(w.runs("doer")).toEqual([]);
  });

  test(`${core}: a pending first doer holds its place: no manual start, extra or not, starts another`, async () => {
    const w = world(core);
    await w.run(ASK);
    const id7 = (await w.status()).requestId.slice(0, 7);
    const line = `mission: the first doer of proj/one is pending (request ${id7}): the controller starts it once and tells the lead, so no other doer starts until then. See: mission doer status proj/one --json\n`;
    // the app server's own call of release 7, and a second place
    for (const more of [["--why", "by the human, in the app"], ["--second", "another independent leg"]])
      expect(await w.run(["doer", "start", "proj/one", "brief", ...more])).toEqual({ code: 1, out: "", err: line });
    // two at once, as an app server and a terminal
    await Promise.all([w.run(["doer", "start", "proj/one", "a"]), w.run(["doer", "start", "proj/one", "b"])]);
    expect(w.runs("doer")).toEqual([]);
  });

  test(`${core}: a start that races mission new waits for its lock, then finds the request`, async () => {
    const w = world(core), real = w.port().run;
    let late: Promise<{ code: number; err: string }> | undefined;
    w.over = { run: async (r) => { if (r.labels.role === "lead") { late = w.run(["doer", "start", "proj/one", "brief"]); await Bun.sleep(100); } return real(r); } };
    await w.run(ASK);
    expect((await late!).err).toContain("the first doer of proj/one is pending");
    expect(w.runs("doer")).toEqual([]);
  });

  test(`${core}: with no --first-doer nothing is written, and release 7 starts its doer as before`, async () => {
    const w = world(core);
    w.version = 0;
    expect((await w.run(["new", "proj/one", "make it"])).code).toBe(0);
    expect(existsSync(w.file)).toBe(false);
    expect(await w.status()).toEqual(NONE);
    expect((await w.run(["doer", "start", "proj/one", "brief", "--why", "by the human, in the app"])).code).toBe(0);
    expect(w.runs("doer").length).toBe(1);
  });

  test(`${core}: flags it does not take, an agent, a reporter and a controller that cannot do it are refused before anything changes`, async () => {
    const w = world(core);
    const no = async (argv: string[], line: string, o = {}): Promise<void> => {
      expect(await w.run(argv, o)).toEqual({ code: 1, out: "", err: `mission: ${line}\n` });
      expect({ calls: w.paseo().calls, file: existsSync(w.file), ledger: existsSync(join(w.ledgers, "proj", "one.jsonl")) }).toEqual({ calls: [], file: false, ledger: false });
    };
    await no([...ASK, "--first-doer", "v1"], "give --first-doer once");
    await no([...ASK, "--doer-mode", "auto", "--doer-mode", "auto"], "give --doer-mode once");
    await no(["new", "proj/one", "make it", "--first-doer", "v2"], "--first-doer takes v1, not v2");
    await no(["new", "proj/one", "make it", "--first-doer"], "give a value after --first-doer");
    await no(["new", "proj/one", "make it", "--first-doer", "v1", "--doer-model", "--long"], "give a value after --doer-model");
    await no(["new", "proj/one", "make it", "--doer-model", "claude"], "--doer-model goes with --first-doer v1");
    await no([...ASK, "--doer-mode", "bypassPermissions"], "mode bypassPermissions is above the doer cap (auto, acceptEdits, auto-review)");
    await no(["new", "proj/reporter", "make it", "--first-doer", "v1"], "a reporter has no doer: leave out --first-doer");
    await no(ASK, "only the human may ask for the first doer of proj/one. Ask the human.", { tty: false });
    await no(ASK, "only the human may ask for the first doer of proj/one. Ask the human.", { id: "some-agent" });
    w.version = 0;
    await no(ASK, "the first doer needs the controller, and none that can start it runs here (mission doer capabilities --json). Start it: mission daemon start. Or leave out --first-doer");
  });

  test(`${core}: capabilities reads the live controller; status keeps what it knows and calls it stale without one`, async () => {
    const w = world(core), ask = async () => JSON.parse((await w.run(["doer", "capabilities", "--json"], { tty: false })).out);
    expect(await ask()).toEqual({ commandVersion: 1, controllerVersion: 1 });
    await w.run(ASK);
    w.version = 0;
    expect(await ask()).toEqual({ commandVersion: 1, controllerVersion: 0 });
    expect(await w.status()).toMatchObject({ state: "pending", stale: true, canRetry: false, canCancel: false });
    // two reads change nothing, and no read starts a thing
    const text = readFileSync(w.file, "utf8");
    w.now += 60_000;
    await w.status();
    expect(readFileSync(w.file, "utf8")).toBe(text);
    expect(w.runs("doer")).toEqual([]);
    for (const [argv, line] of [
      [["doer", "status", "proj/one"], "usage: mission doer status <project>/<slug> --json"],
      [["doer", "status", "--json"], "usage: mission doer status <project>/<slug> --json"],
      [["doer", "capabilities"], "usage: mission doer capabilities --json"],
    ] as const) expect(await w.run([...argv])).toEqual({ code: 1, out: "", err: `mission: ${line}\n` });
  });

  test(`${core}: a record that does not read is an error, never "none", and holds every start`, async () => {
    const w = world(core);
    await w.run(ASK);
    for (const bad of ["", "{", "{}", JSON.stringify({ ...w.record(), mission: "proj/two" }), JSON.stringify({ ...w.record(), state: "done" }), JSON.stringify({ ...w.record(), version: 2 })]) {
      writeFileSync(w.file, bad);
      const line = `mission: the first doer record of proj/one cannot be read (${w.file}): nothing starts until it is mended\n`;
      expect(await w.run(["doer", "status", "proj/one", "--json"])).toEqual({ code: 1, out: "", err: line });
      expect(await w.run(["doer", "start", "proj/one", "brief"])).toEqual({ code: 1, out: "", err: line });
    }
    expect(w.runs("doer")).toEqual([]);
  });

  test(`${core}: a lead that surely did not start ends its request; one with a lost reply keeps it, and a new asks again`, async () => {
    const w = world(core);
    w.over = { run: async () => { throw new BeforeCreate("no such provider"); } };
    expect((await w.run(ASK)).code).toBe(1);
    const gone = await w.status();
    expect(gone).toMatchObject({ state: "cancelled", leadId: null, revision: 2 });
    // the same words again: a new request of its own
    w.over = {};
    expect((await w.run(ASK)).code).toBe(0);
    const again = await w.status();
    expect(again).toMatchObject({ state: "pending", revision: 1 });
    expect(again.requestId).not.toBe(gone.requestId);

    const lost = world(core), send = lost.port().run;
    lost.over = { run: async (r) => { await send(r); throw new Error("the reply was lost"); } };
    expect((await lost.run(ASK)).code).toBe(1);
    const kept = await lost.status();
    expect(kept).toMatchObject({ state: "pending", leadId: null, revision: 1 });
    // the human runs it again, with the flag or without it: the lead is there, and the request is still the one owner
    lost.over = {};
    for (const argv of [ASK, ASK.slice(0, 3)]) expect((await lost.run(argv)).code).toBe(1);
    expect((await lost.status()).requestId).toBe(kept.requestId);
    expect((await lost.run(["doer", "start", "proj/one", "brief"])).err).toContain("is pending");
    expect(lost.runs("lead").length).toBe(1);
  });

  test(`${core}: a plain mission new after a request whose lead is gone takes the launch back`, async () => {
    const w = world(core);
    await w.run(ASK);
    const old = (await w.status()).requestId;
    const port = w.port();
    for (const a of w.paseo().agents) await port.archiveAgent(a.id);
    expect((await w.run(["new", "proj/one", "again"])).code).toBe(0);
    expect(await w.status()).toMatchObject({ state: "cancelled", requestId: old, revision: 2 });
    expect((await w.run(["doer", "start", "proj/one", "brief"])).code).toBe(0);
  });
}

const LOST = { id: "11111111-1111-4111-8111-111111111111", agentId: "22222222-2222-4222-8222-222222222222", serverId: "srv-home", workspaceId: "w", end: null };
/** The words of a move on what status says now. */
const moveOf = (sub: string, s: { requestId: string; revision: number }, risk = sub === "release"): string[] =>
  ["doer", sub, "proj/one", "--request", s.requestId, "--revision", String(s.revision), ...(risk ? ["--accept-late-risk"] : []), "--json"];

for (const core of CORES) {
  /** a mission whose request the controller left as change says, with its look of just now */
  const left = async (change: Record<string, unknown>) => {
    const w = world(core);
    // the command reads the real clock
    w.now = Date.now();
    await w.run(ASK);
    const at = new Date(w.now).toISOString(), r = w.record(), attempts = (change.attempts as object[] | undefined ?? []).map((a) => ({ ...a, requestId: r.requestId }));
    writeFileSync(w.file, JSON.stringify({ ...r, since: at, seen: { at, ok: true, clear: true }, ...change, attempts }));
    return w;
  };
  const sentAgo = (s: number) => ({ ...LOST, at: new Date(Date.now() - s * 1000).toISOString() }), old = () => sentAgo(120);
  const no = { state: "blocked", reason: { code: "launch_refused", message: "no such model" } };

  test(`${core}: retry asks the controller again once, cancel frees the place, both by the human on what is true now`, async () => {
    const w = await left(no), s = await w.status();
    expect([s.canRetry, s.canCancel, s.canRelease, s.stale]).toEqual([true, true, false, false]);
    for (const who of [{ id: "some-agent" }, { tty: false }]) for (const sub of ["retry", "cancel", "release"]) expect((await w.run(moveOf(sub, s), who)).code).toBe(1);
    expect((await w.run(moveOf("retry", s), { tty: false })).err).toBe("mission: only the human may retry the first doer of proj/one. Ask the human.\n");
    expect(await w.status()).toEqual(s);
    const r = await w.run(moveOf("retry", s));
    expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: "" });
    expect(JSON.parse(r.out)).toEqual({ ...s, state: "pending", reason: null, revision: s.revision + 1, canRetry: false, canCancel: false, since: expect.any(String) });
    expect(await w.run(moveOf("retry", s))).toEqual({ code: 1, out: "", err: `mission: retry of the first doer of proj/one is refused: it changed since (revision ${s.revision + 1}, not ${s.revision}). See: mission doer status proj/one --json\n` });
    expect(w.runs("doer")).toEqual([]);

    const c = await left(no), before = await c.status(), done = await c.run(moveOf("cancel", before));
    expect(JSON.parse(done.out)).toMatchObject({ state: "cancelled", reason: null, leadId: before.leadId, stale: false });
    expect(c.paseo().calls.filter((x) => x.op !== "run").every((x) => !["archive", "send"].includes(x.op))).toBe(true);
    expect((await c.run(["doer", "start", "proj/one", "brief"])).code).toBe(0);
  });

  test(`${core}: release takes its risk flag, moves to blocked only, and writes the choice in the ledger`, async () => {
    const w = await left({ reason: { code: "launch_unknown", message: "lost" }, attempts: [old()] }), s = await w.status();
    expect([s.canRetry, s.canCancel, s.canRelease]).toEqual([false, false, true]);
    expect((await w.run(moveOf("release", s, false))).err).toBe("mission: The original doer could still appear. Releasing may create a duplicate if you retry. To go on, add --accept-late-risk\n");
    expect(JSON.parse((await w.run(moveOf("release", s))).out)).toMatchObject({ state: "blocked", reason: { code: "released_unknown", message: "The original doer could still appear. Releasing may create a duplicate if you retry." }, canRetry: true, canCancel: false });
    expect(w.record().attempts).toMatchObject([{ id: LOST.id, agentId: LOST.agentId, end: "released" }]);
    expect(w.runs("doer")).toEqual([]);
    expect(readFileSync(join(w.ledgers, "proj", "one.jsonl"), "utf8")).toContain(`decided: first doer release: request ${s.requestId}, with the risk that its first launch still makes a doer: by the human`);
  });

  test(`${core}: the words of a move are checked before anything is read`, async () => {
    const w = await left(no), s = await w.status(), use = "mission doer retry <project>/<slug> --request <requestId> --revision <revision> --json";
    for (const argv of [["doer", "retry"], ["doer", "retry", "proj/one"], ["doer", "retry", "proj/one", "--json"], moveOf("retry", s).slice(0, -1), [...moveOf("retry", s), "--json"], [...moveOf("retry", s), "--accept-late-risk"], ["doer", "retry", "proj/one", "--request", s.requestId, "--revision", "1x", "--json"]])
      expect(await w.run(argv), argv.join(" ")).toEqual({ code: 1, out: "", err: `mission: usage: ${use}\n` });
    expect(await w.status()).toEqual(s);
    const none = world(core);
    expect((await none.run(moveOf("retry", s))).err).toContain("there is no such request");
  });

  test(`${core}: with no controller that serves v1 the refusal names the command that frees the place, and it does`, async () => {
    // a request that never sent a thing: the disk alone proves it
    const w = await left({}), free = async (x: typeof w): Promise<string[]> => {
      const said = (await x.run(["doer", "start", "proj/one", "brief"])).err, line = /mission doer (?:cancel|release) .* --json/.exec(said)?.[0] ?? "";
      expect(said).toContain("and no controller that starts it runs here");
      return line.split(" ").slice(1);
    };
    w.version = 0;
    expect(await w.status()).toMatchObject({ stale: true, canRetry: false, canCancel: false, canRelease: false });
    expect((await w.run(await free(w))).code).toBe(0);
    expect((await w.run(["doer", "start", "proj/one", "brief"])).code).toBe(0);
    // a lost launch: first the risk, then the cancel
    const lost = await left({ attempts: [old()] });
    lost.version = 0;
    expect((await lost.run(moveOf("cancel", await lost.status()))).code).toBe(1);
    const words = await free(lost);
    expect(words).toContain("--accept-late-risk");
    expect((await lost.run(words)).code).toBe(0);
    expect((await lost.run(moveOf("retry", await lost.status()))).code).toBe(1);
    expect((await lost.run(await free(lost))).code).toBe(0);
    expect((await lost.run(["doer", "start", "proj/one", "brief"])).code).toBe(0);
    // one that was sent just now is not given up
    const fresh = await left({ attempts: [sentAgo(30)] });
    fresh.version = 0;
    expect((await fresh.run(moveOf("release", await fresh.status()))).err).toContain("less than 90 s old");
  });

  test(`${core}: a controller nobody can tell of is not gone: the place stays held and no move goes on the disk alone`, async () => {
    const w = await left({}), lost = await left({ attempts: [old()], reason: { code: "launch_unknown", message: "lost" } });
    for (const x of [w, lost]) {
      x.version = undefined;
      expect(await x.status()).toMatchObject({ stale: true, canRetry: false, canCancel: false, canRelease: false });
      expect((await x.run(["doer", "start", "proj/one", "brief"])).err).not.toContain("no controller");
      for (const sub of ["cancel", "release"]) expect((await x.run(moveOf(sub, await x.status()))).code, sub).toBe(1);
    }
    expect((await w.run(["doer", "capabilities", "--json"])).out).toBe('{"commandVersion":1,"controllerVersion":0}\n');
  });

  test(`${core}: a new generation, by start or by adopt, is the lead the request waits for`, async () => {
    for (const how of ["start", "adopt"]) {
      const w = await left({}), was = w.record();
      expect(was).toMatchObject({ launch: w.paseo().agents[0]!.labels.launch, leadId: w.paseo().agents[0]!.id });
      writeFileSync(join(w.ledgers, "..", "proj", "docs", "handoff", "one.md"), "# one\nState: open\n");
      await w.port().archiveAgent(was.leadId);
      const s = w.paseo(), me = "44444444-4444-4444-8444-444444444444";
      if (how === "adopt") { s.agents.push({ ...s.agents[0]!, id: me, labels: {}, metadata: {}, archivedAt: null }); writeFileSync(w.paseoFile, JSON.stringify(s)); }
      expect(await w.run([how, "proj/one"], how === "adopt" ? { id: me } : {}), how).toMatchObject({ code: 0 });
      const now = w.paseo().agents.find((a) => a.archivedAt === null)!;
      expect(now.id).not.toBe(was.leadId);
      expect(w.record(), how).toMatchObject({ state: "pending", requestId: was.requestId, leadId: now.id, workspaceId: now.workspaceId, ...(how === "start" ? { launch: now.labels.launch } : {}) });
    }
  });

  test(`${core}: a retire writes the record of a first doer only under the mission lock, also when nothing of it is open`, async () => {
    const w = await left({ state: "confirmed", doerId: LOST.agentId, notified: true, attempts: [{ ...old(), end: "confirmed" }] }), boss = w.paseo().agents[0]!, s = w.paseo(), held: unknown[] = [];
    s.agents[0]!.status = "idle";
    s.agents.push({ ...boss, id: LOST.agentId, status: "running", labels: { project: "proj", mission: "one", role: "doer" }, metadata: { mission: { key: "proj/one", project: "proj", slug: "one", role: "doer", by: boss.id } } });
    writeFileSync(w.paseoFile, JSON.stringify(s));
    const real = w.port().archiveAgent;
    w.over = { archiveAgent: async (id) => { const free = await tryFlock(join(w.ledgers, "proj", ".one.lock"), 0); held.push(free === "busy"); if (free !== "busy") await free(); return real(id); } };
    expect((await w.run(["retire", "proj/one"])).code).toBe(0);
    expect(held).toEqual([true, true]);
    expect(w.record()).toMatchObject({ state: "confirmed", attempts: [{ end: "stopped" }] });
  });

  test(`${core}: a retire ends the request; a launch that is still unknown keeps its guard, and a doer that is there goes along`, async () => {
    const retired = async (change: Record<string, unknown>, doer = false) => {
      const w = await left(change), boss = w.paseo().agents[0]!;
      const s = w.paseo();
      s.agents[0]!.status = "idle";
      if (doer) s.agents.push({ ...boss, id: LOST.agentId, status: "running", labels: { project: "proj", mission: "one", role: "doer" }, metadata: { mission: { key: "proj/one", project: "proj", slug: "one", role: "doer", by: boss.id } } });
      writeFileSync(w.paseoFile, JSON.stringify(s));
      expect((await w.run(["retire", "proj/one"])).code).toBe(0);
      return w;
    };
    const plain = await retired({});
    expect(await plain.status()).toMatchObject({ state: "cancelled", stale: false });
    expect((await plain.run(["doer", "start", "proj/one", "brief"])).err).not.toContain("the first doer of proj/one");
    const lost = await retired({ attempts: [old()] });
    expect(lost.record()).toMatchObject({ state: "cancelled", attempts: [{ end: null }] });
    expect((await lost.run(["doer", "start", "proj/one", "brief"])).err).toContain("may still make a doer");
    const there = await retired({ attempts: [old()] }, true);
    expect(there.record()).toMatchObject({ state: "cancelled", attempts: [{ end: "stopped" }] });
    expect(there.paseo().agents.every((a) => a.archivedAt !== null)).toBe(true);
    // a retire that does not finish ends nothing
    const kept = await left({});
    expect((await kept.run(["retire", "proj/one"])).code).toBe(1);
    expect(await kept.status()).toMatchObject({ state: "pending" });
  });
}

test("the small command line knows the controller and the human as the big one does", async () => {
  const dir = join(root, "bin"), ledgers = join(dir, "ledgers"), said = { out: "", err: "" }, tty = process.stdin.isTTY;
  mkdirSync(join(ledgers, "proj"), { recursive: true });
  mkdirSync(join(dir, "proj", "docs", "handoff"), { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { proj: join(dir, "proj") }, ledgerDir: ledgers, paseoHome: join(dir, "ph"), socket: "off" }));
  const run = async (argv: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> => {
    said.out = said.err = "";
    const code = await runCommand(argv, { HOME: dir, MISSION_CONFIG: join(dir, "config.json"), MISSION_SOCKET: "off", ...env }, (x) => { said.out += x; }, (x) => { said.err += x; });
    return { code, ...said };
  };
  try {
    process.stdin.isTTY = false;
    expect((await run(["doer", "capabilities", "--json"])).out).toBe('{"commandVersion":1,"controllerVersion":0}\n');
    writeFileSync(join(ledgers, ".lead-mcp.json"), JSON.stringify({ pid: process.pid, port: 1, hosts: {}, firstDoer: 1 }));
    expect((await run(["doer", "capabilities", "--json"])).out).toBe('{"commandVersion":1,"controllerVersion":1}\n');
    const cancel = moveOf("cancel", { requestId: "x", revision: 1 });
    expect(await run(cancel)).toEqual({ code: 1, out: "", err: "mission: only the human may cancel the first doer of proj/one. Ask the human.\n" });
    expect((await run(cancel, { MISSION_HUMAN: "1", PASEO_AGENT_ID: "some-agent" })).code).toBe(1);
  } finally { process.stdin.isTTY = tty; }
});

test("the controller's version is read from its own live state file only", () => {
  const dir = join(root, "state"), file = join(dir, ".lead-mcp.json");
  mkdirSync(dir, { recursive: true });
  const say = (o: object) => writeFileSync(file, JSON.stringify({ pid: process.pid, port: 1, hosts: {}, ...o }));
  expect(controllerVersion(dir)).toBe(0);
  say({});
  expect(controllerVersion(dir)).toBe(0);
  say({ firstDoer: 1 });
  expect(controllerVersion(dir)).toBe(1);
  say({ firstDoer: 1, pid: 2 ** 22 + 1 });
  expect(controllerVersion(dir)).toBe(0);
  // a file that does not read proves no absence
  writeFileSync(file, '{"pid": ');
  expect(controllerVersion(dir)).toBe(undefined);
});
