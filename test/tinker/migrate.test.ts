// mission migrate (src/mission/lead-cmds.ts cmdMigrate): a planned move of a lead from host B to host C, both up, on a
// made-up home and two made-up hosts behind a many port (as test/tinker/remote-start.test.ts). A preflight or checkpoint
// that fails changes nothing: B's token and the ledger stay. A good one pushes B's branch, has C fetch that exact sha,
// takes B's token back, parks B, starts the lead on C, and archives B after C's first good turn (--finish).
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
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
import { leadTokensFile } from "../../server/lead-tokens.ts";
import { manyPort } from "../../server/many-port.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";
import { fakePort, loadState } from "../fake-paseo.ts";

const NOW = Date.parse("2026-12-22T10:00:00Z");
const SHA = "a".repeat(40);

test("migrate: refused changes nothing; a good one moves the lead from B to C and archives B after C's first turn", async () => {
  const dir = mkdtempSync(join(tmpdir(), "migrate-")), proj = join(dir, "proj"), led = join(dir, "led");
  const origin = join(dir, "origin.git"), bRepo = join(dir, "b", "proj"), cRepo = join(dir, "c", "proj");
  const waitWas = process.env.MISSION_MIGRATE_WAIT_S;
  process.env.MISSION_MIGRATE_WAIT_S = "0";
  try {
    for (const d of [join(dir, "home", ".paseo", "agents"), join(led, "gamma"), join(dir, "b"), join(dir, "c")]) mkdirSync(d, { recursive: true });
    const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@invalid", ...a], { encoding: "utf8" });
    spawnSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
    spawnSync("git", ["clone", "-q", origin, proj]);
    mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
    writeFileSync(join(proj, "docs", "handoff", "far.md"), "# Handoff: far\n");
    git(proj, "add", "."); git(proj, "commit", "-q", "-m", "one"); git(proj, "push", "-q", "origin", "HEAD:main"); git(proj, "fetch", "-q");
    for (const r of [bRepo, cRepo]) spawnSync("git", ["clone", "-q", origin, r]);
    const cfgFile = join(dir, "config.json");
    writeFileSync(cfgFile, JSON.stringify({ projects: { gamma: proj }, ledgerDir: led, hosts: {
      hostb: { serverId: "srv-b", port: 4567, projects: { gamma: bRepo } }, hostc: { serverId: "srv-c", port: 4568, projects: { gamma: cRepo } } } }));
    writeFileSync(leadStateFile(led), JSON.stringify({ pid: process.pid, port: 1, hosts: { hostb: { serverId: "srv-b", remotePort: 4567 }, hostc: { serverId: "srv-c", remotePort: 4568 } } }));
    const homeState = join(dir, "home.json"), bState = join(dir, "b.json"), cState = join(dir, "c.json");
    // each fake numbers its own ids: C starts at 100, so its ids are not B's (real ids are unique)
    for (const [f, seq] of [[homeState, 0], [bState, 0], [cState, 100]] as const) writeFileSync(f, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq, calls: [] }));
    let said = "";
    // B's push (checkOn, in the lead's worktree there) and C's terminal: what each says is set by the test
    const pushes: string[] = [];
    let pushSays = { rc: 0, out: `pushed m-far ${SHA}\n` }, cFails = "";
    const cScripts: { args: string[]; script: string }[] = [];
    const open = async (serverId: string, _cwd: string, _workspaceId: string) => ({
      run: async (script: string, args: string[]) => {
        if (serverId === "srv-c") cScripts.push({ script, args });
        return cFails !== "" && script.includes(cFails) ? { code: 1, out: "fatal: not found" } : { code: 0, out: "mission-shim-ok" };
      },
      close: async () => {},
    });
    const term: TermOpen = open;
    const hostTerm: HostTerm = (serverId) => open(serverId, "", "");
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => hostLeads({ ...disk, out: (x) => { said += x; }, say: (l) => { said += l + "\n"; }, err: (x) => { said += x; },
      checkOn: async (far, cmd) => { pushes.push(`${far.name}: ${cmd.slice(0, 20)}`); return pushSays; } }, led, cfgFile, async () => true, term, hostTerm) });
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

    expect((await run("start", "gamma/far", "--host", "hostb")).code).toBe(0);
    const bLead = tokens()[0]?.agentId ?? "";
    expect(tokens()).toEqual([expect.objectContaining({ mission: "gamma/far", serverId: "srv-b" })]);
    const before = ledger();

    // the lead on B is in a turn: the preflight says so, nothing changes
    const busy = await run("migrate", "gamma/far", "--host", "hostc");
    expect(busy.code).toBe(1);
    expect(busy.out).toContain("preflight pass host hostc: linked, with a clone of gamma");
    expect(busy.out).toContain(`preflight FAIL lead ${bLead.slice(0, 7)} on host hostb: idle: it is in a turn`);
    expect(busy.out).toContain("nothing changed, the lead on host hostb goes on");
    expect(loadState(cState).calls.filter((c) => c.op === "wt-create")).toEqual([]);

    // a host the config does not know: its row fails
    setAgents(bState, { status: "idle" });
    const nowhere = await run("migrate", "gamma/far", "--host", "hostz");
    expect(nowhere.code).toBe(1);
    expect(nowhere.out).toContain("preflight FAIL host hostz");

    // the push on B fails (uncommitted files): nothing taken
    pushSays = { rc: 1, out: "uncommitted files: the lead commits them first\n" };
    const dirty = await run("migrate", "gamma/far", "--host", "hostc");
    expect(dirty.code).toBe(1);
    expect(dirty.out).toContain("preflight pass worktree on host hostc");
    expect(dirty.out).toContain("the push on host hostb failed (uncommitted files: the lead commits them first)");

    // C cannot fetch the pushed sha: nothing taken
    pushSays = { rc: 0, out: `pushed m-far ${SHA}\n` };
    cFails = "git fetch";
    const nofetch = await run("migrate", "gamma/far", "--host", "hostc");
    expect(nofetch.code).toBe(1);
    expect(nofetch.out).toContain(`host hostc could not fetch ${SHA}`);
    expect(tokens()).toEqual([expect.objectContaining({ agentId: bLead, serverId: "srv-b" })]);
    expect(parked()).toEqual([]);
    expect(ledger()).toBe(before);
    expect(loadState(cState).calls.filter((c) => c.op === "run")).toEqual([]);

    // a good migrate: B pushed, C fetched that sha, B's token gone and B parked, the lead runs on C from that sha
    cFails = "";
    const good = await run("migrate", "gamma/far", "--host", "hostc");
    expect(good.code).toBe(0);
    expect(good.out).toContain(`checkpoint: m-far at ${SHA} pushed on host hostb, fetched on host hostc`);
    expect(good.out).toContain(`the lead ${bLead.slice(0, 7)} is parked`);
    expect(cScripts.at(-2)?.args).toEqual(["m-far", SHA]);
    const cLead = tokens()[0]?.agentId ?? "";
    expect(tokens()).toEqual([expect.objectContaining({ mission: "gamma/far", serverId: "srv-c" })]);
    expect(cLead).not.toBe(bLead);
    expect(parked()).toEqual([expect.objectContaining({ agentId: bLead })]);
    const cRun = loadState(cState).calls.find((c) => c.op === "run");
    expect(String(cRun?.prompt ?? "")).toContain(`This mission moved here from host hostb (a planned migrate). Your worktree is on m-far at ${SHA}`);
    expect(ledger()).toContain(`"text":"migrate: host hostb -> host hostc (planned); lead ${bLead} parked, its worktree `);
    expect(ledger()).toContain('"text":"host: hostc (worktree ');
    // C's first turn has not ended (no wait here): B stays parked and the command says how to finish
    expect(good.out).toContain(`After a good turn: mission migrate gamma/far --finish`);
    expect(loadState(bState).calls.filter((c) => c.op === "archive")).toEqual([]);

    // while B is parked, another migrate is refused
    const again = await run("migrate", "gamma/far", "--host", "hostb");
    expect(again.code).toBe(1);
    expect(again.out).toContain("has a parked lead");

    // --finish before C's turn ends: refused; after a good turn: B archived, unparked, the ledger says so
    const early = await run("migrate", "gamma/far", "--finish");
    expect(early.code).toBe(1);
    expect(early.out).toContain("has not ended a turn yet");
    setAgents(cState, { status: "idle", lastUserMessageAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW + 60_000).toISOString() });
    const fin = await run("migrate", "gamma/far", "--finish");
    expect(fin.code).toBe(0);
    expect(loadState(bState).calls.filter((c) => c.op === "archive").map((c) => c.id)).toEqual([bLead]);
    expect(parked()).toEqual([]);
    expect(ledger()).toContain(`"text":"migrate: lead ${bLead} on host hostb archived after the first good turn of ${cLead.slice(0, 7)} on host hostc`);
    expect(tokens().map((x) => x.serverId)).toEqual(["srv-c"]);
  } finally {
    if (waitWas === undefined) delete process.env.MISSION_MIGRATE_WAIT_S; else process.env.MISSION_MIGRATE_WAIT_S = waitWas;
    rmSync(dir, { recursive: true, force: true });
  }
});
