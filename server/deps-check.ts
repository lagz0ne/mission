// The dependencies of the command line on this machine, checked before `mission doctor` reads the daemon: the tools a
// stream's checks run through, the config file and its project folders, and the daemon (with "daemon": "own": the
// pinned server, a new enough Node, and Mission's daemon running). Each one missing is one line with its fix, in the
// form of the doctor's own lines. Nothing missing: no line, and the doctor goes on as before
// (docs/missions/test-standing-alone.md). Prior art: flutter doctor, brew doctor (one line per dependency, with the fix).
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** What the command line knows of this machine (cmds/mission.ts reads it from the config and the environment). */
export interface DepsWhere {
  configFile: string;
  projects: Record<string, string>;
  /** "daemon": "own" in the config (or MISSION_DAEMON=own) */
  own: boolean;
  /** the home of the daemon the commands read: Mission's own, or PASEO_HOME / paseoHome */
  paseoHome: string;
  /** with own: the folder @getpaseo/server is installed in, and the Node that runs it */
  server: string;
  node: string;
  /** the version of @getpaseo/server the command line is built with, and Paseo's floor of Node */
  pin: string;
  nodeMin: readonly number[];
  /** PASEO_HOST names a daemon elsewhere: its home here is not read */
  remote: boolean;
}

/** How the machine is read; the tests give a made-up one. */
export interface DepsProbe {
  onPath: (cmd: string) => boolean;
  exists: (path: string) => boolean;
  /** the "version" of a package.json, or null when there is none or it does not read */
  version: (packageJson: string) => string | null;
  /** `<node> --version`, or null when it does not run */
  nodeVersion: (node: string) => string | null;
  /** the daemon of this home: running; absent (no paseo.pid, or one whose process or socket is gone); unknown (a
   *  pid this process may not signal, or one in another pid namespace with a TCP listen): then the doctor connects, as
   *  before, and says what it finds */
  daemon: (home: string) => "running" | "absent" | "unknown";
}

export interface DepRow { key: string; what: string; use: string }

const SETUP = 'README.md, "Set up a new machine"', OWN = 'README.md, "Mission\'s own daemon"';

/** "v22.16.0" against [22, 16]: new enough. */
export function nodeNewEnough(version: string, min: readonly number[]): boolean {
  const m = /^v?(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])], [x = 0, y = 0] = min;
  return a > x || (a === x && b >= y);
}

/** The dependencies that are missing, in the order a reader fixes them. The daemon only when all else is there: its
 *  fix (a start) needs them. With own and Mission's daemon running, its server and Node are not asked (the doctor may run
 *  where the PATH has no node, as a hook does). */
export function missingDeps(w: DepsWhere, p: DepsProbe): DepRow[] {
  const rows: DepRow[] = [];
  for (const [cmd, why] of [["git", "missions live in git repos"], ["bash", "the checks of a stream run through it"], ["timeout", "the checks of a stream run through it (coreutils)"]] as const)
    if (!p.onPath(cmd)) rows.push({ key: cmd, what: `${cmd} is not on the PATH: ${why}`, use: `install ${cmd === "timeout" ? "coreutils" : cmd}` });
  if (!p.exists(w.configFile)) rows.push({ key: "config", what: `no config file at ${w.configFile}`, use: `write it: ${SETUP}, step 2` });
  else for (const [name, dir] of Object.entries(w.projects))
    if (!p.exists(dir)) rows.push({ key: `project ${name}`, what: `its folder ${dir} is not there`, use: `give the folder of its repo in ${w.configFile}` });
  if (w.remote) return rows;
  if (w.own && p.daemon(w.paseoHome) === "running") return rows;
  if (w.own) {
    const have = p.version(join(w.server, "node_modules", "@getpaseo", "server", "package.json"));
    const install = `npm install --prefix ${w.server} @getpaseo/server@${w.pin}`;
    if (have === null) rows.push({ key: "server", what: `no Paseo server in ${w.server}`, use: install });
    else if (have !== w.pin) rows.push({ key: "server", what: `Paseo server ${have} in ${w.server}; the command line is built with ${w.pin}`, use: install });
    const v = p.nodeVersion(w.node), min = w.nodeMin.join(".");
    if (v === null) rows.push({ key: "node", what: `no Node at "${w.node}": Paseo needs Node >= ${min}`, use: `install Node >= ${min}, or set daemonNode in ${w.configFile}` });
    else if (!nodeNewEnough(v, w.nodeMin)) rows.push({ key: "node", what: `Node ${v.trim()} at "${w.node}" is too old: Paseo needs >= ${min}`, use: `install Node >= ${min}, or set daemonNode in ${w.configFile}` });
    if (rows.length === 0 && p.daemon(w.paseoHome) === "absent") rows.push({ key: "daemon", what: `Mission's daemon does not run (no live ${join(w.paseoHome, "paseo.pid")})`, use: "mission daemon start" });
  } else if (rows.length === 0 && p.daemon(w.paseoHome) === "absent") {
    rows.push({ key: "daemon", what: `no Paseo daemon runs in ${w.paseoHome} (no live ${join(w.paseoHome, "paseo.pid")})`, use: `start it (paseo start), or run Mission's own: ${OWN}` });
  }
  return rows;
}

/** This machine, as the command line reads it: the PATH of env, the files, `<node> --version` (10 s at most), and the
 *  paseo.pid of a home (as server/daemon-port.ts running reads it, with the cases it cannot tell apart kept apart). */
export function machineProbe(env: Record<string, string | undefined>): DepsProbe {
  return {
    onPath: (cmd) => (env.PATH ?? "").split(delimiter).some((d) => d !== "" && isExe(join(d, cmd))),
    exists: (path) => existsSync(path),
    version: (pj) => {
      try { const v: unknown = JSON.parse(readFileSync(pj, "utf8")); return v !== null && typeof v === "object" && "version" in v ? String(v.version) : null; }
      catch { return null; }
    },
    nodeVersion: (node) => { const r = spawnSync(node, ["--version"], { encoding: "utf8", timeout: 10000 }); return r.status === 0 ? r.stdout : null; },
    daemon: (home) => {
      let v: unknown;
      try { v = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8")); } catch { return "absent"; }
      const pid = v !== null && typeof v === "object" && "pid" in v ? Number(v.pid) : 0;
      const listen = v !== null && typeof v === "object" && "listen" in v && typeof v.listen === "string" ? v.listen : "";
      if (!(pid > 0)) return "absent";
      const unix = listen.startsWith("unix://");
      if (unix && !existsSync(listen.slice("unix://".length))) return "absent";
      try { process.kill(pid, 0); return "running"; }
      catch (e) { return e instanceof Error && "code" in e && e.code === "ESRCH" && (unix || listen === "") ? "absent" : "unknown"; }
    },
  };
}

const isExe = (path: string): boolean => {
  try { return statSync(path).isFile() && (accessSync(path, constants.X_OK), true); } catch { return false; }
};

/** The lines of the rows, in the form of the doctor's audit lines (src/mission/doctor.ts auditLines). */
export function depLines(rows: readonly DepRow[]): string[] {
  return rows.map((r) => `${"MISSING".padEnd(8)} ${r.key.padEnd(22)} ${r.what}\n         ${"".padEnd(22)} -> ${r.use}`);
}
