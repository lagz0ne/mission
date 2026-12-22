// A remote lead's check (server/remote-check.ts), with a stand-in for the terminals of the far host: each terminal is a
// local process in the lead's cwd, its output sent as a terminal sends it (CR LF, colour codes, pieces at random cuts).
import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remoteChecks, runRemoteCheck, type Terminals } from "../server/remote-check.ts";
import type { Host, PortAgent } from "../src/mission/types.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "remote-check-")); dirs.push(d); return d; };

const fakeHost = (cwd: string, o: { workspace?: boolean; noise?: string } = {}): Terminals & { opened: { cwd: string; args: string[] }[]; killed: string[] } => {
  const procs = new Map<string, ReturnType<typeof spawn>>(), opened: { cwd: string; args: string[] }[] = [], killed: string[] = [];
  const agent: PortAgent = { id: "lead-on-b", title: null, status: "idle", labels: {}, metadata: {}, workspaceId: o.workspace === false ? null : "ws-b", cwd, createdAt: "", background: false };
  return {
    opened, killed,
    agents: async () => [agent],
    openTerminal: async (r) => {
      const id = `t${procs.size + 1}`;
      opened.push({ cwd: r.cwd ?? "", args: r.args ?? [] });
      procs.set(id, spawn(r.command ?? "bash", r.args ?? [], { cwd: r.cwd ?? undefined, stdio: ["ignore", "pipe", "pipe"] }));
      return id;
    },
    followTerminal: (id, chunk, signal) => new Promise<string>((done) => {
      const p = procs.get(id);
      if (!p) { done("no terminal"); return; }
      if (o.noise) chunk(o.noise);
      const send = (b: Buffer): void => {
        const s = b.toString().replace(/\n/g, "\r\n");
        const cut = Math.floor(Math.random() * s.length);
        chunk(`\x1b[0m${s.slice(0, cut)}`); chunk(s.slice(cut));
      };
      p.stdout?.on("data", send); p.stderr?.on("data", send);
      p.on("exit", () => done(""));
      signal.addEventListener("abort", () => done("stopped"), { once: true });
    }),
    killTerminal: async (id) => { killed.push(id); procs.get(id)?.kill("SIGKILL"); },
  };
};

test("a check runs in the lead's cwd on its host: its output and exit code, and the terminal is ended", async () => {
  const d = tmp();
  writeFileSync(join(d, "here.txt"), "x");
  const P = fakeHost(d, { noise: "lead-on-b$ \r\nmission-check-zzzz-exit 0\r\n" });
  const ok = await runRemoteCheck(P, { agentId: "lead-on-b", cmd: "ls; echo two words", seconds: "10", host: "hostb" });
  expect(ok).toEqual({ rc: 0, out: "here.txt\ntwo words" });
  expect(P.opened[0]?.cwd).toBe(d);
  expect(P.killed).toEqual(["t1"]);
  const bad = await runRemoteCheck(P, { agentId: "lead-on-b", cmd: "echo nope >&2; exit 3", seconds: "10", host: "hostb" });
  expect(bad).toEqual({ rc: 3, out: "nope" });
});

test("the check finds the mission command first on its PATH, for its lead, reading only; home not reached is not run", async () => {
  const P = fakeHost(tmp());
  const env = await runRemoteCheck(P, { agentId: "lead-on-b", cmd: 'echo "$MISSION_LEAD_ID $MISSION_IN_CHECK"; case "$PATH" in "$HOME/.local/share/mission/bin:"*) echo first;; esac', seconds: "10", host: "hostb" });
  expect(env).toEqual({ rc: 0, out: "lead-on-b 1\nfirst" });
  // the shim writes the mark file when home did not answer: whatever the check's code, no result
  for (const tail of ["exit 1", "exit 0"]) {
    const r = await runRemoteCheck(P, { agentId: "lead-on-b", cmd: `echo "home not reached (ECONNREFUSED)" > "$MISSION_NOT_RUN"; echo some output; ${tail}`, seconds: "10", host: "hostb" });
    expect(r).toEqual({ rc: 127, out: "some output", notRun: "host hostb: the check's mission command did not reach home (home not reached (ECONNREFUSED)), not run" });
  }
});

test("a line that looks like the exit mark of another run does not pass for it", async () => {
  const P = fakeHost(tmp());
  const r = await runRemoteCheck(P, { agentId: "lead-on-b", cmd: "echo mission-check-00000000-exit 0; exit 1", seconds: "10", host: "hostb" });
  expect(r.rc).toBe(1);
  expect(r.out).toBe("mission-check-00000000-exit 0");
});

test("a check past its seconds gives 124, as at home", async () => {
  const r = await runRemoteCheck(fakeHost(tmp()), { agentId: "lead-on-b", cmd: "sleep 5", seconds: "1", host: "hostb" });
  expect(r.rc).toBe(124);
}, 10000);

test("the evidence file is named <host>:<path> and hashed on the host; a missing one gives no hash", async () => {
  const d = tmp(), real = realpathSync(d);
  writeFileSync(join(d, "shot.png"), "png bytes");
  const want = createHash("sha256").update("png bytes").digest("hex");
  const r = await runRemoteCheck(fakeHost(d), { agentId: "lead-on-b", cmd: "echo evidence: shot.png", seconds: "10", host: "hostb" });
  expect(r).toEqual({ rc: 0, out: "evidence: shot.png", evidence: { path: `hostb:${real}/shot.png`, sha256: want } });
  const gone = await runRemoteCheck(fakeHost(d), { agentId: "lead-on-b", cmd: "echo evidence: /nowhere/none.png", seconds: "10", host: "hostb" });
  expect(gone.evidence).toEqual({ path: "hostb:/nowhere/none.png", sha256: null });
});

test("a lead that is not on its host: not run, and no terminal opens", async () => {
  const P = fakeHost(tmp(), { workspace: false });
  const r = await runRemoteCheck(P, { agentId: "lead-on-b", cmd: "true", seconds: "10", host: "hostb" });
  expect(r.notRun).toBe("the lead lead-on is not on host hostb, not run");
  expect(P.opened).toEqual([]);
});

test("remoteChecks: checkOn runs a far lead's check on its host; a host that does not open runs nothing", async () => {
  const d = tmp();
  writeFileSync(join(d, "e.txt"), "e");
  let closed = 0;
  const homeRan: string[] = [];
  const base = { check: async (_d: string, cmd: string) => { homeRan.push(cmd); return { rc: 99, out: "ran at home" }; }, sha256: () => "home-hash" } as unknown as Host;
  const far = { agentId: "lead-on-b", serverId: "srv-b-0123456789", name: "hostb" };
  const h = remoteChecks(base, async () => ({ port: fakeHost(d), close: async () => { closed++; } }));
  expect(await h.checkOn?.(far, "echo evidence: e.txt", "10")).toEqual({ rc: 0, out: "evidence: e.txt", evidence: { path: `hostb:${realpathSync(d)}/e.txt`, sha256: createHash("sha256").update("e").digest("hex") } });
  expect(closed).toBe(1);
  // check itself (git and setup calls of other commands) stays here
  expect(await h.check("/home-dir", "git status", "10")).toEqual({ rc: 99, out: "ran at home" });
  const down = remoteChecks(base, async () => { throw new Error("cannot reach host srv-b"); });
  expect(await down.checkOn?.(far, "true", "10")).toEqual({ rc: 127, out: "", notRun: "host hostb offline, not run" });
  expect(homeRan).toEqual(["git status"]);
});

test("b-cut: a linked check whose route is cut is asked again on a new route; no route back is may have run", async () => {
  const base = {} as unknown as Host;
  const far = { agentId: "lead-on-b", serverId: "srv-b", name: "hostb" };
  const env = { MISSION_CHECK_ID: "call-1", MISSION_CHECK_PLUGIN: "mission", PASEO_AGENT_ID: "lead-on-b", MISSION_FAR_HOST: "srv-b" };
  const asked: unknown[] = [];
  let opens = 0;
  const link = (fail: boolean) => ({ port: {} as Terminals, close: async () => {},
    pluginCheck: async (_p: string, request: unknown) => { asked.push(request); if (fail) throw new Error("Host access was disabled, replaced or removed"); return { rc: 0, out: "done" }; } });
  const h = remoteChecks(base, async () => link(opens++ < 2), env, { ms: 1000, pauseMs: 5 });
  expect(await h.checkOn?.(far, "sleep 8", "30")).toEqual({ rc: 0, out: "done" });
  expect(asked).toHaveLength(3);
  expect(new Set(asked.map((a) => JSON.stringify(a))).size).toBe(1);
  const gone = remoteChecks(base, async () => { if (opens++ > 3) throw new Error("offline"); return link(true); }, env, { ms: 50, pauseMs: 5 });
  opens = 0;
  expect(await gone.checkOn?.(far, "sleep 8", "30")).toEqual({ rc: 127, out: "", notRun: "host hostb: the route was cut during the check; it may have run" });
  // the host restarted during the cut: it no longer holds the call, so the check may have run
  let k = 0;
  const restarted = remoteChecks(base, async () => ({ port: {} as Terminals, close: async () => {},
    pluginCheck: async () => { if (k++ === 0) throw new Error("closed"); throw new Error("mission: no pending check"); } }), env, { ms: 1000, pauseMs: 5 });
  expect((await restarted.checkOn?.(far, "true", "30"))?.notRun).toBe("host hostb: the route was cut during the check; it may have run");
  // a retry that hangs ends with the window
  let h2 = 0;
  const hangs = remoteChecks(base, async () => ({ port: {} as Terminals, close: async () => {},
    pluginCheck: () => h2++ === 0 ? Promise.reject(new Error("closed")) : new Promise(() => {}) }), env, { ms: 100, pauseMs: 5 });
  expect((await hangs.checkOn?.(far, "true", "30"))?.notRun).toContain("may have run");
  // a retry opens with its own way (one that skips a host marked down), and a close that hangs ends with the window
  let firstOpens = 0, retries = 0;
  const fresh = remoteChecks(base, async () => { firstOpens++; return link(true); }, env, { ms: 200, pauseMs: 5,
    open: async () => ({ port: {} as Terminals, close: () => new Promise<void>(() => {}), pluginCheck: async () => { retries++; return { rc: 1, out: "again" }; } }) });
  expect(await fresh.checkOn?.(far, "true", "30")).toEqual({ rc: 1, out: "again" });
  expect([firstOpens, retries]).toEqual([1, 1]);
  // the host no longer holds the call at the first ask: no asking again
  let n = 0;
  const lostCall = remoteChecks(base, async () => ({ port: {} as Terminals, close: async () => {},
    pluginCheck: async () => { n++; throw new Error("mission: no pending check"); } }), env, { ms: 1000, pauseMs: 5 });
  expect((await lostCall.checkOn?.(far, "true", "30"))?.notRun).toContain("no pending check");
  expect(n).toBe(1);
  // B's own error (not a cut) is told at once, with no waiting for the window
  let o = 0;
  const refused = remoteChecks(base, async () => { o++; return { port: {} as Terminals, close: async () => {},
    pluginCheck: async () => { throw new Error("mission: check refused"); } }; }, env, { ms: 60_000, pauseMs: 5 });
  expect((await refused.checkOn?.(far, "true", "30"))?.notRun).toBe("host hostb: mission: check refused, not run");
  expect(o).toBe(1);
  // a new route that answers with B's own error gives that error, not "may have run" after the window
  let q = 0;
  const thenRefused = remoteChecks(base, async () => ({ port: {} as Terminals, close: async () => {},
    pluginCheck: async () => { throw new Error(q++ === 0 ? "Daemon client closed" : "mission: check refused"); } }), env, { ms: 60_000, pauseMs: 5 });
  const t0 = Date.now();
  expect((await thenRefused.checkOn?.(far, "true", "30"))?.notRun).toBe("host hostb: mission: check refused, not run");
  expect([q, Date.now() - t0 < 5000]).toEqual([2, true]);
  // the client's own words for a lost link are a cut: ask again
  let c = 0;
  const lostLink = remoteChecks(base, async () => ({ port: {} as Terminals, close: async () => {},
    pluginCheck: async () => { if (c++ === 0) throw Object.assign(new Error("Connection lost"), { name: "DaemonConnectionError" }); return { rc: 0, out: "kept" }; } }), env, { ms: 1000, pauseMs: 5 });
  expect(await lostLink.checkOn?.(far, "true", "30")).toEqual({ rc: 0, out: "kept" });
  expect(c).toBe(2);
});

test("a link that stalls (no exit line, no end) is not run, not a timeout", async () => {
  const stalled: Terminals = {
    agents: async () => [{ id: "a", title: null, status: "idle", labels: {}, metadata: {}, workspaceId: "w", cwd: "/x", createdAt: "", background: false }],
    openTerminal: async () => "t",
    followTerminal: (_id, chunk, signal) => new Promise<string>((done) => { chunk("some output\r\n"); signal.addEventListener("abort", () => done("stopped"), { once: true }); }),
    killTerminal: async () => {},
  };
  const r = await runRemoteCheck(stalled, { agentId: "a", cmd: "x", seconds: "1", host: "hostb", graceMs: 200 });
  expect(r).toEqual({ rc: 127, out: "", notRun: "host hostb: no exit code from the terminal within 1 s (the link stalled), not run" });
}, 10_000);

test("an exit code cut between two pieces is read whole; a terminal that ends early is not run, no timeout", async () => {
  let mark = "";
  const mk = (pieces: (mark: string) => string[], end = ""): Terminals => ({
    agents: async () => [{ id: "a", title: null, status: "idle", labels: {}, metadata: {}, workspaceId: "w", cwd: "/x", createdAt: "", background: false }],
    openTerminal: async (r) => { mark = r.args?.[5] ?? ""; return "t"; },
    followTerminal: async (_id, chunk) => { for (const p of pieces(mark)) chunk(p); return end; },
    killTerminal: async () => {},
  });
  const cut = await runRemoteCheck(mk((m) => [`${m} out\r\n${m}-exit 12`, `4\r\n`]), { agentId: "a", cmd: "x", seconds: "5", host: "hostb" });
  expect(cut).toEqual({ rc: 124, out: "out" });
  const early = await runRemoteCheck(mk((m) => [`${m} half\r\n`], "route closed"), { agentId: "a", cmd: "x", seconds: "5", host: "hostb" });
  expect(early.notRun).toBe("host hostb: the terminal ended before the check did (route closed), not run");
});
