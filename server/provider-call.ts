// The stdio mission tools (mission mcp) as the tool path (roles-build.3; the lead, 12-22 06:2x): a lead's own session
// gets its mission tools from a `mission mcp` that its provider process (claude, codex) started. Steer and gate may run
// there, as through the plugin's tools; a `mission mcp` that a shell started stays a shell. Each tool call is this
// program again, a child of the stdio server (cmds/mcp.ts). It counts as the tool path only when, on /proc:
//   its parent is `mission mcp`;
//   that one's parent is not a shell, has the same PASEO_AGENT_ID (Paseo puts it in the provider's environment), and
//   holds the write end of the server's stdin (so a shell's `exec mission mcp` or `x | mission mcp` stays a shell);
//   and above that one the Paseo daemon of this home (the pid in paseo.pid): its parent, or through the "Paseo Daemon"
//   worker, or (Paseo 0.22.3) through a node -e launcher helper and the worker; each one no agent and no shell.
// All agents run as one Unix user, so this is a guard rail against drift, not a wall (roles.md).
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

/** What the check reads of a process. */
export interface Proc {
  ppid(pid: number): number | null;
  comm(pid: number): string;
  cmdline(pid: number): string[];
  /** its PASEO_AGENT_ID, "" for none, "?" when it cannot be read */
  agentId(pid: number): string;
  /** what the other end of its stdin is (pipe:[n], socket:[n]), or "" */
  stdinPeer(pid: number): string;
  /** the open files it can write to: a socket, a pipe at its write end */
  writes(pid: number): string[];
  /** the path of its program (a file replaced since it started: the path, without " (deleted)"), "" when unreadable */
  exe(pid: number): string;
  /** the script a runtime server runs (its argv[1] against its working folder, links followed), "" when unreadable */
  script(pid: number): string;
}
const read = (pid: number, f: string): string | null => { try { return readFileSync(`/proc/${pid}/${f}`, "latin1"); } catch { return null; } };
const NUL = String.fromCharCode(0);
/** The parent pid in a stat line. The name in (...) may hold ") S 1", so read after the last ")". */
export function statPpid(stat: string): number | null {
  const f = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/);
  const n = Number(f[1]);
  return stat.includes(")") && Number.isInteger(n) && n > 0 ? n : null;
}
/** The other end of an open file: a pipe has one name at both ends; a socket's peer is in `ss -xH` (local inode, peer inode). */
export function peerOf(link: string, ss: string): string {
  if (link.startsWith("pipe:")) return link;
  const n = /^socket:\[(\d+)\]$/.exec(link)?.[1];
  if (n === undefined) return "";
  for (const l of ss.split("\n")) {
    const f = l.trim().split(/\s+/);
    if (f.length >= 8 && f[5] === n) return `socket:[${f[7]}]`;
  }
  return "";
}
const link = (p: string): string => { try { return readlinkSync(p); } catch { return ""; } };
/** An fdinfo's flags (octal) open it for writing: O_WRONLY or O_RDWR. */
export const canWrite = (fdinfo: string): boolean => { const m = /^flags:\s*([0-7]+)/m.exec(fdinfo); return m !== null && (parseInt(m[1] ?? "0", 8) & 3) !== 0; };
/** Linux's /proc. Anywhere else every read is empty, so no call counts as the tool path. */
export const procFs: Proc = {
  ppid: (pid) => { const s = read(pid, "stat"); return s === null ? null : statPpid(s); },
  comm: (pid) => (read(pid, "comm") ?? "").trim(),
  // the arguments are UTF-8 (a path with "café" in it)
  cmdline: (pid) => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").split(NUL).filter((x) => x !== ""); } catch { return []; } },
  // unreadable: "?", which is no agent's id and not "no agent" either, so the check fails closed
  agentId: (pid) => { const e = read(pid, "environ"); return e === null ? "?" : e.split(NUL).find((x) => x.startsWith("PASEO_AGENT_ID="))?.slice(15) ?? ""; },
  stdinPeer: (pid) => {
    const l = link(`/proc/${pid}/fd/0`);
    return l.startsWith("socket:") ? peerOf(l, spawnSync("ss", ["-xH"], { encoding: "utf8" }).stdout ?? "") : peerOf(l, "");
  },
  writes: (pid) => {
    const out = new Set<string>();
    try {
      for (const f of readdirSync(`/proc/${pid}/fd`)) {
        const l = link(`/proc/${pid}/fd/${f}`);
        if (l !== "" && (!l.startsWith("pipe:") || canWrite(read(pid, `fdinfo/${f}`) ?? ""))) out.add(l);
      }
    } catch { /* gone */ }
    return [...out];
  },
  exe: (pid) => link(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, ""),
  script: (pid) => { const a = procFs.cmdline(pid)[1] ?? "", cwd = link(`/proc/${pid}/cwd`); if (a === "" || cwd === "") return ""; try { return realpathSync(resolve(cwd, a)); } catch { return ""; } },
};
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "fish", "ksh", "mksh", "tcsh", "csh", "busybox", "nu", "elvish", "xonsh"]);

/** The pids of the Paseo daemons of these homes (their paseo.pid); a home with none gives none. */
export function daemonPids(homes: readonly string[]): number[] {
  const out: number[] = [];
  for (const h of homes.filter((x) => x !== "")) {
    try { const p: unknown = JSON.parse(readFileSync(join(h, "paseo.pid"), "utf8")); const pid = typeof p === "object" && p !== null && "pid" in p ? Number(p.pid) : 0; if (pid > 0) out.push(pid); } catch { /* none */ }
  }
  return out;
}

/** The argv of `mission mcp` as cmds/mission.ts runs it, and no other: the bin and "mcp", or a runtime, a script and "mcp". */
export function isMissionMcp(argv: readonly string[]): boolean {
  return (argv.length === 2 && argv[0] !== "" && argv[1] === "mcp") || (argv.length === 3 && /\.[cm]?[jt]s$/.test(argv[1] ?? "") && argv[2] === "mcp");
}
/** The program a tool call runs as: its binary, and the script when a runtime runs one ("" for the compiled bin). */
export interface Me { exe: string; script: string }
/** Is this server Mission? Given me (a tool call: the server spawned it with its own binary and script), the server runs
 *  the same program: its binary's path, and its script with links followed. Else (the probe) by name: the bin "mission"
 *  or a versioned one (mission.<paseo version>-<sha>), or a runtime on cmds/mission.ts. */
export function isMission(proc: Proc, mcp: number, me?: Me): boolean {
  const argv = proc.cmdline(mcp);
  if (!isMissionMcp(argv)) return false;
  if (me !== undefined) return me.exe !== "" && proc.exe(mcp) === me.exe && (argv.length === 2 ? me.script === "" : me.script !== "" && proc.script(mcp) === me.script);
  return argv.length === 2 ? /(^|\/)mission(\.\d+\.\d+\.\d+-[0-9a-f]{7,40})?$/.test(proc.exe(mcp)) : /(^|\/)cmds\/mission\.ts$/.test(argv[1] ?? "");
}
/** Paseo 0.22.3's launcher helper: node -e with its script. */
const isLauncher = (argv: readonly string[]): boolean => /(^|\/)node[^/]*$/.test(argv[0] ?? "") && argv[1] === "-e";
/** A Paseo process (its supervisor, "Paseo Superviso" in comm, or its worker, "Paseo Daemon"): a stale paseo.pid that
 *  names another program is no daemon. */
const isPaseo = (proc: Proc, p: number): boolean => proc.comm(p).startsWith("Paseo ") && proc.agentId(p) === "";

/** The tool path from a `mission mcp` up: the server is Mission; its provider (the same agent id, no shell, holding the
 *  other end of its stdin); then the daemon in paseo.pid in one of the shapes Paseo runs a provider in: under the daemon;
 *  under its worker; or (0.22.3, live-7b 12-22) under a node -e launcher helper under the worker. The daemon and the
 *  worker are Paseo's processes, the launcher has no agent id and a name; anything else fails closed. why: "" when it
 *  is the tool path, else the step that fails; chain: the pids it read, from the server up. */
export function toolPath(o: { mcp: number; agentId: string; daemons: readonly number[]; proc: Proc; me?: Me }): { why: string; chain: number[] } {
  const { proc, mcp } = o;
  if (o.agentId === "") return { why: "no agent id", chain: [] };
  if (o.daemons.length === 0) return { why: "no daemon pid in the homes (paseo.pid)", chain: [] };
  if (!isMission(proc, mcp, o.me)) return { why: `${mcp} is no mission mcp${o.me ? " of this program" : ""}`, chain: [mcp] };
  const provider = proc.ppid(mcp);
  if (provider === null) return { why: "the server has no parent", chain: [mcp] };
  const chain = [mcp, provider], comm = proc.comm(provider);
  if (comm === "" || SHELLS.has(comm)) return { why: `its parent ${provider} is a shell or has no name (${comm})`, chain };
  if (proc.agentId(provider) !== o.agentId) return { why: `its parent ${provider} is not this agent`, chain };
  const peer = proc.stdinPeer(mcp);
  if (peer === "" || !proc.writes(provider).includes(peer)) return { why: `its parent ${provider} does not hold the other end of its stdin`, chain };
  const daemon = (p: number): boolean => o.daemons.includes(p) && isPaseo(proc, p);
  const up1 = proc.ppid(provider);
  if (up1 === null) return { why: "the provider has no parent", chain };
  chain.push(up1);
  if (daemon(up1)) return { why: "", chain };
  const up2 = proc.ppid(up1);
  if (up2 === null) return { why: `${up1} has no parent`, chain };
  chain.push(up2);
  // Paseo's launcher helper: node -e, no agent id, a name, no shell
  const c1 = proc.comm(up1), launcher = isLauncher(proc.cmdline(up1)) && c1 !== "" && !SHELLS.has(c1) && proc.agentId(up1) === "";
  // two up: the worker (a Paseo process), or the launcher when paseo.pid names the worker
  if (daemon(up2)) return isPaseo(proc, up1) || launcher ? { why: "", chain } : { why: `${up1} (${c1 || "no name"}) between the provider and the daemon is no Paseo worker`, chain };
  // three up: the launcher, then the worker
  if (!launcher) return { why: `no daemon above the provider in a shape Paseo runs it (${up1} is no node -e launcher)`, chain };
  const up3 = proc.ppid(up2);
  if (up3 === null) return { why: `${up2} has no parent`, chain };
  chain.push(up3);
  if (!daemon(up3)) return { why: "no daemon above the provider in a shape Paseo runs it", chain };
  return isPaseo(proc, up2) ? { why: "", chain } : { why: `${up2} (${proc.comm(up2) || "no name"}) between the launcher and the daemon is no Paseo worker`, chain };
}

/** The probe's verdict on an agent's servers (scripts/tool-path-probe.ts): the ones with `mission mcp`'s shape, each
 *  "other" (another product's MCP server: listed, not judged), "yes" or "no" with the step that fails. A server is
 *  Mission by name (isMission), or when sameExe says it loaded the very file the probe was given. */
export function judgeServers(o: { proc: Proc; servers: readonly number[]; agentId: string; daemons: readonly number[]; sameExe?: (pid: number) => boolean }): { mcp: number; kind: "other" | "yes" | "no"; why: string; chain: number[] }[] {
  const { proc } = o;
  return o.servers.filter((p) => isMissionMcp(proc.cmdline(p))).map((mcp) => {
    if (!isMission(proc, mcp) && o.sameExe?.(mcp) !== true) return { mcp, kind: "other" as const, why: "not Mission", chain: [mcp] };
    // Mission (above): its own program, so the walk judges only its chain
    const me = { exe: proc.exe(mcp), script: proc.cmdline(mcp).length === 3 ? proc.script(mcp) : "" };
    const r = toolPath({ mcp, agentId: o.agentId, daemons: o.daemons, proc, me });
    return { mcp, kind: r.why === "" ? "yes" as const : "no" as const, ...r };
  });
}

/** Does this process run for the stdio mission tools of the agent's own provider process, that the daemon started.
 *  me: this program (its binary, and its script under a runtime): the server spawned this call with its own. */
export function providerCalls(o: { self: number; agentId: string; daemons: readonly number[]; proc: Proc; me?: Me }): boolean {
  const mcp = o.proc.ppid(o.self);
  return mcp !== null && toolPath({ mcp, agentId: o.agentId, daemons: o.daemons, proc: o.proc, ...(o.me ? { me: o.me } : {}) }).why === "";
}
