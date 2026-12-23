// mission migrate (src/mission/lead-cmds.ts cmdMigrate): a planned move of a lead from host B to host C, both up, on a
// made-up home and two made-up hosts behind a many port (as test/tinker/remote-start.test.ts). The scripts migrate runs
// on the hosts (B's push and its check again, C's git checks and fetch) run for real, in git worktrees of one bare
// origin; the rest of a host's terminal (the shim install) is made up, so nothing is put in this machine's home.
import { expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { disk } from "../../server/disk.ts";
import { type Opener, paseoLink } from "../../cmds/link.ts";
import { loadConfig } from "../../server/core/config.ts";
import { type HostTerm, hostLeads, type TermOpen } from "../../server/host-start.ts";
import { leadStateFile } from "../../server/lead-mcp.ts";
import { leadTokensFile, tokenStore } from "../../server/lead-tokens.ts";
import { manyPort } from "../../server/many-port.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host, PortPlan } from "../../src/mission/types.ts";
import { fakePort, loadState } from "../fake-paseo.ts";

const NOW = Date.parse("2026-12-22T10:00:00Z");
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@invalid", GIT_CONFIG_NOSYSTEM: "1" };
const MIGRATE_SCRIPT = /pushed \$b|echo same|ls-remote --exit-code|git fetch -q origin|TOOL_ACCOUNT=/;
// mission/app's check of a gh login (GitHub logins ignore case); an empty token must not fall back to the active login
const GH_CHECK = 't=$(gh auth token --user "$TOOL_ACCOUNT") && [ -n "$t" ] && [ "$(GH_TOKEN=$t gh api user --jq .login | tr A-Z a-z)" = "$(printf %s "$TOOL_ACCOUNT" | tr A-Z a-z)" ]';
// a made-up gh: its logins and tokens are lines "<login> <token>" in $GH_STUB; a login with no token gives "". With an
// empty GH_TOKEN, real gh falls back to the active login: here that is "ghost", so only the [ -n "$t" ] guard says missing
const GH_STUB = `#!/bin/sh
case "$1 $2" in
"auth token") u=$(printf %s "$4" | tr A-Z a-z); awk -v u="$u" 'tolower($1)==u { print $2; f=1 } END { exit f ? 0 : 1 }' "$GH_STUB" ;;
"api user") [ -n "$GH_TOKEN" ] || { echo ghost; exit 0; }; awk -v t="$GH_TOKEN" 'NF==2 && $2==t { print $1; f=1 } END { exit f ? 0 : 1 }' "$GH_STUB" ;;
*) exit 2 ;;
esac
`;

async function world(dir: string, extra: Record<string, unknown> = {}) {
  const proj = join(dir, "proj"), led = join(dir, "led"), origin = join(dir, "origin.git"), bRepo = join(dir, "b", "proj"), cRepo = join(dir, "c", "proj");
  for (const d of [join(dir, "home", ".paseo", "agents"), join(led, "gamma"), join(dir, "b"), join(dir, "c")]) mkdirSync(d, { recursive: true });
  const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8", env: GIT_ENV });
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  spawnSync("git", ["clone", "-q", origin, proj]);
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
  writeFileSync(join(proj, "docs", "handoff", "far.md"), "# Handoff: far\n");
  git(proj, "add", "."); git(proj, "commit", "-q", "-m", "one"); git(proj, "push", "-q", "origin", "HEAD:main"); git(proj, "fetch", "-q");
  for (const r of [bRepo, cRepo]) spawnSync("git", ["clone", "-q", origin, r]);
  const cfgFile = join(dir, "config.json");
  writeFileSync(cfgFile, JSON.stringify({ ...extra, projects: { gamma: proj }, ledgerDir: led, hosts: {
    hostb: { serverId: "srv-b", port: 4567, projects: { gamma: bRepo } }, hostc: { serverId: "srv-c", port: 4568, projects: { gamma: cRepo } } } }));
  writeFileSync(leadStateFile(led), JSON.stringify({ pid: process.pid, port: 1, hosts: { hostb: { serverId: "srv-b", remotePort: 4567 }, hostc: { serverId: "srv-c", remotePort: 4568 } } }));
  const homeState = join(dir, "home.json"), bState = join(dir, "b.json"), cState = join(dir, "c.json");
  // each fake numbers its own ids: C starts at 100, so its ids are not B's (real ids are unique)
  for (const [f, seq] of [[homeState, 0], [bState, 0], [cState, 100]] as const) writeFileSync(f, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq, calls: [] }));
  let said = "";
  const stub = join(dir, "stub");
  mkdirSync(stub, { recursive: true });
  writeFileSync(join(stub, "gh"), GH_STUB, { mode: 0o755 });
  writeFileSync(join(stub, "logins"), "octo-user tok-octo\nghost\n");
  const env = { ...GIT_ENV, PATH: `${stub}:${process.env.PATH ?? ""}`, GH_STUB: join(stub, "logins") };
  const sh = (script: string, cwd: string, args: string[]) => { const r = spawnSync("sh", ["-c", script, "sh", ...args], { cwd, encoding: "utf8", env }); return { code: r.status, out: r.stdout + r.stderr }; };
  const hooks = { afterPush: () => {}, beforePark: () => {}, release: null as null | (() => number), down: [] as string[] };
  const open = async (_serverId: string, cwd: string, _workspaceId: string) => ({
    run: async (script: string, args: string[]) => (MIGRATE_SCRIPT.test(script) ? sh(script, cwd, args) : { code: 0, out: "mission-shim-ok" }),
    close: async () => {},
  });
  const term: TermOpen = open;
  const hostTerm: HostTerm = (serverId) => open(serverId, "", "");
  // a check on B runs in its lead's worktree there (server/remote-check.ts runRemoteCheck)
  const bCwd = () => loadState(bState).agents.find((x) => !x.archivedAt)?.cwd ?? "";
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => {
    const base = hostLeads({ ...disk, out: (x) => { said += x; }, say: (l) => { said += l + "\n"; }, err: (x) => { said += x; },
      checkOn: async (_far, cmd) => { const r = sh(cmd, bCwd(), []); if (cmd.includes("pushed $b")) hooks.afterPush(); return { rc: r.code ?? 127, out: r.out }; } }, led, cfgFile, async () => true, term, hostTerm);
    const { park, releaseLeads } = base;
    // the hooks a test breaks the cutover with: a park that throws, a release that gives nothing back
    return { ...base, answers: async (sid: string) => !hooks.down.includes(sid), ...(park ? { park: (k: string, f: Parameters<typeof park>[1]) => { hooks.beforePark(); park(k, f); } } : {}),
      ...(releaseLeads ? { releaseLeads: (k: string) => (hooks.release ? hooks.release() : releaseLeads(k)) } : {}) };
  } });
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: manyPort(fakePort(homeState, NOW), [
    { name: "host hostb", port: fakePort(bState, NOW), strict: false, serverId: "srv-b" }, { name: "host hostc", port: fakePort(cState, NOW), strict: false, serverId: "srv-c" }]).port, close: async () => {} }) }) });
  const cfg = loadConfig({ HOME: join(dir, "home"), MISSION_CONFIG: cfgFile });
  const app = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache"), configFile: cfgFile }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  const scopeOf = () => createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  const run = async (...argv: string[]): Promise<{ code: number; out: string }> => {
    said = "";
    let code = 0;
    const live = await scopeOf();
    try { code = await live.run(app.main, { input: { argv, agentId: "", taskActor: "", cwd: dir } }); } catch (e) { said += String(e); code = -1; }
    await live.close();
    return { code, out: said };
  };
  const tokens = (): { mission: string; agentId: string; serverId: string }[] => { try { return Object.values(JSON.parse(readFileSync(leadTokensFile(led), "utf8")).leads); } catch { return []; } };
  const parked = (): { agentId: string }[] => { try { return JSON.parse(readFileSync(leadTokensFile(led), "utf8")).parked ?? []; } catch { return []; } };
  const ledger = () => readFileSync(join(led, "gamma", "far.jsonl"), "utf8");
  const setAgents = (f: string, patch: Record<string, unknown>) => { const st = loadState(f); for (const a of st.agents) Object.assign(a, patch); writeFileSync(f, JSON.stringify(st)); };
  const held = (): unknown => { try { return JSON.parse(readFileSync(leadTokensFile(led), "utf8")).held; } catch { return undefined; } };
  return { run, tokens, parked, held, ledger, setAgents, git, bCwd, hooks, origin, bState, cState, led };
}

const withWait0 = async (f: (dir: string) => Promise<void>) => {
  const dir = mkdtempSync(join(tmpdir(), "migrate-")), was = process.env.MISSION_MIGRATE_WAIT_S;
  process.env.MISSION_MIGRATE_WAIT_S = "0";
  try { await f(dir); } finally {
    if (was === undefined) delete process.env.MISSION_MIGRATE_WAIT_S; else process.env.MISSION_MIGRATE_WAIT_S = was;
    rmSync(dir, { recursive: true, force: true });
  }
};

test("migrate: each refusal leaves the lead on B as it was; a good one moves it to C from the pushed sha", () => withWait0(async (dir) => {
  const W = await world(dir);
  expect((await W.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  const bLead = W.tokens()[0]?.agentId ?? "", bDir = W.bCwd();
  expect(bDir).toContain("m-far");
  // B's lead did work: one commit on its branch
  writeFileSync(join(bDir, "work.txt"), "work\n");
  W.git(bDir, "add", "."); W.git(bDir, "commit", "-q", "-m", "work on B");
  const sha = W.git(bDir, "rev-parse", "HEAD").stdout.trim();
  // main moves on after B's branch forked: C's worktree starts at that newer main, and the move must still go
  const later = join(dir, "later");
  spawnSync("git", ["clone", "-q", W.origin, later]);
  writeFileSync(join(later, "later.txt"), "later\n");
  W.git(later, "add", "."); W.git(later, "commit", "-q", "-m", "main moves on"); W.git(later, "push", "-q", "origin", "HEAD:main");
  W.git(join(dir, "c", "proj"), "fetch", "-q");
  const before = W.ledger();
  const unchanged = () => {
    expect(W.tokens()).toEqual([expect.objectContaining({ agentId: bLead, serverId: "srv-b" })]);
    expect(W.parked()).toEqual([]);
    expect(W.ledger()).toBe(before);
    expect(loadState(W.cState).calls.filter((c) => c.op === "run")).toEqual([]);
  };

  // the lead on B is in a turn
  const busy = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(busy.code).toBe(1);
  expect(busy.out).toContain("preflight pass host hostc: linked, with a clone of gamma");
  expect(busy.out).toContain(`preflight FAIL lead ${bLead.slice(0, 7)} on host hostb: idle: it is in a turn`);
  expect(busy.out).toContain("the preflight failed; the lead on host hostb is unchanged and goes on");
  expect(loadState(W.cState).calls.filter((c) => c.op === "wt-create")).toEqual([]);
  unchanged();
  W.setAgents(W.bState, { status: "idle" });

  // a lead still starting is not idle
  W.setAgents(W.bState, { status: "initializing" });
  expect((await W.run("migrate", "gamma/far", "--host", "hostc")).out).toContain("its status is initializing: migrate when it is idle");
  unchanged();
  W.setAgents(W.bState, { status: "idle" });

  // a host the config does not know
  const nowhere = await W.run("migrate", "gamma/far", "--host", "hostz");
  expect(nowhere.code).toBe(1);
  expect(nowhere.out).toContain("preflight FAIL host hostz");
  unchanged();

  // uncommitted files on B: no push
  writeFileSync(join(bDir, "loose.txt"), "x\n");
  const dirty = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(dirty.code).toBe(1);
  expect(dirty.out).toContain("preflight pass git on host hostc: clean worktree, origin answers");
  expect(dirty.out).toContain("the push on host hostb did not finish (uncommitted files: the lead commits them first)");
  expect(W.git(W.origin, "rev-parse", "-q", "--verify", "refs/heads/m-far").stdout.trim()).toBe("");
  unchanged();
  rmSync(join(bDir, "loose.txt"));

  // B's lead on another branch: refused before any push
  W.git(bDir, "checkout", "-q", "-b", "side");
  const side = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(side.out).toContain("the lead works on side, not m-far");
  expect(W.git(W.origin, "rev-parse", "-q", "--verify", "refs/heads/side").stdout.trim()).toBe("");
  unchanged();
  W.git(bDir, "checkout", "-q", "m-far");

  // a turn starts on B after the push (a message does not take the lock): the check again stops the cutover
  W.hooks.afterPush = () => W.setAgents(W.bState, { status: "running" });
  const moved = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(moved.code).toBe(1);
  expect(moved.out).toContain(`checkpoint: m-far at ${sha} pushed on host hostb, fetched on host hostc`);
  expect(moved.out).toContain("the lead on host hostb moved on since the push (it is in a turn");
  unchanged();
  W.hooks.afterPush = () => {};
  W.setAgents(W.bState, { status: "idle" });

  // a good migrate: the token of B gone and B parked, C at B's sha, the lead there told where it came from
  const good = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(good.code).toBe(0);
  expect(good.out).toContain(`the lead ${bLead.slice(0, 7)} is parked`);
  const cLead = W.tokens()[0]?.agentId ?? "";
  expect(W.tokens()).toEqual([expect.objectContaining({ mission: "gamma/far", serverId: "srv-c" })]);
  expect(W.parked()).toEqual([expect.objectContaining({ agentId: bLead })]);
  const cDir = loadState(W.cState).workspaces[0]?.dir ?? "";
  expect(W.git(cDir, "rev-parse", "HEAD").stdout.trim()).toBe(sha);
  expect(readFileSync(join(cDir, "work.txt"), "utf8")).toBe("work\n");
  expect(String(loadState(W.cState).calls.find((c) => c.op === "run")?.prompt ?? "")).toContain(`This mission moved here from host hostb (a planned migrate). Your worktree is on m-far at ${sha}`);
  expect(W.ledger()).toContain(`"text":"migrate: host hostb -> host hostc (planned); lead ${bLead} parked, its worktree ${bDir} on host hostb; m-far at ${sha}"`);
  expect(W.ledger()).toContain('"text":"host: hostc (worktree ');
  expect(good.out).toContain("After that turn: mission migrate gamma/far --finish (a good turn lets the old lead go; a bad one moves the mission back)");
  // B's token is held, not gone, until C's first good turn
  expect(W.held()).toBeDefined();
  expect(loadState(W.bState).calls.filter((c) => c.op === "archive")).toEqual([]);

  // while B is parked, another migrate is refused
  expect((await W.run("migrate", "gamma/far", "--host", "hostb")).out).toContain("has a parked lead");

  // --finish: before C's turn ends, and after an error turn, refused; after a good turn, B archived and unparked
  expect((await W.run("migrate", "gamma/far", "--finish")).out).toContain("has not ended a turn yet");
  const after = { lastUserMessageAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW + 60_000).toISOString() };
  W.setAgents(W.cState, { ...after, status: "initializing" });
  expect((await W.run("migrate", "gamma/far", "--finish")).out).toContain("has not ended a turn yet");
  W.setAgents(W.cState, { ...after, status: "error", lastError: "provider not logged in" });
  // a bad first turn moves the mission back: C's lead archived, its token gone; B's same token works again, B unparked
  const bTokens = JSON.parse(readFileSync(leadTokensFile(W.led), "utf8")).held;
  const sick = await W.run("migrate", "gamma/far", "--finish");
  expect(sick.code).toBe(1);
  expect(sick.out).toContain(`the new lead on host hostc failed its first turn (its status is error: provider not logged in); it is archived. The lead ${bLead.slice(0, 7)} on host hostb goes on as before`);
  expect(JSON.parse(readFileSync(leadTokensFile(W.led), "utf8")).leads).toEqual(bTokens);
  expect(W.held()).toBeUndefined();
  expect(W.parked()).toEqual([]);
  expect(loadState(W.cState).calls.filter((c) => c.op === "archive").map((c) => c.id)).toEqual([cLead]);
  expect(W.ledger()).toContain(`"text":"migrate failed; lead on host hostb resumed (the new lead ${cLead} on host hostc failed its first turn: its status is error: provider not logged in; it is archived)"`);
  // again, and a good first turn lets B go
  W.setAgents(W.bState, { status: "idle" });
  expect((await W.run("migrate", "gamma/far", "--host", "hostc")).code).toBe(0);
  const cLead2 = W.tokens()[0]?.agentId ?? "";
  expect(cLead2).not.toBe(cLead);
  // a bad turn after the lead worked there (a later message), or a usage limit, does not move it back by itself
  const tokens2 = readFileSync(leadTokensFile(W.led), "utf8");
  for (const late of [{ lastUserMessageAt: new Date(NOW + 1_200_000).toISOString(), updatedAt: new Date(NOW + 1_260_000).toISOString(), status: "idle", lastError: "boom" },
    { ...after, status: "idle", lastError: "You've hit your usage limit" }]) {
    W.setAgents(W.cState, late);
    const kept = await W.run("migrate", "gamma/far", "--finish");
    expect(kept.code).toBe(1);
    expect(kept.out).toContain(`failed its last turn (${late.lastError}), after it worked there (or on a usage limit), so the move does not go back by itself`);
    expect(readFileSync(leadTokensFile(W.led), "utf8")).toBe(tokens2);
    expect(W.parked()).toEqual([expect.objectContaining({ agentId: bLead })]);
  }
  expect(loadState(W.cState).calls.filter((c) => c.op === "archive").map((c) => c.id)).toEqual([cLead]);
  W.setAgents(W.cState, { ...after, status: "idle", lastError: undefined });
  const fin = await W.run("migrate", "gamma/far", "--finish");
  expect(fin.code).toBe(0);
  expect(loadState(W.bState).calls.filter((c) => c.op === "archive").map((c) => c.id)).toEqual([bLead]);
  expect(W.parked()).toEqual([]);
  expect(W.held()).toBeUndefined();
  expect(W.ledger()).toContain(`"text":"migrate: lead ${bLead} on host hostb archived after the first good turn of ${cLead2.slice(0, 7)} on host hostc`);
}));

test("migrate: no handoff at the sha stops it before the cutover; a start on C that fails after it gives B its lead back", () => withWait0(async (dir) => {
  const W = await world(dir);
  expect((await W.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  const bLead = W.tokens()[0]?.agentId ?? "", bDir = W.bCwd();
  W.setAgents(W.bState, { status: "idle" });
  // the lead removed its handoff: C must not start without one
  W.git(bDir, "rm", "-q", "docs/handoff/far.md"); W.git(bDir, "commit", "-q", "-m", "no handoff");
  const none = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(none.code).toBe(1);
  expect(none.out).toContain("docs/handoff/far.md is not in");
  expect(W.tokens()).toEqual([expect.objectContaining({ agentId: bLead })]);
  W.git(bDir, "checkout", "-q", "HEAD~1", "--", "docs/handoff/far.md"); W.git(bDir, "commit", "-q", "-m", "handoff back");
  // the start on C fails after the cutover: the rollback gives B's lead the same token back (its MCP header has it), it is
  // not parked, and the ledger says so
  const tokenFile = () => JSON.parse(readFileSync(leadTokensFile(W.led), "utf8")).leads;
  const before = tokenFile();
  const st = loadState(W.cState); st.fail = { run: "provider not logged in" }; writeFileSync(W.cState, JSON.stringify(st));
  const fail = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(fail.code).toBe(1);
  expect(fail.out).toContain(`cutover: 1 token(s) of host hostb held; the lead ${bLead.slice(0, 7)} is parked`);
  expect(fail.out).toContain("The lead on host hostb goes on as before: its token works again, and its schedules run again");
  expect(tokenFile()).toEqual(before);
  expect(W.held()).toBeUndefined();
  expect(W.parked()).toEqual([]);
  expect(W.ledger()).toContain('"text":"migrate failed; lead on host hostb resumed (the start on host hostc failed: ');
  // and it can go again once C is fixed
  const st2 = loadState(W.cState); delete st2.fail; writeFileSync(W.cState, JSON.stringify(st2));
  const ok = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(ok.code).toBe(0);
  expect(W.tokens()).toEqual([expect.objectContaining({ serverId: "srv-c" })]);
  expect(W.held()).toBeDefined();
}));

test("migrate: the old lead's schedules are paused for the move, resumed when it stops, made again for the new lead when it goes", () => withWait0(async (dir) => {
  const W = await world(dir);
  expect((await W.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  const bLead = W.tokens()[0]?.agentId ?? "", bDir = W.bCwd();
  W.setAgents(W.bState, { status: "idle" });
  const plan = (id: string, name: string, target: PortPlan["target"], status = "active"): PortPlan => ({ id, name, status, prompt: `do ${name}`, cadence: { type: "every", everyMs: 3_600_000 }, target, maxRuns: null, expiresAt: null });
  const st = loadState(W.bState);
  st.plans = [
    plan("p1", "lead check", { type: "agent", agentId: bLead }),
    plan("p2", "m: far · nightly", { type: "new-agent", config: { provider: "claude", cwd: `${bDir}/sub`, mcpServers: { keyed: { type: "http", url: "http://127.0.0.1:1/mcp", headers: { Authorization: "Bearer old" } } } } }),
    plan("p3", "m: far · elsewhere", { type: "new-agent", config: { provider: "claude", cwd: "/elsewhere" } }),
    plan("p4", "m: other · x", { type: "new-agent", config: { provider: "claude", cwd: bDir } }),
    plan("p5", "old one", { type: "agent", agentId: bLead }, "paused"),
  ];
  writeFileSync(W.bState, JSON.stringify(st));
  const states = () => Object.fromEntries((loadState(W.bState).plans ?? []).map((p) => [p.id, p.status]));
  const ALL_AS_WAS = { p1: "active", p2: "active", p3: "active", p4: "active", p5: "paused" };
  // a move that stops before the cutover (B moved on after the push): paused, then resumed
  W.hooks.afterPush = () => { writeFileSync(join(bDir, "late.txt"), "late\n"); };
  const stop = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(stop.code).toBe(1);
  expect(stop.out).toContain("schedules: paused on host hostb: lead check, m: far · nightly, m: far · elsewhere");
  expect(states()).toEqual(ALL_AS_WAS);
  expect(loadState(W.bState).calls.filter((c) => c.op === "plan-set").map((c) => `${c.id} ${c.to}`)).toEqual(["p1 pause", "p2 pause", "p3 pause", "p1 resume", "p2 resume", "p3 resume"]);
  rmSync(join(bDir, "late.txt")); W.hooks.afterPush = () => {};
  // a start on C that fails: rolled back, resumed
  const c0 = loadState(W.cState); c0.fail = { run: "provider not logged in" }; writeFileSync(W.cState, JSON.stringify(c0));
  expect((await W.run("migrate", "gamma/far", "--host", "hostc")).code).toBe(1);
  expect(states()).toEqual(ALL_AS_WAS);
  const c1 = loadState(W.cState); delete c1.fail; writeFileSync(W.cState, JSON.stringify(c1));
  // the move goes: made again on C for the new lead, in C's worktree; the one outside B's worktree stays paused on B
  const ok = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(ok.code).toBe(0);
  const cLead = W.tokens()[0]?.agentId ?? "", cDir = loadState(W.cState).workspaces.find((w) => w.dir.includes("m-far"))?.dir ?? "";
  expect(cLead).not.toBe(bLead);
  expect(states()).toEqual({ p1: "paused", p2: "paused", p3: "paused", p4: "active", p5: "paused" });
  expect((loadState(W.cState).plans ?? []).map((p) => ({ name: p.name, status: p.status, prompt: p.prompt, cadence: p.cadence, target: p.target }))).toEqual([
    { name: "lead check", status: "active", prompt: "do lead check", cadence: { type: "every", everyMs: 3_600_000 }, target: { type: "agent", agentId: cLead } },
    { name: "m: far · nightly", status: "active", prompt: "do m: far · nightly", cadence: { type: "every", everyMs: 3_600_000 }, target: { type: "new-agent", config: { provider: "claude", cwd: `${cDir}/sub`, mcpServers: {} } } },
  ]);
  expect(ok.out).toContain("schedules: made again on host hostc for the new lead: lead check, m: far · nightly (without its MCP servers with a secret: keyed) (the old ones stay paused on host hostb: do not resume them); left paused on host hostb (move them by hand): m: far · elsewhere");
  expect(W.ledger()).toContain('"text":"migrate: schedules made again on host hostc: lead check, m: far · nightly (without its MCP servers with a secret: keyed); left paused on host hostb: m: far · elsewhere [made: ');
  // C's first turn fails: the move goes back; C's copies pause, B's schedules run again
  W.setAgents(W.cState, { lastUserMessageAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW + 60_000).toISOString(), status: "error", lastError: "boom" });
  const back = await W.run("migrate", "gamma/far", "--finish");
  expect(back.code).toBe(1);
  expect(states()).toEqual(ALL_AS_WAS);
  expect((loadState(W.cState).plans ?? []).map((p) => [p.name, p.status])).toEqual([["lead check", "paused"], ["m: far · nightly", "paused"]]);
  expect(back.out).toContain("schedules paused on host hostc: lead check; paused on host hostc: m: far · nightly; resumed on host hostb: lead check; resumed on host hostb: m: far · nightly; resumed on host hostb: m: far · elsewhere");
  // again; then the human archives the new lead on C by hand: the next migrate moves it back the same way, and only this
  // move's copies pause (the older ones are paused already)
  expect((await W.run("migrate", "gamma/far", "--host", "hostc")).code).toBe(0);
  const c2 = loadState(W.cState); c2.agents = c2.agents.filter((a) => a.id !== W.tokens()[0]?.agentId); writeFileSync(W.cState, JSON.stringify(c2));
  const gone = await W.run("migrate", "gamma/far", "--finish");
  expect(gone.code).toBe(1);
  expect(gone.out).toContain("is not listed on its host (a migrate stopped in its cutover, or the lead was archived there by hand); it is not on its host");
  expect(states()).toEqual(ALL_AS_WAS);
  expect((loadState(W.cState).plans ?? []).map((p) => p.status)).toEqual(["paused", "paused", "paused", "paused"]);
  expect(W.parked()).toEqual([]);
  expect(W.held()).toBeUndefined();
  expect(W.tokens()).toEqual([expect.objectContaining({ agentId: bLead })]);
}));

test("send: a start or a migrate holds the mission lock; a send waits for it, then sends nothing", () => withWait0(async (dir) => {
  const W = await world(dir);
  expect((await W.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  const was = process.env.MISSION_SEND_LOCK_S;
  process.env.MISSION_SEND_LOCK_S = "1";
  const holder = spawn("flock", [join(W.led, "gamma", ".far.lock"), "sh", "-c", "echo ok; read x"], { stdio: ["pipe", "pipe", "ignore"] });
  try {
    await new Promise((r) => holder.stdout.once("data", r));
    const n0 = loadState(W.bState).calls.filter((c) => c.op === "send").length;
    const r = await W.run("send", "gamma/far", "hello");
    expect(r.out).toContain("gamma/far is being started or moved now: nothing was sent. Send it again in a minute");
    expect(loadState(W.bState).calls.filter((c) => c.op === "send").length).toBe(n0);
    holder.stdin.end();
    await new Promise((r) => holder.once("close", r));
    const r2 = await W.run("send", "gamma/far", "hello");
    expect(r2.out).not.toContain("being started or moved");
    expect(loadState(W.bState).calls.filter((c) => c.op === "send").length).toBe(n0 + 1);
  } finally {
    holder.kill();
    if (was === undefined) delete process.env.MISSION_SEND_LOCK_S; else process.env.MISSION_SEND_LOCK_S = was;
  }
}));

test("migrate: the work tools on C by mission/app's gh check, case-blind; a wrong or empty account is missing; logins are notes", () => withWait0(async (dir) => {
  const tools = [
    { name: "gh", account: "Octo-User", check: GH_CHECK },
    { name: "gh", account: "someone-else", check: GH_CHECK },
    { name: "gh", account: "ghost", check: GH_CHECK },
    { name: "gh", check: GH_CHECK },
    { name: "leaky", check: "echo tok-leak; echo tok-err >&2; exit 3" },
  ];
  const W = await world(dir, { workTools: { gamma: tools }, logins: { claude: { use: "share", hosts: ["hostc"] }, codex: { use: "share", hosts: ["host-other"] } },
    rotation: { accounts: ["claude", "codex", "claude-work"] } });
  expect((await W.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  W.setAgents(W.bState, { status: "idle" });
  const r = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(r.code).toBe(1);
  expect(r.out).toContain("preflight pass tool gh, account Octo-User on host hostc: there");
  expect(r.out).toContain("preflight FAIL tool gh, account someone-else on host hostc: there: missing (exit 1)");
  expect(r.out).toContain("preflight FAIL tool gh, account ghost on host hostc: there: missing (exit 1)");
  expect(r.out).toContain("preflight FAIL tool gh on host hostc: there: missing (exit 1)");
  expect(r.out).toContain("preflight FAIL tool leaky on host hostc: there: missing (exit 3)");
  expect(r.out).toContain("preflight note login claude: share: carry over needs the human's click for claude on hostc");
  expect(r.out).toContain("preflight note login codex: own: host hostc signs in itself");
  expect(r.out).toContain("preflight note login claude-work: not chosen: own");
  expect(r.out).toContain("the preflight failed; the lead on host hostb is unchanged and goes on");
  // a check's output (a token) is never shown
  expect(r.out).not.toContain("tok-octo");
  for (const secret of ["tok-octo", "tok-leak", "tok-err"]) expect(r.out).not.toContain(secret);
  expect(W.tokens()).toEqual([expect.objectContaining({ serverId: "srv-b" })]);
  // with only the good account, the move goes
  const W2 = await world(join(dir, "two"), { workTools: { gamma: [tools[0]] }, logins: { claude: { use: "share", hosts: ["hostc"] } } });
  expect((await W2.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  W2.setAgents(W2.bState, { status: "idle" });
  // --host by serverId: the login note still finds the host by its name
  const ok = await W2.run("migrate", "gamma/far", "--host", "srv-c");
  expect(ok.code).toBe(0);
  expect(ok.out).toContain("preflight note login claude: share: carry over needs the human's click for claude on hostc");
  expect(W2.tokens()).toEqual([expect.objectContaining({ serverId: "srv-c" })]);
}));

test("migrate: a throw right after the hold rolls back too; a stray new token goes; a release that gives nothing leaves B parked with no token, its schedules named", () => withWait0(async (dir) => {
  const W = await world(dir);
  expect((await W.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  const bLead = W.tokens()[0]?.agentId ?? "", bDir = W.bCwd();
  W.setAgents(W.bState, { status: "idle" });
  const st = loadState(W.bState);
  st.plans = [{ id: "p1", name: "lead check", status: "active", prompt: "check", cadence: { type: "every", everyMs: 60_000 }, target: { type: "agent", agentId: bLead }, maxRuns: null, expiresAt: null }];
  writeFileSync(W.bState, JSON.stringify(st));
  const planStatus = () => loadState(W.bState).plans?.[0]?.status;
  const before = JSON.parse(readFileSync(leadTokensFile(W.led), "utf8")).leads;
  // the park throws after the hold, and a stray token of the mission (as a start that failed after its mint) is there
  W.hooks.beforePark = () => { tokenStore(leadTokensFile(W.led)).mint({ mission: "gamma/far", agentId: "stray-agent-on-c", serverId: "srv-c" }); throw new Error("the token file is locked"); };
  const r = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(r.code).toBe(1);
  expect(r.out).toContain("the start on host hostc failed (the token file is locked). The lead on host hostb goes on as before");
  expect(JSON.parse(readFileSync(leadTokensFile(W.led), "utf8")).leads).toEqual(before);
  expect(W.parked()).toEqual([]);
  expect(planStatus()).toBe("active");
  W.hooks.beforePark = () => {};
  // no way back: B's held token goes for good, B stays parked for retire, its schedule stays paused and is named
  const c0 = loadState(W.cState); c0.fail = { run: "provider not logged in" }; writeFileSync(W.cState, JSON.stringify(c0));
  W.hooks.release = () => 0;
  const r2 = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(r2.code).not.toBe(0);
  expect(r2.out).toContain("could not be given back. That lead is parked with no token");
  expect(r2.out).toContain("Its schedules stay paused on host hostb: lead check.");
  expect(W.tokens()).toEqual([]);
  expect(W.held()).toBeUndefined();
  expect(W.parked()).toEqual([expect.objectContaining({ agentId: bLead })]);
  expect(planStatus()).toBe("paused");
  expect(W.ledger()).toContain("is parked, with no token; its schedules stay paused there: lead check");
  expect(bDir).toContain("m-far");
}));

test("send: senders share the lock (two at once go); a start waits for a send's lock a little", () => withWait0(async (dir) => {
  const W = await world(dir);
  expect((await W.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  const lockFile = join(W.led, "gamma", ".far.lock");
  // a send in flight: a shared holder for about 1 s
  const sharer = spawn("flock", ["-s", lockFile, "sh", "-c", "echo ok; sleep 1"], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((r) => sharer.stdout.once("data", r));
  const n0 = loadState(W.bState).calls.filter((c) => c.op === "send").length;
  const sent = await W.run("send", "gamma/far", "hello");
  expect(sent.out).not.toContain("being started or moved");
  expect(loadState(W.bState).calls.filter((c) => c.op === "send").length).toBe(n0 + 1);
  // a start (here a refusal that needs the lock: the lead is there) waits for the send, then runs
  const again = await W.run("start", "gamma/far", "--host", "hostb");
  expect(again.out).not.toContain("another start of gamma/far runs now");
  if (sharer.exitCode === null && sharer.signalCode === null) await new Promise((r) => sharer.once("close", r));
}), 30_000);

test("migrate: one stopped in its cutover (a kill) is undone by the next migrate; retire ends a held token too", () => withWait0(async (dir) => {
  const W = await world(dir);
  expect((await W.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  const bLead = W.tokens()[0]?.agentId ?? "";
  W.setAgents(W.bState, { status: "idle" });
  const store = tokenStore(leadTokensFile(W.led));
  const before = JSON.parse(readFileSync(leadTokensFile(W.led), "utf8")).leads;
  // what a kill right after the cutover leaves: the token held, the lead parked
  const cut = () => { expect(store.hold((l) => l.mission === "gamma/far")).toBe(1); store.park({ mission: "gamma/far", agentId: bLead, serverId: "srv-b", name: "hostb" }); };
  cut();
  const r = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(r.code).toBe(1);
  expect(r.out).toContain(`a migrate of gamma/far was stopped in its cutover. The lead ${bLead.slice(0, 7)} on host hostb has its token again and goes on`);
  expect(JSON.parse(readFileSync(leadTokensFile(W.led), "utf8")).leads).toEqual(before);
  expect(W.parked()).toEqual([]);
  expect(W.ledger()).toContain(`"text":"migrate: a move stopped in its cutover is undone: lead ${bLead} on host hostb resumed (1 token(s) back)"`);
  // killed after C's token was minted, before C's agent ran: C's token goes, B's comes back
  cut();
  tokenStore(leadTokensFile(W.led)).mint({ mission: "gamma/far", agentId: "c0000000-0000-4000-8000-00000000dead", serverId: "srv-c", name: "hostc" });
  const r1 = await W.run("migrate", "gamma/far", "--host", "hostc");
  expect(r1.code).toBe(1);
  expect(r1.out).toContain(`the new lead on host hostc is not listed on its host (a migrate stopped in its cutover, or the lead was archived there by hand); it is not on its host. The lead ${bLead.slice(0, 7)} on host hostb goes on as before: its token works again. Its schedules may still be paused on host hostb: resume them there`);
  expect(JSON.parse(readFileSync(leadTokensFile(W.led), "utf8")).leads).toEqual(before);
  expect(W.parked()).toEqual([]);
  // then it goes
  expect((await W.run("migrate", "gamma/far", "--host", "hostc")).code).toBe(0);
  // a held token, then retire: it ends it
  const W2 = await world(join(dir, "two"));
  expect((await W2.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  W2.setAgents(W2.bState, { status: "idle" });
  tokenStore(leadTokensFile(W2.led)).hold((l) => l.mission === "gamma/far");
  expect(W2.held()).toBeDefined();
  expect((await W2.run("retire", "gamma/far")).code).toBe(0);
  expect(W2.held()).toBeUndefined();
  expect(W2.tokens()).toEqual([]);
}));

// ---- a recover after a host loss: mission start --host C while B is down (b-move.recover) ----
const seenFile = (W: Awaited<ReturnType<typeof world>>, seen: Record<string, number>, o: { since?: number; lookedAt?: number } = {}) =>
  writeFileSync(leadStateFile(W.led), JSON.stringify({ pid: process.pid, port: 1, hosts: { hostb: { serverId: "srv-b", remotePort: 4567 }, hostc: { serverId: "srv-c", remotePort: 4568 } }, since: o.since ?? NOW - 3_600_000, lookedAt: o.lookedAt ?? NOW - 30_000, seen }));
const downB = (W: Awaited<ReturnType<typeof world>>, down: boolean) => {
  W.hooks.down = down ? ["srv-b"] : [];
  const st = loadState(W.bState); if (down) st.fail = { read: "host b is down", archive: "host b is down" }; else delete st.fail; writeFileSync(W.bState, JSON.stringify(st));
};

test("recover: refused while host b was seen lately, answers, or origin has no branch; the lead on b stays", () => withWait0(async (dir) => {
  const W = await world(dir);
  expect((await W.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  const bLead = W.tokens()[0]?.agentId ?? "";
  const unchanged = () => { expect(W.tokens()).toEqual([expect.objectContaining({ agentId: bLead, serverId: "srv-b" })]); expect(W.parked()).toEqual([]); expect(W.held()).toBeUndefined(); };
  rmSync(leadStateFile(W.led));
  expect((await W.run("start", "gamma/far", "--host", "hostc")).out).toContain("home's controller does not run (mission daemon status), so nothing says host hostb is down");
  unchanged();
  seenFile(W, { "srv-b": NOW - 60_000 });
  expect((await W.run("start", "gamma/far", "--host", "hostc")).out).toContain("host hostb was seen 60 s ago; if it is down, start again in 60 s");
  seenFile(W, {}, { since: NOW - 90_000 });
  expect((await W.run("start", "gamma/far", "--host", "hostc")).out).toContain("home's controller started 90 s ago and has not seen host hostb since; if it is down, start again in 30 s");
  seenFile(W, { "srv-b": NOW - 600_000 }, { lookedAt: NOW - 600_000 });
  expect((await W.run("start", "gamma/far", "--host", "hostc")).out).toContain("home's controller has not looked at the hosts for 600 s");
  // seen long ago, but it answers: its lead is live
  seenFile(W, { "srv-b": NOW - 600_000 });
  const up = await W.run("start", "gamma/far", "--host", "hostc");
  expect(up.out).toContain("host hostb answers: its lead is live. To move it: mission migrate gamma/far --host hostc");
  expect(up.out).toContain("Do not start a second lead");
  unchanged();
  // down, but origin has no m-far: nothing to go on from
  downB(W, true);
  const none = await W.run("start", "gamma/far", "--host", "hostc");
  expect(none.code).toBe(1);
  expect(none.out).toContain("preflight pass host hostb: lost (no answer twice, 5 s apart; home last saw it 600 s ago)");
  expect(none.out).toContain("host hostc cannot go on from origin's m-far (origin has no m-far, or the fetch failed: nothing to go on from)");
  unchanged();
  expect(loadState(W.cState).calls.filter((c) => c.op === "run")).toEqual([]);
}), 60_000);

test("recover: host b lost, the lead goes on on c from origin; the old lead stays parked until b answers, then retire ends it", () => withWait0(async (dir) => {
  const W = await world(dir);
  expect((await W.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  const bLead = W.tokens()[0]?.agentId ?? "", bDir = W.bCwd();
  writeFileSync(join(bDir, "work.txt"), "work\n");
  W.git(bDir, "add", "."); W.git(bDir, "commit", "-q", "-m", "pushed work"); W.git(bDir, "push", "-q", "origin", "HEAD:refs/heads/m-far");
  const sha = W.git(bDir, "rev-parse", "HEAD").stdout.trim();
  writeFileSync(join(bDir, "lost.txt"), "lost\n");
  W.git(bDir, "add", "."); W.git(bDir, "commit", "-q", "-m", "never pushed");
  // a schedule on b for its lead: it cannot be read while b is down
  const st = loadState(W.bState);
  st.plans = [{ id: "p1", name: "lead check", status: "active", prompt: "check", cadence: { type: "every", everyMs: 3_600_000 }, target: { type: "agent", agentId: bLead }, maxRuns: null, expiresAt: null }];
  writeFileSync(W.bState, JSON.stringify(st));
  seenFile(W, { "srv-b": NOW - 300_000 });
  downB(W, true);
  const r = await W.run("start", "gamma/far", "--host", "hostc");
  expect(r.code).toBe(0);
  const cLead = W.tokens()[0]?.agentId ?? "";
  expect(W.tokens()).toEqual([expect.objectContaining({ serverId: "srv-c" })]);
  expect(W.parked()).toEqual([expect.objectContaining({ agentId: bLead })]);
  expect(W.held()).toBeDefined();
  expect(r.out).toContain("schedules: host hostb is down, so its schedules are not read; when it answers, mission retire gamma/far pauses them");
  expect(r.out).toContain(`checkpoint: m-far at ${sha} from origin, fetched on host hostc; work on host hostb that was not pushed is lost`);
  expect(r.out).toContain(`host lost: the old lead ${bLead.slice(0, 7)} stays parked until host hostb answers; then mission retire gamma/far archives it there and pauses its schedules. If host hostb is only cut off, its lead may still push to m-far: the new lead pulls and checks origin's m-far before each push, and never force-pushes`);
  expect(W.ledger()).toContain(`"text":"host lost: host hostb -> host hostc; lead ${bLead} parked, its token held, its worktree ${bDir} on host hostb; m-far at ${sha} from origin (work not pushed on host hostb is lost); home last saw host hostb 300 s ago, and it did not answer twice"`);
  const cDir = loadState(W.cState).workspaces[0]?.dir ?? "";
  expect(W.git(cDir, "rev-parse", "HEAD").stdout.trim()).toBe(sha);
  const prompt = String(loadState(W.cState).calls.find((c) => c.op === "run")?.prompt ?? "");
  expect(prompt).toContain(`This mission moved here from host hostb, which was lost (it did not answer). Your worktree is on m-far at ${sha}, as origin had it`);
  expect(prompt).toContain("before each push, pull and check origin's m-far; never force-push.");
  // the first good turn: the old token goes; b is still down, so its lead stays parked
  W.setAgents(W.cState, { lastUserMessageAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW + 60_000).toISOString(), status: "idle", lastError: undefined });
  const fin = await W.run("migrate", "gamma/far", "--finish");
  expect(fin.code).toBe(0);
  expect(W.held()).toBeUndefined();
  expect(W.parked()).toEqual([expect.objectContaining({ agentId: bLead })]);
  expect(W.ledger()).toContain(`"text":"host lost: lead ${bLead} on host hostb stays parked after the first good turn of ${cLead.slice(0, 7)} on host hostc; its token is gone.`);
  // the board tells it apart from a planned migrate
  const board = await W.run("board", "gamma");
  expect(board.out).toContain("Host moves in 48 h (1):\n  gamma/far · host lost: hostb -> hostc · 0 min · the old lead stays parked until hostb answers: mission retire gamma/far");
  // retire while b is down: only the old lead counts, and it waits
  const early = await W.run("retire", "gamma/far");
  expect(early.out).toContain(`host hostb does not answer yet: the old lead ${bLead.slice(0, 7)} stays parked. Run mission retire gamma/far again when host hostb is back. The lead on host hostc goes on`);
  expect(W.tokens()).toEqual([expect.objectContaining({ agentId: cLead })]);
  // b is back: retire archives the old lead there and pauses its schedule; the lead on c goes on
  downB(W, false);
  const clean = await W.run("retire", "gamma/far");
  expect(clean.out).toContain(`host hostb answers again: the old lead ${bLead.slice(0, 7)} is archived there; schedules paused there: lead check`);
  expect(clean.out).toContain(`the lead on host hostc (${cLead.slice(0, 7)}) goes on: this retire ended only the old lead`);
  expect(loadState(W.bState).calls.filter((c) => c.op === "archive").map((c) => c.id)).toEqual([bLead]);
  expect((loadState(W.bState).plans ?? []).map((p) => p.status)).toEqual(["paused"]);
  expect(W.parked()).toEqual([]);
  expect(W.tokens()).toEqual([expect.objectContaining({ agentId: cLead })]);
  expect(W.ledger()).toContain(`"text":"host lost: host hostb answers again; lead ${bLead} archived there; schedules paused there: lead check"`);
  expect((await W.run("board", "gamma")).out).toContain("  gamma/far · host lost: hostb -> hostc · 0 min\n");
}), 60_000);

test("recover: a start on c that fails, or a bad first turn, keeps the lead on b", () => withWait0(async (dir) => {
  const W = await world(dir);
  expect((await W.run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
  const bLead = W.tokens()[0]?.agentId ?? "", bDir = W.bCwd();
  W.git(bDir, "push", "-q", "origin", "HEAD:refs/heads/m-far");
  const before = readFileSync(leadTokensFile(W.led), "utf8");
  seenFile(W, { "srv-b": NOW - 300_000 });
  downB(W, true);
  const c0 = loadState(W.cState); c0.fail = { run: "provider not logged in" }; writeFileSync(W.cState, JSON.stringify(c0));
  const fail = await W.run("start", "gamma/far", "--host", "hostc");
  expect(fail.code).toBe(1);
  expect(fail.out).toContain("The lead on host hostb is kept as before: its token works again when host hostb is back. Start again when host hostc is fixed");
  expect(JSON.parse(readFileSync(leadTokensFile(W.led), "utf8")).leads).toEqual(JSON.parse(before).leads);
  expect(W.parked()).toEqual([]);
  expect(W.ledger()).toContain('"text":"recover failed; lead on host hostb kept (the start on host hostc failed: ');
  const c1 = loadState(W.cState); delete c1.fail; writeFileSync(W.cState, JSON.stringify(c1));
  expect((await W.run("start", "gamma/far", "--host", "hostc")).code).toBe(0);
  const cLead = W.tokens()[0]?.agentId ?? "";
  W.setAgents(W.cState, { lastUserMessageAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW + 60_000).toISOString(), status: "error", lastError: "boom" });
  const bad = await W.run("migrate", "gamma/far", "--finish");
  expect(bad.code).toBe(1);
  expect(bad.out).toContain(`the new lead on host hostc failed its first turn (its status is error: boom); it is archived. The lead ${bLead.slice(0, 7)} on host hostb is kept: its token works again when host hostb is back`);
  expect(W.tokens()).toEqual([expect.objectContaining({ agentId: bLead, serverId: "srv-b" })]);
  expect(W.parked()).toEqual([]);
  expect(W.ledger()).toContain(`"text":"recover failed; lead on host hostb kept (the new lead ${cLead} on host hostc failed its first turn: its status is error: boom; it is archived)"`);
  expect((await W.run("board", "gamma")).out).toContain("  gamma/far · host lost: hostb -> hostc (moved back) · 0 min\n");
}), 60_000);
