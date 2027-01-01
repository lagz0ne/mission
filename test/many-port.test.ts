// The port over N daemons (server/many-port.ts): the home, a strict daemon beside it and hosts reached through a link.
// A host that does not answer is named offline and leaves the others readable; a new workspace or worktree goes to the
// host named in its request, never to the home by mistake. Made-up Paseos (test/fake-paseo.ts).
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { PaseoPort } from "../server/core/port.ts";
import { missionPort } from "../server/mission-port.ts";
import { HOST_KEY, type HostWorktree, manyPort, withUnopened } from "../server/many-port.ts";
import { type FakeAgent, type FakeState, type FakeWorkspace, fakePort, loadState } from "./fake-paseo.ts";

const NOW = Date.parse("2026-12-15T10:00:00Z");
const agent = (id: string, createdAt: string): FakeAgent => ({ id, title: id, status: "idle", labels: {}, metadata: {}, workspaceId: null, cwd: "/w", createdAt, background: false, archivedAt: null });
const space = (id: string): FakeWorkspace => ({ id, name: id, dir: `/w/${id}`, createdAt: "2026-12-01T00:00:00Z", metadata: {}, background: false, archivedAt: null });
const down = (p: PaseoPort): PaseoPort => ({ ...p, agents: async () => { throw new Error("host route closed"); }, workspaces: async () => { throw new Error("host route closed"); }, schedules: async () => { throw new Error("host route closed"); } });

function three() {
  const dir = mkdtempSync(join(tmpdir(), "many-port-"));
  const st = (agents: FakeAgent[], workspaces: FakeWorkspace[]): FakeState => ({ agents, workspaces, seq: 0, calls: [], schedules: [] });
  const f = { h: join(dir, "h.json"), b: join(dir, "b.json"), c: join(dir, "c.json") };
  writeFileSync(f.h, JSON.stringify(st([agent("h-1", "2026-12-10T00:00:00Z")], [space("wks_h")])));
  writeFileSync(f.b, JSON.stringify(st([agent("b-1", "2026-12-14T00:00:00Z")], [space("wks_b")])));
  writeFileSync(f.c, JSON.stringify(st([agent("c-1", "2026-12-12T00:00:00Z")], [space("wks_c")])));
  const H = fakePort(f.h, NOW), B = fakePort(f.b, NOW), C = fakePort(f.c, NOW);
  return { dir, f, H, B, C, calls: (x: string) => loadState(x).calls, done: () => rmSync(dir, { recursive: true }) };
}

test("a sender on another daemon than the receiver is named with its own daemon; the human, Mission itself and one on the same daemon as they are", async () => {
  const t = three();
  try {
    const { port } = manyPort({ ...t.H, serverId: async () => "srv_h" }, [{ name: "host b", port: t.B, strict: false, serverId: "srv_b" }, { name: "host c", port: t.C, strict: false, serverId: "srv_c" }]);
    await port.agents("all");
    for (const [to, from] of [["b-1", "h-1"], ["b-1", "c-1"], ["h-1", "b-1"], ["b-1", ""], ["b-1", "mission"], ["b-1", "b-1"], ["b-1", "nobody"]] as const) await port.send(to, "x", { steer: false, from });
    await port.send("b-1", "x", { steer: false, from: "h-1", fromHost: "srv_x" });
    const got = (x: string) => t.calls(x).map((c) => [c.from, c.fromHost]);
    expect([got(t.f.h), got(t.f.b)]).toEqual([[["b-1", "srv_b"]], [["h-1", "srv_h"], ["c-1", "srv_c"], ["", undefined], ["mission", undefined], ["b-1", undefined], ["nobody", undefined], ["h-1", "srv_x"]]]);
  } finally { t.done(); }
});

describe("reads over N", () => {
  test("all daemons, the home first; ls is the newest first across all", async () => {
    const t = three();
    try {
      const { port } = manyPort(t.H, [{ name: "host b", port: t.B, strict: false, serverId: "srv_b" }, { name: "host c", port: t.C, strict: false, serverId: "srv_c" }]);
      expect((await port.agents("all")).map((x) => x.id)).toEqual(["h-1", "b-1", "c-1"]);
      expect((await port.agents("ls")).map((x) => x.id)).toEqual(["b-1", "c-1", "h-1"]);
      expect((await port.workspaces("all")).map((x) => x.id)).toEqual(["wks_h", "wks_b", "wks_c"]);
    } finally { t.done(); }
  });
  test("one workspace two members list (the home through its link, the host's own daemon) is read once", async () => {
    const t = three();
    try {
      // B's daemon lists C's workspace too: the home reaches C through a link, and C is also a member of its own
      writeFileSync(t.f.b, JSON.stringify({ ...loadState(t.f.b), workspaces: [space("wks_b"), space("wks_c")] }));
      const { port } = manyPort(t.H, [{ name: "host b", port: t.B, strict: false, serverId: "srv_b" }, { name: "host c", port: t.C, strict: false, serverId: "srv_c" }]);
      expect((await port.workspaces("all")).map((x) => x.id)).toEqual(["wks_h", "wks_b", "wks_c"]);
    } finally { t.done(); }
  });
  test("a host that does not answer: the others are read, it is named offline, and an answer clears it", async () => {
    const t = three();
    try {
      let off = true;
      const flaky: PaseoPort = { ...t.B, agents: (v) => (off ? down(t.B).agents(v) : t.B.agents(v)) };
      const m = manyPort(t.H, [{ name: "host b", port: flaky, strict: false, serverId: "srv_b" }, { name: "host c", port: t.C, strict: false, serverId: "srv_c" }]);
      expect((await m.port.agents("all")).map((x) => x.id)).toEqual(["h-1", "c-1"]);
      expect(m.offline()).toEqual(["host b"]);
      // the port itself says it, with a host whose link never opened, and with what its home says
      expect(await m.port.silent?.("x")).toEqual(["host b"]);
      expect(await withUnopened(m.port, ["d"]).silent?.("x")).toEqual(["host b", "host d"]);
      expect(await withUnopened(manyPort(m.port, []).port, []).silent?.("x")).toEqual(["host b"]);
      off = false;
      expect((await m.port.agents("all")).map((x) => x.id)).toEqual(["h-1", "b-1", "c-1"]);
      expect(m.offline()).toEqual([]);
      expect(await m.port.silent?.("x")).toEqual([]);
      expect(await withUnopened(t.H, ["d"]).silent?.("x")).toEqual(["host d"]);
    } finally { t.done(); }
  });
  test("a strict daemon that does not answer fails the read, named", async () => {
    const t = three();
    try {
      const { port } = manyPort(t.H, [{ name: "the Paseo daemon in /b", port: down(t.B), strict: true }]);
      await expect(port.agents("all")).rejects.toThrow("the Paseo daemon in /b: host route closed");
    } finally { t.done(); }
  });
  test("the home's failure fails the read", async () => {
    const t = three();
    try {
      const { port } = manyPort(down(t.H), [{ name: "host b", port: t.B, strict: false, serverId: "srv_b" }]);
      await expect(port.agents("all")).rejects.toThrow("host route closed");
    } finally { t.done(); }
  });
});

describe("changes over N", () => {
  test("a change goes to the host that holds the id, with no read before", async () => {
    const t = three();
    try {
      const { port } = manyPort(t.H, [{ name: "host b", port: t.B, strict: false, serverId: "srv_b" }, { name: "host c", port: t.C, strict: false, serverId: "srv_c" }]);
      await port.updateAgent("c-1", { name: "n" });
      await port.setWorkspaceTitle("wks_b", "T");
      expect(t.calls(t.f.c).map((c) => c.op)).toEqual(["update"]);
      expect(t.calls(t.f.b).map((c) => c.op)).toEqual(["ws-title"]);
      expect(t.calls(t.f.h)).toEqual([]);
    } finally { t.done(); }
  });
  test("a new workspace goes to the host its metadata names; none: the home; an unknown host: an error, not the home", async () => {
    const t = three();
    try {
      const { port } = manyPort(t.H, [{ name: "host b", port: t.B, strict: false, serverId: "srv_b" }]);
      await port.createWorkspace("/r", "on b", { [HOST_KEY]: "srv_b" });
      await port.createWorkspace("/r", "at home", {});
      await expect(port.createWorkspace("/r", "lost", { [HOST_KEY]: "srv_x" })).rejects.toThrow("no host srv_x is connected");
      expect(t.calls(t.f.b).map((c) => c.title)).toEqual(["on b"]);
      expect(t.calls(t.f.h).map((c) => c.title)).toEqual(["at home"]);
    } finally { t.done(); }
  });
  test("a change to an id on a host that went offline fails, named, and does not go to the home", async () => {
    const t = three();
    try {
      let off = false;
      const flaky: PaseoPort = { ...t.B, agents: (v) => (off ? down(t.B).agents(v) : t.B.agents(v)) };
      const m = manyPort(t.H, [{ name: "host b", port: flaky, strict: false, serverId: "srv_b" }]);
      await m.port.agents("all");
      off = true;
      await m.port.agents("all");
      await expect(m.port.updateAgent("b-1", { name: "n" })).rejects.toThrow("host b is offline: b-1 is there");
      expect(t.calls(t.f.h)).toEqual([]);
    } finally { t.done(); }
  });
  test("a workspace made on a host is found there next, even when the host's list fails then", async () => {
    const t = three();
    try {
      let off = false;
      const flaky: PaseoPort = { ...t.B, workspaces: (v) => (off ? down(t.B).workspaces(v) : t.B.workspaces(v)) };
      const { port } = manyPort(t.H, [{ name: "host b", port: flaky, strict: false, serverId: "srv_b" }]);
      const id = await port.createWorkspace("/r", "on b", { [HOST_KEY]: "srv_b" });
      off = true;
      await port.setWorkspaceTitle(id, "T");
      expect(t.calls(t.f.b).map((c) => c.op)).toEqual(["ws-create", "ws-title"]);
      expect(t.calls(t.f.h)).toEqual([]);
    } finally { t.done(); }
  });
  test("a host that is not a string is refused; a change of the caller's list moves nothing", async () => {
    const t = three();
    try {
      const members = [{ name: "host b", port: t.B, strict: false, serverId: "srv_b" }];
      const { port } = manyPort(t.H, members);
      await expect(port.createWorkspace("/r", "bad", { [HOST_KEY]: 7 })).rejects.toThrow("a host must be a serverId");
      members[0] = { name: "host c", port: t.C, strict: false, serverId: "srv_b" };
      await port.setWorkspaceTitle("wks_b", "T");
      expect(t.calls(t.f.b).map((c) => c.op)).toEqual(["ws-title"]);
      expect(t.calls(t.f.c)).toEqual([]);
    } finally { t.done(); }
  });
  test("a worktree goes to the host of its request, and the host word does not travel on", async () => {
    const t = three();
    try {
      const { port } = manyPort(t.H, [{ name: "host b", port: t.B, strict: false, serverId: "srv_b" }]);
      // the made-up Paseo makes a real git worktree: a repo with one commit
      const repo = join(t.dir, "repo"), git = (...a: string[]) => spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@invalid", ...a], { encoding: "utf8" });
      mkdirSync(repo);
      git("init", "-q", "-b", "main"); git("commit", "-q", "--allow-empty", "-m", "one");
      const req: HostWorktree = { repo, branch: "m-x", base: "main", fresh: true, host: "srv_b" };
      await port.createWorktree(req);
      const [call] = t.calls(t.f.b);
      expect(call?.op).toBe("wt-create");
      expect(call && "host" in call).toBe(false);
      expect(t.calls(t.f.h)).toEqual([]);
    } finally { t.done(); }
  });
});

test("owner: where the last read of agents listed an id; a host that did not answer lists none, and an id never listed is not known", async () => {
  const one = (ids: string[]) => ({ agents: async () => ids.map((id) => agent(id, "2026-12-01T00:00:00Z")) }) as unknown as PaseoPort;
  const many = manyPort(one(["a-home"]), [{ name: "host b", port: one(["a-b"]), strict: false, serverId: "srv-b" }, { name: "host c", port: down(one(["a-c"])), strict: false, serverId: "srv-c" }]);
  expect(many.owner("a-home")).toBeUndefined();
  await many.port.agents("ls");
  expect(["a-home", "a-b", "a-c", "x"].map((id) => many.owner(id))).toEqual(["home", "srv-b", undefined, undefined]);
  // a host's agent that the home shows too: the home's copy is the one shown and written to, and the host is still known
  const both = manyPort(one(["a-b"]), [{ name: "host b", port: one(["a-b"]), strict: false, serverId: "srv-b" }]);
  await both.port.agents("all");
  expect([both.owner("a-b"), both.linked("a-b"), many.linked("a-b"), many.linked("a-home")]).toEqual(["home", "srv-b", "srv-b", undefined]);
});

test("missionPort: a remembered host is asked when it is known; one that the list can not say of yet is not given up", async () => {
  const t = three();
  try {
    const configFile = join(t.dir, "config.json"), asked: string[][] = [];
    const listed = (paseo?: unknown[]) => writeFileSync(join(t.dir, ".lead-mcp.json"), JSON.stringify({ pid: process.pid, port: 1, hosts: {}, ...(paseo ? { paseo } : {}) }));
    const open = {
      daemons: async () => ({ port: t.H, close: async () => {}, alive: () => true, double: false, daemons: { home: t.H, owner: () => "home" as const } }),
      hosts: async (_cfg: unknown, _env: unknown, o: { also?: string[] }) => { asked.push(o.also ?? []); return { active: (p: PaseoPort) => p, members: [], offline: [], missed: [], close: async () => {} }; },
    };
    const look = async () => {
      const got = await missionPort({} as never, "", {}, { ledgerDir: t.dir, configFile, argv: [], also: ["srv_owed"], remembered: ["srv_b", "srv_gone"], open: open as never });
      if ("refused" in got) throw new Error(got.refused);
      return [got.knows("srv_b"), got.knows("srv_gone"), asked.at(-1)];
    };
    writeFileSync(configFile, JSON.stringify({ hosts: { b: {} } }));
    // Paseo's hosts are not listed yet
    listed();
    expect(await look()).toEqual(["later", "later", ["srv_owed"]]);
    // listed, but the config's label is on no row
    listed([]);
    expect(await look()).toEqual(["later", "later", ["srv_owed"]]);
    listed([{ serverId: "srv_b", label: "b", online: true }]);
    expect(await look()).toEqual(["yes", "no", ["srv_owed", "srv_b"]]);
    // a host that the config names by its serverId is known also when Paseo does not link it
    writeFileSync(configFile, JSON.stringify({ hosts: { b: { serverId: "srv_b" } } }));
    listed([]);
    expect(await look()).toEqual(["yes", "no", ["srv_owed", "srv_b"]]);
  } finally { t.done(); }
});

test("workspacePort: the daemon that holds a workspace, also through a member that is several daemons", async () => {
  const t = three();
  try {
    // the home is itself two daemons (H and the one beside it, B), as bothDaemons makes it; C is a linked host
    const both = manyPort(t.H, [{ name: "the Paseo daemon in /b", port: t.B, strict: true }]).port;
    const { port } = manyPort(both, [{ name: "host c", port: t.C, strict: false, serverId: "srv_c" }]);
    const owner = async (id: string) => (await (await port.workspacePort?.(id))?.workspaces("all"))?.map((x) => x.id);
    expect(await owner("wks_b")).toEqual(["wks_b"]);
    expect(await owner("wks_c")).toEqual(["wks_c"]);
    expect(await owner("wks_h")).toEqual(["wks_h"]);
    // and by the name the controller's account checks use: the home, a host's serverId, "" for the daemon beside the home
    expect(await Promise.all(["wks_h", "wks_b", "wks_c"].map((id) => port.workspaceHost?.(id)))).toEqual(["home", "", "srv_c"]);
  } finally { t.done(); }
});

// doer-far: a doer of a far lead runs in its workspace on that host, and mission doer set, stop and answer go there by its id
test("a run in a host's workspace goes to that host; a doer's cancel, set and answer go to the host that holds it", async () => {
  const t = three();
  try {
    const said: string[] = [];
    const doerCalls = (name: string, p: PaseoPort): PaseoPort => ({ ...p,
      cancelAgent: async (id) => { said.push(`${name} cancel ${id}`); },
      setAgent: async (id, ch) => { said.push(`${name} set ${id} ${JSON.stringify(ch)}`); },
      answerAgent: async (id, rid, x) => { said.push(`${name} answer ${id} ${rid} ${JSON.stringify(x)}`); } });
    const { port } = manyPort(doerCalls("home", t.H), [{ name: "host b", port: doerCalls("b", t.B), strict: false, serverId: "srv_b" }, { name: "host c", port: doerCalls("c", t.C), strict: false, serverId: "srv_c" }]);
    const id = await port.run({ workspace: "wks_b", provider: "claude/x", title: "d: p/s", labels: { role: "doer", "paseo.parent-agent-id": "lead-b" }, prompt: "go" });
    expect(t.calls(t.f.b).map((c) => c.op)).toEqual(["run"]);
    expect(t.calls(t.f.h)).toEqual([]);
    await port.cancelAgent?.(id);
    await port.setAgent?.(id, { mode: "auto" });
    await port.answerAgent?.("c-1", "perm-1", { allow: false, why: "no" });
    expect(said).toEqual([`b cancel ${id}`, `b set ${id} {"mode":"auto"}`, 'c answer c-1 perm-1 {"allow":false,"why":"no"}']);
  } finally { t.done(); }
});

test("missionPort: a host whose link did not open is named by the port, with other hosts in it and with none; a lead left behind that home still lists is in neither", async () => {
  const t = three();
  try {
    for (const hosts of [[], [{ name: "host b", port: t.B, strict: false, serverId: "srv_b" }]]) {
      const unanswered = new Set<string>(), home = { ...t.H, silent: async (id: string) => [`the other daemon, asked of ${id}`] };
      const open = {
        daemons: async () => ({ port: home, close: async () => {}, alive: () => true, double: false, daemons: { home: t.H, owner: () => "home" as const } }),
        hosts: async (_cfg: unknown, _env: unknown, o: { unanswered?: Set<string> }) => ({ active: (p: PaseoPort) => { o.unanswered?.add("asked"); return { ...p, agents: async (v: "ls" | "all") => (await p.agents(v)).filter((x) => p !== home || x.id === "none") }; }, members: hosts, offline: ["c"], missed: ["srv_c"], close: async () => {} }),
      };
      const got = await missionPort({} as never, "", {}, { ledgerDir: t.dir, configFile: join(t.dir, "none.json"), argv: ["doer"], unanswered, open: open as never });
      if ("refused" in got) throw new Error(got.refused);
      expect((await got.port.agents("all")).length).toBe(hosts.length);
      expect([...unanswered]).toEqual(["asked"]);
      expect(await got.port.silent?.("one-1")).toEqual(["the other daemon, asked of one-1", "host c"]);
      // a host by its serverId has the name that silent gives, in the port and left out of it
      expect([...hosts.map((m) => got.hostOf(m.serverId ?? "")), got.hostOf("srv_c"), got.hostOf("srv_none")]).toEqual([...hosts.map((m) => m.name), "host c", undefined]);
      expect([...hosts.map((m) => m.name), "host c", "the other daemon, asked of one-1"].map(got.isHost)).toEqual([...hosts.map(() => true), true, false]);
      expect(got.leadHosts("p/s")).toEqual([]);
    }
  } finally { t.done(); }
});
