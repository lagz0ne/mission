// mission start --host with "rotation" in the config (mission/account-auto-rotation; mission/bugee review M9): the lead
// starts on the account with the most room on that host: only the accounts that host has, its own usage (not the
// home's), and the usage limits its agents' last turns stopped on. Every account there out: it starts on the one back
// first, and the human is told until when.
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
import type { PaseoPort, PortUsage } from "../../server/core/port.ts";
import { hostLeads } from "../../server/host-start.ts";
import { leadStateFile } from "../../server/lead-mcp.ts";
import type { TermOpen } from "../../server/host-start.ts";
import { manyPort } from "../../server/many-port.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";
import { branchTerm } from "../branch-term.ts";
import { fakePort, loadState } from "../fake-paseo.ts";

const NOW = Date.parse("2026-12-15T10:00:00Z");
const at = (h: number): string => new Date(NOW + h * 3_600_000).toISOString();
const used = (id: string, usedPct: number, resetsAt: string): PortUsage => ({ id, status: "available", error: "", windows: [{ id: "five_hour", usedPct, resetsAt }] });

test("start --host picks the account with room on that host: its accounts, its usage, its usage limits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rotation-host-")), proj = join(dir, "proj"), led = join(dir, "led");
  const origin = join(dir, "origin.git"), bRepo = join(dir, "b", "proj");
  try {
    for (const d of [join(dir, "home", ".paseo", "agents"), join(led, "gamma"), join(dir, "b")]) mkdirSync(d, { recursive: true });
    const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@invalid", ...a], { encoding: "utf8" });
    spawnSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
    spawnSync("git", ["clone", "-q", origin, proj]);
    mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
    for (const s of ["tokenpick", "pick", "beat", "allout", "noread", "nolist", "mhome", "mthere", "rhome", "rthere"]) writeFileSync(join(proj, "docs", "handoff", `${s}.md`), `# Handoff: ${s}\n`);
    git(proj, "add", "."); git(proj, "commit", "-q", "-m", "one"); git(proj, "push", "-q", "origin", "HEAD:main"); git(proj, "fetch", "-q");
    spawnSync("git", ["clone", "-q", origin, bRepo]);
    const cfgFile = join(dir, "config.json");
    // claude-z is an account of the home only: host B does not have it
    writeFileSync(cfgFile, JSON.stringify({ projects: { gamma: proj }, ledgerDir: led, rotation: { accounts: ["claude", "claude-z", "claude-c", "claude-b"], switchAt: 95 },
      hosts: { hostb: { serverId: "srv-b", port: 4567, projects: { gamma: bRepo } } } }));
    writeFileSync(leadStateFile(led), JSON.stringify({ pid: process.pid, port: 1, hosts: { hostb: { serverId: "srv-b", remotePort: 4567 } } }));
    const homeState = join(dir, "home.json"), bState = join(dir, "b.json");
    writeFileSync(homeState, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }));
    // an agent on B whose last turn stopped on the session limit of claude-c: claude-c is out there until 13:00 (with no limit, it is before claude-b in the config and would win)
    writeFileSync(bState, JSON.stringify({ agents: [{ id: "c0000000-aaaa-4aaa-8aaa-aaaaaaaaaaaa", title: "x", status: "error", labels: {}, metadata: {}, workspaceId: "wks_x", cwd: bRepo,
      createdAt: at(-2), updatedAt: at(-1), background: false, archivedAt: null, provider: "claude-c", lastError: "You've hit your session limit · resets 1pm (UTC)" }], workspaces: [], schedules: [], seq: 0, calls: [] }));
    let said = "";
    const term: TermOpen = async (_serverId, cwd) => ({ run: async (script, args) => branchTerm(script, args, cwd) ?? ({ code: 0, out: "mission-shim-ok" }), close: async () => {} });
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => hostLeads({ ...disk, out: (x) => { said += x; }, say: (l) => { said += l + "\n"; }, err: (x) => { said += x; } }, led, cfgFile, term) });
    // the home says claude-b is full and knows nothing of claude-c: a start on B must not go by it
    const home: PaseoPort = { ...fakePort(homeState, NOW), usage: async () => [used("claude-b", 100, at(1))] };
    let bUsage: PortUsage[] = [used("claude", 99, at(2))];
    let bHas = async (): Promise<string[]> => ["claude", "claude-b", "claude-c"];
    const b: PaseoPort = { ...fakePort(bState, NOW), providerBases: async () => ({ "claude-b": "codex", "claude-c": "claude" }), usage: async () => bUsage, providers: () => bHas(),
      // each login lists the model of the config's lead: a start that changes account asks (shared/start-gate.ts)
      moveModels: async () => [{ id: "claude-opus-5-6", names: [], efforts: [] }] };
    const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: manyPort(home, [{ name: "host hostb", port: b, strict: false, serverId: "srv-b" }]).port, close: async () => {} }) }) });
    const cfg = loadConfig({ HOME: join(dir, "home"), MISSION_CONFIG: cfgFile });
    const app = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache"), configFile: cfgFile }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
    const run = async (...argv: string[]): Promise<{ code: number; out: string }> => {
      said = "";
      let code = 0;
      const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
      try { code = await live.run(app.main, { input: { argv, agentId: "", taskActor: "", cwd: dir } }); } catch (e) { said += String(e); code = -1; }
      await live.close();
      return { code, out: said };
    };
    const providerOf = (title: string): string => String(loadState(bState).calls.find((c) => c.op === "run" && c.title === title)?.provider ?? "");

    // claude is full on B, claude-z is not on B, claude-c stopped on its limit there: claude-b, though the home says it is full
    bUsage = [];
    b.rotationProfiles = async () => ({ bases: {}, keys: new Map([["claude", "tok:b"]]) });
    writeFileSync(join(dir, "account-probes.json"), JSON.stringify({ probes: [
      { key: "tok:b", at: at(0), windows: [{ id: "5h", usedPct: 97, resetsAt: at(2) }] },
    ] }));
    const prior = process.env.APP_STATE_DIR;
    process.env.APP_STATE_DIR = dir;
    const token = await run("start", "gamma/tokenpick", "--host", "hostb").finally(() => {
      if (prior === undefined) delete process.env.APP_STATE_DIR;
      else process.env.APP_STATE_DIR = prior;
      delete b.rotationProfiles;
      bUsage = [used("claude", 99, at(2))];
    });
    expect(token.code, token.out).toBe(0);
    expect(providerOf("m: gamma/tokenpick").split("/")[0]).toBe("claude-b");

    const s1 = await run("start", "gamma/pick", "--host", "hostb");
    expect(s1.code, s1.out).toBe(0);
    expect(providerOf("m: gamma/pick").split("/")[0]).toBe("claude-b");
    expect(s1.out).not.toContain("every account is out");

    // The daemon's profile declaration wins over its name and the home daemon.
    expect(loadState(bState).calls.find((c) => c.op === "run" && c.title === "m: gamma/pick")?.mode).toBe("auto-review");

    // a heartbeat on B found claude-b out a minute ago (the controller's file, by B's serverId): every account there is
    // out, and claude-b is back first, 10 min after that beat
    const probes = join(led, ".account-probes.json");
    writeFileSync(probes, JSON.stringify({ "srv-b": { shown: [{ id: "claude-b", host: "srv-b", by: "heartbeat", ok: false, why: "Token expired", at: NOW - 60_000 }] } }));
    const sb = await run("start", "gamma/beat", "--host", "hostb");
    expect(sb.code, sb.out).toBe(0);
    expect(sb.out).toContain(`every account is out; claude-b is back first, at ${new Date(NOW + 9 * 60_000).toISOString()}`);
    rmSync(probes);

    // the lead's model is at its limit on claude-b there (the controller's memory, by B's serverId); on another host it counts not
    const memory = join(led, ".account-memory.json"), limited = (on: string): string => JSON.stringify({ version: 1, models: ["opus", "sonnet", "fable"].map((model) => ({ host: on, id: "claude-b", model, until: Date.parse(at(1)), at: NOW })) });
    for (const [on, slug, out] of [["home", "mhome", false], ["srv-b", "mthere", true]] as const) {
      writeFileSync(memory, limited(on));
      const sm = await run("start", `gamma/${slug}`, "--host", "hostb");
      expect(sm.code, sm.out).toBe(0);
      expect([on, sm.code, sm.out.includes(`every account is out; claude-b is back first, at ${at(1)}`)]).toEqual([on, 0, out]);
    }
    // a login refused there that the memory still holds: the same
    for (const [on, slug, out] of [["home", "rhome", false], ["srv-b", "rthere", true]] as const) {
      writeFileSync(memory, JSON.stringify({ version: 1, refused: [[on + "\nclaude-b", { at: NOW - 60_000, asked: 0, here: NOW - 60_000 }]] }));
      const sr = await run("start", `gamma/${slug}`, "--host", "hostb");
      expect([on, sr.code, providerOf(`m: gamma/${slug}`).split("/")[0] !== "claude-b"], sr.out).toEqual([on, 0, out]);
    }
    rmSync(memory);

    // claude-b full on B too: every account there is out; claude is back first (at +2 h, before claude-c's 13:00)
    bUsage = [used("claude", 99, at(2)), used("claude-b", 100, at(4))];
    const s2 = await run("start", "gamma/allout", "--host", "hostb");
    expect(s2.code, s2.out).toBe(0);
    expect(providerOf("m: gamma/allout").split("/")[0]).toBe("claude");
    expect(s2.out).toContain(`mission: every account is out; claude is back first, at ${at(2)}: the lead waits until then`);
    expect(readFileSync(join(led, "gamma", "pick.jsonl"), "utf8")).toContain('"text":"host: hostb (worktree ');

    // B's accounts cannot be read: the pick could name one B does not have; the config's lead, and the human is told
    bHas = async () => { throw new Error("providers: timed out"); };
    const s3 = await run("start", "gamma/noread", "--host", "hostb");
    expect(s3.code, s3.out).toBe(0);
    expect(providerOf("m: gamma/noread")).toBe(cfg.lead);
    expect(s3.out).toContain(`mission: could not read its accounts on host hostb: the lead starts on ${cfg.lead}`);
    delete b.providers;
    const missing = await run("start", "gamma/nolist", "--host", "hostb");
    expect(missing.code).toBe(0);
    expect(providerOf("m: gamma/nolist")).toBe(cfg.lead);
    expect(missing.out).toContain("could not read its accounts");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
