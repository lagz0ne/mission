// What the running controller (server/lead-mcp.ts) says of itself in its state file, for the commands: its process, its
// port, its hosts and what it can do. A file of its own, so a reader loads no server.
import { readFileSync } from "node:fs";
import type { PaseoHost } from "./host-list.ts";

/** Where the running lead MCP says its port and each host's tunnel (mission start reads it for a lead on a host). */
export const leadStateFile = (ledgerDir: string): string => `${ledgerDir}/.lead-mcp.json`;
/** hosts: each linked host's tunnel; paseo: the hosts Paseo linked at the last look (server/host-list.ts), for the
 *  commands that cannot ask the daemon themselves (none: no daemon, or not looked yet) */
/** bridges: the bridge of each stdio MCP server (server/mcp-bridge.ts), its host and loopback port there, and whether
 *  it is up */
/** Where each host's way back to the lead MCP is: its port on the host's loopback, 0 while it is down. */
export interface TunnelState { [name: string]: { serverId: string; remotePort: number } }
/** firstDoer: the version of the first doer requests it starts; none: a controller from before them, so v1 is off */
export interface LeadState { firstDoer?: number; linked?: string[]; pid: number; port: number; hosts: TunnelState; paseo?: PaseoHost[]; bridges?: Record<string, BridgeRow> }
export interface BridgeRow { host: string; port: number; up: boolean }

/** The running lead MCP of this ledger dir, or null when there is none or its process is gone (a crash leaves the file). */
export function readLeadState(ledgerDir: string): LeadState | null {
  let raw: unknown = null;
  try { raw = JSON.parse(readFileSync(leadStateFile(ledgerDir), "utf8")); } catch { return null; }
  if (raw === null || typeof raw !== "object" || !("pid" in raw) || !("port" in raw) || !("hosts" in raw)) return null;
  const { pid, port, hosts } = raw, rows = "paseo" in raw && Array.isArray(raw.paseo) ? raw.paseo : undefined;
  if (typeof pid !== "number" || typeof port !== "number" || hosts === null || typeof hosts !== "object") return null;
  try { process.kill(pid, 0); } catch (e) { if (e instanceof Error && "code" in e && e.code === "ESRCH") return null; }
  // a number taken again by another program after a crash: not a lead MCP (Linux names the program; elsewhere trust the pid)
  if (pid !== process.pid) {
    let cmd: string | null = null;
    try { cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8"); } catch { /* no /proc */ }
    if (cmd !== null && !cmd.includes("lead-mcp")) return null;
  }
  const out: TunnelState = {};
  for (const [name, v] of Object.entries(hosts)) {
    if (v !== null && typeof v === "object" && "serverId" in v && "remotePort" in v && typeof v.serverId === "string" && typeof v.remotePort === "number") out[name] = { serverId: v.serverId, remotePort: v.remotePort };
  }
  const paseo = rows?.filter((r: any): r is PaseoHost => r !== null && typeof r === "object" && typeof r.serverId === "string" && typeof r.label === "string" && typeof r.online === "boolean");
  const b = "bridges" in raw && raw.bridges !== null && typeof raw.bridges === "object" ? raw.bridges as Record<string, any> : undefined;
  const bridges = b ? Object.fromEntries(Object.entries(b).filter(([, v]) => v !== null && typeof v === "object" && typeof v.host === "string" && typeof v.port === "number" && typeof v.up === "boolean").map(([n, v]) => [n, { host: v.host as string, port: v.port as number, up: v.up as boolean }])) : undefined;
  const linked = "linked" in raw && Array.isArray(raw.linked) ? raw.linked.filter((id): id is string => typeof id === "string") : undefined;
  const firstDoer = "firstDoer" in raw && typeof raw.firstDoer === "number" ? raw.firstDoer : undefined;
  return { pid, port, hosts: out, ...(firstDoer !== undefined ? { firstDoer } : {}), ...(linked ? { linked } : {}), ...(paseo ? { paseo } : {}), ...(bridges ? { bridges } : {}) };
}

/** Which first doer requests the live controller here starts (shared/first-doer.ts); 0: surely none, since no controller
 *  runs or it is from before them; undefined: a state file is there that does not read, so nobody knows. */
export function controllerVersion(ledgerDir: string): number | undefined {
  const live = readLeadState(ledgerDir);
  if (live !== null) return live.firstDoer ?? 0;
  try {
    const x: unknown = JSON.parse(readFileSync(leadStateFile(ledgerDir), "utf8"));
    return x !== null && typeof x === "object" && "pid" in x && typeof x.pid === "number" ? 0 : undefined;
  } catch (e) { return e instanceof Error && "code" in e && e.code === "ENOENT" ? 0 : undefined; }
}
