// A remote lead's check (server/remote-check.ts), with a stand-in for the terminals of the far host: each terminal is a
// local process in the lead's cwd, its output sent as a terminal sends it (CR LF, colour codes, pieces at random cuts).
import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routedChecks, runRemoteCheck, type Terminals } from "../server/remote-check.ts";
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
  const ok = await runRemoteCheck(P, { agentId: "lead-on-b", cmd: "ls; echo two words", seconds: "10" });
  expect(ok).toEqual({ rc: 0, out: "here.txt\ntwo words", sha: null });
  expect(P.opened[0]?.cwd).toBe(d);
  expect(P.killed).toEqual(["t1"]);
  const bad = await runRemoteCheck(P, { agentId: "lead-on-b", cmd: "echo nope >&2; exit 3", seconds: "10" });
  expect(bad).toEqual({ rc: 3, out: "nope", sha: null });
});

test("a line that looks like the exit mark of another run does not pass for it", async () => {
  const P = fakeHost(tmp());
  const r = await runRemoteCheck(P, { agentId: "lead-on-b", cmd: "echo mission-check-00000000-exit 0; exit 1", seconds: "10" });
  expect(r.rc).toBe(1);
  expect(r.out).toBe("mission-check-00000000-exit 0");
});

test("a check past its seconds gives 124, as at home", async () => {
  const r = await runRemoteCheck(fakeHost(tmp()), { agentId: "lead-on-b", cmd: "sleep 5", seconds: "1" });
  expect(r.rc).toBe(124);
}, 10000);

test("the evidence file is hashed on the host; a missing one gives no hash", async () => {
  const d = tmp();
  writeFileSync(join(d, "shot.png"), "png bytes");
  const want = createHash("sha256").update("png bytes").digest("hex");
  const r = await runRemoteCheck(fakeHost(d), { agentId: "lead-on-b", cmd: "echo evidence: shot.png", seconds: "10" });
  expect(r).toEqual({ rc: 0, out: "evidence: shot.png", sha: want });
  const gone = await runRemoteCheck(fakeHost(d), { agentId: "lead-on-b", cmd: "echo evidence: none.png", seconds: "10" });
  expect(gone.sha).toBe("");
});

test("a lead that is not on its host gets 127 and a reason, and no terminal opens", async () => {
  const P = fakeHost(tmp(), { workspace: false });
  const r = await runRemoteCheck(P, { agentId: "lead-on-b", cmd: "true", seconds: "10" });
  expect(r.rc).toBe(127);
  expect(r.out).toContain("not on its host");
  expect(P.opened).toEqual([]);
});

test("routedChecks: a mission with a lead on another host has its checks run there, with the hash from there; others at home", async () => {
  const d = tmp();
  writeFileSync(join(d, "e.txt"), "e");
  let closed = 0;
  const homeRan: string[] = [];
  const base = { check: async (_d: string, cmd: string) => { homeRan.push(cmd); return { rc: 99, out: "ran at home" }; }, sha256: () => "home-hash" } as unknown as Host;
  const leadOf = async (m: string) => (m === "demo/far" ? { agentId: "lead-on-b", serverId: "srv-b" } : null);
  const h = routedChecks(base, leadOf, async () => ({ port: fakeHost(d), close: async () => { closed++; } }));
  expect(await h.checkOf?.("demo/far", "/home-dir", "echo evidence: e.txt", "10")).toEqual({ rc: 0, out: "evidence: e.txt" });
  expect(h.sha256("/home-dir/e.txt")).toBe(createHash("sha256").update("e").digest("hex"));
  expect(h.sha256("/home-dir/e.txt")).toBe("home-hash");
  expect(closed).toBe(1);
  expect(await h.checkOf?.("demo/near", "/home-dir", "true", "10")).toEqual({ rc: 99, out: "ran at home" });
  expect(homeRan).toEqual(["true"]);
  // check itself (git and setup calls of other commands) stays at home
  expect(await h.check("/home-dir", "git status", "10")).toEqual({ rc: 99, out: "ran at home" });
  const down = routedChecks(base, leadOf, async () => { throw new Error("cannot reach host srv-b"); });
  expect(await down.checkOf?.("demo/far", "/x", "true", "10")).toEqual({ rc: 127, out: "the check runs on the lead's host, out of reach: cannot reach host srv-b" });
});

test("an exit code cut between two pieces is read whole; a terminal that ends early is no timeout", async () => {
  let mark = "";
  const mk = (pieces: (mark: string) => string[], end = ""): Terminals => ({
    agents: async () => [{ id: "a", title: null, status: "idle", labels: {}, metadata: {}, workspaceId: "w", cwd: "/x", createdAt: "", background: false }],
    openTerminal: async (r) => { mark = r.args?.[5] ?? ""; return "t"; },
    followTerminal: async (_id, chunk) => { for (const p of pieces(mark)) chunk(p); return end; },
    killTerminal: async () => {},
  });
  const cut = await runRemoteCheck(mk((m) => [`${m} out\r\n${m}-exit 12`, `4\r\n`]), { agentId: "a", cmd: "x", seconds: "5" });
  expect(cut).toEqual({ rc: 124, out: "out", sha: null });
  const early = await runRemoteCheck(mk((m) => [`${m} half\r\n`], "route closed"), { agentId: "a", cmd: "x", seconds: "5" });
  expect(early.rc).toBe(127);
  expect(early.out).toBe("half\nthe terminal on the host ended before the check did: route closed");
});
