// server/host-broker.ts startBroker on a made-up host: its terminals are real processes of this machine that run the broker's code, as
// Paseo runs them there. After a standstill the old broker still holds the lead port; the new one is up within a few seconds.
import { afterEach, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";

import { startBroker, tidyBrokerSpaces } from "../server/host-broker.ts";

const running: ChildProcess[] = [];
afterEach(() => { for (const p of running.splice(0)) p.kill("SIGKILL"); });
const freePort = (): Promise<number> => new Promise((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const a = s.address(); s.close(() => ok(a !== null && typeof a === "object" ? a.port : 0)); }); });

/** kill: what the host does on a kill of a terminal: end it, end it late and say yes at once, say it could not, or break. */
function host(o: { kill?: "end" | "late" | "no" | "breaks"; lists?: boolean } = {}) {
  const spaces: { id: string; key: string; path: string; title: string; archived: boolean }[] = [], agents: { id: string; workspaceId: string }[] = [], asked: string[] = [], terms = new Map<string, { id: string; name: string; workspaceId: string; cwd: string; p: ChildProcess }>();
  const outs = new Map<string, string>(), killed: string[] = [];
  let n = 0;
  const rc = {
    createWorkspace: async (x: { source: { path: string }; title?: string; idempotencyKey: string }) => {
      const has = spaces.find((s) => s.key === x.idempotencyKey) ?? { id: "ws" + ++n, key: x.idempotencyKey, path: x.source.path, title: x.title ?? "mission broker", archived: false };
      if (!spaces.includes(has)) spaces.push(has);
      return { workspace: { id: has.id, background: true, metadata: { "mission.internal": "broker" }, ...(has.archived ? { archivingAt: "2026-12-25T00:00:00Z" } : {}) } };
    },
    // the archived ones are in no list; at most 200 on a page
    fetchWorkspaces: async (x: { page: { limit: number; cursor?: string } }) => {
      asked.push("workspaces");
      const rows = spaces.filter((s) => !s.archived), from = Number(x.page.cursor ?? 0), to = from + x.page.limit;
      return { entries: rows.slice(from, to).map((s) => ({ id: s.id, background: true, title: s.title, name: s.title, workspaceDirectory: s.path, archivingAt: null, createdAt: String(spaces.indexOf(s)).padStart(5, "0") })), pageInfo: { nextCursor: to < rows.length ? String(to) : null } };
    },
    fetchAgents: async () => { asked.push("agents"); return { entries: agents.map((agent) => ({ agent })), pageInfo: { nextCursor: null } }; },
    archiveWorkspace: async (id: string) => { const s = spaces.find((x) => x.id === id)!; s.archived = true; return { archivedAt: "2026-12-25T00:00:00Z", error: null }; },
    // as Paseo 0.21 and 0.22 list them: of one workspace when it is named, else of a folder, else all
    listTerminals: async (cwd?: string, _id?: string, more?: { workspaceId?: string }) => {
      if (o.lists === false) throw new Error("no answer");
      return { terminals: [...terms.values()].filter((t) => (more?.workspaceId !== undefined ? t.workspaceId === more.workspaceId : cwd === undefined || t.cwd === cwd)).map(({ p: _p, ...t }) => t) };
    },
    createTerminal: async (cwd: string, name: string, _id: undefined, x: { workspaceId: string; command: string; args: string[] }) => {
      if (spaces.find((s) => s.id === x.workspaceId)?.archived !== false) return { terminal: null, error: `Workspace ${x.workspaceId} is not active or does not exist` };
      const p = spawn(x.command, x.args, { stdio: ["pipe", "pipe", "ignore"] }), id = "term" + ++n;
      running.push(p); terms.set(id, { id, name, workspaceId: x.workspaceId, cwd, p }); outs.set(id, "");
      p.stdout.on("data", (d: Buffer) => { outs.set(id, outs.get(id)! + d.toString()); });
      p.on("exit", () => { terms.delete(id); });
      return { terminal: { id } };
    },
    observeTerminal: (id: string, on: (e: unknown) => void) => {
      const p = terms.get(id)!.p;
      if (outs.get(id) !== "") on({ type: "output", data: outs.get(id) });
      p.stdout!.on("data", (d: Buffer) => on({ type: "output", data: d.toString() }));
      return { ready: Promise.resolve({}), release: async () => {}, subscribe: () => {} };
    },
    sendTerminalInput: (id: string, m: { data: string }) => { terms.get(id)?.p.stdin!.write(m.data); },
    killTerminal: async (id: string) => {
      killed.push(id);
      const p = terms.get(id)?.p;
      if (o.kill === "breaks") throw new Error("the link went away");
      if (p === undefined || o.kill === "no") return { success: false };
      if (o.kill === "late") { setTimeout(() => p.kill(), 1500); return { success: true }; }
      const gone = new Promise<void>((ok) => p.once("exit", () => ok())); p.kill(); await gone;
      return { success: true };
    },
  };
  const start = async (leadPort: number, cwd = "/clone") => {
    const said: string[] = [], at = Date.now();
    const b = await startBroker(rc, { cwd, leadPort, secret: crypto.randomUUID() + crypto.randomUUID(), say: (l) => said.push(l) });
    return { b, said, ms: Date.now() - at };
  };
  return { rc, spaces, terms, killed, start, agents, asked };
}

test("the first workspace was archived, so each start makes a new one: the old broker is ended all the same, and the new one has its port", async () => {
  const h = host(), port = await freePort();
  await h.rc.createWorkspace({ source: { path: "/clone" }, idempotencyKey: "mission-broker:/clone" });
  h.spaces[0]!.archived = true;
  const one = await h.start(port), old = [...h.terms.keys()];
  // home stood still: nobody stopped the first one
  const two = await h.start(port);
  expect([one.b.leadPort, two.b.leadPort, h.killed, h.terms.size, two.said]).toEqual([port, port, old, 1, []]);
  expect(two.ms).toBeLessThan(5000);
  await h.start(port);
  // one new workspace, and each later start finds it again
  expect([h.terms.size, h.spaces.length]).toEqual([1, 2]);
}, 30_000);

test("the workspaces that earlier starts left are archived, each list asked once; one in use, one of another folder and one of the human stay", async () => {
  const h = host(), port = await freePort(), said: string[] = [];
  const ws = async (key: string, path = "/clone", title = "mission broker") => (await h.rc.createWorkspace({ source: { path }, title, idempotencyKey: key })).workspace.id;
  await ws("mission-broker:/clone"); h.spaces[0]!.archived = true;
  const kept = await ws("k"), shell = await ws("shell"), agent = await ws("agent"), other = await ws("other", "/other"), human = await ws("human", "/clone", "mission broker notes");
  for (let i = 0; i < 1000; i++) await ws("old" + i);
  await h.rc.createTerminal("/clone", "my shell", undefined, { workspaceId: shell, command: "sleep", args: ["60"] });
  h.agents.push({ id: "a1", workspaceId: agent });
  const { b } = await h.start(port);
  expect([b.workspaceId, h.asked.length]).toEqual([kept, 6]);
  h.asked.length = 0;
  // it ends with the round
  let left = 10;
  const tidy = (on: () => boolean) => tidyBrokerSpaces(h.rc, { cwd: "/clone", keep: b.workspaceId, on, say: (l) => said.push(l) });
  await tidy(() => left-- > 0);
  expect(h.spaces.filter((s) => !s.archived).length).toBe(1005 - 9);
  await tidy(() => true);
  expect(h.spaces.filter((s) => !s.archived).map((s) => s.id)).toEqual([kept, shell, agent, other, human]);
  expect(said).toEqual(["old broker workspaces: 9 archived", "old broker workspaces: 991 archived"]);
  expect(h.asked.filter((x) => x === "agents").length).toBe(2);
  await tidy(() => true);
  expect(said.length).toBe(2);
  // what fails is said, and stops nothing
  const bad = await ws("bad"), good = await ws("good");
  const real = h.rc.archiveWorkspace;
  h.rc.archiveWorkspace = async (id) => { if (id === bad) throw new Error("no answer"); return real(id); };
  await tidy(() => true);
  expect([said.at(-1), h.spaces.find((s) => s.id === good)!.archived]).toEqual(["old broker workspaces: 1 archived, 1 not (no answer)", true]);
  h.rc.fetchWorkspaces = async () => { throw new Error("the link went away"); };
  await tidy(() => true);
  expect(said.at(-1)).toBe("old broker workspaces: not tidied (the link went away)");
}, 30_000);

test("the first workspace is there: the old broker is ended; a broker of another folder, and any other terminal, stays", async () => {
  const h = host(), port = await freePort(), other = await freePort();
  await h.start(port); await h.start(other, "/other");
  const shell = await h.rc.createTerminal("/clone", "my shell", undefined, { workspaceId: h.spaces[0]!.id, command: "sleep", args: ["60"] });
  const two = await h.start(port);
  expect(two.b.leadPort).toBe(port);
  expect([...h.terms.values()].map((t) => [t.cwd, t.name]).sort()).toEqual([["/clone", "mission broker"], ["/clone", "my shell"], ["/other", "mission broker"]]);
  expect(h.terms.has(shell.terminal!.id)).toBe(true);
}, 30_000);

test("a kill that is answered before the old one is gone: the new broker waits for the port", async () => {
  const h = host({ kill: "late" }), port = await freePort();
  await h.start(port);
  const two = await h.start(port);
  expect([two.b.leadPort, two.said]).toEqual([port, []]);
  expect(two.ms).toBeGreaterThan(1000);
  expect(two.ms).toBeLessThan(6000);
}, 30_000);

test("a kill or a list that fails is said, in one line", async () => {
  for (const [o, line] of [[{ kill: "no" }, "cannot end the old broker term2: the host could not end it"], [{ kill: "breaks" }, "cannot end the old broker term2: the link went away"], [{ lists: false }, "cannot list the old brokers: no answer"]] as const) {
    const h = host(o), port = await freePort(), said: string[] = [];
    await h.start(port);
    // the port comes free while the new one waits
    const old = [...h.terms.values()][0]!.p;
    setTimeout(() => old.kill("SIGKILL"), 1000);
    const b = await startBroker(h.rc, { cwd: "/clone", leadPort: port, secret: crypto.randomUUID() + crypto.randomUUID(), say: (l) => said.push(l) });
    expect([b.leadPort, said]).toEqual([port, [line]]);
  }
}, 40_000);
