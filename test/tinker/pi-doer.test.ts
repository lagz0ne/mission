// A provider for doers only (config "doerOnly", such as Pi; mission/mediator-2, leg pi-doer): who starts there, what is refused before
// a thing is made, and where the checks of such a doer run. Both cores, against a made-up Paseo.
import { afterEach, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheckProcess } from "../../server/core/check.ts";
import { runCli } from "../../server/core/cli.ts";
import { loadConfig } from "../../server/core/config.ts";
import type { PaseoPort } from "../../server/core/port.ts";
import { BWRAP_ENV } from "../../server/doer-box.ts";
import { keepFirstDoers } from "../../server/first-doer.ts";
import { startPlugin } from "../../server/plugin.ts";
import { runOnApp } from "../../server/send-app.ts";
import { type CrewBook, type Place, settle } from "../../shared/crew.ts";
import { BeforeCreate } from "../../shared/home-launch.ts";
import { GUARDED } from "../../shared/provider-mode.ts";
import { fakePort, type FakeState, loadState } from "../fake-paseo.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const inBox = spawnSync("bwrap", ["--unshare-all", "--ro-bind", "/", "/", "true"], { env: BWRAP_ENV }).status === 0 ? test : test.skip;
const GO = "opencode-go/deepseek-v4.1-flash", VC = "vercel-ai-gateway/deepseek/deepseek-v4.1-flash", KEY = "p/x", NOW = Date.parse("2026-12-28T07:00:00Z");
const ONLY = { pi: { models: [GO, VC], effort: "high" } }, LEAD = "aaaaaaaa-1111-4111-8111-111111111111", PI = "bbbbbbbb-1111-4111-8111-111111111111", CLAUDE = "cccccccc-1111-4111-8111-111111111111";

/** One mission, in a worktree of its own or in the plain checkout, with its lead. */
function world(o: { config?: Record<string, unknown>; plain?: boolean } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-doer-"))), repo = join(dir, "repo"), tree = o.plain ? repo : join(dir, "x"), ledger = join(dir, "led", "p", "x.jsonl"), state = join(dir, "paseo.json");
  roots.push(dir);
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { stdio: "ignore" });
  for (const d of [repo, join(dir, "led", "p"), join(dir, "ph", "agents")]) mkdirSync(d, { recursive: true });
  g("init", "-q", "-b", "main"); g("commit", "-q", "--allow-empty", "-m", "a");
  if (!o.plain) g("worktree", "add", "-q", "-b", "x", tree);
  const file = join(dir, "config.json"), env = { HOME: dir, MISSION_CONFIG: file };
  writeFileSync(file, JSON.stringify({ projects: { p: tree }, ledgerDir: join(dir, "led"), paseoHome: join(dir, "ph"), lead: "claude/opus", worktrees: { p: false }, doerOnly: ONLY, ...o.config }));
  const row = (id: string, role: string, more = {}) => ({ id, title: "", status: "idle", labels: { project: "p", mission: "x", role }, metadata: { mission: { key: KEY, project: "p", slug: "x", role, workspace: "ws" } }, workspaceId: "ws", cwd: tree, createdAt: "2026-12-28T06:00:00Z", background: false, archivedAt: null, provider: "claude", model: "opus", mode: "auto", ...more });
  const s: FakeState = { agents: [row(LEAD, "lead")] as FakeState["agents"], workspaces: [{ id: "ws", name: "m: p/x", dir: tree, createdAt: "2026-12-28T06:00:00Z", metadata: { mission: { key: KEY, project: "p", slug: "x" } }, background: false, archivedAt: null }], schedules: [], seq: 0, calls: [] };
  writeFileSync(state, JSON.stringify(s));
  const lines = (...l: Record<string, unknown>[]) => writeFileSync(ledger, (existsSync(ledger) ? readFileSync(ledger, "utf8") : "") + l.map((x) => JSON.stringify({ t: "2026-12-28T06:00:00Z", by: "paseo-aaaaaaa", ...x }) + "\n").join(""));
  lines({ kind: "leg", leg: "a", state: "now", text: "a" });
  const w = {
    dir, tree, file, env, lines, row, over: {} as Partial<PaseoPort>, listed: [{ id: GO, label: "one " + GUARDED }, { id: VC, label: "two " + GUARDED }] as { id: string; label: string }[] | undefined, sets: [] as unknown[],
    cfg: () => loadConfig(env),
    port: (): PaseoPort => ({ ...fakePort(state, NOW), startsOnce: async () => true, providerBases: async () => ({}), providers: async () => ["claude", "pi"], serverId: async () => "srv", creation: async () => null, messageSeen: async () => false,
      providerModels: async (login) => { if (login === "claude") return [{ id: "opus", label: "opus" }]; if (!w.listed) throw new Error("no such provider"); return w.listed; }, setAgent: async (_, x) => { w.sets.push(x); }, ...w.over }),
    agents: () => loadState(state).agents, runs: () => loadState(state).calls.filter((c) => c.op === "run"),
    put: (f: (s: FakeState) => void) => { const x = loadState(state); f(x); writeFileSync(state, JSON.stringify(x)); },
    ledger: (): any[] => readFileSync(ledger, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    /** as a person at a terminal, unless id names an agent; boxed: what the plugin says of the provider of that agent */
    run: async (core: string, argv: string[], more: { id?: string; boxed?: string } = {}) => {
      const deps = { cfg: w.cfg(), agentId: more.id ?? "", tty: more.id === undefined, cwd: tree, now: () => NOW, check: (d: string, c: string, x: string) => runCheckProcess(d, c, x), paseo: async () => w.port(), ...(more.boxed ? { boxed: more.boxed } : {}) };
      const r = core === "app" ? await runOnApp(argv, deps, { tool: false }) : await runCli(argv, deps);
      return { code: r.code, out: r.stdout + r.stderr };
    },
  };
  return w;
}
const places = (w: ReturnType<typeof world>, s = "x"): any[] => JSON.parse(readFileSync(join(w.dir, "led", "p", `.${s}.crew`), "utf8")).places;
const started = (id: string, model: string, mode: string) => ({ stream: "-", kind: "step", text: `decided: doer ${id} start: model ${model}, effort high, mode ${mode}: the brief` });
const CORES = ["app", "plugin"];

test("a config that puts another role on it, or a doer without its name, is refused when it is read", () => {
  for (const [config, word] of [[{ lead: "pi/" + GO }, "lead"], [{ doer: "pi" }, "doer"], [{ reporter: "pi/" + GO }, "reporter"], [{ reviewer: { model: "pi/" + GO } }, "reviewer"], [{ rotation: { accounts: ["claude", "pi"], switchAt: 90 } }, "rotation.accounts"], [{ rotation: { accounts: ["claude"], fallback: ["pi"], switchAt: 90 } }, "rotation.fallback"]] as const) {
    const w = world({ config }), says = `config file ${w.file}: "${word}" names pi, and pi is for doers only, named at each start (doerOnly)`;
    expect(() => w.cfg()).toThrow(says);
    const bin = spawnSync("bun", [join(import.meta.dir, "../../cmds/mission.ts"), "road", KEY], { env: { PATH: process.env.PATH, ...w.env }, encoding: "utf8" });
    expect([word, bin.status, bin.stderr]).toEqual([word, 1, `mission: ${says}\n`]);
  }
  const w = world();
  expect(() => loadConfig({ ...w.env, MISSION_LEAD: "pi/" + GO })).toThrow('"lead" names pi');
  expect(w.cfg().doerOnly).toEqual(ONLY);
});

test("doer start: only by its name, as a doer, on a model of the config, at its effort, with no mode, and with its guard; a refusal makes nothing", async () => {
  const w = world(), start = (...more: string[]) => w.run("app", ["doer", "start", KEY, "the brief", ...more]);
  const no: [string[], string][] = [
    [["--model", "pi/" + GO, "--reviewer"], "pi is for doers only (config doerOnly): no reviewer runs there"],
    [["--model", "pi/openai/gpt"], `pi runs only ${GO} or ${VC}, not openai/gpt`],
    [["--model", "pi"], `pi runs only ${GO} or ${VC}, not a model of its own choice`],
    [["--model", "pi/" + GO, "--effort", "medium"], "a doer on pi runs at effort high only, not medium"],
    [["--model", "pi/" + GO, "--mode", "auto"], "pi has no modes: leave --mode out"]];
  for (const [more, says] of no) { const r = await start(...more); expect([r.code === 0, r.out]).toEqual([false, `mission: ${says}\n`]); }
  for (const model of [GO, VC]) for (const [listed, has] of [[[], "no model"], [undefined, "nothing for it"], [[{ id: GO, label: "DeepSeek" }, { id: VC, label: "DeepSeek" }], `${GO}, ${VC}`]] as const) {
    w.listed = listed as typeof w.listed;
    const r = await start("--model", "pi/" + model);
    expect([r.code === 0, r.out]).toEqual([false, `mission: pi/${model} does not start here: its guard or its key is missing (Paseo lists ${has}). No doer was started\n`]);
  }
  expect([w.runs(), w.ledger()]).toEqual([[], [expect.objectContaining({ kind: "leg" })]]);
});

test("doer start by its name: no mode is sent, its birth says where it runs, and the ledger says mode none; nothing of it can be set", async () => {
  for (const model of [GO, VC]) {
    const w = world(), r = await w.run("app", ["doer", "start", KEY, "the brief", "--model", "pi/" + model]);
    expect([r.code, r.out]).toEqual([0, expect.stringContaining(`model pi/${model}, effort high, mode none`)]);
    expect(w.runs()).toEqual([expect.objectContaining({ provider: "pi/" + model, mode: "", thinking: "high", birth: expect.objectContaining({ metadata: { mission: expect.objectContaining({ role: "doer", runs: "pi" }) } }) })]);
    expect(w.ledger().at(-1).text).toContain(`start: model pi/${model}, effort high, mode none`);
    expect(places(w)).toEqual([expect.objectContaining({ agentId: w.agents().at(-1)!.id, state: "live", runs: "pi" })]);
    const id = w.agents().at(-1)!.id;
    w.put((s) => { s.agents.at(-1)!.provider = "pi"; });
    const set = await w.run("app", ["doer", "set", KEY, "--effort", "low"]);
    expect([set.out, w.sets]).toEqual([`mission: doer ${id.slice(0, 7)} runs on pi, which has one effort and no modes: nothing of it can be set. Stop it and start another\n`, []]);
  }
  // with no name it is the usual model
  const w = world();
  expect((await w.run("app", ["doer", "start", KEY, "the brief"])).code).toBe(0);
  expect(w.runs()[0]).toMatchObject({ provider: "claude/opus", mode: "auto", birth: { metadata: { mission: { role: "doer" } } } });
  expect([w.runs()[0]!.birth.metadata.mission, places(w)[0]]).toEqual([expect.not.objectContaining({ runs: expect.anything() }), expect.not.objectContaining({ runs: expect.anything() })]);
});

/** A start that was cut: its place stays at "starting", and the ledger has no line of it. came: Paseo made the agent all the same. */
async function cut(w: ReturnType<typeof world>, came: boolean, ...more: string[]): Promise<string> {
  expect((await w.run("app", ["doer", "start", KEY, "the brief", ...more])).code).toBe(0);
  const f = join(w.dir, "led", "p", ".x.crew"), id = w.agents().at(-1)!.id, led = join(w.dir, "led", "p", "x.jsonl");
  writeFileSync(f, readFileSync(f, "utf8").replace('"state":"live"', '"state":"starting"'));
  writeFileSync(led, readFileSync(led, "utf8").split("\n").filter((l) => !l.includes(" start: model ")).join("\n"));
  w.put((s) => { if (came) Object.assign(s.agents.at(-1)!, more.length ? { provider: "pi", model: GO, mode: null, thinking: "high" } : {}); else s.agents.pop(); s.calls = []; });
  return id;
}
const lineOf = (w: ReturnType<typeof world>): string => w.ledger().map((l) => String(l.text)).find((t) => t.includes(" start: model ")) ?? "";

test("a start that was cut and whose doer came: the ledger gets the same line as of one that was not", async () => {
  const whole = world(), w = world(), ask = ["--model", "pi/" + GO];
  await whole.run("app", ["doer", "start", KEY, "the brief", ...ask]);
  const id = await cut(w, true, ...ask), r = await w.run("app", ["doer", "start", KEY, "the brief", ...ask]);
  expect([r.code, r.out]).toEqual([0, expect.stringContaining(`doer ${id} of p/x: model pi/${GO}, effort high, mode none (an earlier start made it)`)]);
  const model = (x: typeof w): string => / start: (model [^:]+)/.exec(lineOf(x))![1]!;
  expect([model(w), w.runs()]).toEqual([model(whole), []]);
  expect(model(w)).toBe(`model pi/${GO}, effort high, mode none`);
});

test("the ledger has the line of a start on it before Paseo is asked, so a cut or a model nobody names loses nothing; when no doer came it says that", async () => {
  const ask = ["--model", "pi/" + GO], START = `model pi/${GO}, effort high, mode none: by the lead`;
  const of = (w: ReturnType<typeof world>, id: string) => w.ledger().map((l) => String(l.text)).filter((t) => t.startsWith(`decided: doer ${id}`)).map((t) => t.replace(`decided: doer ${id} `, ""));
  // seen at the moment of the call; the call has no answer, and its doer comes with no model
  const w = world(); let id = "", then: string[] = [];
  w.over = { run: async (x) => { id = x.birth!.agentId; then = of(w, id); throw new Error("the connection went"); }, creation: async () => ({ state: "running" }) as any };
  expect((await w.run("app", ["doer", "start", KEY, "the brief", ...ask])).code).toBe(1);
  expect([then, places(w)[0].state]).toEqual([["start: " + START], "starting"]);
  w.over = {}; w.put((s) => { s.agents.push(w.row(id, "doer", { provider: "pi", model: null, mode: null }) as FakeState["agents"][number]); });
  expect((await w.run("app", ["doer", "start", KEY, "the brief", ...ask])).out).toContain("(an earlier start made it)");
  expect(of(w, id)).toEqual(["start: " + START]);
  // surely none was made: at once, or found by the next start
  const v = world();
  v.over = { run: async (x) => { id = x.birth!.agentId; throw new BeforeCreate("no"); } };
  expect((await v.run("app", ["doer", "start", KEY, "the brief", ...ask])).code).toBe(1);
  expect([of(v, id), places(v)]).toEqual([["start: " + START, "stop: its start made no doer"], []]);
  const u = world(), gone = await cut(u, false, ...ask); u.lines({ stream: "-", kind: "step", text: `decided: doer ${gone} start: ${START}` });
  u.over = { creation: async () => ({ phase: "failed", agentId: null, error: "no", failedStage: "agent", outcomeUnknown: false }) };
  expect((await u.run("app", ["doer", "start", KEY, "the brief", ...ask])).code).toBe(0);
  const now = u.agents().at(-1)!.id;
  expect([now === gone, of(u, gone), of(u, now)]).toEqual([false, ["start: " + START, "stop: its start made no doer"], ["start: " + START]]);
  // that is said before its place gets another id: a cut there finds it still named
  const order: string[] = [], one = { request: "r", agentId: gone, state: "starting", serverId: "srv", workspaceId: "ws", at: "2026-12-28T06:00:00Z", how: "start", runs: "pi" } as unknown as Place;
  const book = { key: KEY, hand: "doer", there: () => true, look: () => [one], read: () => [one], save: () => { order.push("saved"); } } as unknown as CrewBook;
  const none = { phase: "failed", agentId: null, error: "no", failedStage: "agent", outcomeUnknown: false }, over = { phase: "completed", agentId: gone };
  const heard = async (says: unknown, has: { id: string }[]) => { order.length = 0; await settle(book, "srv", has as never, async () => says as never, async () => has as never, [], (p, came) => { order.push((came ? "came " : "none ") + p.agentId); }); return [...order]; };
  expect(await heard(none, [])).toEqual(["none " + gone, "saved"]);
  // so is one that came: a cut there leaves its place unfinished, and the next start says it. One that Paseo made and that is gone since is neither
  expect([await heard(none, [{ id: gone }]), await heard(over, [])]).toEqual([["came " + gone, "saved"], ["saved"]]);
  // cut there, and it is there after all: its start once more, as it was, so the last word on it is true
  const back = world(), it = await cut(back, true, ...ask);
  back.lines({ stream: "-", kind: "step", text: `decided: doer ${it} start: ${START}` }, { stream: "-", kind: "step", text: `decided: doer ${it} stop: its start made no doer` });
  expect((await back.run("app", ["doer", "start", KEY, "the brief", ...ask])).out).toContain("(an earlier start made it)");
  expect(of(back, it)).toEqual(["start: " + START, "stop: its start made no doer", "start: " + START]);
  // cut there, and Paseo knows nothing of it: the same start is sent again. Its line comes once more when its doer is there, not before
  for (const made of [true, false]) {
    const y = world(), same = await cut(y, false, ...ask), stop = "stop: its start made no doer"; let at: string[] = [];
    y.lines(...["start: " + START, stop].map((t) => ({ stream: "-", kind: "step", text: `decided: doer ${same} ${t}` })));
    const run = y.port().run; y.over = { run: async (x) => { at = of(y, same); if (!made) throw new BeforeCreate("no"); return run(x); } };
    expect((await y.run("app", ["doer", "start", KEY, "the brief", ...ask])).code).toBe(made ? 0 : 1);
    expect([at, of(y, same)]).toEqual([["start: " + START, stop], ["start: " + START, stop, ...(made ? ["start: " + START] : [])]]);
  }
  // Paseo made it and it is gone since, before its place said so: found by the next start, by the start itself, or by a stop
  for (const how of ["start", "itself", "stop"]) {
    const z = world(); let its = "";
    if (how !== "itself") { its = await cut(z, false, ...ask); z.lines({ stream: "-", kind: "step", text: `decided: doer ${its} start: ${START}` }); }
    z.over = { creation: async () => over as never, ...(how === "itself" ? { run: async (x) => { its = x.birth!.agentId; throw new Error("the connection went"); } } : {}) };
    await z.run("app", how === "stop" ? ["doer", "stop", KEY, "--id", its] : ["doer", "start", KEY, "the brief", ...(how === "start" ? [] : ask)]);
    expect([how, of(z, its), places(z).some((p) => p.agentId === its)]).toEqual([how, ["start: " + START], false]);
  }
  // one that was there and is gone, as a person ended it: its start did make a doer
  const x = world(); await x.run("app", ["doer", "start", KEY, "the brief", ...ask]);
  const was = x.agents().at(-1)!.id; x.put((s) => { s.agents.pop(); });
  expect((await x.run("app", ["doer", "start", KEY, "the brief"])).code).toBe(0);
  expect([of(x, was), places(x).some((p) => p.agentId === was)]).toEqual([["start: " + START], false]);
  // any other doer: as before, after it came
  const c = world(); let early = -1;
  c.over = { run: async () => { early = c.ledger().length; throw new BeforeCreate("no"); } };
  await c.run("app", ["doer", "start", KEY, "the brief"]);
  expect([early, c.ledger().length]).toEqual([1, 1]);
});

test("the places written anew after their file was lost say again who runs there", async () => {
  for (const [ask, runs] of [[["--model", "pi/" + GO], "pi"], [[], undefined]] as const) {
    const w = world();
    await w.run("app", ["doer", "start", KEY, "the brief", ...ask]);
    rmSync(join(w.dir, "led", "p", ".x.crew"));
    expect((await w.run("app", ["doer", "start", KEY, "the brief", ...ask])).out).toContain("written anew from its live doer");
    expect(places(w)).toEqual([expect.objectContaining({ agentId: w.agents().at(-1)!.id, how: "old" })]);
    expect(places(w)[0].runs).toBe(runs);
  }
});

test("a Paseo that gives an agent an id of its own starts none there: its guard would not know it", async () => {
  const w = world();
  w.over = { startsOnce: async () => false };
  const r = await w.run("app", ["doer", "start", KEY, "the brief", "--model", "pi/" + GO]);
  expect([r.code, r.out, w.runs(), places(w)]).toEqual([1, "mission: the Paseo of this machine cannot promise to start a doer only once: update it\n", [], []]);
  expect((await w.run("app", ["doer", "start", KEY, "the brief"])).code).toBe(0);
  // asked once: a daemon that says yes, then no, gets no start without the id
  const v = world(); let asks = 0;
  v.over = { startsOnce: async () => ++asks === 1 };
  await v.run("app", ["doer", "start", KEY, "the brief", "--model", "pi/" + GO]);
  expect([asks, v.runs().map((x) => x.birth?.agentId)]).toEqual([1, [places(v)[0].agentId]]);
});

test("a start that was cut and is not cleared goes on with the provider it had, and with no other", async () => {
  for (const [first, other, runs] of [[["--model", "pi/" + GO], [], "pi"], [[], ["--model", "pi/" + GO], undefined]] as const) {
    const w = world(), id = (await cut(w, false, ...first)).slice(0, 7), again = await w.run("app", ["doer", "start", KEY, "the brief", ...other]);
    expect([again.out, w.runs()]).toEqual([`mission: an earlier start of a doer of p/x is not finished (${id}, on ${runs ?? "another provider"}): run that start again, or give its place back: mission doer stop p/x --id ${id}\n`, []]);
    expect((await w.run("app", ["doer", "start", KEY, "the brief", ...first])).code).toBe(0);
    expect([places(w).length, places(w)[0].runs]).toEqual([1, runs]);
    const v = world();
    await cut(v, false, ...first);
    await v.run("app", ["doer", "stop", KEY, "--id", places(v)[0].agentId]);
    expect((await v.run("app", ["doer", "start", KEY, "the brief", ...other])).code).toBe(0);
    expect(places(v).map((p) => p.runs)).toEqual([runs === undefined ? "pi" : undefined]);
  }
});

test("doer answer: a yes to the guard's question names its option; another question of it is not one a yes answers", async () => {
  const guard = { id: "q1", provider: "pi", name: "Pi confirm", kind: "question", title: "Run this outside the box? Why: a push", options: ["Yes", "No"] };
  for (const [ask, provider, verdict, want] of [[guard, "pi", "allow", { allow: true, why: "it may", option: "Yes" }], [guard, "pi", "deny", { allow: false, why: "it may" }],
    [guard, "claude", "allow", null], [{ ...guard, options: ["Yes", "No", "Always"] }, "pi", "allow", null], [{ ...guard, name: "Question" }, "pi", "allow", null]] as const) {
    const w = world(), got: unknown[] = [];
    w.over = { answerAgent: async (id, rid, x) => { got.push([id, rid, x]); } };
    w.put((s) => { s.agents.push(w.row(PI, "doer", { provider, model: GO, mode: null, asks: [ask] }) as FakeState["agents"][number]); });
    mkdirSync(join(w.dir, "ph", "agents", "w"));
    writeFileSync(join(w.dir, "ph", "agents", "w", PI + ".json"), JSON.stringify(w.row(PI, "doer")));
    const r = await w.run("app", ["doer", "answer", KEY, verdict, "it may"]);
    expect([ask, provider, verdict, r.code === 0, got]).toEqual([ask, provider, verdict, want !== null, want ? [[PI, "q1", want]] : []]);
  }
});

test("on another host it does not start for now", async () => {
  const w = world();
  w.over = { workspaceHost: async () => "srv_far" };
  expect((await w.run("app", ["doer", "start", KEY, "the brief", "--model", "pi/" + GO])).out).toBe("mission: pi starts only on this machine for now: p/x works on host srv_far\n");
  w.over = { workspaceHost: async () => { throw new Error("away"); } };
  expect((await w.run("app", ["doer", "start", KEY, "the brief", "--model", "pi/" + GO])).out).toBe("mission: pi starts only on this machine for now: p/x does not say where its workspace is\n");
  expect(w.runs()).toEqual([]);
});

test("adopt: an agent that Mission did not start there gets no place", async () => {
  const w = world();
  w.put((s) => { s.agents.push(w.row(PI, "doer", { provider: "pi", mode: null, workspaceId: "ws2", metadata: {} }) as FakeState["agents"][number]); });
  expect((await w.run("app", ["doer", "adopt", KEY, "it works already", "--id", "bbbbbbb"])).out).toBe("mission: pi is for doers only, and only when it is named: give --model pi/<model>\n");
});

test("the plugin opens it for a doer that Mission started there, and for nobody else", async () => {
  const w = world(), hooks: Record<string, (p: any, c: any) => Promise<any>> = {};
  const stop = startPlugin({ addHook: ((n: string, f: any) => { hooks[n] = f; return () => {}; }) as any, handle: (() => {}) as any }, { ...w.env, PASEO_HOME: join(w.dir, "ph"), MISSION_SOCKET: join(w.dir, "s") });
  try {
    const open = (labels: Record<string, string>, metadata: unknown, provider = "pi", reason = "create") => hooks["agent.open.before"]!({ request: { agentId: PI, workspaceId: "ws", provider, cwd: w.tree, reason, purpose: "interactive", title: null, background: false, labels, metadata, tools: [], env: {}, mcpServers: {} } }, {})
      .then(() => "", (e: Error) => e.message);
    const doer = { project: "p", mission: "x", role: "doer" }, born = { mission: { key: KEY, role: "doer", runs: "pi" } };
    for (const reason of ["create", "resume", "refresh"]) expect(await open(doer, born, "pi", reason)).toBe("");
    for (const labels of [{ ...doer, role: "lead" }, { ...doer, role: "reviewer" }, { ...doer, mission: "reporter", role: "lead" }, {}]) expect(await open(labels as Record<string, string>, born)).toBe("mission: pi is for doers only (config doerOnly)");
    // moved there by hand: a doer that was born on another provider
    for (const metadata of [{ mission: { key: KEY, role: "doer" } }, {}, undefined]) for (const reason of ["resume", "refresh", "import"]) expect(await open(doer, metadata, "pi", reason)).toBe("mission: pi takes only a doer that mission doer start put there (config doerOnly)");
    expect(await open({ ...doer, role: "lead" }, {}, "claude")).toBe("");
  } finally { await stop(); }
});

test("a config that does not read holds back no other agent; what was for doers only stays so", async () => {
  const w = world(), hooks: Record<string, (p: any, c: any) => Promise<any>> = {}, good = readFileSync(w.file, "utf8");
  const plugin = () => startPlugin({ addHook: ((n: string, f: any) => { hooks[n] = f; return () => {}; }) as any, handle: (() => {}) as any }, Object.defineProperty({ ...w.env, PASEO_HOME: join(w.dir, "ph"), MISSION_SOCKET: join(w.dir, "s") }, "MISSION_CONFIG", { enumerable: true, get: () => { if (goes > 0 && ++goes === 3) rmSync(w.file, { force: true }); return w.file; } }));
  let goes = 0;
  const open = (provider: string, labels: Record<string, string> = {}, metadata: unknown = {}) => hooks["agent.open.before"]!({ request: { agentId: PI, workspaceId: "ws", provider, cwd: w.tree, reason: "create", purpose: "interactive", title: null, background: false, labels, metadata, tools: [], env: {}, mcpServers: {} } }, {}).then(() => "", (e: Error) => e.message);
  const no = "mission: pi is for doers only (config doerOnly)", typo = JSON.stringify({ projects: {}, mediator: "typo" }), both = JSON.stringify({ projects: {}, mediator: "typo", doerOnly: ONLY });
  let stop = plugin();
  try {
    for (const bad of [typo, both, "{", JSON.stringify({ ...JSON.parse(good), lead: "pi/x" })]) {
      writeFileSync(w.file, bad);
      expect([bad, await open("claude"), await open("codex", { role: "reviewer" }), await open("pi")]).toEqual([bad, "", "", no]);
      expect(await open("pi", { role: "doer" }, { mission: { runs: "pi" } })).toBe("");
    }
    // the file is gone, such as while it is written anew: that is no word, now or later
    rmSync(w.file);
    expect([await open("pi"), await open("claude")]).toEqual([no, ""]);
    writeFileSync(w.file, "{");
    expect(await open("pi")).toBe(no);
    // taken out of a config that reads, it is a provider like any other
    writeFileSync(w.file, JSON.stringify({ projects: {} }));
    expect(await open("pi")).toBe("");
    await stop();
    // started on a config that does not read: its word for doers is read all the same
    writeFileSync(w.file, both); stop = plugin();
    expect([await open("claude"), await open("pi")]).toEqual(["", no]);
    // the file goes while it is read: what it said is what counts, once
    writeFileSync(w.file, good); expect(await open("pi")).toBe(no);
    goes = 1; expect(await open("pi")).toBe(no); goes = 0;
    expect(await open("pi")).toBe(no);
    writeFileSync(w.file, both);
    // and is kept when the next read has not even that
    for (const next of ["{", ""]) { writeFileSync(w.file, next); expect(await open("pi")).toBe(no); }
    rmSync(w.file);
    expect(await open("pi")).toBe(no);
  } finally { await stop(); }
});

test("the first doer of a new mission: the same rule", async () => {
  const cases: [string[], string][] = [
    [["--model", "pi/" + GO], ""],
    [["--model", "pi/openai/gpt"], `pi runs only ${GO} or ${VC}, not openai/gpt`],
    [["--model", "pi/" + GO, "--effort", "low"], "a doer on pi runs at effort high only, not low"],
    [["--model", "pi/" + GO, "--mode", "auto"], "pi has no modes: leave --mode out"]];
  for (const [ask, no] of [...cases, [["--model", "pi/" + GO], "unguarded"], [["--model", "pi/" + GO], "not made"]] as [string[], string][]) {
    const w = world(), key = "p/first";
    if (no === "unguarded") w.listed = [];
    const its = (): string[] => readFileSync(join(w.dir, "led", "p", "first.jsonl"), "utf8").split("\n").flatMap((l) => /"text":"decided: doer \S+ (\w+: [^"]*)"/.exec(l)?.[1] ?? []), start = `start: model pi/${GO}, effort high, mode none: asked by the human with the mission`; let then: string[] = [];
    const run = w.port().run;
    const deps = { cfg: w.cfg(), agentId: "", tty: true, cwd: w.tree, now: () => NOW, paseo: async () => w.port(), check: async () => ({ rc: 0, out: "" }), controllerVersion: () => 1 };
    const made = await runCli(["new", key, "make it", "--first-doer", "v1", ...ask.map((x) => x.replace(/^--(model|effort|mode)$/, "--doer-$1"))], deps);
    expect([ask, made.code, made.stderr]).toEqual([ask, 0, expect.any(String)]);
    w.over = { run: async (x) => { then = its(); if (no !== "not made" || !x.birth) return run(x); await run(x); w.put((s) => { late = s.agents.pop(); s.calls.pop(); }); throw new BeforeCreate("no such model"); } };
    let late: unknown; const look = () => keepFirstDoers({ cfg: () => w.cfg(), ports: async () => ({ listed: true, ports: [{ name: "home", id: "home", port: w.port() }], close: async () => {} }), now: () => NOW, everyMs: 0 }).look();
    await look();
    const s = JSON.parse((await runCli(["doer", "status", key, "--json"], deps)).stdout), doers = w.runs().filter((r) => r.labels.role === "doer");
    if (no === "") {
      expect(doers).toEqual([expect.objectContaining({ provider: "pi/" + GO, mode: "", thinking: "high" })]);
      expect([doers[0]!.birth.metadata.mission.runs, places(w, "first").map((p) => p.runs)]).toEqual(["pi", ["pi"]]);
      expect([then, its()]).toEqual([[start], [start]]);
    } else if (no === "not made") {
      expect([s.state, then, its()]).toEqual(["blocked", [start], [start, "stop: its start made no doer"]]);
      // it is there after all
      w.over = {}; w.put((x) => { x.agents.push(late as FakeState["agents"][number]); }); await look();
      expect([JSON.parse((await runCli(["doer", "status", key, "--json"], deps)).stdout).state, its()]).toEqual(["confirmed", [start, "stop: its start made no doer", start]]);
    } else expect([s.state, s.reason.message, doers]).toEqual(["blocked", no === "unguarded" ? `pi/${GO} does not start here: its guard or its key is missing (Paseo lists no model). No doer was started` : no, []]);
  }
});

inBox("a check that such a doer wrote runs in its box, whoever asks; one of the lead, or of another doer, runs as before", async () => {
  for (const core of CORES) for (const [by, id, model, mode, outside] of [["paseo-bbbbbbb", PI, "pi/" + GO, "none", false], ["paseo-ccccccc", CLAUDE, "claude/opus", "auto", true], ["paseo-aaaaaaa", PI, "pi/" + GO, "none", true]] as const) {
    const w = world(), mark = join(w.dir, "mark"), inside = join(w.tree, "inside");
    w.lines(started(id, model, mode), { by, stream: "s", kind: "open", text: "s", check: `echo x > ${inside}; echo x > ${mark}`, leg: "a" });
    const r = await w.run(core, ["ledger", KEY, "--verify"]);
    expect([core, by, existsSync(inside), existsSync(mark), r.out.includes("s: ok")]).toEqual([core, by, true, outside, true]);
    // a word of the config is not what says it: the ledger does
    writeFileSync(w.file, readFileSync(w.file, "utf8").replace("doerOnly", "gone"));
    rmSync(mark, { force: true });
    await w.run(core, ["ledger", KEY, "--verify"]);
    expect([core, by, existsSync(mark)]).toEqual([core, by, outside]);
  }
});

inBox("a check that such a doer brings itself runs in its box before its start is in the ledger, and closes there; the lead's own stays outside when the lead closes", async () => {
  const w = world(), mark = join(w.dir, "mark"), check = `echo x > ${mark}; test -e done`;
  const open = await w.run("plugin", ["open", KEY, "s", "s", "--check", check], { boxed: "pi" });
  expect([open.code, open.out, existsSync(mark)]).toEqual([0, expect.stringContaining("fails first: yes"), false]);
  writeFileSync(join(w.tree, "done"), "");
  const close = await w.run("plugin", ["close", KEY, "s", "done"], { boxed: "pi" });
  expect([close.code, close.out, existsSync(mark)]).toEqual([0, expect.stringContaining(": ok"), false]);
  w.lines({ stream: "t", kind: "open", text: "t", check, leg: "a" });
  await w.run("plugin", ["close", KEY, "t", "done"]);
  expect(existsSync(mark)).toBe(true);
});

inBox("before the ledger has the line of its start, a doer's check is boxed by its place or by the word of its guard; nothing takes the box away; a list that does not read runs nothing of an agent", async () => {
  const at = { request: "r", agentId: PI, state: "starting", serverId: "", workspaceId: "ws", dir: "", branch: "", reason: "", how: "start", by: "", at: "" };
  for (const core of CORES) {
    const w = world(), mark = join(w.dir, "mark"), inside = join(w.tree, "inside"), file = join(w.dir, "led", "p", ".x.crew"), check = `echo x > ${inside}; echo x > ${mark}`;
    const ledger = async (more: object = {}) => { for (const f of [mark, inside]) rmSync(f, { force: true }); const r = await w.run(core, ["ledger", KEY, "--verify"], more); return [existsSync(inside), existsSync(mark), r.out.includes("s: ok")]; };
    const put = (...p: object[]) => writeFileSync(file, JSON.stringify({ version: 1, mission: KEY, places: p }));
    w.lines({ by: "paseo-bbbbbbb", stream: "s", kind: "open", text: "s", check, leg: "a" });
    put({ ...at, runs: "pi" });
    expect([core, await ledger(), await ledger({ id: PI })]).toEqual([core, [true, false, true], [true, false, true]]);
    put(at);
    expect([core, await ledger(), await ledger({ id: PI, boxed: "pi" })]).toEqual([core, [true, true, true], [true, false, true]]);
    writeFileSync(file, "{");
    const [ran, out, ok] = await ledger({ id: CLAUDE });
    expect([core, ran, out, ok]).toEqual([core, false, false, false]);
    // with no word for doers in the config all is as it was
    writeFileSync(w.file, readFileSync(w.file, "utf8").replace("doerOnly", "gone")); put({ ...at, runs: "pi" });
    expect([core, await ledger()]).toEqual([core, [true, true, true]]);
  }
  // the command itself takes the guard's word from its environment
  const w = world(), mark = join(w.dir, "mark");
  w.lines({ by: "paseo-bbbbbbb", stream: "s", kind: "open", text: "s", check: `echo x > ${mark}`, leg: "a" });
  const bin = (env: object) => { rmSync(mark, { force: true }); const r = spawnSync("bun", [join(import.meta.dir, "../../cmds/mission.ts"), "ledger", KEY, "--verify"], { env: { PATH: process.env.PATH, ...w.env, PASEO_HOME: join(w.dir, "ph"), MISSION_SOCKET: "off", ...env }, encoding: "utf8" }); return [r.stdout.includes("s: ok"), existsSync(mark)]; };
  expect([bin({ MISSION_DOER_BOX: "pi" }), bin({})]).toEqual([[false, false], [true, true]]);
});

test("no box can be made: the check does not run and nothing is taken as its result; the line says what the lead can do, and then it runs as the lead's", async () => {
  for (const core of CORES) {
    const w = world({ plain: true }), mark = join(w.dir, "mark"), check = `echo x > ${mark}`;
    const why = "the box for this check cannot be made here (it works in a git worktree only): not run, and it does not run outside by itself. The lead may read it and take it as its own: ";
    const says = (s: string) => why + `mission log p/x ${s} "<text>" --check "<command>" (and --baseline-ok "<why>" when it passes already)`, closed = (s: string) => why + `mission open p/x ${s} "<text>" --check "<command>" (and --baseline-ok "<why>" when it passes already)`;
    w.lines(started(PI, "pi/" + GO, "none"), { by: "paseo-bbbbbbb", stream: "s", kind: "open", text: "s", check, leg: "a" });
    const verify = await w.run(core, ["ledger", KEY, "--verify"]);
    expect([core, verify.out.includes(`  s: ${says("s")} [`)]).toEqual([core, true]);
    if (core === "plugin") {
      const had = w.ledger().length, open = await w.run(core, ["open", KEY, "u", "u", "--check", check], { boxed: "pi" });
      expect([open.code, open.out, w.ledger().length]).toEqual([1, `mission: ${closed("u")}\n`, had]);
    }
    // it passes already, as nothing ran it: then the line's last words are needed
    expect((await w.run(core, ["log", KEY, "s", "the lead read it", "--check", "true"])).code).toBe(1);
    expect((await w.run(core, ["log", KEY, "s", "the lead read it", "--check", "true", "--baseline-ok", "it was done before"])).code).toBe(0);
    w.lines({ by: "paseo-bbbbbbb", stream: "s", kind: "step", text: "mine", check });
    await w.run(core, ["log", KEY, "s", "the lead read it", "--check", check, "--baseline-ok", "so"]);
    expect([core, existsSync(mark), w.ledger().some((l) => l.kind === "result")]).toEqual([core, false, false]);
    expect((await w.run(core, ["ledger", KEY, "--verify"])).out).toContain("  s: ok [");
    expect(existsSync(mark)).toBe(true);
    // written by it again, and closed: closed with no result
    w.lines({ by: "paseo-bbbbbbb", stream: "s", kind: "step", text: "mine", check: check + "; true" });
    const results = w.ledger().filter((l) => l.kind === "result").length, close = await w.run(core, ["close", KEY, "s", "done"]);
    expect([core, close.out.includes(`${closed("s")}. No result is written.\n`), w.ledger().filter((l) => l.kind === "result").length]).toEqual([core, true, results]);
    // a closed stream takes no log: what the line says works as it stands
    expect((await w.run(core, ["open", KEY, "s", "the lead read it", "--check", check, "--baseline-ok", "it was done before"])).code).toBe(0);
    expect((await w.run(core, ["close", KEY, "s", "done"])).out).toContain(": ok");
  }
});
