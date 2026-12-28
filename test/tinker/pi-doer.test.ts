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
      providerModels: async () => { if (!w.listed) throw new Error("no such provider"); return w.listed; }, setAgent: async (_, x) => { w.sets.push(x); }, ...w.over }),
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

