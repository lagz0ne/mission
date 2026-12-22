// The stdio mission tools (mission mcp) as the tool path (roles-build.3; the lead, 12-22 06:2x): a lead's own session
// gets its mission tools from a `mission mcp` that its provider process (claude, codex) started. Steer and gate may run
// there, as through the plugin's tools; a `mission mcp` that a shell started stays a shell. Each tool call is this
// program again, a child of the stdio server (cmds/mcp.ts). It counts as the tool path only when, on /proc:
//   its parent is `mission mcp`;
//   that one's parent is not a shell, has the same PASEO_AGENT_ID (Paseo puts it in the provider's environment), and
//   holds the write end of the server's stdin (so a shell's `exec mission mcp` or `x | mission mcp` stays a shell);
//   and above that one, through a few processes with no agent id and no shell (Paseo 0.22.3: a node launcher helper,
//   then the "Paseo Daemon" worker), the Paseo daemon of this home (the pid in paseo.pid).
// All agents run as one Unix user, so this is a guard rail against drift, not a wall (roles.md).
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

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
  cmdline: (pid) => (read(pid, "cmdline") ?? "").split(NUL).filter((x) => x !== ""),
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
  },};
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "fish", "ksh", "mksh", "tcsh", "csh", "busybox", "nu", "elvish", "xonsh"]);

/** The pids of the Paseo daemons of these homes (their paseo.pid); a home with none gives none. */
export function daemonPids(homes: readonly string[]): number[] {
  const out: number[] = [];
  for (const h of homes.filter((x) => x !== "")) {
    try { const p: unknown = JSON.parse(readFileSync(join(h, "paseo.pid"), "utf8")); const pid = typeof p === "object" && p !== null && "pid" in p ? Number(p.pid) : 0; if (pid > 0) out.push(pid); } catch { /* none */ }
  }
  return out;
}

/** Does argv run `mission mcp` (the bin, a versioned bin, or bun on cmds/mission.ts)? */
export function isMissionMcp(argv: readonly string[]): boolean {
  const i = argv.indexOf("mcp");
  return i >= 1 && /(^|\/)(mission([.-][^/]*)?|mission\.ts)$/.test(argv[i - 1] ?? "");
}

/** The tool path from a `mission mcp` up: its provider (the same agent id, no shell, holding the write end of its stdin),
 *  then processes with no agent id and no shell, up to a daemon in paseo.pid within DAEMON_DEPTH. why: "" when it is the
 *  tool path, else the step that fails; chain: the pids it read, from the server up (scripts/tool-path-probe.ts prints it). */
export function toolPath(o: { mcp: number; agentId: string; daemons: readonly number[]; proc: Proc }): { why: string; chain: number[] } {
  const { proc, mcp } = o;
  if (o.agentId === "") return { why: "no agent id", chain: [] };
  if (o.daemons.length === 0) return { why: "no daemon pid in the homes (paseo.pid)", chain: [] };
  if (!proc.cmdline(mcp).slice(1).includes("mcp")) return { why: `${mcp} is no mission mcp`, chain: [mcp] };
  const provider = proc.ppid(mcp);
  if (provider === null) return { why: "the server has no parent", chain: [mcp] };
  const chain = [mcp, provider];
  if (SHELLS.has(proc.comm(provider))) return { why: `its parent ${provider} is a shell (${proc.comm(provider)})`, chain };
  if (proc.agentId(provider) !== o.agentId) return { why: `its parent ${provider} is not this agent`, chain };
  const peer = proc.stdinPeer(mcp);
  if (peer === "" || !proc.writes(provider).includes(peer)) return { why: `its parent ${provider} does not hold the other end of its stdin`, chain };
  // up from the provider to the daemon (live-7b, 12-22): on Paseo 0.22.3 the provider's parent is a node launcher helper,
  // its parent the "Paseo Daemon" worker, its parent the daemon in paseo.pid. Each one on the way is no agent (a wrapper
  // under the provider has the agent's id) and no shell (a terminal the daemon opened stays a shell).
  let up = proc.ppid(provider);
  for (let n = 0; up !== null && n < DAEMON_DEPTH; n++) {
    chain.push(up);
    if (proc.agentId(up) !== "") return { why: `${up} (${proc.comm(up)}) above the provider has an agent id`, chain };
    if (SHELLS.has(proc.comm(up))) return { why: `${up} above the provider is a shell (${proc.comm(up)})`, chain };
    if (o.daemons.includes(up)) return { why: "", chain };
    up = proc.ppid(up);
  }
  return { why: `no daemon within ${DAEMON_DEPTH} processes above the provider`, chain };
}

/** Does this process run for the stdio mission tools of the agent's own provider process, that the daemon started. */
export function providerCalls(o: { self: number; agentId: string; daemons: readonly number[]; proc: Proc }): boolean {
  const mcp = o.proc.ppid(o.self);
  return mcp !== null && toolPath({ mcp, agentId: o.agentId, daemons: o.daemons, proc: o.proc }).why === "";
}
/** How many processes up from the provider the daemon may be: launcher, worker, daemon, and one to spare. */
export const DAEMON_DEPTH = 4;
