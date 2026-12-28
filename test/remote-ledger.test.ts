// The ledger with a mission whose lead is on another host (src/mission/ledger-cmds.ts with server/remote-check.ts
// routedChecks): open, --verify and close run its checks on that host, a made-up one whose terminals are local processes
// in its own folder; ok, fail and an unreachable host (not run: no result, neither ok nor fail), and a mission whose lead
// works here, its checks on this disk and its lines as before (bash CLI parity).
import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { disk } from "../server/disk.ts";
import { type Opener, paseoLink } from "../cmds/link.ts";
import { loadConfig } from "../server/core/config.ts";
import { remoteChecks, type Terminals } from "../server/remote-check.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import type { Host } from "../src/mission/types.ts";
import { fakePort } from "./fake-paseo.ts";

const NOW = Date.parse("2026-12-15T10:00:00Z");

/** host B: its terminals run in folder b */
const hostB = (b: string): Terminals => {
  const procs = new Map<string, ReturnType<typeof spawn>>();
  return {
    agents: async () => [{ id: "lead-on-b", title: null, status: "idle", labels: {}, metadata: {}, workspaceId: "ws-b", cwd: b, createdAt: "", background: false }],
    openTerminal: async (r) => { const id = `t${procs.size}`; procs.set(id, spawn(r.command ?? "bash", r.args ?? [], { cwd: r.cwd ?? undefined, stdio: ["ignore", "pipe", "pipe"] })); return id; },
    followTerminal: (id, chunk, signal) => new Promise<string>((done) => {
      const p = procs.get(id);
      p?.stdout?.on("data", (x: Buffer) => chunk(x.toString().replace(/\n/g, "\r\n")));
      p?.on("exit", () => done(""));
      signal.addEventListener("abort", () => done("stopped"), { once: true });
    }),
    killTerminal: async (id) => { procs.get(id)?.kill("SIGKILL"); },
  };
};

test("a remote mission's checks run on its host: ok, fail, offline is not run; a mission here runs on disk as before", async () => {
  const dir = mkdtempSync(join(tmpdir(), "remote-ledger-")), proj = join(dir, "proj"), b = join(dir, "b"), led = join(dir, "led");
  try {
    for (const d of [join(proj, "docs", "handoff"), join(dir, "home", ".paseo", "agents"), b, join(led, "gamma")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(proj, "docs", "handoff", "far.md"), "# far\n");
    writeFileSync(join(proj, "docs", "handoff", "near.md"), "# near\n");
    writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { gamma: proj }, ledgerDir: led }));
    writeFileSync(join(dir, "paseo.json"), JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }));
    let said = "", offline = false;
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({
      ...remoteChecks(
        { ...disk, out: (x) => { said += x; }, say: (l) => { said += l + "\n"; }, err: (x) => { said += x; } },
        async () => { if (offline) throw new Error("no route"); return { port: hostB(b), close: async () => {} }; },
      ),
      // the tokens file, as server/host-start.ts reads it: gamma/far has its lead on host b
      farLeadOf: (m: string) => (m === "gamma/far" ? { agentId: "lead-on-b", serverId: "srv-b", name: "hostb" } : null),
    }) });
    const port = fakePort(join(dir, "paseo.json"), NOW);
    const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
    const cfg = loadConfig({ HOME: join(dir, "home"), MISSION_CONFIG: join(dir, "config.json") });
    const app = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache"), configFile: join(dir, "config.json") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
    const live = await createScope({ clock: makeTestClock({ now: NOW }), capsules: [app] }).ready;
    const run = async (...argv: string[]): Promise<string> => { said = ""; await live.run(app.main, { input: { argv, agentId: "", taskActor: "", cwd: dir } }); return said; };
    const results = (s: string): Record<string, unknown>[] => readFileSync(join(led, "gamma", `${s}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.kind === "result");

    // far: the check looks in host B's folder, never here
    expect(await run("open", "gamma/far", "s1", "slice", "--check", "test -f done.txt && echo evidence: shot.txt")).toContain("open s1 (check: proxy, fails first: yes)");
    expect(await run("ledger", "gamma/far", "--verify")).toContain("  s1: FAIL(1) [proxy]");
    writeFileSync(join(b, "done.txt"), "");
    writeFileSync(join(b, "shot.txt"), "shot");
    expect(await run("ledger", "gamma/far", "--verify")).toContain("  s1: ok [proxy] evidence: shot.txt");
    const ok = results("far").pop();
    expect(ok).toMatchObject({ res: "ok", rc: 0, evidence: `hostb:${realpathSync(b)}/shot.txt`, sha256: createHash("sha256").update("shot").digest("hex").slice(0, 16) });

    // A behavior pass on the linked host never attests to a commit here.
    expect(await run("open", "gamma/far", "branch", "test", "--check", "nice bun test ./far.test.ts")).toContain("behavior, fails first: yes");
    writeFileSync(join(b, "far.test.ts"), 'import { expect, test } from "bun:test"; test("there", async () => expect(await Bun.file("done.txt").exists()).toBe(true));');
    expect(await run("close", "gamma/far", "branch", "checked")).toContain("check at close [behavior]: ok");
    const branch = results("far").pop();
    expect(branch).toMatchObject({ res: "ok", proof: "behavior" });
    expect(branch).not.toHaveProperty("checkedSha");

    // offline: not run, no result, neither ok nor fail
    offline = true;
    const n = results("far").length;
    expect(await run("ledger", "gamma/far", "--verify")).toContain("  s1: host hostb offline, not run [proxy]");
    expect(await run("close", "gamma/far", "s1", "done")).toContain("check at close [proxy]: host hostb offline, not run. No result is written");
    expect(results("far").length).toBe(n);

    // near: on this disk, in the mission folder, the lines as before
    const markHere = join(dir, "near-ran");
    expect(await run("open", "gamma/near", "s2", "slice", "--check", `test -f ${markHere}`)).toContain("open s2 (check: proxy, fails first: yes)");
    writeFileSync(markHere, "");
    expect(await run("ledger", "gamma/near", "--verify")).toContain("  s2: ok [proxy] ");
    expect(results("near").pop()).toMatchObject({ res: "ok", rc: 0 });
    expect(results("near").pop()).not.toHaveProperty("evidence");
    expect(existsSync(join(b, "near-ran"))).toBe(false);
    await live.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);
