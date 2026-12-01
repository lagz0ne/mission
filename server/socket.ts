// The local socket between the running plugin and the bin. The plugin serves two things on it:
// - the Paseo port, so a call of the command line needs no connection of its own to the daemon (the code of that
//   connection alone loads longer than a whole command runs);
// - whole commands that only read (road, status, board ...): the plugin has the code loaded and warm, so the bin only
//   passes the arguments and prints the answer.
// One request and one answer are one line of JSON each. Only the user can open the socket (mode 600), as with the
// credential of the daemon that lies beside it.
import { chmodSync, existsSync, unlinkSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import type { Config } from "./core/config.ts";
import type { PaseoPort } from "./core/port.ts";

/** Both ends say this first. Ends that differ do not talk: the bin then works alone. */
export const VERSION = 2;
const METHODS: readonly (keyof PaseoPort)[] = ["agents", "workspaces", "run", "send", "updateAgent", "setAgentMetadata", "archiveAgent", "createWorkspace",
  "setWorkspaceMetadata", "setWorkspaceTitle", "archiveWorkspace", "schedules", "pauseSchedule"];

/** A whole command for the plugin to run: its arguments, the config the bin read, and who asks. */
export interface RunRequest { argv: string[]; cfg: Config; agentId: string; taskActor: string }
export type Runner = (req: RunRequest, out: (text: string) => void, err: (text: string) => void) => Promise<number>;

/** The commands that only read: these may run in the plugin. A check of a stream and each write stay in the bin. */
export function readsOnly(argv: readonly string[]): boolean {
  const [cmd, ...rest] = argv;
  if (cmd === "road" || cmd === "status" || cmd === "board" || cmd === "list" || cmd === "rules") return true;
  if (cmd === "doctor") return !rest.includes("--fix");
  if (cmd === "ledger") return !rest.includes("--verify");
  return false;
}

function onLines(sock: Socket, each: (line: string) => void): void {
  let buf = "";
  sock.setEncoding("utf8");
  sock.on("data", (d: string) => {
    buf += d;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l !== "") each(l); }
  });
}
const say = (sock: Socket, v: unknown): void => { if (!sock.destroyed) sock.write(JSON.stringify(v) + "\n"); };
const words = (err: unknown): string => (err instanceof Error ? err.message : String(err));
/** Is there a server behind this socket file? */
const answers = (path: string): Promise<boolean> => new Promise((done) => {
  const s = connect(path);
  s.once("connect", () => { s.destroy(); done(true); });
  s.once("error", () => done(false));
});

/** Serves the port, and whole commands when there is a runner. Gives the function that stops it. When another server holds the socket, it serves nothing. */
export async function serveSocket(path: string, port: () => Promise<PaseoPort>, log: (text: string) => void = () => {}, run?: Runner): Promise<() => void> {
  if (existsSync(path)) {
    if (await answers(path)) { log(`mission: the socket ${path} has a server already; this one serves none`); return () => {}; }
    unlinkSync(path);  // left behind by a server that ended without a goodbye
  }
  const open = new Set<Socket>();
  const server = createServer((sock) => {
    open.add(sock);
    sock.on("close", () => open.delete(sock));
    sock.on("error", () => sock.destroy());
    onLines(sock, (line) => {
      let q: any;
      try { q = JSON.parse(line); } catch { sock.destroy(); return; }
      if (q.hello !== undefined) { say(sock, { hello: VERSION }); return; }
      if (q.run !== undefined) {
        const r = q.run as RunRequest;
        if (!run || !Array.isArray(r?.argv) || !readsOnly(r.argv)) { say(sock, { id: q.id, e: "this command does not run in the plugin" }); return; }
        run(r, (text) => say(sock, { id: q.id, out: text }), (text) => say(sock, { id: q.id, err: text })).then((code) => say(sock, { id: q.id, code }), (err) => say(sock, { id: q.id, e: words(err) }));
        return;
      }
      const m = q.m as keyof PaseoPort;
      if (!METHODS.includes(m)) { say(sock, { id: q.id, e: `no such call: ${String(q.m)}` }); return; }
      port().then((p) => (p[m] as (...a: unknown[]) => Promise<unknown>)(...(Array.isArray(q.a) ? q.a : [])))
        .then((r) => say(sock, { id: q.id, r: r ?? null }), (err) => say(sock, { id: q.id, e: words(err) }));
    });
  });
  await new Promise<void>((ok, no) => { server.once("error", no); server.listen(path, () => { server.off("error", no); ok(); }); });
  chmodSync(path, 0o600);
  return () => { for (const s of open) s.destroy(); server.close(); try { unlinkSync(path); } catch { /* gone */ } };
}

export interface SocketClient {
  port: PaseoPort;
  /** Runs a whole command in the plugin and gives its exit code. Fails when the plugin does not take it. */
  run(req: RunRequest, out: (text: string) => void, err: (text: string) => void): Promise<number>;
  close(): Promise<void>;
}
/** A client of the socket. Fails when no server of this version answers in time. */
export function socketPort(path: string, waitMs = 300): Promise<SocketClient> {
  return new Promise((done, fail) => {
    if (!existsSync(path)) { fail(new Error("no socket")); return; }
    const sock = connect(path), waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void; out?: (t: string) => void; err?: (t: string) => void }>();
    let n = 0, greeted = false;
    const give = (err: Error): void => { for (const w of waiting.values()) w.no(err); waiting.clear(); if (!greeted) fail(err); };
    const timer = setTimeout(() => { sock.destroy(); give(new Error("the socket did not answer")); }, waitMs);
    sock.once("connect", () => say(sock, { hello: VERSION }));
    sock.on("error", (err) => { clearTimeout(timer); give(err); });
    sock.on("close", () => { clearTimeout(timer); give(new Error("the mission plugin closed the socket")); });
    const call = (m: string) => (...a: unknown[]): Promise<any> => new Promise((ok, no) => { const id = ++n; waiting.set(id, { ok, no }); say(sock, { id, m, a }); });
    onLines(sock, (line) => {
      let r: any;
      try { r = JSON.parse(line); } catch { sock.destroy(); return; }
      if (!greeted) {
        clearTimeout(timer);
        if (r.hello !== VERSION) { sock.destroy(); fail(new Error("the socket speaks another version")); return; }
        greeted = true;
        done({
          port: Object.fromEntries(METHODS.map((m) => [m, call(m)])) as unknown as PaseoPort,
          run: (req, out, err) => new Promise((ok, no) => { const id = ++n; waiting.set(id, { ok, no, out, err }); say(sock, { id, run: req }); }),
          close: async () => { sock.destroy(); },
        });
        return;
      }
      const w = waiting.get(r.id);
      if (!w) return;
      if (r.out !== undefined) { w.out?.(String(r.out)); return; }
      if (r.err !== undefined) { w.err?.(String(r.err)); return; }
      waiting.delete(r.id);
      if (r.e !== undefined) w.no(new Error(String(r.e))); else if (r.code !== undefined) w.ok(r.code); else w.ok(r.r === null ? undefined : r.r);
    });
  });
}
