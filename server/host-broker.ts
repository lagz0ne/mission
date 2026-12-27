// The broker on a host, started and kept by the controller at home (docs/research/controller.md, parts 1 and 3): a
// Paseo terminal on that host, through Mission's daemon's link, runs the broker's code with node or bun (node -e: no
// file is written there). The secret goes on the terminal's input only after the broker said it reads with echo off.
// keepHost holds one host: the broker there, a tunnel to it, the pool joined to lead-mcp here; when any of them ends
// it starts them again with a backoff, on the same lead port, so a lead's URL stays good.
import { randomBytes } from "node:crypto";

import { BROKER, BROKER_ASK, BROKER_FAILED, BROKER_OK } from "./broker.ts";
import { brokerPool, dialTunnel, toLocal, type Pool } from "./pool.ts";
import { brokerMetadata } from "./terminal-visibility.ts";
import { openTunnel, routedClient, type Tunnel } from "./tunnel-client.ts";

/** sh on the host: node 18 or later, else bun, runs the code given as $1 with the two ports */
export const LAUNCH = 'if command -v node >/dev/null 2>&1; then exec node -e "$1" -- "$2" "$3"; fi; if command -v bun >/dev/null 2>&1; then exec bun --no-env-file -e "$1" -- "$2" "$3"; fi; echo "' + BROKER_FAILED + ' node or bun is needed on this host"; exit 127';
/** The name of the broker's terminal and the title of its workspace. A name that only holds it, such as "tail mission broker log", is a person's. */
const NAME = "mission broker";
const isBroker = (t: any): boolean => String(t.name ?? t.title ?? "") === NAME;
/** At most so many old workspaces are archived at one start: each archive is work for that host's Paseo and all its clients. */
export const TIDY_MOST = 20;
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]/g;

export interface HostBroker { leadPort: number; poolPort: number; workspaceId: string; terminalId: string; ended: Promise<string>; stop(): Promise<void> }

/** The workspace the broker's terminal lives in (Paseo makes no terminal without one): a background workspace on dir,
 *  a folder that is there anyway (a project's clone on that host). The same key each time gives the same workspace. */
export async function brokerWorkspace(rc: any, dir: string, fresh = ""): Promise<string> {
  const r = await rc.createWorkspace({ source: { kind: "directory", path: dir }, title: NAME, background: true, idempotencyKey: "mission-broker:" + dir + (fresh ? ":" + fresh : "") });
  if (!r?.workspace?.id) throw new Error("no workspace for the broker on " + dir + ": " + String(r?.error ?? "no reason"));
  // Keep the create request identical for Paseo's idempotency key. Tag reused workspaces too.
  const ws = r.workspace;
  if (ws.background === true && !ws.archivingAt && ws.metadata?.["mission.internal"] !== brokerMetadata["mission.internal"]) {
    // A metadata failure must not take the host down or prevent the archived-workspace retry.
    try { await rc.setWorkspaceMetadata(ws.id, brokerMetadata); } catch { /* retry on the next start */ }
  }
  return String(r.workspace.id);
}

/** Every page of a list of the host. */
async function all(fetch: (page: object) => Promise<any>): Promise<any[]> {
  const got: any[] = [];
  let cursor: string | undefined;
  do { const r = await fetch({ limit: 200, ...(cursor ? { cursor } : {}) }); got.push(...(r?.entries ?? [])); cursor = r?.pageInfo?.nextCursor ?? undefined; } while (cursor);
  return got;
}
/** The workspaces on the folder that Mission made for its brokers and nobody archived, the oldest first. */
async function brokerSpaces(rc: any, cwd: string): Promise<{ id: string; worktree: boolean }[]> {
  const rows = await all((page) => rc.fetchWorkspaces({ filter: { includeBackground: true, query: NAME }, page }));
  return rows.filter((w) => w.background === true && !w.archivingAt && w.workspaceDirectory === cwd && (w.title ?? w.name) === NAME)
    .sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) || String(a.id).localeCompare(String(b.id))).map((w) => ({ id: String(w.id), worktree: w.workspaceKind === "worktree" }));
}

/** Makes a terminal in the broker's workspace on the folder. The one that was archived keeps its key and takes no terminal: then in the
 *  oldest of Mission's others there, which each start finds again, and only with none in a fresh one. */
export async function inBrokerWorkspace(rc: any, cwd: string, create: (workspaceId: string) => Promise<any>): Promise<{ workspaceId: string; made: any }> {
  let workspaceId = "", made: any;
  for (const pick of [() => brokerWorkspace(rc, cwd), async () => (await brokerSpaces(rc, cwd).catch(() => []))[0]?.id ?? "", () => brokerWorkspace(rc, cwd, String(Date.now()))]) {
    const id = await pick();
    if (id === "" || id === workspaceId) continue;
    workspaceId = id;
    made = await Promise.resolve().then(() => create(id)).catch((e: Error) => ({ error: e.message }));
    if (made?.terminal) break;
  }
  return { workspaceId, made };
}

/** Archives the other workspaces that Mission made for its brokers on the folder: before 12-25 each start on some hosts left one. One at
 *  a time, TIDY_MOST at most. One with a terminal that is no broker's, or with an agent, stays: an archive ends both. So the lists are read
 *  again right before each archive, for what a person opened meanwhile. A folder that is a git worktree is left alone: Paseo runs the
 *  project's teardown commands when it archives a workspace of one it made. keep, terminal: the broker that is up now. on: false ends it. */
export async function tidyBrokerSpaces(rc: any, o: { cwd: string; keep: string; terminal: string; on: () => boolean; say?: (l: string) => void }): Promise<void> {
  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  try {
    const old = (await brokerSpaces(rc, o.cwd)).filter((w) => w.id !== o.keep && !w.worktree).map((w) => w.id);
    if (old.length === 0 || !o.on()) return;
    // the workspaces with something in them: of all, by the agents on the folder alone (a host can have many others), or of one, by every
    // agent in it, whatever its folder. Paseo 0.21 answers a list of terminals that failed with an empty one, and
    // only a list of all of them has the broker's own: with that one missing, it says nothing. A list of agents that fails is an error
    const inUse = async (one?: string): Promise<Set<string>> => {
      const terms = (await rc.listTerminals())?.terminals ?? [];
      if (!terms.some((t: any) => String(t.id) === o.terminal)) throw new Error("the host's list of terminals has not the broker's own");
      const agents = await all((page) => rc.fetchAgents({ filter: { includeBackground: true, ...(one === undefined ? { cwd: o.cwd } : { workspaceId: one }) }, page }));
      return new Set([...terms.filter((t: any) => !isBroker(t)), ...agents.map((e) => e.agent ?? e)].map((x: any) => String(x.workspaceId ?? "")));
    };
    let n = 0, bad = 0, last = "", stop = "";
    const used = await inUse(), busy = new Set(old.filter((x) => used.has(x)));
    for (const id of old.filter((x) => !used.has(x)).slice(0, TIDY_MOST)) {
      try { if ((await inUse(id)).has(id)) { busy.add(id); continue; } } catch (e) { if (o.on()) stop = why(e); break; }
      if (!o.on()) break;
      try { const r = await rc.archiveWorkspace(id); if (r?.error) throw new Error(r.error); n++; } catch (e) { bad++; last = why(e); }
    }
    if (n + bad > 0 || stop !== "") o.say?.("old broker workspaces: " + n + " archived" + (bad > 0 ? ", " + bad + " not (" + last + ")" : "") + ", " + (old.length - n) + " left" + (busy.size > 0 ? ", " + busy.size + " of them in use" : "") + (stop ? "; stopped (" + stop + ")" : ""));
  } catch (e) { if (o.on()) o.say?.("old broker workspaces: not tidied (" + why(e) + ")"); }
}

/** Kills the brokers an earlier round left on the folder (a kill over a link that had died did not reach them): one would
 *  hold the lead port, and every new broker would fail on it. They are looked for in every workspace: with the first one
 *  archived, each start makes a workspace of its own (startBroker). say: a list or a kill that failed. */
export async function killOldBrokers(rc: any, cwd: string, say: (l: string) => void = () => {}): Promise<number> {
  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  const list = await Promise.resolve().then(() => rc.listTerminals()).catch((e: unknown) => { say("cannot list the old brokers: " + why(e)); return null; });
  let n = 0;
  for (const t of list?.terminals ?? []) {
    if (t.cwd !== cwd || !isBroker(t)) continue;
    // Paseo answers when the process ended, or says that it could not
    try { if ((await rc.killTerminal(t.id))?.success === false) throw new Error("the host could not end it"); n++; }
    catch (e) { say("cannot end the old broker " + String(t.id).slice(0, 8) + ": " + why(e)); }
  }
  return n;
}

/** Watches a broker's terminal: each event's bytes (or null) to on; ended says why it ended. stop ends it. */
function watched(rc: any, id: string, on: (bytes: string | Uint8Array | null) => void): { ended: Promise<string>; stop: () => Promise<void> } {
  let endWith: (why: string) => void = () => {};
  const ended = new Promise<string>((ok) => { endWith = ok; });
  const owned = rc.observeTerminal(id, (e: any) => on((e.type === "output" ? e.data : e.replay?.type === "data" ? e.replay.data : null) || null));
  owned.subscribe?.({ snapshot: () => {}, update: (m: any) => { if (m.type === "terminal_stream_exit") endWith(m.payload?.error ? "the terminal's stream ended: " + m.payload.error : "the broker's terminal ended"); }, error: (e: unknown) => endWith("the terminal's stream failed: " + (e instanceof Error ? e.message : String(e))) });
  Promise.resolve(owned.ready).then((first: any) => { if (first?.error) endWith("no stream of the terminal: " + String(first.error)); }, (e: unknown) => endWith("no stream of the terminal: " + (e instanceof Error ? e.message : String(e))));
  return { ended, stop: async () => {
    await Promise.resolve().then(() => owned.release?.()).catch(() => {});
    await Promise.resolve().then(() => rc.killTerminal(id)).catch(() => {});
    endWith("stopped here");
  } };
}

/** The broker an earlier round started, when its terminal still runs, over a new link; null: it is gone, start one. A list that fails
 *  says nothing of it: that throws, so the round ends and the next one looks again. */
export async function sameBroker(rc: any, was: HostBroker): Promise<HostBroker | null> {
  const list = await Promise.resolve().then(() => rc.listTerminals()).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
  if (!Array.isArray(list?.terminals) || list.error) throw new Error("cannot tell if the broker still runs: " + String(list?.error ?? "no list of terminals"));
  if (!list.terminals.some((t: any) => String(t.id) === was.terminalId)) return null;
  return { ...was, ...watched(rc, was.terminalId, () => {}) };
}

/** Starts the broker in a terminal of the host rc reaches (a routed DaemonClient); resolves its ports once it is up. */
export async function startBroker(rc: any, o: { cwd: string; leadPort: number; secret: string; ms?: number; say?: (l: string) => void }): Promise<HostBroker> {
  const ms = o.ms ?? 20_000;
  const args = { command: "sh", args: ["-c", LAUNCH, "mission-broker", BROKER, String(o.leadPort), "0"] };
  await killOldBrokers(rc, o.cwd, o.say);
  const { workspaceId, made } = await inBrokerWorkspace(rc, o.cwd, (workspaceId) => rc.createTerminal(o.cwd, NAME, undefined, { workspaceId, ...args }));
  if (!made?.terminal) throw new Error("the host made no terminal: " + String(made?.error ?? "no reason"));
  const id = String(made.terminal.id);
  let text = "", asked = false;
  const words = new TextDecoder();
  let lines: (l: string) => void = () => {};
  let seen = "", events = 0;
  const { ended, stop } = watched(rc, id, (bytes) => {
    events++;
    if (!bytes) return;
    const piece = typeof bytes === "string" ? bytes : words.decode(bytes, { stream: true });
    seen = (seen + piece).slice(-400);
    text += piece;
    const parts = text.replace(ANSI, "").split(/\r?\n|\r/);
    text = parts.pop() ?? "";
    for (const l of parts) lines(l.trim());
    // Paseo's first event replays the screen, where the last line has no line end yet: the prompt is matched as it is
    if (text.trim() === BROKER_ASK) { lines(BROKER_ASK); text = ""; }
  });
  try {
    const ports = await new Promise<[number, number]>((ok, no) => {
      const t = setTimeout(() => no(new Error("the broker did not come up in " + ms + " ms (" + events + " terminal events; last: " + JSON.stringify(seen.replace(ANSI, "").slice(-200)) + ")")), ms);
      void ended.then((why) => { clearTimeout(t); no(new Error(why)); });
      lines = (l) => {
        if (l === BROKER_ASK && !asked) { asked = true; rc.sendTerminalInput(id, { type: "input", data: o.secret + "\r" }); return; }
        if (l.startsWith(BROKER_FAILED)) { clearTimeout(t); no(new Error(l.slice(BROKER_FAILED.length).trim() || "the broker failed")); return; }
        if (l.startsWith(BROKER_OK + " ")) { clearTimeout(t); const [, a, b] = l.split(" "); ok([Number(a), Number(b)]); }
      };
    });
    // after start, an error line is only said; the terminal's end is the broker's end
    lines = () => {};
    return { leadPort: ports[0], poolPort: ports[1], workspaceId, terminalId: id, ended, stop };
  } catch (e) { await stop(); throw e; }
}

export interface HostState { serverId: string; remotePort: number; via: "broker"; up: boolean; error: string }

/** Holds the broker, tunnel and pool of one host while open; onState after each change. origin opens a client of
 *  Mission's daemon (a fresh one for each round). */
export function keepHost(o: { origin: () => Promise<{ c: any; close: () => Promise<void> }>; serverId: string; leadPort: number; leadMcpPort: () => number; cwd: string; onState: (s: HostState) => void; backoff?: number[]; say?: (l: string) => void;
  /** the routed client and the tunnel over origin's client (the tests give their own) */
  link?: { routed: typeof routedClient; tunnel: typeof openTunnel } }): { close: () => Promise<void> } {
  const backoff = o.backoff ?? [1000, 2000, 5000, 10_000, 30_000];
  const link = o.link ?? { routed: routedClient, tunnel: openTunnel }, SAME_MS = 5000;
  // the broker of a round whose link ended: it runs on and holds the start of a lead's session (server/broker.ts), so the
  // next round goes on with it. One started anew would cut what the old one holds and refuse the port for a moment. Kept until
  // another one is up.
  let left: { b: HostBroker; secret: string } | null = null;
  let closed = false, fails = 0, stopNow: () => Promise<void> = async () => {};
  const state = (up: boolean, error: string): void => o.onState({ serverId: o.serverId, remotePort: o.leadPort, via: "broker", up, error });
  const SETUP_MS = 90_000;
  const round = async (): Promise<string> => {
    const parts: (() => Promise<void>)[] = [];
    const down = async (): Promise<void> => { for (const p of parts.splice(0).reverse()) await p().catch(() => {}); };
    stopNow = down;
    // one deadline for the whole setup: a call whose link died may never settle (no reconnect on our clients); a step
    // that ends after it, or after a close, is torn down at once; what it left on the host goes at the next round
    let late = false, over = false;
    const deadline = setTimeout(() => { late = true; }, SETUP_MS);
    const step = async <T>(p: Promise<T>, undo: (v: T) => Promise<void>): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const v = await Promise.race([p, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("the host's setup took over " + SETUP_MS / 1000 + " s")), SETUP_MS); })]).finally(() => clearTimeout(timer));
      if (closed || late) { await undo(v).catch(() => {}); throw new Error(closed ? "closed" : "the host's setup took over " + SETUP_MS / 1000 + " s"); }
      parts.push(() => undo(v));
      return v;
    };
    try {
      const origin = await step(o.origin(), (x) => x.close());
      const r = await step(link.routed(origin.c, o.serverId), (x) => x.close());
      const tun: Tunnel = await step(link.tunnel(origin.c, o.serverId), async (x) => { x.close("controller: host round over"); });
      const join = async (b: HostBroker, secret: string, ms: number): Promise<void> => {
        const pool: Pool = brokerPool({ dial: dialTunnel(() => tun, b.poolPort), secret, serve: toLocal(o.leadMcpPort) });
        parts.push(async () => pool.close());
        await step(pool.ready(ms), async () => {}).catch((e: unknown) => { pool.close(); throw e; });
      };
      const undo = async (x: HostBroker): Promise<void> => { if (closed || left?.b.terminalId !== x.terminalId) await x.stop(); };
      const was = left;
      let b = was && await step(sameBroker(r.c, was.b), async (x) => { if (x) await undo(x); });
      if (was && b) await join(b, was.secret, SAME_MS).catch((e: unknown) => { if (closed || late) throw e; b = null; });
      if (!b) {
        const secret = randomBytes(32).toString("hex");
        b = await step(startBroker(r.c, { cwd: o.cwd, leadPort: o.leadPort, secret, say: (l) => o.say?.("host " + o.serverId.slice(0, 12) + ": " + l) }), undo);
        await join(b, secret, 20_000);
        left = { b, secret };
      }
      clearTimeout(deadline);
      fails = 0;
      state(true, "");
      o.say?.("host " + o.serverId.slice(0, 12) + ": broker up on port " + b.leadPort);
      void tidyBrokerSpaces(r.c, { cwd: o.cwd, keep: b.workspaceId, terminal: b.terminalId, on: () => !closed && !over, say: (l) => o.say?.("host " + o.serverId.slice(0, 12) + ": " + l) });
      return await Promise.race([b.ended, tun.closed.then((w) => "the tunnel closed: " + w)]);
    } finally { over = true; clearTimeout(deadline); await down(); }
  };
  void (async () => {
    while (!closed) {
      let why: string;
      try { why = await round(); } catch (e) { why = e instanceof Error ? e.message : String(e); }
      if (closed) break;
      state(false, why);
      o.say?.("host " + o.serverId.slice(0, 12) + ": " + why + "; again soon");
      await new Promise((r) => { const t = setTimeout(r, backoff[Math.min(fails++, backoff.length - 1)]); (t as unknown as { unref?: () => void }).unref?.(); });
    }
  })();
  return { close: async () => { closed = true; await stopNow(); } };
}
