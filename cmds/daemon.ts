// mission daemon: the Paseo daemon Mission owns (the human's pick, docs/research/embed.md). A child process, Paseo's own
// supervisor, started the way Paseo Desktop and the paseo CLI start it (startDaemonInstance, managed mode), with a home
// of its own (PASEO_HOME) and a Unix socket in it. The compiled bin cannot carry the server and its native modules, so the
// server is an npm install in its own folder, and a short Node script there does the work; this file only runs it.
// Like the sender (MISSION_SHIP), this is the seam's own work: no ledger, no Paseo client.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import pkg from "../package.json" with { type: "json" };

/** The server is pinned to the client's version: server, client and protocol are released at one version, and the
 *  paseo CLI pins them so (npm view @getpaseo/cli dependencies). */
export const PIN = pkg.dependencies["@getpaseo/client"];
/** Paseo's own floor (the engines of @getpaseo/server). */
export const NODE_MIN = [22, 16];
/** A first start makes the database; on a slow disk that took 92s (12-14), so the wait is longer than Paseo's 60s. */
const READY_MS = 300_000;
const STOP_MS = 60_000;
/** sun_path holds 108 bytes on Linux, 104 on macOS. */
const SOCKET_MAX = 100;
/** The file that says Mission made this home: stop and start act only on a home that has it. */
export const MARK = ".mission-daemon";

/** home: the daemon's PASEO_HOME; server: the folder @getpaseo/server is installed in; node: the Node to run it with;
 *  notOurs: homes that are another daemon's (the live one), which this never touches; from: the live daemon's home,
 *  whose config start carries over (only read). */
export interface DaemonWhere { home: string; server: string; node: string; notOurs: string[]; from?: string }

export const USAGE_DAEMON = "usage: mission daemon start | stop [--force] | status";

/** The Node script, run in the server folder, so "@getpaseo/server" resolves there. It prints one JSON line. */
export const RUNNER = `
import { readDaemonInstance, startDaemonInstance, stopDaemonInstance, waitForDaemonReady } from "@getpaseo/server/daemon-control";
const [op, home, entry, ms, force] = process.argv.slice(1);
const out = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
try {
  if (op === "start") {
    const r = await startDaemonInstance({ home, command: process.execPath, args: [entry], env: process.env, mode: "managed", timeoutMs: Number(ms) });
    // a lock that was there already returns at once, ready or not: wait for its socket too
    const i = await waitForDaemonReady(home, { timeoutMs: Number(ms), instance: r.instance });
    out({ ok: true, spawned: r.spawned, pid: i.pid, listen: i.listen });
  } else if (op === "check") {
    // the config of the folder home, read as the daemon reads it: Paseo's strict schema; nothing is written
    const { loadConfig } = await import("@getpaseo/server/configuration");
    loadConfig(home);
    out({ ok: true });
  } else if (op === "stop") {
    const r = await stopDaemonInstance(home, { timeoutMs: Number(ms), force: force === "force" });
    out({ ok: true, action: r.action, pid: r.pid, forced: r.forced });
  } else {
    const i = await readDaemonInstance(home);
    out({ ok: true, running: i !== null, pid: i?.pid ?? null, listen: i?.listen ?? null });
  }
} catch (e) { out({ ok: false, error: e instanceof Error ? e.message : String(e) }); process.exitCode = 1; }
`;

const listenOf = (home: string): string => `unix://${join(home, "paseo.sock")}`;
/** The config.json of a new home: the socket, and nothing that reaches out or writes outside the home: no relay, no web
 *  UI, no voice, no dictation, and Paseo's skill sync off (the mission skill comes per session; docs/research/embed.md). */
export const homeConfig = (home: string): object => ({
  version: 1,
  daemon: { listen: listenOf(home), relay: { enabled: false } },
  features: { webUi: { enabled: false }, voiceMode: { enabled: false }, dictation: { enabled: false } },
  agents: { skills: { selection: { mode: "custom", skills: [] } } },
});

/** Mission's own parts of its config, never taken from the live one (the human, 12-14: "carry over all, relay
 *  included"; all else carries): the version, the socket and what may reach it, its password (Paseo asks it on the
 *  socket too, and Mission's clients sign in with the home's token), the web UI, skill sync, and what two daemons would
 *  share: the log file and the worktrees' folder and ports. */
export const OWN: readonly (readonly string[])[] = [["version"], ["daemon", "listen"], ["daemon", "hostnames"], ["daemon", "allowedHosts"], ["daemon", "trustedProxies"], ["daemon", "auth"], ["features", "webUi"], ["agents", "skills"], ["log"], ["worktrees"]];
/** The file that says the config of this home was carried: when the live config goes, the home gets its own again. */
const CARRIED = ".carried-config";
/** The hash of the config the running daemon started with: a start while it runs says when the file is not that. */
const STARTED = ".config-started";
const hashOf = (s: string): string => createHash("sha256").update(s).digest("hex");
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
// a thrown fs error: its code (ENOENT, ...) and its message, read without a cast
const codeOf = (e: unknown): string | undefined => (e instanceof Error && "code" in e && typeof e.code === "string" ? e.code : undefined);
const msgOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** The live config, less Mission's own parts, with Mission's own over them: those of the home's config before (a
 *  password set on Mission's daemon stays), then the socket, the web UI and skill sync. */
export const carriedConfig = (home: string, live: Obj, mine: Obj = {}): Obj => {
  const out = structuredClone(live);
  for (const path of OWN) {
    const last = path[path.length - 1] ?? "";
    let at: unknown = out, was: unknown = mine;
    for (const k of path.slice(0, -1)) { at = isObj(at) ? at[k] : undefined; was = isObj(was) ? was[k] : undefined; }
    if (isObj(at)) delete at[last];
    const keep = isObj(was) ? was[last] : undefined;
    if (keep === undefined) continue;
    let to = out;
    for (const k of path.slice(0, -1)) { const n = to[k]; if (isObj(n)) to = n; else { const made: Obj = {}; to[k] = made; to = made; } }
    to[last] = structuredClone(keep);
  }
  const daemon = isObj(out.daemon) ? out.daemon : {}, features = isObj(out.features) ? out.features : {}, agents = isObj(out.agents) ? out.agents : {};
  return {
    ...out,
    version: 1,
    daemon: { ...daemon, listen: listenOf(home) },
    features: { ...features, webUi: { enabled: false } },
    agents: { ...agents, skills: { selection: { mode: "custom", skills: [] } } },
  };
};

/** The marks of a caller's session (a Paseo agent, a Claude Code session) and Mission's own settings, by name: anything
 *  else stays, so the logins and provider settings of the shell reach the agents (CLAUDE_CODE_OAUTH_TOKEN,
 *  CLAUDE_CODE_USE_BEDROCK, ANTHROPIC_API_KEY ...). The live daemon has none of these (its environment, 12-14). */
const MARKS = /^(PASEO_|MISSION_|CLAUDE_AGENT_SDK_|CLAUDE_CODE_(SESSION_|MESSAGING_|CHILD_|SUBAGENT_))|^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|AI_AGENT|TASK_ACTOR|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_EXECPATH|CLAUDE_CODE_AUTO_COMPACT_WINDOW|CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS|CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING|CLAUDE_CODE_EXPERIMENTAL_CODE_MODE|CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH|CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS)$/;
/** What the daemon and the agents it starts get: this environment without the marks of the caller (a lead that runs
 *  this inside a Paseo agent or a Claude Code session) and without Mission's own settings. Paseo sets PASEO_HOME. The
 *  daemon keeps the environment of the shell that started it, as the paseo CLI's daemon does. */
export const childEnv = (env: Record<string, string | undefined>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !MARKS.test(k)) out[k] = v;
  return out;
};

export const serverRoot = (server: string): string => join(server, "node_modules", "@getpaseo", "server");
const installHint = (server: string): string => `npm install --prefix ${server} @getpaseo/server@${PIN}`;
/** Paseo's errors name its own command: give the user ours. */
const ours = (s: string): string => s.replace(/paseo daemon (\w+) --home "[^"]*"/g, "mission daemon $1").replace(/use --force/g, "use mission daemon stop --force");

export interface Ran { code: number | null; stdout: string; stderr: string }
export type Runner = (node: string, args: string[], cwd: string, env: Record<string, string>) => Promise<Ran>;

export const runNode: Runner = (node, args, cwd, env) => new Promise((done) => {
  const p = spawn(node, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }), o: Buffer[] = [], e: Buffer[] = [];
  p.stdout.on("data", (b: Buffer) => o.push(b));
  p.stderr.on("data", (b: Buffer) => e.push(b));
  p.on("error", (err) => done({ code: null, stdout: "", stderr: err.message }));
  p.on("close", (code) => done({ code, stdout: Buffer.concat(o).toString("utf8"), stderr: Buffer.concat(e).toString("utf8") }));
});

/** "v24.1.0" is new enough; "v20.0.0" is not. */
export const nodeOk = (version: string): boolean => {
  const m = /^v?(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a > NODE_MIN[0] || (a === NODE_MIN[0] && b >= NODE_MIN[1]);
};

/** mission daemon start | stop [--force] | status. Lines go to out and err; the answer is the exit code: 2 for a wrong
 *  word, 1 when it fails. status, as an init script's: 0 running, 3 not running, 4 when it cannot tell (it fails), and
 *  150 starting (a pid, no socket yet; LSB leaves 150-199 to the program). */
export async function daemonCmd(argv: string[], where: DaemonWhere, env: Record<string, string | undefined>, io: { out: (s: string) => void; err: (s: string) => void }, run: Runner = runNode): Promise<number> {
  const op = argv[0] ?? "", force = op === "stop" && argv[1] === "--force";
  if (!["start", "stop", "status"].includes(op) || argv.length > (force ? 2 : 1)) { io.err(`${USAGE_DAEMON}\n`); return 2; }
  const fail = (s: string): number => { io.err(`mission daemon: ${s}\n`); return op === "status" ? 4 : 1; };
  // a relative path would mean one folder from here and another from there: the config names them in full
  for (const [k, p] of [["daemonHome", where.home], ["daemonServer", where.server]]) if (!isAbsolute(p)) return fail(`${k} must be a full path, not "${p}"`);
  const home = resolve(where.home), server = resolve(where.server);
  const notOurs = new Set(where.notOurs.filter((p) => p !== "").map((p) => resolve(p)));
  if (home === "/" || notOurs.has(home)) return fail(`${home} is not a home Mission owns (another daemon's, or the home folder): set daemonHome in the config`);
  if (Buffer.byteLength(join(home, "paseo.sock")) > SOCKET_MAX) return fail(`the socket path ${join(home, "paseo.sock")} is over ${SOCKET_MAX} bytes: set a shorter daemonHome`);
  let inHome: string[] | null = null;
  try { inHome = readdirSync(home); } catch (e) { if (codeOf(e) !== "ENOENT") return fail(`cannot read ${home}: ${msgOf(e)}`); }
  // an empty folder is as good as none
  const there = inHome !== null && inHome.length > 0, marked = existsSync(join(home, MARK));
  if (there && !marked) return fail(`${home} was not made by mission daemon (no ${MARK} in it): set daemonHome to a new folder`);
  if (!there && op !== "start") { io.out("daemon: not running\n"); return op === "status" ? 3 : 0; }
  const root = serverRoot(server), sp = join(root, "package.json");
  if (!existsSync(sp)) return fail(`no Paseo server in ${server}: ${installHint(server)}`);
  let have = "";
  try { have = String(JSON.parse(readFileSync(sp, "utf8")).version ?? ""); } catch { /* read below as no version */ }
  const v = await run(where.node, ["--version"], server, childEnv(env));
  if (v.code !== 0) return fail(`no Node at "${where.node}" (Paseo needs Node >= ${NODE_MIN.join(".")}; set daemonNode in the config)`);
  if (!nodeOk(v.stdout)) return fail(`Node ${v.stdout.trim()} is too old: Paseo needs >= ${NODE_MIN.join(".")}`);
  if (op === "start") {
    if (have !== PIN) return fail(`the Paseo server in ${server} is ${have || "of no version"}, the command line wants ${PIN}: ${installHint(server)}`);
    // the live config, read before anything is written: one that is there but cannot be read stops the start. Its
    // text is never printed: it holds logins.
    let live: Obj | null = null;
    const from = where.from ? resolve(where.from) : "";
    if (from !== "" && from !== home) {
      const f = join(from, "config.json");
      let text: string | null = null;
      try { text = readFileSync(f, "utf8"); } catch (e) { const c = codeOf(e); if (c !== "ENOENT") return fail(`cannot carry ${f}: ${c ?? "cannot read it"}`); }
      if (text !== null) {
        let v: unknown;
        try { v = JSON.parse(text); } catch { return fail(`cannot carry ${f}: not valid JSON`); }
        if (!isObj(v)) return fail(`cannot carry ${f}: not a JSON object`);
        live = v;
      }
    }
    mkdirSync(home, { recursive: true, mode: 0o700 });
    chmodSync(home, 0o700);
    // whole or not at all, and never over one that is there: a temp file, linked into place
    const put = (f: string, text: string): void => {
      const tmp = join(home, `.${f}.${process.pid}.tmp`);
      writeFileSync(tmp, text, { mode: 0o600 });
      try { linkSync(tmp, join(home, f)); } catch (e) { if (codeOf(e) !== "EEXIST") throw e; } finally { unlinkSync(tmp); }
    };
    put(MARK, "This folder is the Paseo home of mission daemon.\n");
    // what a start killed half-way left (a check folder holds logins)
    for (const n of readdirSync(home)) if (/^\.(config-check|plugin-settings|plugin-settings-old)\.\d+$/.test(n)) rmSync(join(home, n), { recursive: true, force: true });
    const cf = join(home, "config.json"), settings = join(home, "plugin-settings");
    let before: string | null = null;
    try { before = readFileSync(cf, "utf8"); } catch { /* none yet */ }
    // whole, over the one that is there (it holds logins: only the user reads it)
    const replace = (text: string): string => {
      const tmp = join(home, `.config.json.${process.pid}.tmp`);
      try { writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, cf); return ""; }
      catch (e) { rmSync(tmp, { force: true }); return `cannot write ${cf}: ${codeOf(e) ?? msgOf(e)}`; }
    };
    if (live !== null) {
      let mine: Obj = {};
      try { const v: unknown = before === null ? {} : JSON.parse(before); if (isObj(v)) mine = v; } catch { /* the home's own parts read as none */ }
      const text = `${JSON.stringify(carriedConfig(home, live, mine), null, 2)}\n`;
      if (text !== before) {
        // the pinned server reads it first, in a folder of its own: a config it would refuse (a live Paseo of another
        // version) is never written, and the one there stays
        const check = join(home, `.config-check.${process.pid}`);
        let said: Record<string, unknown> = {};
        try {
          mkdirSync(check, { mode: 0o700 });
          writeFileSync(join(check, "config.json"), text, { mode: 0o600 });
          const c = await run(where.node, ["--input-type=module", "-e", RUNNER, "check", check, "", "0", ""], server, childEnv(env));
          try { said = JSON.parse(c.stdout.trim().split("\n").pop() ?? ""); } catch { said = { ok: false, error: `the check ended with ${c.code}` }; }
        } finally { rmSync(check, { recursive: true, force: true }); }
        if (said.ok !== true) {
          // Paseo names the keys and the kinds (a model name at most, never a login); its line names the folder of the check
          const why = String(said.error ?? "").replace(/^\[Config\] Invalid config in [^\n]*:\n?/, "").trim();
          return fail(`the config of ${from} does not fit Paseo ${PIN}; nothing changed:\n${why}`);
        }
        const no = replace(text);
        if (no !== "") return fail(no);
      }
      put(CARRIED, `${from}\n`);
      // the plugins' settings go with the plugins: the live ones, as files (a link would point into the live home)
      const ps = join(from, "plugin-settings");
      // copied beside, then swapped in: a running daemon sees the old folder or the new one
      const next = join(home, `.plugin-settings.${process.pid}`), old = join(home, `.plugin-settings-old.${process.pid}`);
      try {
        if (existsSync(ps)) cpSync(ps, next, { recursive: true, dereference: true });
        if (existsSync(settings)) renameSync(settings, old);
        if (existsSync(next)) renameSync(next, settings);
        rmSync(old, { recursive: true, force: true });
      } catch (e) {
        rmSync(next, { recursive: true, force: true }); return fail(`cannot copy the plugins' settings from ${ps}: ${codeOf(e) ?? msgOf(e)}`); }
    } else if (existsSync(join(home, CARRIED))) {
      // the live config is gone: the home's own config again, with no login or setting of the live one in it
      const no = replace(`${JSON.stringify(homeConfig(home), null, 2)}\n`);
      if (no !== "") return fail(no);
      rmSync(settings, { recursive: true, force: true });
      rmSync(join(home, CARRIED), { force: true });
    } else {
      put("config.json", `${JSON.stringify(homeConfig(home), null, 2)}\n`);
      // no live daemon: a config that is there is the user's: keep it, but only with the socket of this home (else TCP)
      let listen: unknown;
      try { listen = JSON.parse(readFileSync(cf, "utf8"))?.daemon?.listen; } catch { /* read as no listen */ }
      if (listen !== listenOf(home)) return fail(`${cf} must have daemon.listen "${listenOf(home)}"`);
    }
  }
  const entry = join(root, "dist", "scripts", "supervisor-entrypoint.js");
  const r = await run(where.node, ["--input-type=module", "-e", RUNNER, op, home, entry, String(op === "stop" ? STOP_MS : READY_MS), force ? "force" : ""], server, childEnv(env));
  let a: Record<string, unknown> = {};
  try { a = JSON.parse(r.stdout.trim().split("\n").pop() ?? ""); } catch { /* no answer */ }
  if (a.ok !== true) return fail(typeof a.error === "string" ? ours(a.error) : `the runner ended with ${r.code}: ${r.stderr.trim().split("\n").slice(-3).join(" ")}`);
  const at = typeof a.listen === "string" ? ` · ${a.listen}` : "";
  if (op === "start") {
    io.out(`daemon: ${a.spawned ? "started" : "already running"} · pid ${a.pid}${at}\n`);
    let now = "";
    try { now = hashOf(readFileSync(join(home, "config.json"), "utf8")); } catch { /* none */ }
    if (a.spawned) writeFileSync(join(home, STARTED), `${now}\n`, { mode: 0o600 });
    else {
      let then = "";
      try { then = readFileSync(join(home, STARTED), "utf8").trim(); } catch { /* started before this was kept */ }
      if (then !== "" && then !== now) io.out("daemon: its config changed since it started: mission daemon stop, then start, to use it\n");
    }
  }
  else if (op === "stop") io.out(a.action === "stopped" ? `daemon: stopped · pid ${a.pid}${a.forced ? " (killed)" : ""}\n` : "daemon: not running\n");
  else if (!a.running) { io.out("daemon: not running\n"); return 3; }
  else if (at === "") { io.out(`daemon: starting · pid ${a.pid}\n`); return 150; }
  else io.out(`daemon: running · pid ${a.pid}${at}\n`);
  return 0;
}
