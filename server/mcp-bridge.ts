// The bridge of a stdio MCP server (b-mcp-stdio, docs/research/controller.md part 6): a small program on the server's own
// host that runs the server (command, args) and serves it as MCP Streamable HTTP on that host's loopback, so the route
// (server/mcp-route.ts) dials it like an HTTP server. The server's logins stay on its host: envFile (KEY=VALUE lines) is
// read by the bridge there, never by home. The controller runs one bridge for each stdio server of Mission's config: a
// child process for host "home", a Paseo terminal on any other host (as the broker, server/host-broker.ts), each kept
// with a backoff. Prior art: supergateway, mcp-proxy. The script runs under node 18+ or bun: CommonJS, node: only.
//
// What it carries: POST /mcp with one JSON-RPC message or a batch. Each request goes to the server's stdin as one line,
// under an id of the bridge's own (two leads may use the same id at once), and its answer comes back with the lead's
// id; a POST of notifications (or answers) only is a 202. A request with no answer in its time gets a JSON-RPC error.
// What it does not carry: no stream from the server (GET is a 405) and no session. A notification of the server is
// dropped; a request of the server to the client (sampling, roots, elicitation) is answered with an error at once, so
// the server does not wait for an answer that cannot come. A cancel is passed on only when its id names one call.
import { type ChildProcess, spawn } from "node:child_process";

import { brokerWorkspace } from "./host-broker.ts";
import type { McpServer } from "./mcp-list.ts";
import { routedClient } from "./tunnel-client.ts";

/** The bridge's output lines that the controller reads. */
export const BRIDGE_OK = "mission-bridge-ok", BRIDGE_FAILED = "mission-bridge-failed";

/** What a bridge runs: the last word of its command line, as JSON (no secret: the config holds none). */
export interface BridgeSpec { name: string; port: number; command: string; args: string[]; envFile?: string; timeoutMs?: number; backoff?: number[] }

/** The ports of the bridges whose config names none: 47200 + (FNV-1a 32 of the name mod 200), next to the brokers'
 *  47100. Two names may meet on one port: the second bridge then fails on it and says so; give one a port in the config
 *  (mcp.<name>.port). */
export const BRIDGE_PORT_BASE = 47200, BRIDGE_PORTS = 200;
export function bridgePort(s: McpServer): number {
  if (s.reach.kind === "stdio" && s.reach.port !== undefined) return s.reach.port;
  let h = 0x811c9dc5;
  for (const c of Buffer.from(s.name, "utf8")) { h ^= c; h = Math.imul(h, 0x01000193) >>> 0; }
  return BRIDGE_PORT_BASE + (h % BRIDGE_PORTS);
}
/** The spec of a stdio server's bridge. */
export function bridgeSpec(s: McpServer): BridgeSpec {
  if (s.reach.kind !== "stdio") throw new Error("MCP server " + s.name + " is not a stdio server");
  return { name: s.name, port: bridgePort(s), command: s.reach.command, args: s.reach.args, ...(s.reach.envFile ? { envFile: s.reach.envFile } : {}) };
}

/** mission-bridge.cjs: argv's last word is the spec (JSON). stdin's end stops it when stdin is not a terminal. */
export const BRIDGE = String.raw`"use strict";
const http = require("node:http");
const fs = require("node:fs");
const cp = require("node:child_process");
const spec = JSON.parse(process.argv[process.argv.length - 1]);
const say = (s) => process.stdout.write(s + "\n");
const TIMEOUT_MS = Number(spec.timeoutMs) || 60000;
const BACKOFF = Array.isArray(spec.backoff) && spec.backoff.length > 0 ? spec.backoff : [500, 1000, 2000, 5000, 10000];
// a server that ends this many times in a row, each before it lived LIVED_MS, cannot start: the bridge gives up
const GIVE_UP = 5, LIVED_MS = 10000, MAX_BODY = 4 << 20;
const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
const LOCAL_ORIGIN = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
let child = null, up = false, stopping = false, fails = 0, nextId = 1;
const pending = new Map();
function stop(code) {
  if (stopping) return;
  stopping = true;
  try { server.close(); } catch (e) { /* not listening */ }
  if (child) { try { child.kill("SIGTERM"); } catch (e) { /* gone */ } }
  process.exit(code);
}
const fail = (why) => { say("${BRIDGE_FAILED} " + why); stop(1); };
// the env of the server: this host's, and envFile's KEY=VALUE lines over it; no value is ever said
function envOf() {
  const env = Object.assign({}, process.env);
  if (!spec.envFile) return env;
  let text;
  try { text = fs.readFileSync(spec.envFile, "utf8"); } catch (e) { throw new Error("envFile " + spec.envFile + " cannot be read here (" + (e.code || e.message) + ")"); }
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l === "" || l.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(l);
    if (!m) throw new Error("envFile " + spec.envFile + ": line " + (i + 1) + " is not KEY=VALUE");
    let v = m[2];
    if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) v = v.slice(1, -1);
    env[m[1]] = v;
  }
  return env;
}
function write(m) {
  if (!child || !child.stdin.writable) return false;
  child.stdin.write(JSON.stringify(m) + "\n");
  return true;
}
function onLine(l) {
  if (l.trim() === "") return;
  let m;
  try { m = JSON.parse(l); } catch (e) { return; }
  for (const x of Array.isArray(m) ? m : [m]) {
    if (x === null || typeof x !== "object") continue;
    if (typeof x.method === "string") {
      if (x.id !== undefined && x.id !== null) write({ jsonrpc: "2.0", id: x.id, error: { code: -32601, message: "the Mission bridge carries no request from the server to the client" } });
      continue;
    }
    const p = pending.get(x.id);
    if (!p) continue;
    pending.delete(x.id);
    clearTimeout(p.timer);
    p.done(Object.assign({}, x, { id: p.orig }));
  }
}
function start() {
  let env;
  try { env = envOf(); } catch (e) { fail(e.message); return; }
  const c = cp.spawn(spec.command, spec.args || [], { env, stdio: ["pipe", "pipe", "inherit"] });
  const at = Date.now();
  let spawned = false, buf = "";
  child = c;
  c.stdin.on("error", () => {});
  c.on("spawn", () => {
    spawned = true;
    if (!up) { up = true; say("${BRIDGE_OK} " + server.address().port); }
  });
  c.on("error", (e) => { if (!spawned) fail("the stdio server cannot start: " + e.message); });
  c.stdout.setEncoding("utf8");
  c.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) !== -1) { const l = buf.slice(0, i); buf = buf.slice(i + 1); onLine(l); }
  });
  c.on("exit", (code, sig) => {
    if (child !== c) return;
    child = null;
    for (const [id, p] of pending) { pending.delete(id); clearTimeout(p.timer); p.done({ jsonrpc: "2.0", id: p.orig, error: { code: -32603, message: "the stdio server ended before it answered" } }); }
    if (stopping || !spawned) return;
    if (Date.now() - at >= LIVED_MS) fails = 0;
    fails++;
    if (fails >= GIVE_UP) { fail("the stdio server ended " + fails + " times in a row (last: " + (sig || "code " + code) + ")"); return; }
    const wait = BACKOFF[Math.min(fails - 1, BACKOFF.length - 1)];
    say("mission-bridge-again the stdio server ended (" + (sig || "code " + code) + "); again in " + wait + " ms");
    setTimeout(start, wait);
  });
}
const server = http.createServer((req, res) => {
  const send = (code, body, head) => {
    res.writeHead(code, Object.assign(body === undefined ? {} : { "content-type": "application/json" }, head || {}));
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  // a page of a browser on this host must not reach the server (DNS rebinding), as at lead-mcp's door
  const origin = req.headers.origin;
  if (!LOCAL.test(req.headers.host || "") || (origin !== undefined && !LOCAL_ORIGIN.test(origin))) { send(403, { error: "not a local request" }); return; }
  if ((req.url || "").split("?")[0] !== "/mcp") { send(404, { error: "no such path: /mcp" }); return; }
  if (req.method !== "POST") { send(405, { error: "POST only: this bridge has no stream from the server and no session" }, { allow: "POST" }); return; }
  const parts = [];
  let size = 0, big = false;
  req.on("data", (b) => { size += b.length; if (size > MAX_BODY) { big = true; send(413, { error: "the request is too big" }); req.destroy(); } else parts.push(b); });
  req.on("error", () => {});
  req.on("end", () => {
    if (big) return;
    let m;
    try { m = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch (e) { send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); return; }
    if (Array.isArray(m) && m.length === 0) { send(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "an empty batch" } }); return; }
    if (!child || !child.stdin.writable) { send(503, { error: "the stdio server " + spec.name + " is starting again" }); return; }
    const waits = [];
    for (const x of Array.isArray(m) ? m : [m]) {
      if (x === null || typeof x !== "object" || Array.isArray(x)) { waits.push(Promise.resolve({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } })); continue; }
      if (typeof x.method === "string" && x.id !== undefined && x.id !== null) {
        const id = nextId++;
        waits.push(new Promise((done) => {
          const timer = setTimeout(() => { pending.delete(id); done({ jsonrpc: "2.0", id: x.id, error: { code: -32001, message: "no answer from the stdio server in " + TIMEOUT_MS + " ms" } }); }, TIMEOUT_MS);
          pending.set(id, { orig: x.id, done, timer });
        }));
        write(Object.assign({}, x, { id }));
        continue;
      }
      if (x.method === "notifications/cancelled" && x.params && typeof x.params === "object") {
        const ids = [...pending].filter(([, p]) => p.orig === x.params.requestId).map(([id]) => id);
        if (ids.length !== 1) continue;
        write(Object.assign({}, x, { params: Object.assign({}, x.params, { requestId: ids[0] }) }));
        continue;
      }
      write(x);
    }
    if (waits.length === 0) { send(202); return; }
    Promise.all(waits).then((got) => { if (!res.destroyed) send(200, Array.isArray(m) ? got : got[0]); });
  });
});
server.on("error", (e) => fail("port " + spec.port + ": " + e.message));
for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => stop(0));
if (!process.stdin.isTTY) { process.stdin.on("end", () => stop(0)); process.stdin.on("error", () => stop(0)); process.stdin.resume(); }
server.listen(spec.port, "127.0.0.1", start);
`;

/** sh: node 18 or later, else bun, runs the code given as $1 with the spec as $2 */
export const BRIDGE_LAUNCH = 'if command -v node >/dev/null 2>&1; then exec node -e "$1" -- "$2"; fi; if command -v bun >/dev/null 2>&1; then exec bun -e "$1" -- "$2"; fi; echo "' + BRIDGE_FAILED + ' node or bun is needed on this host"; exit 127';
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]/g;

/** A bridge that is up: its port, its end (why), and a stop. */
export interface Bridge { port: number; ended: Promise<string>; stop(): Promise<void> }

/** Waits for the bridge's OK line (its port) or its FAILED line, in ms; lines: where the caller feeds its output. */
function upOrFailed(ms: number, ended: Promise<string>, seen: () => string = () => ""): { lines: (l: string) => void; port: Promise<number> } {
  let lines: (l: string) => void = () => {};
  const port = new Promise<number>((ok, no) => {
    const t = setTimeout(() => { const last = seen(); no(new Error("the bridge did not come up in " + ms + " ms" + (last ? " (last: " + JSON.stringify(last) + ")" : ""))); }, ms);
    void ended.then((why) => { clearTimeout(t); no(new Error(why)); });
    lines = (l) => {
      if (l.startsWith(BRIDGE_FAILED)) { clearTimeout(t); no(new Error(l.slice(BRIDGE_FAILED.length).trim() || "the bridge failed")); }
      else if (l.startsWith(BRIDGE_OK + " ")) { clearTimeout(t); ok(Number(l.split(" ")[1])); }
    };
  });
  return { lines: (l) => lines(l), port };
}

/** A bridge as a child process of this one (host "home"); its stdin is held, so it ends with the controller. */
export async function startHomeBridge(spec: BridgeSpec, o: { ms?: number; say?: (l: string) => void } = {}): Promise<Bridge> {
  const p: ChildProcess = spawn("sh", ["-c", BRIDGE_LAUNCH, "mission-bridge", BRIDGE, JSON.stringify(spec)], { stdio: ["pipe", "pipe", "pipe"] });
  let endWith: (why: string) => void = () => {};
  const ended = new Promise<string>((ok) => { endWith = ok; });
  p.on("exit", (code, sig) => endWith("the bridge ended (" + (sig ?? "code " + String(code)) + ")"));
  p.on("error", (e) => endWith("the bridge cannot run: " + e.message));
  const w = upOrFailed(o.ms ?? 20_000, ended);
  const read = (s: NodeJS.ReadableStream, f: (l: string) => void): void => {
    let buf = "";
    s.setEncoding("utf8");
    s.on("data", (d: string) => { buf += d; let i; while ((i = buf.indexOf("\n")) !== -1) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l !== "") f(l); } });
  };
  // the bridge's own lines; the server's stderr (on this machine) goes to the controller's log
  read(p.stdout!, (l) => { w.lines(l); if (!l.startsWith(BRIDGE_OK)) o.say?.("mcp " + spec.name + ": " + l); });
  read(p.stderr!, (l) => o.say?.("mcp " + spec.name + ": " + l));
  const stop = async (): Promise<void> => {
    if (p.exitCode !== null || p.signalCode !== null) return;
    p.kill("SIGTERM");
    await Promise.race([ended, new Promise((r) => setTimeout(r, 2000))]);
    if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL");
  };
  try { return { port: await w.port, ended, stop }; } catch (e) { await stop(); throw e; }
}

const termName = (name: string): string => "mission mcp " + name;

/** A bridge in a Paseo terminal of the host rc reaches (a routed DaemonClient), in the workspace on cwd; the old
 *  bridges of the same name there are killed first (one would hold the port). */
export async function startHostBridge(rc: any, o: { cwd: string; spec: BridgeSpec; ms?: number }): Promise<Bridge> {
  const name = termName(o.spec.name);
  const args = { command: "sh", args: ["-c", BRIDGE_LAUNCH, "mission-bridge", BRIDGE, JSON.stringify(o.spec)] };
  let workspaceId = await brokerWorkspace(rc, o.cwd);
  const list = await rc.listTerminals(o.cwd, undefined, { workspaceId }).catch(() => ({ terminals: [] }));
  let killed = 0;
  for (const t of list?.terminals ?? []) {
    if (String(t.name ?? t.title ?? "") !== name) continue;
    await Promise.resolve().then(() => rc.killTerminal(t.id)).then(() => { killed++; }, () => {});
  }
  if (killed > 0) await new Promise((r) => setTimeout(r, 500));
  let made = await rc.createTerminal(o.cwd, name, undefined, { workspaceId, ...args }).catch((e: Error) => ({ error: e.message }));
  // a workspace someone archived keeps its key: once more on a fresh one
  if (!made?.terminal) {
    workspaceId = await brokerWorkspace(rc, o.cwd, String(Date.now()));
    made = await rc.createTerminal(o.cwd, name, undefined, { workspaceId, ...args }).catch((e: Error) => ({ error: e.message }));
  }
  if (!made?.terminal) throw new Error("the host made no terminal: " + String(made?.error ?? "no reason"));
  const id = String(made.terminal.id);
  let endWith: (why: string) => void = () => {};
  const ended = new Promise<string>((ok) => { endWith = ok; });
  let text = "", seen = "";
  const w = upOrFailed(o.ms ?? 20_000, ended, () => seen.replace(ANSI, "").slice(-200));
  const words = new TextDecoder();
  const ok = BRIDGE_OK + " " + o.spec.port;
  const owned = rc.observeTerminal(id, (e: any) => {
    const bytes = e.type === "output" ? e.data : e.replay?.type === "data" ? e.replay.data : null;
    if (!bytes) return;
    const piece = typeof bytes === "string" ? bytes : words.decode(bytes, { stream: true });
    seen = (seen + piece).slice(-400);
    text += piece;
    const parts = text.replace(ANSI, "").split(/\r?\n|\r/);
    text = parts.pop() ?? "";
    for (const l of parts) w.lines(l.trim());
    // Paseo's first event replays the screen, where the last line has no line end yet: the OK line (its port is known
    // here) is matched as it is
    if (text.trim() === ok) { w.lines(ok); text = ""; }
  });
  owned.subscribe?.({ snapshot: () => {}, update: (m: any) => { if (m.type === "terminal_stream_exit") endWith(m.payload?.error ? "the terminal's stream ended: " + m.payload.error : "the bridge's terminal ended"); }, error: (e: unknown) => endWith("the terminal's stream failed: " + (e instanceof Error ? e.message : String(e))) });
  Promise.resolve(owned.ready).then((first: any) => { if (first?.error) endWith("no stream of the terminal: " + String(first.error)); }, (e: unknown) => endWith("no stream of the terminal: " + (e instanceof Error ? e.message : String(e))));
  const stop = async (): Promise<void> => {
    await Promise.resolve().then(() => owned.release?.()).catch(() => {});
    await Promise.resolve().then(() => rc.killTerminal(id)).catch(() => {});
    endWith("stopped here");
  };
  try { return { port: await w.port, ended, stop }; } catch (e) { await stop(); throw e; }
}

/** A start of a bridge on a host other than home: a routed client of that host through Mission's daemon, held while the
 *  bridge lives (its terminal's stream comes over it). */
export function hostBridgeStart(o: { origin: () => Promise<{ c: any; close: () => Promise<void> }>; serverId: string; cwd: string; spec: BridgeSpec }): () => Promise<Bridge> {
  return async () => {
    const d = await o.origin();
    let r: { c: any; close: () => Promise<void> } | undefined;
    try {
      r = await routedClient(d.c, o.serverId);
      const b = await startHostBridge(r.c, { cwd: o.cwd, spec: o.spec });
      const rr = r;
      return { port: b.port, ended: b.ended, stop: async () => { await b.stop(); await rr.close(); await d.close(); } };
    } catch (e) { await r?.close().catch(() => {}); await d.close().catch(() => {}); throw e; }
  };
}

export interface BridgeState { up: boolean; port: number; error: string }
/** Holds one bridge while open: started again with a backoff when it ends or fails; onState after each change. A start
 *  that takes over setupMs is given up (a call over a dead link may never settle), and torn down if it ends later. */
export function keepBridge(o: { start: () => Promise<Bridge>; port: number; onState: (s: BridgeState) => void; backoff?: number[]; setupMs?: number; say?: (l: string) => void }): { close: () => Promise<void> } {
  const backoff = o.backoff ?? [1000, 2000, 5000, 10_000, 30_000];
  const setupMs = o.setupMs ?? 90_000;
  let closed = false, fails = 0, now: Bridge | undefined;
  let wake: () => void = () => {};
  const loop = (async () => {
    while (!closed) {
      let why: string;
      try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const p = o.start();
        // a start that ends after its deadline, or after a close, is stopped at once
        const b = await Promise.race([p, new Promise<never>((_, no) => { timer = setTimeout(() => { void p.then((x) => x.stop(), () => {}); no(new Error("the bridge's setup took over " + setupMs / 1000 + " s")); }, setupMs); })]).finally(() => clearTimeout(timer));
        if (closed) { await b.stop().catch(() => {}); break; }
        now = b; fails = 0;
        o.onState({ up: true, port: b.port, error: "" });
        why = await b.ended;
        now = undefined;
      } catch (e) { why = e instanceof Error ? e.message : String(e); }
      if (closed) break;
      o.onState({ up: false, port: o.port, error: why });
      o.say?.(why + "; again soon");
      await new Promise<void>((r) => { wake = r; const t = setTimeout(r, backoff[Math.min(fails++, backoff.length - 1)]); (t as unknown as { unref?: () => void }).unref?.(); });
    }
  })();
  return { close: async () => { closed = true; wake(); await now?.stop().catch(() => {}); await Promise.race([loop, new Promise((r) => setTimeout(r, 2000))]); } };
}
