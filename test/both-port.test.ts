// The port over two daemons (server/both-port.ts): reads of both, each change to the daemon that holds its id, a new
// thing to the home, a lead to the daemon of its workspace, an unknown id to the home. Two made-up Paseos (test/fake-paseo.ts).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bothPort, halfWrite, LEAD_POINTER, LEAD_WORDS } from "../server/both-port.ts";
import { type Config, loadConfig } from "../server/core/config.ts";
import type { PaseoPort, RunRequest, TerminalRequest } from "../server/core/port.ts";
import { bothDaemons, daemonHomes, mayHave, noSession, otherHomeOf, running } from "../server/daemon-port.ts";
import { startMode } from "../shared/provider-mode.ts";
import { startPlugin } from "../server/plugin.ts";
import { socketPort } from "../server/socket.ts";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { disk } from "../server/disk.ts";
import { type Opener, paseoLink } from "../cmds/link.ts";
import { hostOf } from "../src/mission/deps.ts";
import { mission } from "../src/mission/index.ts";
import type { Host } from "../src/mission/types.ts";
import { type FakeAgent, type FakeState, type FakeWorkspace, fakePort, loadState } from "./fake-paseo.ts";

const NOW = Date.parse("2026-12-15T10:00:00Z");
const agent = (id: string, createdAt: string, extra: Partial<FakeAgent> = {}): FakeAgent => ({ id, title: id, status: "idle", labels: {}, metadata: {}, workspaceId: null, cwd: "/w", createdAt, background: false, archivedAt: null, ...extra });
const space = (id: string, extra: Partial<FakeWorkspace> = {}): FakeWorkspace => ({ id, name: id, dir: `/w/${id}`, createdAt: "2026-12-01T00:00:00Z", metadata: {}, background: false, archivedAt: null, ...extra });

function two(): { dir: string; a: string; b: string; A: PaseoPort; B: PaseoPort; P: PaseoPort; calls: (f: string) => FakeState["calls"] } {
  const dir = mkdtempSync(join(tmpdir(), "both-port-")), a = join(dir, "a.json"), b = join(dir, "b.json");
  const st = (agents: FakeAgent[], workspaces: FakeWorkspace[], sched: string): FakeState => ({
    agents, workspaces, seq: 0, calls: [], schedules: [{ id: sched, name: sched, cadence: "every:1h", target: "new-agent:claude", status: "active", nextRunAt: null }],
  });
  writeFileSync(a, JSON.stringify(st([agent("a-old", "2026-12-10T00:00:00Z"), agent("a-new", "2026-12-14T00:00:00Z"), agent("a-bg", "2026-12-12T00:00:00Z", { background: true })], [space("wks_a")], "sch_a")));
  writeFileSync(b, JSON.stringify(st([agent("b-mid", "2026-12-12T00:00:00Z"), agent("b-same", "2026-12-14T00:00:00Z")], [space("wks_b"), space("wks_b_bg", { background: true })], "sch_b")));
  const A = fakePort(a, NOW), B = fakePort(b, NOW);
  return { dir, a, b, A, B, P: bothPort(A, B), calls: (f) => loadState(f).calls };
}
const run = (workspace: string): RunRequest => ({ workspace, provider: "claude/x", mode: "auto", thinking: "high", title: "m: p/s", labels: { role: "lead" }, prompt: "go" });

describe("a command that makes or ends a lead, with the other daemon running but not in (Fable 12-15)", () => {
  test("start, new, adopt and retire wait; reads go on; with both in, or no other, all go", () => {
    expect(LEAD_WORDS).toEqual(["start", "new", "adopt", "retire", "reporter", "doer", "migrate", "lead"]);
    for (const w of LEAD_WORDS) {
      expect(halfWrite(w, "/h/.paseo", false)).toBe(`the Paseo daemon in /h/.paseo runs but does not answer, so its leads are not seen: mission ${w} waits until it answers (else a second lead, or a retire that misses one). Try again; paseo daemon status --home /h/.paseo says how it is`);
      expect(halfWrite(w, "/h/.paseo", true)).toBe("");
      expect(halfWrite(w, "", false)).toBe("");
    }
    for (const w of ["status", "road", "who", "send", "doctor", "claim", "", "mcp"]) expect(halfWrite(w, "/h/.paseo", false)).toBe("");
  });
});

describe("reads", () => {
  test("agents ls: both, the newest first; the same time keeps the home first; no background", async () => {
    const t = two();
    try { expect((await t.P.agents("ls")).map((x) => x.id)).toEqual(["a-new", "b-same", "b-mid", "a-old"]); }
    finally { rmSync(t.dir, { recursive: true }); }
  });
  test("agents: an agent both daemons list (the home's link to a host, and that host's own daemon) shows once, the home's", async () => {
    const dir = mkdtempSync(join(tmpdir(), "both-port-")), a = join(dir, "a.json"), b = join(dir, "b.json");
    const st = (agents: FakeAgent[]): FakeState => ({ agents, workspaces: [], seq: 0, calls: [], schedules: [] });
    writeFileSync(a, JSON.stringify(st([agent("same", "2026-12-14T00:00:00Z", { title: "home" }), agent("a-only", "2026-12-13T00:00:00Z")])));
    writeFileSync(b, JSON.stringify(st([agent("same", "2026-12-14T00:00:00Z", { title: "other" })])));
    try {
      const P = bothPort(fakePort(a, NOW), fakePort(b, NOW));
      expect((await P.agents("ls")).map((x) => [x.id, x.title])).toEqual([["same", "home"], ["a-only", "a-only"]]);
      expect((await P.agents("all")).map((x) => x.id)).toEqual(["same", "a-only"]);
    } finally { rmSync(dir, { recursive: true }); }
  });
  test("agents all, workspaces, schedules: the home's, then the other's", async () => {
    const t = two();
    try {
      expect((await t.P.agents("all")).map((x) => x.id)).toEqual(["a-old", "a-new", "a-bg", "b-mid", "b-same"]);
      expect((await t.P.workspaces("ls")).map((x) => x.id)).toEqual(["wks_a", "wks_b"]);
      expect((await t.P.workspaces("all")).map((x) => x.id)).toEqual(["wks_a", "wks_b", "wks_b_bg"]);
      expect((await t.P.schedules()).map((x) => x.id)).toEqual(["sch_a", "sch_b"]);
    } finally { rmSync(t.dir, { recursive: true }); }
  });
});

describe("each change goes to the daemon that holds the id", () => {
  test("agent changes, with no read before (the port looks the id up)", async () => {
    const t = two();
    try {
      await t.P.send("b-mid", "hi", { steer: false, from: "" });
      await t.P.updateAgent("a-old", { name: "n" });
      await t.P.setAgentMetadata("b-same", { k: 1 });
      await t.P.archiveAgent("a-bg");
      expect(t.calls(t.a).map((c) => `${c.op} ${c.id ?? c.to}`)).toEqual(["update a-old", "archive a-bg"]);
      expect(t.calls(t.b).map((c) => `${c.op} ${c.id ?? c.to}`)).toEqual(["send b-mid", "agent-meta b-same"]);
    } finally { rmSync(t.dir, { recursive: true }); }
  });
  test("workspace changes and a schedule's pause", async () => {
    const t = two();
    try {
      await t.P.setWorkspaceTitle("wks_b", "T");
      await t.P.setWorkspaceMetadata("wks_a", { m: 1 });
      await t.P.archiveWorkspace("wks_b_bg");
      await t.P.pauseSchedule("sch_b");
      await t.P.pauseSchedule("sch_a");
      expect(t.calls(t.a).map((c) => `${c.op} ${c.id}`)).toEqual(["ws-meta wks_a", "pause sch_a"]);
      expect(t.calls(t.b).map((c) => `${c.op} ${c.id}`)).toEqual(["ws-title wks_b", "ws-archive wks_b_bg", "pause sch_b"]);
      expect(loadState(t.b).workspaces.find((w) => w.id === "wks_b")?.name).toBe("T");
    } finally { rmSync(t.dir, { recursive: true }); }
  });
  test("an id on neither: the home's own failure, and the other gets nothing", async () => {
    const t = two();
    try {
      await expect(t.P.updateAgent("nope", { name: "x" })).rejects.toThrow("Agent not found: nope");
      await expect(t.P.setWorkspaceTitle("wks_nope", "x")).rejects.toThrow("Workspace not found: wks_nope");
      await expect(t.P.pauseSchedule("sch_nope")).rejects.toThrow("Schedule not found: sch_nope");
      await expect(t.P.run(run("wks_nope"))).rejects.toThrow("Workspace not found: wks_nope");
      expect(t.calls(t.b)).toEqual([]);
    } finally { rmSync(t.dir, { recursive: true }); }
  });
});

describe("new things", () => {
  test("a lead goes to the daemon of its workspace, the whole request with it", async () => {
    const t = two();
    try {
      const session = { agentId: "s-1", systemPrompt: "rules", mcpServers: {} };
      const onB = await t.P.run({ ...run("wks_b"), ...{ session } });
      const onA = await t.P.run(run("wks_a"));
      expect(onB).toBe("s-1");
      expect(t.calls(t.b).map((c) => [c.op, c.workspace, c.session?.agentId])).toEqual([["run", "wks_b", "s-1"]]);
      expect(t.calls(t.a).map((c) => [c.op, c.workspace])).toEqual([["run", "wks_a"]]);
      expect(onA).not.toBe(onB);
      // the new agent is found where it is
      await t.P.updateAgent("s-1", { name: "lead" });
      expect(t.calls(t.b).at(-1)).toMatchObject({ op: "update", id: "s-1" });
    } finally { rmSync(t.dir, { recursive: true }); }
  });
  test("a workspace and a worktree go to the home", async () => {
    const t = two();
    try {
      const made: string[] = [];
      const A: PaseoPort = { ...t.A, createWorktree: async (r) => { made.push(`a ${r.branch}`); return { id: "wks_wt", dir: "/wt" }; } };
      const B: PaseoPort = { ...t.B, createWorktree: async (r) => { made.push(`b ${r.branch}`); return { id: "x", dir: "/x" }; } };
      const P = bothPort(A, B);
      await P.createWorkspace("/w/new", "m: p/s", {});
      expect(await P.createWorktree({ repo: "/r", branch: "m/s", base: "main", fresh: true })).toEqual({ id: "wks_wt", dir: "/wt" });
      expect(t.calls(t.a).map((c) => c.op)).toEqual(["ws-create"]);
      expect(t.calls(t.b)).toEqual([]);
      expect(made).toEqual(["a m/s"]);
    } finally { rmSync(t.dir, { recursive: true }); }
  });
});

describe("terminals", () => {
  const termy = (name: string, log: string[]): Pick<PaseoPort, "openTerminal" | "followTerminal" | "killTerminal"> => ({
    openTerminal: async (r: TerminalRequest) => { log.push(`${name} open ${r.workspaceId}`); return `${name}-t1`; },
    followTerminal: async (id) => { log.push(`${name} follow ${id}`); return ""; },
    killTerminal: async (id) => { log.push(`${name} kill ${id}`); },
  });
  test("one opens on the daemon of its workspace; follow and kill go where it opened", async () => {
    const t = two(), log: string[] = [];
    try {
      const P = bothPort({ ...t.A, ...termy("a", log) }, { ...t.B, ...termy("b", log) });
      const req = { cwd: "/w", workspaceId: "wks_b", name: "n", command: "sh", args: [] };
      const id = await P.openTerminal?.(req) ?? "";
      await P.followTerminal?.(id, () => {}, new AbortController().signal);
      await P.killTerminal?.(id);
      expect(log).toEqual(["b open wks_b", "b follow b-t1", "b kill b-t1"]);
    } finally { rmSync(t.dir, { recursive: true }); }
  });
  test("no terminals on either: the port has none", () => {
    const t = two();
    try { expect("openTerminal" in t.P).toBe(false); }
    finally { rmSync(t.dir, { recursive: true }); }
  });
  test("terminals on one only: a workspace of the other says so", async () => {
    const t = two(), log: string[] = [];
    try {
      const P = bothPort({ ...t.A, ...termy("a", log) }, t.B);
      await expect(P.openTerminal?.({ cwd: "/w", workspaceId: "wks_b", name: "n", command: "sh", args: [] })).rejects.toThrow("no terminals");
    } finally { rmSync(t.dir, { recursive: true }); }
  });
});

describe("the wiring (server/daemon-port.ts)", () => {
  test("the other home: the live one when the home is Mission's, else Mission's", () => {
    expect(otherHomeOf("/m/own", "/m/live", "/m/own")).toBe("/m/live");
    expect(otherHomeOf("/m/live", "/m/live", "/m/own")).toBe("/m/own");
    // a scratch home (a test's PASEO_HOME) never merges with the real daemons
    expect(otherHomeOf("/m/test", "/m/live", "/m/own")).toBe("");
    // the two words name one home: no other
    expect(otherHomeOf("/m/one", "/m/one", "/m/one/")).toBe("");
  });
  test("the homes from the config file and the environment", () => {
    const dir = mkdtempSync(join(tmpdir(), "both-homes-"));
    try {
      const cfg = join(dir, "config.json");
      writeFileSync(cfg, JSON.stringify({ paseoHome: "~/p", daemonHome: "~/d" }));
      expect(daemonHomes({ HOME: "/h", MISSION_CONFIG: cfg })).toEqual({ live: "/h/p", own: "/h/d" });
      expect(daemonHomes({ HOME: "/h", MISSION_CONFIG: join(dir, "none.json") })).toEqual({ live: "/h/.paseo", own: "/h/.local/share/mission-daemon/home" });
      expect(daemonHomes({ HOME: "/h", MISSION_CONFIG: cfg, MISSION_DAEMON_HOME: "/x" }).own).toBe("/x");
    } finally { rmSync(dir, { recursive: true }); }
  });
  test("one daemon absent: no paseo.pid, or one whose process is gone, is not running", () => {
    const dir = mkdtempSync(join(tmpdir(), "both-pid-"));
    try {
      expect(running(dir)).toBe(false);
      expect(running("")).toBe(false);
      writeFileSync(join(dir, "paseo.pid"), JSON.stringify({ pid: 2 ** 22 + 12345, listen: "unix:///nowhere" }));
      expect(running(dir)).toBe(false);
      // a live pid whose socket is gone: another process has the pid now
      writeFileSync(join(dir, "paseo.pid"), JSON.stringify({ pid: process.pid, listen: `unix://${join(dir, "paseo.sock")}` }));
      expect(running(dir)).toBe(false);
      writeFileSync(join(dir, "paseo.sock"), "");
      expect(running(dir)).toBe(true);
      // a daemon on TCP: the pid alone
      writeFileSync(join(dir, "paseo.pid"), JSON.stringify({ pid: process.pid, listen: "127.0.0.1:6767" }));
      expect(running(dir)).toBe(true);
    } finally { rmSync(dir, { recursive: true }); }
  });
  test("a lead's run on a daemon that is not Mission's: no session, the rules back in its first prompt", async () => {
    const seen: RunRequest[] = [];
    const t = two();
    try {
      const P = noSession({ ...t.A, run: async (r) => { seen.push(r); return "id"; } });
      await P.run({ ...run("wks_a"), prompt: `start.\n${LEAD_POINTER}`, ...{ session: { agentId: "s", systemPrompt: "THE RULES", mcpServers: {} } } });
      await P.run(run("wks_a"));
      // a field the request gets later goes on as it is
      await P.run({ ...run("wks_a"), ...{ later: 1 } });
      const later = { ...run("wks_a"), ...{ later: 1 } };
      expect(seen).toEqual([{ ...run("wks_a"), prompt: "start.\nTHE RULES" }, run("wks_a"), later]);
    } finally { rmSync(t.dir, { recursive: true }); }
  });
  test("the pointer is the one src/mission/lead-cmds.ts writes", () => {
    expect(readFileSync(join(import.meta.dir, "..", "src", "mission", "lead-cmds.ts"), "utf8")).toContain(`}${LEAD_POINTER}\``);
  });
});

describe("a daemon that fails, and an id on both", () => {
  const failing = (p: PaseoPort): PaseoPort => ({ ...p, agents: async () => { throw new Error("socket closed"); }, workspaces: async () => { throw new Error("socket closed"); }, schedules: async () => { throw new Error("socket closed"); } });
  test("the routing before a change: the other's failure leaves the id to the home", async () => {
    const t = two();
    try {
      const P = bothPort(t.A, failing(t.B), "the Paseo daemon in /b");
      await P.updateAgent("a-old", { name: "n" });
      await P.setWorkspaceTitle("wks_a", "T");
      await P.pauseSchedule("sch_a");
      expect(t.calls(t.a).map((c) => c.op)).toEqual(["update", "ws-title", "pause"]);
      await expect(P.updateAgent("b-mid", { name: "n" })).rejects.toThrow("Agent not found: b-mid");
    } finally { rmSync(t.dir, { recursive: true }); }
  });
  test("a list of both: the other's failure fails the read, and names that daemon", async () => {
    const t = two();
    try {
      const P = bothPort(t.A, failing(t.B), "the Paseo daemon in /b");
      for (const read of [() => P.agents("ls"), () => P.agents("all"), () => P.workspaces("ls"), () => P.schedules()]) await expect(read()).rejects.toThrow("the Paseo daemon in /b: socket closed");
    } finally { rmSync(t.dir, { recursive: true }); }
  });
  test("an id on both daemons goes to the home, by a read or by the lookup, whichever answers last", async () => {
    const t = two();
    try {
      const st = loadState(t.b);
      st.agents.push(agent("a-old", "2026-12-10T00:00:00Z"));
      writeFileSync(t.b, JSON.stringify(st));
      const late = (p: PaseoPort): PaseoPort => ({ ...p, agents: async (v) => { await Bun.sleep(20); return p.agents(v); } });
      await bothPort(late(t.A), t.B).updateAgent("a-old", { name: "x" });
      const P = bothPort(t.A, late(t.B));
      await P.agents("all");
      await P.updateAgent("a-old", { name: "y" });
      expect(t.calls(t.a).map((c) => c.name)).toEqual(["x", "y"]);
      expect(t.calls(t.b)).toEqual([]);
    } finally { rmSync(t.dir, { recursive: true }); }
  });
});

describe("bothDaemons (server/daemon-port.ts)", () => {
  type Opened = Awaited<ReturnType<typeof bothDaemons>>;
  function homes(markHome: boolean) {
    const dir = mkdtempSync(join(tmpdir(), "both-daemons-")), h = join(dir, "home"), o = join(dir, "other");
    for (const d of [h, o]) { mkdirSync(d); writeFileSync(join(d, "paseo.pid"), JSON.stringify({ pid: process.pid, listen: "unix:///nowhere" })); }
    if (markHome) writeFileSync(join(h, ".mission-daemon"), "");
    const seen: { home: string; ms: number | undefined }[] = [], runs: RunRequest[] = [], closed: string[] = [];
    const t = two();
    const open = (fail: boolean) => async (cfg: { paseoHome: string }, _env?: Record<string, string | undefined>, ms?: number) => {
      seen.push({ home: cfg.paseoHome, ms });
      if (fail && cfg.paseoHome === o) throw new Error("cannot reach the Paseo daemon");
      const base = cfg.paseoHome === h ? t.A : t.B;
      return { port: { ...base, run: async (r: RunRequest) => { runs.push(r); return "id"; } }, close: async () => { closed.push(cfg.paseoHome); }, alive: () => true };
    };
    const cfg: Config = { projects: {}, ledgerDir: "/l", lead: "claude/x", mode: "auto", thinking: "high", reporterThinking: "high", ctxMax: 1, checkTimeout: "30", checkTimeoutRun: "90", home: "/h", paseoHome: h, claudeHome: "/c", socket: "", worktrees: {} };
    const done = () => { rmSync(dir, { recursive: true }); rmSync(t.dir, { recursive: true }); };
    return { h, o, seen, runs, closed, open, cfg, done };
  }
  const lead = (): RunRequest => ({ ...run("wks_a"), prompt: `go.\n${LEAD_POINTER}`, ...{ session: { agentId: "s", systemPrompt: "RULES", mcpServers: {} } } });
  test("the other does not connect: the home alone, and a lead's run on it (no mark) drops its session", async () => {
    const x = homes(false);
    try {
      const said: string[] = [];
      const d: Opened = await bothDaemons(x.cfg, x.o, {}, x.open(true), (l) => { said.push(l); });
      expect(d.double).toBe(false);
      // one line: the reads miss that daemon's leads
      expect(said).toEqual([`mission: the Paseo daemon in ${x.o} does not answer: its leads are not shown\n`]);
      expect(x.seen).toEqual([{ home: x.h, ms: undefined }, { home: x.o, ms: 2000 }]);
      const req = lead();
      await d.port.run(req);
      expect(x.runs).toEqual([{ ...run("wks_a"), prompt: "go.\nRULES" }]);
      expect("session" in req && req.session).toMatchObject({ dropped: true });
    } finally { x.done(); }
  });
  test("a socket that refuses or is gone (a pid and a socket left by a crash): the home alone, nothing said", async () => {
    const x = homes(false);
    try {
      for (const why of ["connect ECONNREFUSED /x/paseo.sock", "connect ENOENT /x/paseo.sock"]) {
        const said: string[] = [];
        const open = async (cfg: Config, env?: Record<string, string | undefined>, ms?: number) => {
          if (cfg.paseoHome === x.o) throw new Error(`cannot reach the Paseo daemon at unix:///x/paseo.sock: ${why}`);
          return x.open(false)(cfg, env, ms);
        };
        const d: Opened = await bothDaemons(x.cfg, x.o, {}, open, (l) => { said.push(l); });
        expect(d.double).toBe(false);
        expect(said).toEqual([]);
      }
    } finally { x.done(); }
  });
  test("the other is not in the port, whatever the reason: it is named for an agent that it has a record of, not archived", async () => {
    const x = homes(false);
    try {
      const put = (id: string, text: string, at = "w"): void => { mkdirSync(join(x.o, "agents", at), { recursive: true }); writeFileSync(join(x.o, "agents", at, id + ".json"), text); };
      const env = { HOME: x.h, MISSION_CONFIG: join(x.h, "..", "config.json") }, line = [`the Paseo daemon in ${x.o}`];
      writeFileSync(env.MISSION_CONFIG, JSON.stringify({ paseoHome: x.o, daemonHome: x.h }));
      const refused = async (cfg: Config, e?: Record<string, string | undefined>, ms?: number) => { if (cfg.paseoHome === x.o) throw new Error("connect ECONNREFUSED /x/paseo.sock"); return x.open(false)(cfg, e, ms); };
      const says = async (other: string, e: Record<string, string | undefined>, open: typeof refused, id = "one-1"): Promise<string[] | undefined> => (await bothDaemons(x.cfg, other, e, open)).port.silent?.(id);
      // no agent was ever there
      expect(await says("", env, refused)).toEqual([]);
      put("one-1", JSON.stringify({ id: "one-1", archivedAt: null })); put("one-2", JSON.stringify({ id: "one-2", archivedAt: "2026-12-20T00:00:00Z" })); put("one-3", "{ cut");
      // no pid file: the command knows of no daemon that runs (other: ""), and the config does. It is starting, it times out, or PASEO_HOST names one daemon
      for (const [other, e, open] of [["", env, refused], [x.o, {}, refused], [x.o, {}, x.open(true)], [x.o, { ...env, PASEO_HOST: "unix:///x" }, x.open(false)]] as const) expect(await says(other, e, open)).toEqual(line);
      // archived there, one it never had, and one whose record does not read
      expect([await says("", env, refused, "one-2"), await says("", env, refused, "one-9"), await says("", env, refused, "one-3")]).toEqual([[], [], line]);
      // it is in the port: its list says it
      expect(await says(x.o, env, x.open(false))).toEqual([]);
      // a scratch home has no other daemon
      expect(await says("", { HOME: x.h, MISSION_CONFIG: join(x.h, "none.json") }, refused)).toEqual([]);
      // a record right in the agents folder, as an old Paseo wrote it
      writeFileSync(join(x.o, "agents", "one-4.json"), JSON.stringify({ id: "one-4" }));
      expect([mayHave(x.o, "one-4"), mayHave(x.h, "one-4")]).toEqual([true, false]);
    } finally { x.done(); }
  });
  test("PASEO_HOST: one daemon, no merge, owned as well; no other: the same", async () => {
    const x = homes(false);
    try {
      for (const [other, env] of [[x.o, { PASEO_HOST: "unix:///x" }], ["", {}]] as const) {
        const said: string[] = [];
        const d: Opened = await bothDaemons(x.cfg, other, env, x.open(false), (l) => { said.push(l); });
        expect(said).toEqual([]);
        expect(d.double).toBe(false);
        await d.port.run(lead());
      }
      expect(x.seen.map((s) => s.home)).toEqual([x.h, x.h]);
      expect(x.runs.map((r) => "session" in r)).toEqual([false, false]);
    } finally { x.done(); }
  });
  test("a marked home keeps the session; both in: double, reads of both, close closes both", async () => {
    const x = homes(true);
    try {
      const d: Opened = await bothDaemons(x.cfg, x.o, {}, x.open(false));
      expect(d.double).toBe(true);
      expect((await d.port.workspaces("ls")).map((w) => w.id)).toEqual(["wks_a", "wks_b"]);
      await d.port.run(lead());
      expect(x.runs.map((r) => "session" in r)).toEqual([true]);
      await d.close();
      expect(x.closed.sort()).toEqual([x.h, x.o].sort());
    } finally { x.done(); }
  });
});

describe("spawnLead over two daemons (src/mission/lead-cmds.ts)", () => {
  const SELF = "/opt/mission/bin/mission", NOW0 = Date.parse("2026-12-01T04:00:00Z");
  /** what the home's port was asked to run, before it dropped a session */
  const asked: RunRequest[] = [];
  /** a folder of its own: a project gamma, a home (its made-up Paseo, no mark) and Mission's daemon beside it (its own
   *  made-up Paseo, marked) */
  function world(onOther: boolean) {
    const dir = mkdtempSync(join(tmpdir(), "both-spawn-")), proj = join(dir, "proj", "gamma"), other = join(dir, "other");
    const state = join(dir, "home.json"), ostate = join(dir, "other.json");
    for (const d of [join(proj, "docs", "handoff"), join(dir, "home", ".paseo"), join(dir, "led"), other]) mkdirSync(d, { recursive: true });
    writeFileSync(join(proj, "docs", "handoff", "solo.md"), "# Handoff: solo\n\nMission page: `docs/missions/solo.md`.\n");
    writeFileSync(join(other, ".mission-daemon"), "");
    writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { gamma: proj }, ledgerDir: join(dir, "led") }));
    const key = { mission: { key: "gamma/solo", project: "gamma", slug: "solo" } };
    const empty = (): FakeState => ({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] });
    writeFileSync(state, JSON.stringify(empty()));
    writeFileSync(ostate, JSON.stringify({ ...empty(), workspaces: onOther ? [space("wks_other_solo", { name: "m: gamma/solo", dir: proj, metadata: key })] : [] }));
    return { dir, other, state, ostate, done: () => rmSync(dir, { recursive: true, force: true }) };
  }
  /** start, as cmds/mission.ts runs it, over both, wired as bothDaemons wires them */
  async function start(w: ReturnType<typeof world>, key: string): Promise<{ code: number; out: string; err: string }> {
    const said = { out: "", err: "" };
    const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: (x) => { said.out += x; }, say: (l) => { said.out += l + "\n"; }, err: (x) => { said.err += x; } }) });
    const homeP = noSession(fakePort(w.state, NOW0));
    const port = bothPort({ ...homeP, run: (q) => { asked.push(q); return homeP.run(q); } }, fakePort(w.ostate, NOW0));
    const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port, close: async () => {} }) }) });
    const cfg = loadConfig({ HOME: join(w.dir, "home"), MISSION_CONFIG: join(w.dir, "config.json") });
    const app = mission({ cfg: { ...cfg, cacheDir: join(w.dir, "cache"), self: [SELF], configFile: join(w.dir, "config.json"), otherHome: w.other }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
    const live = await createScope({ clock: makeTestClock({ now: NOW0 }), capsules: [app] }).ready;
    const code = await live.run(app.main, { input: { argv: ["start", key], agentId: "", taskActor: "", cwd: w.dir } });
    await live.close();
    return { code, out: said.out, err: said.err };
  }
  test("a lead whose workspace is on the home (not Mission's): no session, the rules in its prompt, no word of an id", async () => {
    const w = world(false);
    try {
      asked.length = 0;
      const r = await start(w, "gamma/solo");
      expect(r.code).toBe(0);
      // a session was made (Mission's daemon is beside), and the home dropped it
      expect(asked.length).toBe(1);
      const q = asked[0];
      expect(q && "session" in q ? q.session : undefined).toMatchObject({ dropped: true });
      const c = loadState(w.state).calls.filter((x) => x.op === "run").at(-1);
      expect(c && "session" in c).toBe(false);
      expect(c?.prompt).toContain("Plan the work. Check the result. Report to the human.");
      expect(c?.prompt).not.toContain(LEAD_POINTER);
      expect(r.err).not.toContain("the daemon gave the lead id");
      expect(loadState(w.ostate).calls).toEqual([]);
    } finally { w.done(); }
  });
  test("a lead whose workspace is on Mission's daemon: its session goes there, the id is the one chosen, nothing said", async () => {
    const w = world(true);
    try {
      const r = await start(w, "gamma/solo");
      expect(r.code).toBe(0);
      const c = loadState(w.ostate).calls.filter((x) => x.op === "run").at(-1);
      expect(c?.workspace).toBe("wks_other_solo");
      expect(c?.session?.mcpServers?.mission?.env?.PASEO_HOME).toBe(w.other);
      expect(r.out.trim().split("\n").pop()).toBe(c?.session?.agentId);
      expect(r.err).not.toContain("the daemon gave the lead id");
      expect(loadState(w.state).calls.filter((x) => x.op === "run")).toEqual([]);
    } finally { w.done(); }
  });
});

describe("bin/run.ts", () => {
  test("one daemon (a scratch home, no daemon beside it): the error of the home alone, as before", async () => {
    const { runCommand } = await import("../bin/run.ts");
    const dir = mkdtempSync(join(tmpdir(), "both-bin-"));
    try {
      writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: {}, ledgerDir: join(dir, "led") }));
      let err = "";
      const code = await runCommand(["doctor"], { HOME: dir, MISSION_CONFIG: join(dir, "config.json"), MISSION_SOCKET: "off", PASEO_HOME: join(dir, "ph") }, () => {}, (x) => { err += x; });
      expect(code).not.toBe(0);
      expect(err).toContain(join(dir, "ph", "paseo.pid"));
      expect(err).not.toContain("the Paseo daemon in");
    } finally { rmSync(dir, { recursive: true }); }
  });
});

describe("the plugin's link (server/plugin.ts)", () => {
  test("a lead tool (start, retire, ...) with the daemon beside running but timed out: refused; gone, or in: it runs (Fable 12-15)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "both-half-")), live = join(dir, "live"), own = join(dir, "own"), sock = join(dir, "m.sock");
    const t = two();
    for (const d of [live, own]) mkdirSync(d);
    writeFileSync(join(own, "paseo.pid"), JSON.stringify({ pid: process.pid, listen: `unix://${join(own, "paseo.sock")}` }));
    writeFileSync(join(own, "paseo.sock"), "");
    writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { p: dir }, ledgerDir: join(dir, "led"), paseoHome: live, daemonHome: own }));
    // a handoff, so start gets past its own checks to its first Paseo call
    mkdirSync(join(dir, "docs", "handoff"), { recursive: true });
    writeFileSync(join(dir, "docs", "handoff", "s.md"), "# s\n");
    // how the daemon beside comes out: in, timed out (bothDaemons says one line), or gone (refused: nothing said)
    let how: "in" | "slow" | "gone" = "slow";
    const open = async (_cfg: Config, _other: string, _env: unknown, _o?: undefined, say?: (line: string) => void) => {
      if (how === "slow") say?.("mission: the Paseo daemon in x does not answer: its leads are not shown\n");
      return { port: t.A, close: async () => {}, alive: () => true, double: how === "in" };
    };
    const hooks: Record<string, (x: { request: any }) => Promise<any>> = {};
    const stop = startPlugin({ addHook: ((name: string, fn: any) => { hooks[name] = fn; return () => {}; }) as any, handle: (() => {}) as any }, { HOME: dir, MISSION_CONFIG: join(dir, "config.json"), MISSION_SOCKET: sock }, open, { retryMs: 0, idleMs: 60_000, capMs: 600_000 });
    try {
      const got = await hooks["agent.open.before"]?.({ request: { purpose: "interactive", cwd: dir, tools: [], labels: {} } });
      const tool = (n: string): any => got.tools.find((x: { name: string }) => x.name === n);
      const said = "runs but does not answer, so its leads are not seen";
      const r1 = await tool("mission_start").execute({ mission: "p/s" }, { agent: { id: "a1" } });
      expect(r1.isError).toBe(true);
      expect(r1.text).toContain(`the Paseo daemon in ${own} ${said}: mission start waits until it answers`);
      // retire is the human's (roles-build.3): an agent's tool call is refused before it asks Paseo anything
      expect((await tool("mission_retire").execute({ mission: "p/s" }, { agent: { id: "a1" } })).text).toBe("mission: only the human may retire p/s. Ask the human.\n");
      expect((await tool("mission_reporter").execute({ project: "p" }, { agent: { id: "a1" } })).text).toContain(said);
      // a read tool runs as before
      expect(String((await tool("mission_road").execute({ mission: "p/s" }, { agent: { id: "a1" } })).text)).not.toContain(said);
      // gone (a stale paseo.pid: the socket refuses) or in: the lead tool runs (its own answer, not this one)
      for (const h of ["gone", "in"] as const) {
        how = h;
        await Bun.sleep(5);
        expect(String((await tool("mission_start").execute({ mission: "p/s" }, { agent: { id: "a1" } })).text)).not.toContain(said);
      }
    } finally { stop(); rmSync(dir, { recursive: true, force: true }); rmSync(t.dir, { recursive: true }); }
  });
  /** a plugin whose daemon beside (Mission's) runs: a pid file and its socket; open: links made up here */
  async function plugin(double: () => boolean, times = { retryMs: 30_000, idleMs: 60_000, capMs: 600_000 }) {
    const dir = mkdtempSync(join(tmpdir(), "both-plugin-")), live = join(dir, "live"), own = join(dir, "own"), sock = join(dir, "m.sock");
    const t = two();
    for (const d of [live, own]) mkdirSync(d);
    writeFileSync(join(own, "paseo.pid"), JSON.stringify({ pid: process.pid, listen: `unix://${join(own, "paseo.sock")}` }));
    writeFileSync(join(own, "paseo.sock"), "");
    writeFileSync(join(dir, "config.json"), JSON.stringify({ projects: { p: dir }, ledgerDir: join(dir, "led"), paseoHome: live, daemonHome: own }));
    const opened: string[] = [], closed: string[] = [];
    const gate = { wait: Promise.resolve(), free: (): void => {} };
    const port: PaseoPort = { ...t.A, workspacePort: async (w) => ({ ...t.A, providerBases: async () => ({ review: w === "there" ? "codex" : "claude" }) }), agents: async (v) => { await gate.wait; return t.A.agents(v); }, silent: async (id) => [`host far, asked of ${id}`] };
    const open = async (_cfg: Config, other: string) => {
      opened.push(other);
      const n = opened.length, d = double();
      return { port, close: async () => { closed.push(`link ${n}`); }, alive: () => true, double: d };
    };
    const stop = startPlugin({ addHook: () => () => {}, handle: () => {} }, { HOME: dir, MISSION_CONFIG: join(dir, "config.json"), MISSION_SOCKET: sock }, open, times);
    for (let i = 0; i < 100 && !existsSync(sock); i++) await Bun.sleep(20);
    const s = await socketPort(sock);
    const hold = (): void => { gate.wait = new Promise((ok) => { gate.free = ok; }); };
    const done = async (): Promise<void> => { await s.close(); stop(); rmSync(dir, { recursive: true, force: true }); rmSync(t.dir, { recursive: true }); };
    return { own, s, opened, closed, hold, gate, stop, done };
  }
  test("the plugin's port says who did not answer, over its socket too", async () => {
    const x = await plugin(() => true);
    try { expect(await x.s.port.silent?.("one-1")).toEqual(["host far, asked of one-1"]); } finally { await x.done(); }
  });
  test("the plugin socket resolves a start profile on its workspace daemon", async () => {
    const x = await plugin(() => true);
    try {
      expect(await startMode(x.s.port, "there", "review/gpt-5", "auto")).toBe("auto-review");
      expect(await startMode(x.s.port, "here", "review/opus", "auto")).toBe("auto");
    } finally { await x.done(); }
  });
  test("the daemon beside runs (pid and socket) but does not connect: two calls, one open; after retryMs, one more", async () => {
    const x = await plugin(() => false, { retryMs: 150, idleMs: 60_000, capMs: 600_000 });
    try {
      await x.s.port.agents("ls");
      await x.s.port.agents("all");
      expect(x.opened).toEqual([x.own]);
      await Bun.sleep(200);
      await x.s.port.agents("ls");
      expect(x.opened).toEqual([x.own, x.own]);
    } finally { await x.done(); }
  });
  test("a replaced link closes once it has been idle for idleMs, not between two calls of a command", async () => {
    let double = true;
    const x = await plugin(() => double, { retryMs: 30_000, idleMs: 150, capMs: 600_000 });
    try {
      await x.s.port.agents("ls");
      // a call that runs on the link, then the daemon beside stops: the link is replaced
      x.hold();
      const slow = x.s.port.agents("ls");
      await Bun.sleep(20);
      rmSync(join(x.own, "paseo.sock"));
      double = false;
      await x.s.port.workspaces("ls");
      expect(x.opened).toEqual([x.own, ""]);
      x.gate.free();
      await slow;
      // the call ended; the link waits idleMs, as the command that holds it may call again
      expect(x.closed).toEqual([]);
      await Bun.sleep(250);
      expect(x.closed).toEqual(["link 1"]);
    } finally { await x.done(); }
  });
  test("a call that never ends does not keep a replaced link past capMs; the plugin's stop closes the replaced ones", async () => {
    let double = true;
    const x = await plugin(() => double, { retryMs: 30_000, idleMs: 60_000, capMs: 150 });
    try {
      await x.s.port.agents("ls");
      x.hold();
      void x.s.port.agents("ls").catch(() => {});
      await Bun.sleep(20);
      rmSync(join(x.own, "paseo.sock"));
      double = false;
      await x.s.port.workspaces("ls");
      expect(x.closed).toEqual([]);
      await Bun.sleep(250);
      expect(x.closed).toEqual(["link 1"]);
      // link 2 (alone) is replaced when the daemon beside comes back; the stop closes it and the one in use
      writeFileSync(join(x.own, "paseo.sock"), "");
      await x.s.port.workspaces("ls");
      expect(x.opened).toEqual([x.own, "", x.own]);
      x.stop();
      await Bun.sleep(20);
      expect(x.closed.sort()).toEqual(["link 1", "link 2", "link 3"]);
      x.gate.free();
    } finally { await x.done(); }
  });
});
