// The first doer the human asks for with a mission (mission/mediator-2 doer-reconcile): one owner of its launch, fixed at
// mission new --first-doer v1, on disk before the lead is dispatched. Both cores, on a made-up Paseo.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";

import { type Opener, paseoLink } from "../../cmds/link.ts";
import { runCli } from "../../server/core/cli.ts";
import { loadConfig } from "../../server/core/config.ts";
import type { PaseoPort } from "../../server/core/port.ts";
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
    ledgers, file, over, version: 1, now: Date.parse("2026-12-24T09:00:00Z"),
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
});
