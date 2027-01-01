import { BeforeCreate } from "../shared/home-launch.ts";
// The local socket between the running plugin and the bin. The plugin serves two things on it:
// - the Paseo port, so a call of the command line needs no connection of its own to the daemon (the code of that
//   connection alone loads longer than a whole command runs);
// - whole commands that only read (road, status, board ...): the plugin has the code loaded and warm, so the bin only
//   passes the arguments and prints the answer.
// One request and one answer are one line of JSON each. Only the user can open the socket (mode 600), as with the
// credential of the daemon that lies beside it.
// The plugin keeps the code it loaded when it started, and the bin reads its code at each call. So both say in the
// hello which core they run (STAMP): when they differ, the bin runs the command itself, and the output stays the
// output of the code on disk.
import { chmodSync, existsSync, unlinkSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import type { Config } from "./core/config.ts";
import type { PaseoPort } from "./core/port.ts";
import { noAnswer } from "../shared/no-answer.ts";
import { STAMP } from "./stamp.ts";

/** Both ends say this first. Ends that differ do not talk: the bin then works alone. A new method is a new version: a
 *  plugin from before it answers "no such call". 7: creation. 8: silent. 9: startsOnce.
 *  10: providers, and providers and providerModels by the workspace that is said. 11: providerEntries and patchProviders.
 *  12: what a start reads to pick an account (usage, rotationProfiles, moveModels, providerModes, workspaceHost, serverId),
 *  and an error says that it was no answer. */
export const VERSION = 12;
/** So many whole commands run in the plugin at one time. One more is refused, and the bin runs it itself. */
export const MAX_RUNS = 4;
const METHODS: readonly (keyof PaseoPort)[] = ["agents", "workspaces", "localAgent", "agentProviderBases", "providerBases", "providers", "providerModels", "run", "startsOnce", "creation", "send", "updateAgent", "setAgentMetadata", "archiveAgent", "createWorkspace",
  "setWorkspaceMetadata", "setWorkspaceTitle", "archiveWorkspace", "createWorktree", "schedules", "pauseSchedule", "cancelAgent", "setAgent", "answerAgent", "silent", "usage", "rotationProfiles", "moveModels", "providerModes", "workspaceHost", "serverId",
  // the profiles of the login layer (mission profile, and a start on one)
  "providerEntries", "patchProviders"];
/** JSON has no map: the token names of rotationProfiles go as pairs. */
const toWire = (m: string, r: any): unknown => (m === "rotationProfiles" && r ? { bases: r.bases, keys: [...r.keys] } : r ?? null);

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
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1);
      // a line that this end cannot read ends the talk; it never ends the process
      if (l !== "") try { each(l); } catch { sock.destroy(); return; }
    }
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
export async function serveSocket(path: string, port: () => Promise<PaseoPort>, log: (text: string) => void = () => {}, run?: Runner, stamp = STAMP): Promise<() => void> {
  if (existsSync(path)) {
    if (await answers(path)) { log(`mission: the socket ${path} has a server already; this one serves none`); return () => {}; }
    unlinkSync(path);  // left behind by a server that ended without a goodbye
  }
  const open = new Set<Socket>();
  let busy = 0;
  const server = createServer((sock) => {
    open.add(sock);
    sock.on("close", () => open.delete(sock));
    sock.on("error", () => sock.destroy());
    onLines(sock, (line) => {
      let q: any;
      try { q = JSON.parse(line); } catch { sock.destroy(); return; }
      if (typeof q !== "object" || q === null || Array.isArray(q)) { sock.destroy(); return; }
      if (q.hello !== undefined) { say(sock, { hello: VERSION, core: stamp }); return; }
      if (q.run !== undefined) {
        const r = q.run as RunRequest;
        if (!run || typeof r !== "object" || r === null || !Array.isArray(r.argv) || !r.argv.every((a) => typeof a === "string") || !readsOnly(r.argv)) { say(sock, { id: q.id, e: "this command does not run in the plugin" }); return; }
        if (busy >= MAX_RUNS) { say(sock, { id: q.id, e: "the plugin runs enough commands now" }); return; }
        busy++;
        Promise.resolve().then(() => run(r, (text) => say(sock, { id: q.id, out: text }), (text) => say(sock, { id: q.id, err: text })))
          .then((code) => say(sock, { id: q.id, code }), (err) => say(sock, { id: q.id, e: words(err) })).finally(() => { busy--; });
        return;
      }
      const m = q.m as keyof PaseoPort;
      if (!METHODS.includes(m)) { say(sock, { id: q.id, e: `no such call: ${String(q.m)}` }); return; }
      port().then((p) => { const f = p[m]; if (typeof f !== "function") throw new Error(`no such call: ${String(m)}`); return Reflect.apply(f, p, Array.isArray(q.a) ? q.a : []) as Promise<unknown>; })
        .then((r) => say(sock, { id: q.id, r: toWire(m, r) }), (err) => say(sock, { id: q.id, e: words(err), silent: noAnswer(err), beforeCreate: m === "run" && err instanceof BeforeCreate }));
    });
  });
  await new Promise<void>((ok, no) => { server.once("error", no); server.listen(path, () => { server.off("error", no); ok(); }); });
  chmodSync(path, 0o600);
  return () => { for (const s of open) s.destroy(); server.close(); try { unlinkSync(path); } catch { /* gone */ } };
}

export interface SocketClient {
  port: PaseoPort;
  /** Does the plugin run the same core as this end? Only then is its output the output of the code on disk. */
  sameCode: boolean;
  /** Runs a whole command in the plugin and gives its exit code. Fails when the plugin does not take it, or says nothing for too long. */
  run(req: RunRequest, out: (text: string) => void, err: (text: string) => void): Promise<number>;
  close(): Promise<void>;
}
/** How long a client waits, in ms: for the hello, for the next word of a running command, for the answer to a call of the port. */
export interface Waits { hello?: number; run?: number; call?: number }
/** A client of the socket. Fails when no server of this version answers in time. */
export function socketPort(path: string, waits: Waits | number = {}, stamp = STAMP): Promise<SocketClient> {
  const { hello: waitMs = 300, run: runMs = 10_000, call: callMs = 60_000 } = typeof waits === "number" ? { hello: waits } : waits;
  return new Promise((done, fail) => {
    if (!existsSync(path)) { fail(new Error("no socket")); return; }
    type Wait = { ok: (v: any) => void; no: (e: Error) => void; out?: (t: string) => void; err?: (t: string) => void; timer?: ReturnType<typeof setTimeout> };
    const sock = connect(path), waiting = new Map<number, Wait>();
    let n = 0, greeted = false, dead: Error | null = null;
    const give = (err: Error): void => { dead ??= err; for (const w of waiting.values()) { clearTimeout(w.timer); w.no(err); } waiting.clear(); if (!greeted) fail(err); };
    const timer = setTimeout(() => { sock.destroy(); give(new Error("the socket did not answer")); }, waitMs);
    sock.once("connect", () => say(sock, { hello: VERSION }));
    sock.on("error", (err) => { clearTimeout(timer); give(err); });
    sock.on("close", () => { clearTimeout(timer); give(new Error("the mission plugin closed the socket")); });
    // a request waits only so long for the next word of the plugin; after the socket is gone, a request fails at once
    const arm = (id: number, ms: number): void => {
      const w = waiting.get(id);
      if (!w) return;
      clearTimeout(w.timer);
      w.timer = setTimeout(() => { if (waiting.delete(id)) w.no(new Error("the mission plugin did not answer")); }, ms);
    };
    const ask = (w: Wait, ms: number, msg: (id: number) => unknown): void => {
      if (dead) { w.no(dead); return; }
      const id = ++n; waiting.set(id, w); arm(id, ms); say(sock, msg(id));
    };
    const call = (m: string) => (...a: unknown[]): Promise<any> => new Promise((ok, no) => ask({ ok, no }, callMs, (id) => ({ id, m, a })));
    onLines(sock, (line) => {
      let r: any;
      try { r = JSON.parse(line); } catch { sock.destroy(); return; }
      if (!greeted) {
        clearTimeout(timer);
        if (typeof r !== "object" || r === null || r.hello !== VERSION) { sock.destroy(); fail(new Error("the socket speaks another version")); return; }
        greeted = true;
        // a plugin whose port has no such read keeps no record of a creation, as a port with none; a read that failed throws
        // one with no word of the daemons that did not answer gives none, as well
        const may = (m: string) => (...a: unknown[]): Promise<any> => call(m)(...a).catch((e: unknown) => { if (words(e) === `no such call: ${m}`) return undefined; throw e; });
        // a port of one daemon has no word for which daemon holds a workspace: it is the home. Nor one for its own id
        const workspaceHost = (id: string): Promise<string> => may("workspaceHost")(id).then((host) => host ?? "home");
        const serverId = (): Promise<string | null> => may("serverId")().then((id) => id ?? null);
        const profiles = (ids: string[]): Promise<any> => call("rotationProfiles")(ids).then((p) => p && { bases: p.bases, keys: new Map(p.keys) });
        done({
          port: { ...Object.fromEntries(METHODS.map((m) => [m, call(m)])), startsOnce: may("startsOnce"), creation: may("creation"), silent: may("silent"), workspaceHost, serverId, rotationProfiles: profiles } as unknown as PaseoPort,
          sameCode: r.core === stamp,
          run: (req, out, err) => new Promise((ok, no) => ask({ ok, no, out, err }, runMs, (id) => ({ id, run: req }))),
          close: async () => { sock.destroy(); },
        });
        return;
      }
      const w = waiting.get(r.id);
      if (!w) return;
      if (r.out !== undefined) { arm(r.id, runMs); w.out?.(String(r.out)); return; }
      if (r.err !== undefined) { arm(r.id, runMs); w.err?.(String(r.err)); return; }
      waiting.delete(r.id); clearTimeout(w.timer);
      // an error loses its code on the way: a read with no answer must stay one, whatever its words (shared/no-answer.ts)
      const failed = (): Error => (r.beforeCreate === true ? new BeforeCreate(String(r.e)) : new Error(String(r.e)));
      if (r.e !== undefined) w.no(r.silent === true ? Object.assign(failed(), { code: "DAEMON_CONNECTION_LOST" }) : failed()); else if (r.code !== undefined) w.ok(r.code); else w.ok(r.r === null ? undefined : r.r);
    });
  });
}
