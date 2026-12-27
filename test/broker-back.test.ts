// server/host-broker.ts startBroker on a made-up host: its terminals are real processes of this machine that run the broker's code, as
// Paseo runs them there. After a standstill the old broker still holds the lead port; the new one is up within a few seconds.
import { afterEach, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer as httpServer, request } from "node:http";
import { connect, createServer } from "node:net";

import { type HostState, keepHost, startBroker, tidyBrokerSpaces } from "../server/host-broker.ts";
import type { Tunnel, TunnelStream } from "../server/tunnel-client.ts";

const running: ChildProcess[] = [];
afterEach(() => { for (const p of running.splice(0)) p.kill("SIGKILL"); });
// The port is free again until the broker takes it, and between two brokers. One that the system gave (listen on 0) it can give to another
// program in that time, and a broker waits 8 s for it at most. So it is one below the system's own range, the next one when it is taken.
const RANGE = "/proc/sys/net/ipv4/ip_local_port_range", LOW = 20_000, low = existsSync(RANGE) ? Number(readFileSync(RANGE, "utf8").split(/\s+/)[0]) : 32_768, SPAN = (low > LOW + 1000 ? low : 32_768) - LOW;
let next = Math.floor(Math.random() * SPAN);
const isFree = (port: number): Promise<boolean> => new Promise((ok) => { const s = createServer(); s.once("error", () => ok(false)); s.listen(port, "127.0.0.1", () => s.close(() => ok(true))); });
async function freePort(): Promise<number> {
  for (let i = 0; i < SPAN; i++) { const port = LOW + next++ % SPAN; if (await isFree(port)) return port; }
  throw new Error("no free port from " + LOW + " to " + (LOW + SPAN - 1));
}

/** kill: what the host does on a kill of a terminal: end it, end it late and say yes at once, say it could not, or break. lists: false:
 *  the list of terminals breaks; "empty": it fails and says there are none, as Paseo 0.21 does. */
function host(o: { kill?: "end" | "late" | "no" | "breaks"; lists?: boolean | "empty" } = {}) {
  const spaces: { id: string; key: string; path: string; title: string; archived: boolean; kind?: string }[] = [], agents: { id: string; workspaceId: string; cwd?: string }[] = [], asked: string[] = [], terms = new Map<string, { id: string; name: string; workspaceId: string; cwd: string; p: ChildProcess }>();
  const outs = new Map<string, string>(), killed: string[] = [];
  let n = 0;
  const rc = {
    createWorkspace: async (x: { source: { path: string }; title?: string; idempotencyKey: string }) => {
      const has = spaces.find((s) => s.key === x.idempotencyKey) ?? { id: "ws" + ++n, key: x.idempotencyKey, path: x.source.path, title: x.title ?? "mission broker", archived: false };
      if (!spaces.includes(has)) spaces.push(has);
      return { workspace: { id: has.id, background: true, metadata: { "mission.internal": "broker" }, ...(has.archived ? { archivingAt: "2026-12-25T00:00:00Z" } : {}) } };
    },
    // the archived ones are in no list, and the background ones only when asked for; at most 200 on a page
    fetchWorkspaces: async (x: { filter?: { includeBackground?: boolean; query?: string }; page: { limit: number; cursor?: string } }) => {
      asked.push("workspaces");
      const rows = spaces.filter((s) => !s.archived && x.filter?.includeBackground === true && s.title.includes(x.filter.query ?? "")), from = Number(x.page.cursor ?? 0), to = from + x.page.limit;
      return { entries: rows.slice(from, to).map((s) => ({ id: s.id, background: true, title: s.title, name: s.title, workspaceDirectory: s.path, workspaceKind: s.kind ?? "directory", archivingAt: null, createdAt: String(spaces.indexOf(s)).padStart(5, "0") })), pageInfo: { nextCursor: to < rows.length ? String(to) : null } };
    },
    fetchAgents: async (x: { filter?: { includeBackground?: boolean; workspaceId?: string; cwd?: string } }) => {
      asked.push(x.filter?.workspaceId === undefined ? "agents of " + x.filter?.cwd : "agents");
      return { entries: agents.filter((a) => x.filter?.includeBackground === true && (x.filter.workspaceId === undefined || a.workspaceId === x.filter.workspaceId) && (x.filter.cwd === undefined || (a.cwd ?? "/clone") === x.filter.cwd)).map((agent) => ({ agent })), pageInfo: { nextCursor: null } };
    },
    // as Paseo: the terminals and the agents in it end with it
    archiveWorkspace: async (id: string) => {
      const s = spaces.find((x) => x.id === id)!; s.archived = true;
      for (const t of terms.values()) if (t.workspaceId === id) t.p.kill();
      for (let i = agents.length - 1; i >= 0; i--) if (agents[i]!.workspaceId === id) agents.splice(i, 1); return { archivedAt: "2026-12-25T00:00:00Z", error: null }; },
    // as Paseo 0.21 and 0.22 list them: of one workspace when it is named, else of a folder, else all
    listTerminals: async (cwd?: string, _id?: string, more?: { workspaceId?: string }) => {
      asked.push("terminals");
      if (o.lists === false) throw new Error("no answer");
      if (o.lists === "empty") return { terminals: [] };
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
  const ws = async (key: string, path = "/clone", title = "mission broker") => (await rc.createWorkspace({ source: { path }, title, idempotencyKey: key })).workspace.id;
  const shell = async (workspaceId: string, name: string, cwd = "/clone") => (await rc.createTerminal(cwd, name, undefined, { workspaceId, command: "sleep", args: ["60"] })).terminal!.id;
  const live = () => spaces.filter((s) => !s.archived).map((s) => s.id);
  return { rc, o, spaces, terms, killed, start, agents, asked, ws, shell, live };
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

test("the workspaces that earlier starts left are archived, 20 at a start; one in use, one of another folder and one of the human stay", async () => {
  const h = host(), port = await freePort(), said: string[] = [];
  const { ws } = h;
  await ws("mission-broker:/clone"); h.spaces[0]!.archived = true;
  const kept = await ws("k"), shell = await ws("shell"), agent = await ws("agent"), other = await ws("other", "/other"), human = await ws("human", "/clone", "mission broker notes");
  for (let i = 0; i < 230; i++) await ws("old" + i);
  await h.shell(shell, "my shell");
  h.agents.push({ id: "a1", workspaceId: agent });
  const { b } = await h.start(port);
  // the terminals once, for the old brokers, and two pages of workspaces
  expect([b.workspaceId, h.asked]).toEqual([kept, ["terminals", "workspaces", "workspaces"]]);
  // it ends with the round
  let left = 10;
  const tidy = (on: () => boolean) => tidyBrokerSpaces(h.rc, { cwd: "/clone", keep: b.workspaceId, terminal: b.terminalId, on, say: (l) => said.push(l) });
  await tidy(() => left-- > 0);
  expect(h.live().length).toBe(235 - 9);
  await tidy(() => true);
  expect(h.live().length).toBe(235 - 29);
  // the first list asks for the agents of the folder, not for all of the host
  expect(h.asked.filter((x) => x.startsWith("agents of"))).toEqual(["agents of /clone", "agents of /clone"]);
  // what is left counts the two in use, and says them
  expect(said).toEqual(["old broker workspaces: 9 archived, 223 left, 2 of them in use", "old broker workspaces: 20 archived, 203 left, 2 of them in use"]);
  for (let i = 0; i < 11; i++) await tidy(() => true);
  expect(h.live()).toEqual([kept, shell, agent, other, human]);
  expect([said.length, said.at(-1)]).toEqual([13, "old broker workspaces: 1 archived, 2 left, 2 of them in use"]);
  await tidy(() => true);
  expect(said.length).toBe(13);
  // what fails is said, and stops nothing
  const bad = await ws("bad"), good = await ws("good");
  const real = h.rc.archiveWorkspace;
  h.rc.archiveWorkspace = async (id) => { if (id === bad) throw new Error("no answer"); return real(id); };
  await tidy(() => true);
  expect([said.at(-1), h.spaces.find((s) => s.id === good)!.archived]).toEqual(["old broker workspaces: 1 archived, 1 not (no answer), 3 left, 2 of them in use", true]);
  h.rc.fetchWorkspaces = async () => { throw new Error("the link went away"); };
  await tidy(() => true);
  expect(said.at(-1)).toBe("old broker workspaces: not tidied (the link went away)");
}, 30_000);

test("a terminal whose name only holds the broker's is a person's: a start does not end it, and its workspace stays", async () => {
  const h = host(), port = await freePort(), said: string[] = [];
  const kept = await h.ws("mission-broker:/clone"), one = await h.ws("one"), old = await h.ws("old"), empty = await h.ws("empty");
  const logs = await h.shell(kept, "tail mission broker log"), more = await h.shell(one, "mission broker 2");
  // a broker that home left in an old workspace is ended, so that one is free
  const left = await h.shell(old, "mission broker");
  const { b } = await h.start(port);
  expect([h.killed, [...h.terms.keys()]]).toEqual([[left], [logs, more, b.terminalId]]);
  await tidyBrokerSpaces(h.rc, { cwd: "/clone", keep: b.workspaceId, terminal: b.terminalId, on: () => true, say: (l) => said.push(l) });
  expect([h.live(), h.terms.has(logs), h.terms.has(more), h.spaces.find((s) => s.id === empty)!.archived, said]).toEqual([[kept, one], true, true, true, ["old broker workspaces: 2 archived, 1 left, 1 of them in use"]]);
}, 30_000);

test("a list of terminals that fails with an empty one archives nothing, at the start of the round and in it", async () => {
  const h = host(), port = await freePort(), said: string[] = [];
  const kept = await h.ws("mission-broker:/clone"), rest = [await h.ws("a"), await h.ws("b"), await h.ws("c")];
  const mine = await h.shell(rest[1]!, "my shell");
  const { b } = await h.start(port);
  const tidy = () => tidyBrokerSpaces(h.rc, { cwd: "/clone", keep: b.workspaceId, terminal: b.terminalId, on: () => true, say: (l) => said.push(l) });
  h.o.lists = "empty";
  await tidy();
  expect([h.live(), said]).toEqual([[kept, ...rest], ["old broker workspaces: not tidied (the host's list of terminals has not the broker's own)"]]);
  // it fails after the first archive
  h.o.lists = true;
  const real = h.rc.archiveWorkspace;
  h.rc.archiveWorkspace = async (id) => { h.o.lists = "empty"; return real(id); };
  await tidy();
  expect([h.live(), said.at(-1), h.terms.has(mine)]).toEqual([[kept, rest[1]!, rest[2]!], "old broker workspaces: 1 archived, 2 left, 1 of them in use; stopped (the host's list of terminals has not the broker's own)", true]);
  // a list of agents that fails is an error: nothing is archived
  h.o.lists = true;
  h.rc.fetchAgents = async () => { throw new Error("fetch_agents_failed"); };
  await tidy();
  expect([h.live().length, said.at(-1)]).toEqual([3, "old broker workspaces: not tidied (fetch_agents_failed)"]);
}, 30_000);

test("what a person opens in an old workspace while the round runs stays: the lists are read again before each archive", async () => {
  const h = host(), port = await freePort(), said: string[] = [];
  const kept = await h.ws("mission-broker:/clone"), first = await h.ws("first"), term = await h.ws("term"), agent = await h.ws("agent"), last = await h.ws("last");
  const { b } = await h.start(port);
  const real = h.rc.archiveWorkspace;
  let mine = "";
  h.rc.archiveWorkspace = async (id) => {
    if (id === first) { mine = await h.shell(term, "my shell", "/clone/sub"); h.agents.push({ id: "a1", workspaceId: agent, cwd: "/elsewhere" }); }
    return real(id);
  };
  await tidyBrokerSpaces(h.rc, { cwd: "/clone", keep: b.workspaceId, terminal: b.terminalId, on: () => true, say: (l) => said.push(l) });
  expect([h.live(), h.terms.has(mine), h.agents.length, h.spaces.find((s) => s.id === last)!.archived]).toEqual([[kept, term, agent], true, 1, true]);
  expect(said).toEqual(["old broker workspaces: 2 archived, 2 left, 2 of them in use"]);
}, 30_000);

test("a folder that is a git worktree: its workspaces are left alone, since an archive there runs the project's teardown", async () => {
  const h = host(), port = await freePort(), said: string[] = [];
  const kept = await h.ws("mission-broker:/clone"), old = await h.ws("old");
  for (const s of h.spaces) s.kind = "worktree";
  const { b } = await h.start(port);
  await tidyBrokerSpaces(h.rc, { cwd: "/clone", keep: b.workspaceId, terminal: b.terminalId, on: () => true, say: (l) => said.push(l) });
  expect([b.workspaceId, h.live(), said]).toEqual([kept, [kept, old], []]);
}, 30_000);

test("the first workspace is there: the old broker is ended; a broker of another folder, and any other terminal, stays", async () => {
  const h = host(), port = await freePort(), other = await freePort();
  await h.start(port); await h.start(other, "/other");
  const shell = await h.shell(h.spaces[0]!.id, "my shell");
  const two = await h.start(port);
  expect(two.b.leadPort).toBe(port);
  expect([...h.terms.values()].map((t) => [t.cwd, t.name]).sort()).toEqual([["/clone", "mission broker"], ["/clone", "my shell"], ["/other", "mission broker"]]);
  expect(h.terms.has(shell)).toBe(true);
}, 30_000);

/** keepHost on that host; away(): the link goes as in a standstill of the host's Paseo (no call answers, each stream ends), back() ends it. */
async function kept(h: ReturnType<typeof host>) {
  const svc = httpServer((req, res) => { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => res.end("home got " + b)); });
  await new Promise<void>((ok) => svc.listen(0, "127.0.0.1", ok));
  const at = svc.address(), home = at !== null && typeof at === "object" ? at.port : 0, port = await freePort();
  const said: string[] = [], states: boolean[] = [];
  let on = true, end = (_: string) => {};
  const stream = (c: ReturnType<typeof connect>): TunnelStream => ({
    id: 0, write: (b) => new Promise((ok, no) => c.write(b, (e) => (e ? no(e) : ok()))), end: () => c.end(), close: () => c.destroy(),
    onData: (f) => { c.on("data", (d: Buffer) => void f(d)); }, onEnd: (f) => { c.on("end", f); },
    ended: new Promise((ok) => c.once("close", () => ok({ reason: 11, message: "closed" }))),
  });
  const k = keepHost({
    serverId: "srv_1", leadPort: port, leadMcpPort: () => home, cwd: "/clone", backoff: [100], onState: (s: HostState) => states.push(s.up), say: (l) => said.push(l),
    origin: async () => { if (!on) throw new Error("the host stands still"); return { c: {}, close: async () => {} }; },
    link: {
      routed: async () => ({ c: h.rc, close: async () => {} }) as never,
      tunnel: async () => {
        const open = new Set<ReturnType<typeof connect>>();
        const closed = new Promise<string>((ok) => { end = (why) => { for (const c of open) c.destroy(); ok(why); }; });
        return { closed, close: (why = "") => end(why), size: 0, ping: async () => 0, stats: () => ({ connSend: 0, connRecv: 0, streams: [] }),
          open: (at: string, p: number) => new Promise<TunnelStream>((ok, no) => { const c = connect(p, at); open.add(c); c.once("error", no); c.once("connect", () => ok(stream(c))); }) } satisfies Tunnel;
      },
    },
  });
  const post = (method: string) => new Promise<string>((ok) => {
    const q = request({ host: "127.0.0.1", port, path: "/mcp", method: "POST", agent: false }, (res) => { let t = ""; res.on("data", (d) => { t += d; }); res.on("end", () => ok(res.statusCode + " " + t)); });
    q.on("error", (e) => ok(e.message)); q.end(JSON.stringify({ method }));
  });
  const ups = async (n: number) => { while (states.filter((x) => x).length < n) await new Promise((r) => setTimeout(r, 20)); };
  return { post, ups, said, away: () => { on = false; end("no answer to 3 pings"); }, back: () => { on = true; }, close: async () => { await k.close(); svc.close(); } };
}

test("home comes back after a standstill of the host: the same broker goes on, so a session that started meanwhile is not cut", async () => {
  const h = host(), k = await kept(h);
  await k.ups(1);
  const first = [...h.terms.keys()];
  expect(await k.post("tools/call")).toBe('200 home got {"method":"tools/call"}');
  k.away();
  await new Promise((r) => setTimeout(r, 200));
  const start = k.post("initialize"), call = k.post("tools/call");
  expect(await call).toBe("503 mission: home not reached\n");
  k.back();
  expect(await start).toBe('200 home got {"method":"initialize"}');
  await k.ups(2);
  expect([[...h.terms.keys()], h.killed]).toEqual([first, []]);
  // the end of the controller ends the broker
  await k.close();
  expect([h.terms.size, h.killed]).toEqual([0, first]);
}, 30_000);

test("home comes back and the list of terminals fails: no new broker; the next round finds the old one, with what it holds", async () => {
  const h = host(), k = await kept(h);
  await k.ups(1);
  const first = [...h.terms.keys()];
  k.away();
  await new Promise((r) => setTimeout(r, 200));
  const start = k.post("initialize");
  h.o.lists = false;
  k.back();
  while (k.said.filter((l) => l.includes("cannot tell if the broker still runs: no answer")).length < 3) await new Promise((r) => setTimeout(r, 20));
  expect([[...h.terms.keys()], h.killed]).toEqual([first, []]);
  h.o.lists = true;
  expect(await start).toBe('200 home got {"method":"initialize"}');
  await k.ups(2);
  expect([[...h.terms.keys()], h.killed]).toEqual([first, []]);
  await k.close();
}, 30_000);

test("the broker went while home was away, or its terminal is there and does not answer: a new one", async () => {
  const h = host(), k = await kept(h);
  await k.ups(1);
  const [id, was] = [...h.terms.entries()][0]!;
  k.away();
  was.p.kill(); while (h.terms.size > 0) await new Promise((r) => setTimeout(r, 20));
  k.back();
  await k.ups(2);
  expect([h.terms.size, h.terms.has(id), await k.post("initialize")]).toEqual([1, false, '200 home got {"method":"initialize"}']);
  const [id2, two] = [...h.terms.entries()][0]!;
  k.away();
  two.p.kill(); while (h.terms.size > 0) await new Promise((r) => setTimeout(r, 20));
  const dead = spawn("sleep", ["60"]); running.push(dead); dead.on("exit", () => h.terms.delete(id2));
  h.terms.set(id2, { ...two, p: dead });
  k.back();
  await k.ups(3);
  expect([h.killed, h.terms.has(id2), await k.post("initialize")]).toEqual([[id2], false, '200 home got {"method":"initialize"}']);
  await k.close();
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
