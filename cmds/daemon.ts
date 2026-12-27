// mission daemon: the Paseo daemon Mission owns (the human's pick, docs/research/embed.md). A child process, Paseo's own
// supervisor, started the way Paseo Desktop and the paseo CLI start it (startDaemonInstance, managed mode), with a home
// of its own (PASEO_HOME) and a Unix socket in it. The compiled bin cannot carry the server and its native modules, so the
// server is an npm install in its own folder, and a short Node script there does the work; this file only runs it.
// Like the sender (MISSION_SHIP), this is the seam's own work: no ledger, no Paseo client. Its operations run in a scope
// of their own (cmds/mission.ts), made before the app's: it needs no app.
import { spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { capsule, type Operation, operation, resource } from "@tinkered/core";

import pkg from "../package.json" with { type: "json" };
import { accountsOf, alike, carried, goneSays, hash, isObj, type Last, lastOf, lastText, printed, restamped, unsureSays } from "../shared/carry-accounts.ts";
import { copiedOf, copiedText, HALF, installOf, printOf } from "../shared/carry-plugins.ts";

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
 *  whose config start carries over (only read); linked: this machine is a linked host (the config word linkedHost): start
 *  carries nothing, and a config that is there stays as it is. */
export interface DaemonWhere { home: string; server: string; node: string; notOurs: string[]; from?: string; unit?: string; dropEnv?: unknown; linked?: boolean }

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
    // Never adopt a daemon that was already in the folder. Bind this launch to
    // the supervisor PID and start time reported by Paseo.
    if (r.spawned) {
      try {
        const { readFileSync, writeFileSync, renameSync } = await import("node:fs");
        const { pid, startedAt } = JSON.parse(readFileSync(home + "/paseo.pid", "utf8"));
        if (pid !== r.instance.pid || pid !== i.pid || !startedAt) throw new Error("daemon changed during start");
        const file = home + "/.mission-launch.json", tmp = file + "." + process.pid;
        writeFileSync(tmp, JSON.stringify({ version: 1, pid, startedAt }), { mode: 0o600, flag: "wx" });
        renameSync(tmp, file);
      } catch (error) {
        throw new Error("daemon started but Mission could not record its launch (" + error.message + "). Check mission daemon status and schedule a stop and start after fixing the cause");
      }
    }
    out({ ok: true, spawned: r.spawned, pid: i.pid, listen: i.listen });
  } else if (op === "check") {
    // the config of the folder home, read as the daemon reads it: Paseo's strict schema; nothing is written
    const { loadConfig } = await import("@getpaseo/server/configuration");
    loadConfig(home);
    // the hosts beside it, if any, as the daemon reads its saved rows (connected-hosts); a path and a reason, never a value
    const { existsSync, readFileSync } = await import("node:fs");
    const hf = home + "/hosts.json";
    let bad = "";
    if (existsSync(hf)) {
      const { z } = await import("zod"), { HostSummarySchema } = await import("@getpaseo/protocol/hosts");
      const r = z.array(HostSummarySchema.extend({ connection: z.string() })).safeParse(JSON.parse(readFileSync(hf, "utf8")));
      if (!r.success) bad = r.error.issues.map((i) => "- " + i.path.join(".") + ": " + i.message).join("\\n");
    }
    if (bad !== "") { out({ ok: false, hosts: true, error: bad }); process.exitCode = 1; } else out({ ok: true });
  } else if (op === "stop") {
    const r = await stopDaemonInstance(home, { timeoutMs: Number(ms), force: force === "force" });
    out({ ok: true, action: r.action, pid: r.pid, forced: r.forced });
  } else {
    const i = await readDaemonInstance(home);
    out({ ok: true, running: i !== null, pid: i?.pid ?? null, listen: i?.listen ?? null });
  }
} catch (e) { out({ ok: false, error: e instanceof Error ? e.message : String(e) }); process.exitCode = 1; }
`;

type Obj = Record<string, unknown>;
/** Mission's own parts of its config, never taken from the live one (the human, 12-14: "carry over all, relay
 *  included"; all else carries): the version, the socket and what may reach it, its password (Paseo asks it on the
 *  socket too, and Mission's clients sign in with the home's token), the web UI, skill sync, and what two daemons would
 *  share: the log file and the worktrees' folder and ports. */
export const OWN: readonly (readonly string[])[] = [["version"], ["daemon", "listen"], ["daemon", "hostnames"], ["daemon", "allowedHosts"], ["daemon", "trustedProxies"], ["daemon", "auth"], ["features", "webUi"], ["agents", "skills"], ["log"], ["worktrees"]];
/** The file that says the config of this home was carried: when the live config goes, the home gets its own again. */
const CARRIED = ".carried-config";
/** What the live accounts (agents.providers) were at the last carry: each name, and a hash of each part. It tells an account that
 *  was added here from one that was carried and is gone there since, and one that was retired here from a new one there. */
const ACCOUNTS = ".carried-accounts";
/** The prints of the plugins' settings that a start copied and that nobody changed here since (shared/carry-plugins.ts). */
const SETTINGS = ".carried-plugin-settings";
/** The folder of the copies of the live home's plugins, <id>/<install>: Mission's daemon runs them from here. */
export const COPIES = "carried-plugins";
/** The hash of what a start said of the accounts while the daemon ran, so that it is said once. */
const SAID = ".accounts-said";
/** The hash of the config the running daemon started with: a start while it runs says when the file is not that. */
const STARTED = ".config-started";
/** The marks of a caller's session (a Paseo agent, a Claude Code session) and Mission's own settings, by name: anything
 *  else stays, so the logins and provider settings of the shell reach the agents (CLAUDE_CODE_OAUTH_TOKEN,
 *  CLAUDE_CODE_USE_BEDROCK, ANTHROPIC_API_KEY ...) unless daemonDropEnv opts out at start. */
const LOGIN_ENV = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];
const MARKS = /^(PASEO_|MISSION_|CLAUDE_AGENT_SDK_|CLAUDE_CODE_(SESSION_|MESSAGING_|CHILD_|SUBAGENT_))|^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|AI_AGENT|TASK_ACTOR|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_EXECPATH|CLAUDE_CODE_AUTO_COMPACT_WINDOW|CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS|CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING|CLAUDE_CODE_EXPERIMENTAL_CODE_MODE|CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH|CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS)$/;

/** unspawned: the program did not run at all (not found, not executable): the spawn's error, as Node or bun words it. */
export interface Ran { code: number | null; stdout: string; stderr: string; unspawned?: true }
export type Runner = (node: string, args: string[], cwd: string, env: Record<string, string>) => Promise<Ran>;
/** Where the lines of the command go. */
export interface Io { out: (s: string) => void; err: (s: string) => void }
/** One command: its words, where the daemon is, and the environment it runs in. */
export interface DaemonCall { argv: string[]; where: DaemonWhere; env: Record<string, string | undefined> }

/** The command refuses: its line goes to err, and it ends with 1 (4 for status). */
class Refused extends Error {}

/** The helpers of the command: pure functions, no state, no input or output (a library, as src/mission/text.ts). */
const words = resource({
  label: "daemon.words",
  factory: () => ({
    isObj,
    // Reject typos even when the caller has no such login. The input might itself be a secret.
    dropNames: (value: unknown): string[] => {
      if (value === undefined) return [];
      if (!Array.isArray(value) || !value.every(name => LOGIN_ENV.includes(name))) {
        throw new Refused(`daemonDropEnv must be a list of login names from ${LOGIN_ENV.join(", ")}`);
      }
      return value;
    },
    // a thrown fs error: its code (ENOENT, ...) and its message, read without a cast
    code: (e: unknown): string | undefined => (e instanceof Error && "code" in e && typeof e.code === "string" ? e.code : undefined),
    msg: (e: unknown): string => (e instanceof Error ? e.message : String(e)),
    listen: (home: string): string => `unix://${join(home, "paseo.sock")}`,
    hash,
    root: (server: string): string => join(server, "node_modules", "@getpaseo", "server"),
    hint: (server: string): string => `npm install --prefix ${server} @getpaseo/server@${PIN}`,
    /** Paseo's errors name its own command: give the user ours. */
    ours: (s: string): string => s.replace(/paseo daemon (\w+) --home "[^"]*"/g, "mission daemon $1").replace(/use --force/g, "use mission daemon stop --force"),
  }),
});

/** Runs a Node with these words in a folder: its exit code and what it printed. */
const runner = resource({
  label: "daemon.runner",
  factory: (): Runner => (node, args, cwd, env) => new Promise((done) => {
    const p = spawn(node, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }), o: Buffer[] = [], e: Buffer[] = [];
    p.stdout.on("data", (b: Buffer) => o.push(b));
    p.stderr.on("data", (b: Buffer) => e.push(b));
    p.on("error", (err) => done({ code: null, stdout: "", stderr: err.message, unspawned: true }));
    p.on("close", (code) => done({ code, stdout: Buffer.concat(o).toString("utf8"), stderr: Buffer.concat(e).toString("utf8") }));
  }),
});

/** The cgroup a process runs in, as a path (systemd's units are its folders: .../app.slice/paseo.service), "/" for the
 *  root, null when it cannot be read (no such pid, not Linux). A test swaps it. */
const procs = resource({
  label: "daemon.procs",
  depends: { words },
  factory: ({ words }) => ({
    unitOf: (pid: number): string | null => {
      try { const cg = readFileSync(`/proc/${pid}/cgroup`, "utf8").split("\n").find((l) => l.startsWith("0::")); return cg === undefined ? null : cg.slice(3); }
      catch { return null; }
    },
    // a process of another user counts: only "no such process" says that it is over
    alive: (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return words.code(e) !== "ESRCH"; } },
  }),
});

/** The lines of the command: this process's stdout and stderr. */
const io = resource({
  label: "daemon.io",
  factory: (): Io => ({ out: (s) => { process.stdout.write(s); }, err: (s) => { process.stderr.write(s); } }),
});

/** The files of a home. They hold logins: only the user reads them. */
const files = resource({
  label: "daemon.files",
  depends: { words },
  factory: ({ words }) => ({
    // whole or not at all, and never over one that is there: a temp file, linked into place
    put: (home: string, f: string, text: string): void => {
      const tmp = join(home, `.${f}.${process.pid}.tmp`);
      writeFileSync(tmp, text, { mode: 0o600 });
      try { linkSync(tmp, join(home, f)); } catch (e) { if (words.code(e) !== "EEXIST") throw e; } finally { unlinkSync(tmp); }
    },
    // a file (the config), whole, over the one that is there: "", or why it could not
    replace: (home: string, text: string, f = "config.json"): string => {
      const cf = join(home, f), tmp = join(home, `.${f}.${process.pid}.tmp`);
      try { writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, cf); return ""; }
      catch (e) { rmSync(tmp, { force: true }); return `cannot write ${cf}: ${words.code(e) ?? words.msg(e)}`; }
    },
    // a clean-up stops no start: what cannot go stays. whole: a folder with all in it
    drop: (p: string, whole = false): void => { try { rmSync(p, { recursive: whole, force: true }); } catch { /* it stays */ } },
    // a small file of Mission's own; "" when it is not there or does not read
    read: (home: string, f: string): string => { try { return readFileSync(join(home, f), "utf8").trim(); } catch { return ""; } },
  }),
});

/** The config of a new home: the socket, and nothing that reaches out or writes outside the home: no relay, no web
 *  UI, no voice, no dictation, and Paseo's skill sync off (the mission skill comes per session; docs/research/embed.md).
 *  relay: on in the home of a linked host, which its home machine reaches through it. */
const homeConfig = operation({
  label: "daemon.homeConfig",
  depends: { words },
  run: (d, { input: { home, relay = false } }: Operation.Ctx<{ home: string; relay?: boolean }>): Obj => ({
    version: 1,
    daemon: { listen: d.words.listen(home), relay: { enabled: relay } },
    features: { webUi: { enabled: false }, voiceMode: { enabled: false }, dictation: { enabled: false } },
    agents: { skills: { selection: { mode: "custom", skills: [] } } },
  }),
});

/** The live config, less Mission's own parts, with Mission's own over them: those of the home's config before (a
 *  password set on Mission's daemon stays), then the socket, the web UI and skill sync. */
const carriedConfig = operation({
  label: "daemon.carriedConfig",
  depends: { words },
  run: (d, { input }: Operation.Ctx<{ home: string; live: Obj; mine: Obj }>): Obj => {
    const { isObj } = d.words, out = structuredClone(input.live);
    for (const path of OWN) {
      const last = path[path.length - 1] ?? "";
      let at: unknown = out, was: unknown = input.mine;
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
      daemon: { ...daemon, listen: d.words.listen(input.home) },
      features: { ...features, webUi: { enabled: false } },
      agents: { ...agents, skills: { selection: { mode: "custom", skills: [] } } },
    };
  },
});

/** What the daemon and the agents it starts get: this environment without the marks of the caller (a lead that runs
 *  this inside a Paseo agent or a Claude Code session) and without Mission's own settings. Paseo sets PASEO_HOME. The
 *  daemon keeps the environment of the shell that started it, as the paseo CLI's daemon does. */
const childEnv = operation({
  label: "daemon.childEnv",
  run: (_, { input: env }: Operation.Ctx<Record<string, string | undefined>>): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(env)) if (v !== undefined && !MARKS.test(k)) out[k] = v;
    return out;
  },
});

/** "v24.1.0" is new enough; "v20.0.0" is not. */
const nodeOk = operation({
  label: "daemon.nodeOk",
  run: (_, { input: version }: Operation.Ctx<string>): boolean => {
    const m = /^v?(\d+)\.(\d+)/.exec(version.trim());
    if (!m) return false;
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a > NODE_MIN[0] || (a === NODE_MIN[0] && b >= NODE_MIN[1]);
  },
});

/** The plugins' settings of the live home (from), as files: a link would point into that home. This home keeps its own: a live file comes
 *  when there is none here, or when the one here is still what a start copied. None is removed, except with the live config gone (from
 *  null): then those that a start copied and nobody changed here. The record is written first with both prints, so a start that is cut
 *  between it and a file still knows the file. Only with the daemon down: Paseo writes these files while it runs. */
const pluginSettings = operation({
  label: "daemon.pluginSettings",
  depends: { words, files },
  run: (d, { input: { home, from } }: Operation.Ctx<{ home: string; from: string | null }>): void => {
    const { code, msg } = d.words, root = join(home, "plugin-settings"), raw = d.files.read(home, SETTINGS), last = copiedOf(raw), kept = { ...last.files };
    // the print of a file here; null: there is none; undefined: a link, a folder or a file that does not read is in its place, the
    // human's own: not written through
    const here = (f: string): string | null | undefined => {
      const at = f.split("/").reduce<string[]>((a, n) => [...a, join(a[a.length - 1] ?? root, n)], [root]), end = at.pop() ?? root;
      try {
        for (const p of at) if (!lstatSync(p).isDirectory()) return undefined;
        return lstatSync(end).isFile() ? printOf(last.salt, readFileSync(end)) : undefined;
      } catch (e) { return code(e) === "ENOENT" ? null : undefined; }
    };
    // a folder where the record goes: nothing is known and none is kept, so what this start copies is this home's own from then on
    const odd = lstatSync(join(home, SETTINGS), { throwIfNoEntry: false })?.isDirectory() === true;
    const record = (): void => {
      const text = Object.keys(kept).length === 0 ? "" : copiedText({ salt: last.salt, files: kept });
      if (odd) return;
      if (text === "") d.files.drop(join(home, SETTINGS));
      else if (text.trim() !== raw) { const no = d.files.replace(home, text, SETTINGS); if (no !== "") throw new Refused(no); }
    };
    const mine = (f: string): boolean => { const h = here(f); return h === undefined || (h !== null && !(last.files[f] ?? []).includes(h)); };
    if (from === null) {
      for (const f of Object.keys(kept)) {
        if (mine(f)) continue;
        d.files.drop(join(root, f));
        // the folders it leaves empty, up to the root
        try { for (let p = dirname(join(root, f)); p === root || p.startsWith(`${root}/`); p = dirname(p)) rmdirSync(p); } catch { /* not empty, or gone */ }
      }
      d.files.drop(join(home, SETTINGS));
      return;
    }
    const top = join(from, "plugin-settings"), live = new Map<string, Buffer>();
    // the live daemon may run: a file that goes while this reads is as good as none, and so are a link to nothing and a file as the top
    const walk = (dir: string, under: string, above: string[]): void => {
      try {
        const real = realpathSync(dir);
        if (above.includes(real)) return;
        for (const n of readdirSync(dir).sort()) {
          if (HALF.test(n)) continue;
          const p = join(dir, n), f = under === "" ? n : `${under}/${n}`;
          try { const s = statSync(p); if (s.isDirectory()) walk(p, f, [...above, real]); else if (s.isFile()) live.set(f, readFileSync(p)); }
          catch (e) { if (code(e) !== "ENOENT") throw e; }
        }
      } catch (e) { if (code(e) !== "ENOENT" && code(e) !== "ENOTDIR") throw e; }
    };
    try {
      walk(top, "", []);
      // changed here since the copy: from now on it is this home's
      for (const f of Object.keys(kept)) if (mine(f)) delete kept[f];
      const next: { f: string; bytes: Buffer; print: string }[] = [];
      for (const [f, bytes] of live) {
        if (mine(f)) continue;
        const print = printOf(last.salt, bytes), now = here(f);
        if (now !== print) next.push({ f, bytes, print });
        kept[f] = typeof now !== "string" || now === print ? [print] : [now, print];
      }
      record();
      const beside = join(home, `.plugin-settings.${process.pid}`);
      try {
        for (const { f, bytes } of next) {
          mkdirSync(dirname(join(root, f)), { recursive: true, mode: 0o700 });
          writeFileSync(beside, bytes, { mode: 0o600 });
          renameSync(beside, join(root, f));
        }
      } finally { d.files.drop(beside); }
      for (const { f, print } of next) kept[f] = [print];
      record();
    } catch (e) {
      if (e instanceof Refused) throw e;
      throw new Refused(`cannot copy the plugins' settings from ${top}: ${code(e) ?? msg(e)}`);
    }
  },
});

/** A plugin that the live home's Paseo installed: its folder there, the copy of it in this home, the plugin's path in that copy, and its
 *  path in the live config. */
interface Install { id: string; install: string; copy: string; path: string; there: string }
/** The plugins of a config carried from the live home (from) that run from a folder which that home's Paseo installed: its next update of
 *  the plugin removes that folder, and Mission's daemon would lose the plugin at its next load. One whose folder and copy are both gone
 *  stays as the live config names it. */
const installs = operation({
  label: "daemon.installs",
  depends: { words },
  run: (d, { input: { home, from, plugins } }: Operation.Ctx<{ home: string; from: string; plugins: unknown }>): Install[] => {
    const roots = [join(from, "plugins")];
    try { const real = realpathSync(from); if (real !== from) roots.push(join(real, "plugins")); } catch { /* the config was read from it a moment ago */ }
    return Object.entries(d.words.isObj(plugins) ? plugins : {}).flatMap(([id, p]) => {
      const there = d.words.isObj(p) && typeof p.path === "string" ? resolve(p.path) : "";
      for (const root of there === "" ? [] : roots) {
        const at = installOf(relative(root, there));
        if (at === null) continue;
        const install = join(root, at.install), copy = join(home, COPIES, at.install);
        if (existsSync(install) || existsSync(copy)) return [{ id, install, copy, path: join(copy, at.rest), there }];
      }
      return [];
    });
  },
});

/** What start writes in the home before the runner starts the daemon: the mark, and the config (carried from the live
 *  daemon, the home's own again, or the user's, checked). It refuses with Refused. up: the daemon runs: the config is its
 *  own to write (Paseo merges each change of a setting into the file), and it reads what start writes only when it starts, or at a
 *  reload that nobody asked for. So nothing of it is written, and the next start with the daemon down carries. waits: a carry would
 *  change the config now. carries: there is something to carry. says: a line for the human; with the daemon up once, as SAID keeps. */
const prepare = operation({
  label: "daemon.prepare",
  depends: { words, files, runner, homeConfig, carriedConfig, pluginSettings, installs, procs },
  run: async (d, { input }: Operation.Ctx<{ home: string; server: string; node: string; from: string; have: string; env: Record<string, string>; linked: boolean; up: boolean }>): Promise<{ waits: boolean; carries: boolean; says: string }> => {
    const { home, server, node, have, env } = input, { isObj, code, msg } = d.words, run = d.runner;
    if (have !== PIN) throw new Refused(`the Paseo server in ${server} is ${have || "of no version"}, the command line wants ${PIN}: ${d.words.hint(server)}`);
    // the live config, read before anything is written: one that is there but cannot be read stops the start. Its
    // text is never printed: it holds logins.
    let live: Obj | null = null;
    const from = input.from && !input.linked ? resolve(input.from) : "";
    if (from !== "" && from !== home) {
      const f = join(from, "config.json");
      let text: string | null = null;
      try { text = readFileSync(f, "utf8"); } catch (e) { const c = code(e); if (c !== "ENOENT") throw new Refused(`cannot carry ${f}: ${c ?? "cannot read it"}`); }
      if (text !== null) {
        let v: unknown;
        try { v = JSON.parse(text); } catch { throw new Refused(`cannot carry ${f}: not valid JSON`); }
        if (!isObj(v)) throw new Refused(`cannot carry ${f}: not a JSON object`);
        live = v;
      }
    }
    // the live hosts, for a new home (no config yet; 12-15: Settings > Hosts was empty after the switch): read before
    // anything is written, so a refused start copies them at the next one. Paseo reads hosts.json once, when it starts,
    // and writes it over on its next change: a copy into the home of a daemon that runs, or ran, would be lost, so a home
    // with a config owns its hosts
    let hostsText: string | null = null;
    if (live !== null && !existsSync(join(home, "config.json"))) {
      const lh = join(from, "hosts.json");
      let rows: unknown, has = false;
      try { rows = JSON.parse(readFileSync(lh, "utf8")); has = true; } catch (e) { const c = code(e); if (c !== "ENOENT") throw new Refused(`cannot copy the hosts from ${lh}: ${c ?? "not valid JSON"}`); }
      if (has) {
        if (!Array.isArray(rows)) throw new Refused(`cannot copy the hosts from ${lh}: not a JSON list`);
        hostsText = `${JSON.stringify(rows, null, 2)}\n`;
      }
    }
    const cf = join(home, "config.json");
    let before: string | null = null, mine: Obj = {}, last: Last | null = null, says = "", known = false;
    try { before = readFileSync(cf, "utf8"); } catch { /* none yet */ }
    try { const v: unknown = before === null ? {} : JSON.parse(before); if (isObj(v)) { mine = v; known = before !== null; } } catch { /* the home's own parts read as none */ }
    // one that does not read, was carried from another home, or is not of the last carry (an older version started the daemon since)
    // says nothing of these accounts; and in a home whose config is lost no account was retired
    if (known) last = lastOf(d.files.read(home, ACCOUNTS), from, d.files.read(home, STARTED));
    const was = existsSync(join(home, CARRIED)), stay = live === null && was && !input.linked ? carried({ live: {}, mine: accountsOf(mine), last }).all : {};
    let text = "", next: Obj = {}, ran: Install[] = [];
    // the plugins run from this home's copies; one whose copy failed, from where the live config names it
    const runs = (id: string, path: string): void => { const p = isObj(next.plugins) ? next.plugins[id] : undefined; if (isObj(p)) p.path = path; };
    if (live !== null) {
      next = d.carriedConfig.run({ input: { home, live, mine } });
      const here = accountsOf(mine), there = accountsOf(live), a = carried({ live: there, mine: here, last });
      if (Object.keys(here).length + Object.keys(there).length > 0) next.agents = { ...(isObj(next.agents) ? next.agents : {}), providers: a.all };
      ran = d.installs.run({ input: { home, from, plugins: next.plugins } });
      for (const r of ran) runs(r.id, r.path);
      text = `${JSON.stringify(next, null, 2)}\n`;
      if (was) says = unsureSays(from, home, a);
    } else if (was && !input.linked) says = goneSays(from, last !== null, Object.keys(stay), Object.keys(accountsOf(mine)).filter((n) => !Object.hasOwn(stay, n)));
    if (input.up) {
      const said = d.words.hash(says), first = says !== "" && d.files.read(home, SAID) !== said;
      // not kept: it is said again
      if (first) d.files.replace(home, `${said}\n`, SAID);
      const carries = live !== null || (was && !input.linked);
      return { waits: live !== null ? !alike(JSON.parse(text), mine) : carries, carries, says: first ? says : "" };
    }
    mkdirSync(home, { recursive: true, mode: 0o700 });
    chmodSync(home, 0o700);
    d.files.put(home, MARK, "This folder is the Paseo home of mission daemon.\n");
    // what a start killed half-way left (a check folder holds logins). Not the copy that another start makes now: it would go into its place
    // with parts missing, and no later start looks into it
    const busy = (n: string): boolean => { const pid = Number(n.match(/^\.carried-plugins\.(\d+)$/)?.[1] ?? 0); return pid !== 0 && pid !== process.pid && d.procs.alive(pid); };
    for (const n of readdirSync(home)) if (!busy(n) && /^\.(config-check|plugin-settings|plugin-settings-old|carried-plugins)\.\d+$|^\.(config\.json|\.carried-accounts|\.carried-plugin-settings|\.accounts-said)\.\d+\.tmp$/.test(n)) d.files.drop(join(home, n), true);
    d.files.drop(join(home, SAID));
    // a config that is there is the user's: keep it, but only with the socket of this home (else TCP)
    const ownSocket = (): void => {
      let listen: unknown;
      try { listen = JSON.parse(readFileSync(cf, "utf8"))?.daemon?.listen; } catch { /* read as no listen */ }
      if (listen !== d.words.listen(home)) throw new Refused(`${cf} must have daemon.listen "${d.words.listen(home)}"`);
    };
    if (input.linked) {
      // a linked host: its home machine writes this config through the link (accounts, plugins), so what is there stays,
      // also in a home whose config was carried before. A new one has the relay on: the link needs it
      d.files.put(home, "config.json", `${JSON.stringify(d.homeConfig.run({ input: { home, relay: true } }), null, 2)}\n`);
      ownSocket();
      for (const f of [CARRIED, ACCOUNTS, SETTINGS]) d.files.drop(join(home, f));
    } else if (live !== null) {
      if (text !== before) {
        // the pinned server reads it first, in a folder of its own: a config it would refuse (a live Paseo of another
        // version) is never written, and the one there stays
        const check = join(home, `.config-check.${process.pid}`);
        let said: Record<string, unknown> = {};
        try {
          mkdirSync(check, { mode: 0o700 });
          writeFileSync(join(check, "config.json"), text, { mode: 0o600 });
          if (hostsText !== null) writeFileSync(join(check, "hosts.json"), hostsText, { mode: 0o600 });
          const c = await run(node, ["--input-type=module", "-e", RUNNER, "check", check, "", "0", ""], server, env);
          try { said = JSON.parse(c.stdout.trim().split("\n").pop() ?? ""); } catch { said = { ok: false, error: `the check ended with ${c.code}` }; }
        } finally { d.files.drop(check, true); }
        if (said.ok !== true && said.hosts === true) throw new Refused(`the hosts of ${from} do not fit Paseo ${PIN}; nothing changed:\n${String(said.error ?? "").trim()}`);
        if (said.ok !== true) {
          // Paseo names the keys and the kinds (a model name at most, never a login); its line names the folder of the check
          const why = String(said.error ?? "").replace(/^\[Config\] Invalid config in [^\n]*:\n?/, "").trim();
          throw new Refused(`the config of ${from} does not fit Paseo ${PIN}; nothing changed:\n${why}`);
        }
        if (hostsText !== null) d.files.put(home, "hosts.json", hostsText);
      }
      // before the config that names them, and whole: a copy is made beside, then renamed
      const beside = join(home, `.${COPIES}.${process.pid}`);
      // nothing of the install is missing in the copy; more may be there. With the install gone, or not readable, one that is not empty is
      // all there is. One behind a link is a folder of the human's: it is used as it is
      const whole = (r: Install): boolean => {
        if (!existsSync(r.copy)) return false;
        try {
          if (realpathSync(r.copy) !== join(realpathSync(home), relative(home, r.copy))) return true;
          if (existsSync(r.install)) {
            // each folder of the install, those found on the way too
            const dirs = [""];
            for (const dir of dirs) for (const e of readdirSync(join(r.install, dir), { withFileTypes: true })) {
              const at = lstatSync(join(r.copy, dir, e.name), { throwIfNoEntry: false });
              if (at === undefined) return false;
              if (e.isDirectory() && at.isDirectory()) dirs.push(join(dir, e.name));
            }
            return true;
          }
        } catch { /* below */ }
        try { return readdirSync(r.copy).length > 0; } catch { return true; }
      };
      for (const r of ran) {
        // there from an earlier start, or two names of one install
        if (whole(r)) continue;
        try {
          // a link in it stays one: npm's are inside the folder
          cpSync(r.install, beside, { recursive: true, verbatimSymlinks: true });
          mkdirSync(dirname(r.copy), { recursive: true, mode: 0o700 });
          // looked at again: another start may have made it whole in the meantime
          if (!whole(r)) d.files.drop(r.copy, true);
          renameSync(beside, r.copy);
        } catch (e) {
          d.files.drop(beside, true);
          // another start made it in the meantime, whole
          if (whole(r)) continue;
          runs(r.id, r.there);
          says = [says, `cannot copy the plugin ${r.id} from ${r.install} (${code(e) ?? msg(e)}): it runs from there, and the next update there removes it`].filter((s) => s !== "").join("\ndaemon: ");
        }
      }
      text = `${JSON.stringify(next, null, 2)}\n`;
      if (text !== before) {
        const no = d.files.replace(home, text);
        if (no !== "") throw new Refused(no);
      }
      // the copies that no plugin runs from any more: the daemon is down. A link in it goes to a folder of the human's
      const copies = join(home, COPIES), used = new Set(ran.map((r) => r.copy));
      try {
        for (const id of lstatSync(copies).isDirectory() ? readdirSync(copies, { withFileTypes: true }) : []) {
          for (const v of id.isDirectory() ? readdirSync(join(copies, id.name)) : []) if (!used.has(join(copies, id.name, v))) d.files.drop(join(copies, id.name, v), true);
        }
      } catch { /* no copies */ }
      d.files.put(home, CARRIED, `${from}\n`);
      // after the config: a start that is cut between the two takes this home's word at the next one
      const no = d.files.replace(home, lastText(from, d.files.read(home, STARTED), printed(accountsOf(live))), ACCOUNTS);
      if (no !== "") throw new Refused(no);
      d.pluginSettings.run({ input: { home, from } });
    } else if (was) {
      // the live config is gone: the home's own config again, with no setting of the live one in it. The accounts that were added
      // here stay, and when it is not known which these are, all of them
      const bare = d.homeConfig.run({ input: { home } }), agents = isObj(bare.agents) ? bare.agents : {};
      const no = d.files.replace(home, `${JSON.stringify(Object.keys(stay).length === 0 ? bare : { ...bare, agents: { ...agents, providers: stay } }, null, 2)}\n`);
      if (no !== "") throw new Refused(no);
      d.pluginSettings.run({ input: { home, from: null } });
      d.files.drop(join(home, COPIES), true);
      for (const f of [CARRIED, ACCOUNTS]) d.files.drop(join(home, f));
    } else {
      d.files.put(home, "config.json", `${JSON.stringify(d.homeConfig.run({ input: { home } }), null, 2)}\n`);
      ownSocket();
    }
    return { waits: false, carries: false, says };
  },
});

/** mission daemon start | stop [--force] | status. Lines go to out and err; the answer is the exit code: 2 for a wrong
 *  word, 1 when it fails. status, as an init script's: 0 running, 3 not running, 4 when it cannot tell (it fails), and
 *  150 starting (a pid, no socket yet; LSB leaves 150-199 to the program). */
const cmd = operation({
  label: "daemon.cmd",
  depends: { words, files, io, runner, childEnv, nodeOk, prepare, procs },
  run: async (d, { input }: Operation.Ctx<DaemonCall>): Promise<number> => {
    const { argv, where } = input, io = d.io, run = d.runner;
    const op = argv[0] ?? "", force = op === "stop" && argv[1] === "--force";
    if (!["start", "stop", "status"].includes(op) || argv.length > (force ? 2 : 1)) { io.err(`${USAGE_DAEMON}\n`); return 2; }
    try {
      const drop = op === "start" ? d.words.dropNames(where.dropEnv) : [];
      // a relative path would mean one folder from here and another from there: the config names them in full
      for (const [k, p] of [["daemonHome", where.home], ["daemonServer", where.server]]) if (!isAbsolute(p)) throw new Refused(`${k} must be a full path, not "${p}"`);
      const home = resolve(where.home), server = resolve(where.server);
      const notOurs = new Set(where.notOurs.filter((p) => p !== "").map((p) => resolve(p)));
      if (home === "/" || notOurs.has(home)) throw new Refused(`${home} is not a home Mission owns (another daemon's, or the home folder): set daemonHome in the config`);
      if (Buffer.byteLength(join(home, "paseo.sock")) > SOCKET_MAX) throw new Refused(`the socket path ${join(home, "paseo.sock")} is over ${SOCKET_MAX} bytes: set a shorter daemonHome`);
      // the slice start puts the daemon in (below): a plain name, checked before anything runs or is written
      const unit = where.unit ?? "";
      if (unit !== "" && !/^[A-Za-z0-9_:-]+$/.test(unit)) throw new Refused(`daemonUnit "${unit}" is not a slice name: letters, digits, _ : and -, no suffix`);
      let inHome: string[] | null = null;
      try { inHome = readdirSync(home); } catch (e) { if (d.words.code(e) !== "ENOENT") throw new Refused(`cannot read ${home}: ${d.words.msg(e)}`); }
      // an empty folder is as good as none
      const there = inHome !== null && inHome.length > 0, marked = existsSync(join(home, MARK));
      if (there && !marked) throw new Refused(`${home} was not made by mission daemon (no ${MARK} in it): set daemonHome to a new folder`);
      if (!there && op !== "start") { io.out("daemon: not running\n"); return op === "status" ? 3 : 0; }
      const root = d.words.root(server), sp = join(root, "package.json");
      if (!existsSync(sp)) throw new Refused(`no Paseo server in ${server}: ${d.words.hint(server)}`);
      let have = "";
      try { have = String(JSON.parse(readFileSync(sp, "utf8")).version ?? ""); } catch { /* read below as no version */ }
      const env = d.childEnv.run({ input: input.env });
      for (const name of drop) delete env[name];
      const v = await run(where.node, ["--version"], server, env);
      if (v.code !== 0) throw new Refused(`no Node at "${where.node}" (Paseo needs Node >= ${NODE_MIN.join(".")}; set daemonNode in the config)`);
      if (!d.nodeOk.run({ input: v.stdout })) throw new Refused(`Node ${v.stdout.trim()} is too old: Paseo needs >= ${NODE_MIN.join(".")}`);
      const entry = join(root, "dist", "scripts", "supervisor-entrypoint.js");
      const argsOf = (o: string) => ["--input-type=module", "-e", RUNNER, o, home, entry, String(o === "stop" ? STOP_MS : READY_MS), force ? "force" : ""];
      const answer = (r: Ran): Record<string, unknown> => { try { const v: unknown = JSON.parse(r.stdout.trim().split("\n").pop() ?? ""); return d.words.isObj(v) ? v : {}; } catch { return {}; } };
      const failed = (r: Ran, a: Record<string, unknown>) => new Refused(typeof a.error === "string" ? d.words.ours(a.error) : `the runner ended with ${r.code}: ${r.stderr.trim().split("\n").slice(-3).join(" ")}`);
      // a pid file is there: the daemon runs, or one ended without a word; Paseo's own check says which. When it cannot tell, the config
      // may be a running daemon's own to write: nothing is written
      const pid = op === "start" && existsSync(join(home, "paseo.pid")) ? await run(where.node, argsOf("status"), server, env) : null, seen = pid === null ? {} : answer(pid), up = seen.running === true;
      if (pid !== null && seen.ok !== true) throw new Refused(`cannot tell whether the daemon runs, so nothing was written or started: ${failed(pid, seen).message}. Look at ${join(home, "paseo.pid")}`);
      const carry = op === "start" ? await d.prepare.run({ input: { home, server, node: where.node, from: where.from ?? "", have, env, linked: where.linked === true, up } }) : { waits: false, carries: false, says: "" };
      if (carry.says !== "") io.out(`daemon: ${carry.says}\n`);
      // the daemon in a systemd scope of its own, in the slice <daemonUnit>.slice: started from a shell inside another unit
      // (a lead of the live daemon runs inside paseo.service), it would be that unit's, and a stop or restart of that unit
      // would end it and every agent on it (the human, 12-15). Every start goes through systemd-run with a new scope name,
      // so what a stopped daemon left in an old scope blocks nothing; one that runs already answers spawned: false, and
      // its empty scope goes (--collect). The agents it starts stay in its scope. OOMPolicy=continue: an agent the kernel
      // kills for memory does not make systemd stop the scope, and the daemon and every agent with it (h-mem, 12-16). (IO class idle: not bundled, Fable
      // 12-15: on mq-deadline it can hold each of a lead's reads up to 10 s behind the box's other IO.)
      let r: Ran;
      if (op === "start" && unit !== "") {
        r = await run("systemd-run", ["--user", "--scope", "--quiet", "--collect", `--slice=${unit}.slice`, `--unit=${unit}-${Date.now()}-${process.pid}`, "--property=OOMPolicy=continue", "--", where.node, ...argsOf("start")], server, env);
        // systemd-run itself failed (it did not run at all, or it says "Failed to ..."): say so; any
        // other end (the runner killed by a signal, say) is the runner's
        const why = r.stderr.trim().split("\n").slice(-3).join(" ") || `exit ${r.code}`, notRun = r.unspawned === true;
        if (answer(r).ok === undefined && (notRun || /^Failed to /m.test(r.stderr))) {
          const how = notRun || /\bbus\b/i.test(why) ? "the user systemd cannot be reached from here (it needs XDG_RUNTIME_DIR, and systemd-run on PATH)" : `look: systemctl --user status ${unit}.slice`;
          throw new Refused(`cannot start the daemon in a scope of its own (slice ${unit}.slice): ${why}; ${how}. To start it without one, set "daemonUnit": "" in the config`);
        }
      } else r = await run(where.node, argsOf(op), server, env);
      const a = answer(r);
      if (a.ok !== true) throw failed(r, a);
      const at = typeof a.listen === "string" ? ` · ${a.listen}` : "";
      // a daemon outside its unit (started before there was one, or with "daemonUnit": ""): say so, and how to move it
      const inUnit = (): void => {
        if (unit === "" || typeof a.pid !== "number") return;
        const u = d.procs.unitOf(a.pid);
        if (u !== null && !u.includes(`/${unit}.slice/`)) io.out(`daemon: not in its own scope but in ${u.split("/").pop() || "the root"}: a stop or restart there ends it; mission daemon stop, then start, to move it\n`);
      };
      if (op === "start") {
        io.out(`daemon: ${a.spawned ? "started" : "already running"} · pid ${a.pid}${at}\n`);
        inUnit();
        if (up && a.spawned && carry.carries) io.out(`daemon: the one before ended during this start, so nothing was carried from ${where.from}: mission daemon stop, then start, to carry\n`);
        let now = "";
        try { now = d.words.hash(readFileSync(join(home, "config.json"), "utf8")); } catch { /* none */ }
        if (a.spawned) {
          const kept = restamped(d.files.read(home, ACCOUNTS), d.files.read(home, STARTED), now);
          if (kept !== "") d.files.replace(home, kept, ACCOUNTS);
          writeFileSync(join(home, STARTED), `${now}\n`, { mode: 0o600 });
        } else {
          let then = "";
          try { then = readFileSync(join(home, STARTED), "utf8").trim(); } catch { /* started before this was kept */ }
          // on a linked host the running daemon writes it itself, for its home machine, and uses it at once
          if (carry.waits || (then !== "" && then !== now && !where.linked)) io.out("daemon: its config changed since it started: mission daemon stop, then start, to use it\n");
        }
      }
      else if (op === "stop") io.out(a.action === "stopped" ? `daemon: stopped · pid ${a.pid}${a.forced ? " (killed)" : ""}\n` : "daemon: not running\n");
      else if (!a.running) { io.out("daemon: not running\n"); return 3; }
      else if (at === "") { io.out(`daemon: starting · pid ${a.pid}\n`); return 150; }
      else { io.out(`daemon: running · pid ${a.pid}${at}\n`); inUnit(); }
      return 0;
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      io.err(`mission daemon: ${e.message}\n`);
      return op === "status" ? 4 : 1;
    }
  },
});

/** The command and its parts, as the cmd installs them; a test swaps the runner and the io. */
export const daemonTool = capsule({
  label: "daemon",
  exports: { cmd, runner, io, procs, files, homeConfig, carriedConfig, childEnv, nodeOk },
});
