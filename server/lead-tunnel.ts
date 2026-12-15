// The way back from a host to the lead MCP (docs/research/hosts.md, Ledger, pick A1): an OpenSSH remote forward that
// this machine opens to each host it reaches by ssh (ssh(1) -R, as VS Code Remote forwards ports). A lead there calls
// 127.0.0.1:<port> on its own machine and lands on the lead MCP here. This machine dials out, so the host holds no way
// in; the port on the host's loopback is open to its other users, so the lead's token is what guards it.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

/** A host of the config file: "hosts": { "<name>": { "ssh": "<ssh destination or alias>", "serverId": "<its Paseo
 *  serverId>" } }. Machine facts: they live in the config file, never in the repo. */
export interface HostConf { name: string; ssh: string; serverId: string }

export function hostsOf(configFile: string): HostConf[] {
  let raw: unknown = null;
  try { raw = JSON.parse(readFileSync(configFile, "utf8")); } catch { return []; }
  const hosts = raw !== null && typeof raw === "object" && "hosts" in raw ? raw.hosts : null;
  if (hosts === null || typeof hosts !== "object") return [];
  const out: HostConf[] = [];
  for (const [name, v] of Object.entries(hosts)) {
    const ssh = v !== null && typeof v === "object" && "ssh" in v && typeof v.ssh === "string" ? v.ssh : "";
    const serverId = v !== null && typeof v === "object" && "serverId" in v && typeof v.serverId === "string" ? v.serverId : "";
    // a destination that starts with - would be read as an option of ssh
    if (ssh !== "" && !ssh.startsWith("-") && serverId !== "") out.push({ name, ssh, serverId });
  }
  return out;
}

export interface Tunnel { remotePort: number; alive(): boolean; close(): void; ended: Promise<number | null> }

/** One remote forward: the host's loopback port the ssh server chose (-R with port 0) to this machine's localPort. ssh:
 *  the command to run (a test gives a stand-in). Fails when ssh ends or says no port within timeoutMs. */
export function openTunnel(dest: string, localPort: number, o: { ssh?: string[]; timeoutMs?: number } = {}): Promise<Tunnel> {
  const [cmd = "ssh", ...pre] = o.ssh ?? ["ssh"];
  const args = [...pre, "-N", "-T", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=3",
    "-R", `127.0.0.1:0:127.0.0.1:${localPort}`, "--", dest];
  return new Promise((done, fail) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let said = "", settled = false, exited = false;
    const ended = new Promise<number | null>((end) => p.on("exit", (code) => { exited = true; end(code); }));
    const stop = (why: string): void => { if (settled) return; settled = true; clearTimeout(timer); p.kill("SIGTERM"); fail(new Error(`ssh to ${dest}: ${why}`)); };
    const timer = setTimeout(() => stop(`no port after ${o.timeoutMs ?? 20_000} ms: ${said.trim().split("\n").pop() ?? ""}`), o.timeoutMs ?? 20_000);
    p.stderr.on("data", (b: Buffer) => {
      said += b.toString();
      const m = /Allocated port (\d+) for remote forward/.exec(said);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        done({ remotePort: Number(m[1]), alive: () => !exited, close: () => { p.kill("SIGTERM"); }, ended });
      }
    });
    p.on("error", (err) => stop(err.message));
    void ended.then((code) => stop(`ended with ${code}: ${said.trim().split("\n").pop() ?? ""}`));
  });
}

/** Where each host's tunnel is: its remote port, 0 while it is down. */
export interface TunnelState { [name: string]: { serverId: string; remotePort: number } }

/** A tunnel to each host, opened again after it ends (1 s, then twice as long each time, at most a minute; an hour up
 *  starts the count again). onChange: the state after each change. */
export function keepTunnels(hosts: HostConf[], localPort: number, onChange: (s: TunnelState) => void, o: { ssh?: string[]; timeoutMs?: number } = {}): { state: () => TunnelState; close: () => void } {
  const state: TunnelState = {};
  const open = new Map<string, Tunnel>();
  let closed = false;
  for (const h of hosts) state[h.name] = { serverId: h.serverId, remotePort: 0 };
  const keep = async (h: HostConf): Promise<void> => {
    let wait = 1000;
    while (!closed) {
      const began = Date.now();
      try {
        const t = await openTunnel(h.ssh, localPort, o);
        if (closed) { t.close(); return; }
        open.set(h.name, t);
        state[h.name] = { serverId: h.serverId, remotePort: t.remotePort };
        onChange({ ...state });
        await t.ended;
        open.delete(h.name);
        state[h.name] = { serverId: h.serverId, remotePort: 0 };
        if (!closed) onChange({ ...state });
      } catch { /* down: try again after the wait */ }
      if (Date.now() - began > 3_600_000) wait = 1000;
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 60_000);
    }
  };
  for (const h of hosts) void keep(h);
  return { state: () => ({ ...state }), close: () => { closed = true; for (const t of open.values()) t.close(); } };
}
