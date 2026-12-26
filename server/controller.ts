// The controller: the one process at home that keeps the work on other hosts going (docs/research/controller.md part 3).
// It is mission lead-mcp: the mission tools for leads on other hosts, and a broker kept up on each host Paseo links
// (server/host-broker.ts). mission daemon start starts it beside Mission's daemon, stop ends
// it, status shows it. With a systemd unit word, it runs as a transient user service in the daemon's slice (systemd
// restarts it when it fails, and a stop of the shell that started it does not end it); without one, as a process of
// its own with its output in a log file beside the ledgers.
import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { readLeadState, type LeadState } from "./lead-mcp.ts";

/** The environment the controller gets: what finds the config, the ledgers and the daemon; never a lead's own marks
 *  (its token, its far mission), which would make the controller act as that lead. */
export function controllerEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || v.includes("\n")) continue;
    // no PASEO_HOME: the config picks the daemon (a lead's shell carries the home of the daemon it runs on)
    if (/^(PATH|HOME|USER|APP_STATE_DIR|LANG|LC_\w+|TZ|XDG_\w+|MISSION_(CONFIG|LEDGER_DIR|DAEMON\w*|CACHE_DIR|TELEMETRY|SELF))$/.test(k)) out[k] = v;
  }
  return out;
}

/** The systemd-run line of a start in the unit's slice: a transient service, restarted when it fails, collected when
 *  it ends. The values go as --setenv words (nothing secret is in them: controllerEnv keeps none of a lead's). */
export function systemdArgs(unit: string, self: string[], env: Record<string, string>, now = Date.now(), pid = process.pid): string[] {
  // a controller that finds another one running exits ALREADY: no restart for that; one that keeps failing stops
  // after 5 starts in 2 min; a stop (systemctl stop) waits 15 s, then kills
  return ["--user", "--quiet", "--collect", `--slice=${unit}.slice`, `--unit=${unit}-controller-${now}-${pid}`,
    "--property=Restart=on-failure", "--property=RestartSec=5", `--property=RestartPreventExitStatus=${ALREADY}`,
    "--property=StartLimitIntervalSec=120", "--property=StartLimitBurst=5", "--property=TimeoutStopSec=15", "--property=OOMPolicy=continue",
    ...Object.entries(env).map(([k, v]) => `--setenv=${k}=${v}`), "--", ...self, "lead-mcp"];
}

/** The exit code of mission lead-mcp when another one runs for the ledger dir. */
export const ALREADY = 3;

export interface ControllerDeps {
  /** runs a program to its end (systemd-run); the exit code and its output */
  run: (cmd: string, args: string[]) => Promise<{ code: number | null; out: string }>;
  /** starts a program apart from this one, its output to the file */
  detach: (cmd: string, args: string[], log: string, env: Record<string, string>) => void;
  state: (ledgerDir: string) => LeadState | null;
  kill: (pid: number, sig: NodeJS.Signals) => void;
  /** the systemd unit the process runs in (its cgroup's last part), or null */
  unitOf: (pid: number) => string | null;
  sleep: (ms: number) => Promise<void>;
}

export const realDeps: ControllerDeps = {
  run: (cmd, args) => new Promise((done) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] }), o: Buffer[] = [];
    p.stdout.on("data", (b: Buffer) => o.push(b)); p.stderr.on("data", (b: Buffer) => o.push(b));
    p.on("error", (e) => done({ code: null, out: e.message }));
    p.on("close", (code) => done({ code, out: Buffer.concat(o).toString("utf8") }));
  }),
  detach: (cmd, args, log, env) => {
    // a new home has no ledger folder yet
    mkdirSync(dirname(log), { recursive: true });
    const fd = openSync(log, "a", 0o600);
    spawn(cmd, args, { detached: true, stdio: ["ignore", fd, fd], env }).unref();
  },
  state: readLeadState,
  kill: (pid, sig) => process.kill(pid, sig),
  unitOf: (pid) => {
    try { const cg = readFileSync(`/proc/${pid}/cgroup`, "utf8").split("\n").find((l) => l.startsWith("0::")); return cg === undefined ? null : cg.slice(3).split("/").pop() || null; } catch { return null; }
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export interface ControllerWhere { ledgerDir: string; self: string[]; unit: string; env: Record<string, string | undefined> }
const UP_MS = 20_000, DOWN_MS = 15_000, STEP_MS = 250;
/** The log of a controller started without a unit: beside its state file. */
export const controllerLog = (ledgerDir: string): string => `${ledgerDir}/.lead-mcp.log`;

const line = (s: LeadState): string => {
  const hosts = Object.keys(s.hosts);
  // what Paseo lists, when no host is linked: an empty list and a list with no clone in the config read apart
  const listed = s.paseo === undefined ? "Paseo's hosts not listed yet" : `Paseo lists ${s.paseo.length}${s.paseo.length > 0 ? ": " + s.paseo.map((r) => r.label || r.serverId).sort().join(", ") : ""}`;
  return `pid ${s.pid} · 127.0.0.1:${s.port} · ${hosts.length === 0 ? "no host linked (" + listed + ")" : "hosts " + hosts.sort().join(", ")}`;
};

/** start | stop | status of the controller; lines to out and err; the exit code as mission daemon's (status: 0 running,
 *  3 not running). */
export async function controller(op: "start" | "stop" | "status", w: ControllerWhere, out: (s: string) => void, err: (s: string) => void, d: ControllerDeps = realDeps, force = false): Promise<number> {
  const now = d.state(w.ledgerDir);
  if (op === "status") {
    if (!now) { out("controller: not running\n"); return 3; }
    out(`controller: running · ${line(now)}\n`);
    return 0;
  }
  if (op === "stop") {
    if (!now) { out("controller: not running\n"); return 0; }
    // in its unit: systemd stops it (a signal of ours would read as a failure, and Restart would bring it back), and
    // kills it after TimeoutStopSec; else SIGTERM, and SIGKILL after the wait with --force
    const u = d.unitOf(now.pid);
    if (u !== null && /-controller-[\d-]+\.service$/.test(u)) {
      const r = await d.run("systemctl", ["--user", "stop", u]);
      if (r.code !== 0) err(`mission daemon: systemctl --user stop ${u}: ${r.out.trim().split("\n").pop() || "exit " + r.code}\n`);
    } else try { d.kill(now.pid, "SIGTERM"); } catch { /* gone already */ }
    let killed = false;
    for (let t = 0; t < DOWN_MS * (force ? 2 : 1); t += STEP_MS) {
      if (!d.state(w.ledgerDir)) { out(`controller: stopped · pid ${now.pid}${killed ? " (killed)" : ""}\n`); return 0; }
      if (force && !killed && t >= DOWN_MS) { killed = true; try { d.kill(now.pid, "SIGKILL"); } catch { /* gone */ } }
      await d.sleep(STEP_MS);
    }
    err(`mission daemon: the controller (pid ${now.pid}) did not stop in ${DOWN_MS / 1000} s${force ? "" : ": mission daemon stop --force kills it"}\n`);
    return 1;
  }
  if (now) { out(`controller: already running · ${line(now)}\n`); return 0; }
  if (w.self.length === 0) { err("mission daemon: no controller: this program cannot name itself (set the config word self to the installed bin)\n"); return 1; }
  const env = controllerEnv(w.env);
  if (w.unit !== "") {
    const r = await d.run("systemd-run", systemdArgs(w.unit, w.self, env));
    if (r.code !== 0) { err(`mission daemon: cannot start the controller in the slice ${w.unit}.slice: ${r.out.trim().split("\n").slice(-2).join(" ") || "exit " + r.code}\n`); return 1; }
  } else d.detach(w.self[0]!, [...w.self.slice(1), "lead-mcp"], controllerLog(w.ledgerDir), env);
  for (let t = 0; t < UP_MS; t += STEP_MS) {
    const s = d.state(w.ledgerDir);
    if (s) { out(`controller: started · ${line(s)}\n`); return 0; }
    await d.sleep(STEP_MS);
  }
  err(`mission daemon: the controller did not come up in ${UP_MS / 1000} s: ${w.unit !== "" ? "journalctl --user -u '" + w.unit + "-controller-*'" : "see " + controllerLog(w.ledgerDir)}\n`);
  return 1;
}
