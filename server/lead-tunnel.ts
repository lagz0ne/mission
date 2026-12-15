// The way back from a host to the lead MCP (docs/research/hosts.md, Ledger, pick A1): an OpenSSH remote forward that
// this machine opens to each host it reaches by ssh (ssh(1) -R, as VS Code Remote forwards ports). A lead there calls
// 127.0.0.1:<port> on its own machine and lands on the lead MCP here. This machine dials out, so the host holds no way
// in. The port on the host's loopback is open to its other users: the token guards the lead MCP, and a host shared with
// people you do not trust is out of scope (Trust in the research). A reconnect asks for the same port again first, so a
// lead's url stays good; a host can also fix the port in the config file.
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";

/** A host of the config file: "hosts": { "<name>": { "ssh": "<ssh destination or alias>", "serverId": "<its Paseo
 *  serverId>", "port"?: <a fixed port on its loopback>, "projects"?: { "<project>": "<its repo there>" } } }. Machine
 *  facts: they live in the config file, never in the repo. */
export interface HostConf { name: string; ssh: string; serverId: string; port?: number; projects?: Record<string, string> }

const goodPort = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n < 65536;

export function hostsOf(configFile: string): HostConf[] {
  let raw: unknown = null;
  try { raw = JSON.parse(readFileSync(configFile, "utf8")); } catch { return []; }
  const hosts = raw !== null && typeof raw === "object" && "hosts" in raw ? raw.hosts : null;
  if (hosts === null || typeof hosts !== "object") return [];
  const out: HostConf[] = [];
  for (const [name, v] of Object.entries(hosts)) {
    if (v === null || typeof v !== "object") continue;
    const ssh = "ssh" in v && typeof v.ssh === "string" ? v.ssh : "";
    const serverId = "serverId" in v && typeof v.serverId === "string" ? v.serverId : "";
    const port = "port" in v && goodPort(v.port) ? v.port : undefined;
    const pr = "projects" in v && v.projects !== null && typeof v.projects === "object" ? v.projects : {};
    const projects: Record<string, string> = {};
    for (const [p, dir] of Object.entries(pr)) if (typeof dir === "string" && dir.startsWith("/")) projects[p] = dir;
    // a destination that starts with - would be read as an option of ssh
    if (ssh !== "" && !ssh.startsWith("-") && serverId !== "") out.push({ name, ssh, serverId, ...(port ? { port } : {}), ...(Object.keys(projects).length > 0 ? { projects } : {}) });
  }
  return out;
}

export interface Tunnel { remotePort: number; alive(): boolean; close(): void; ended: Promise<number | null> }
export interface TunnelOpts {
  /** the command to run (a test gives a stand-in) */
  ssh?: string[];
  timeoutMs?: number;
  /** the port to ask for on the host's loopback; 0: the ssh server picks one */
  remotePort?: number;
  /** told of each ssh child at spawn, so the owner can stop it even while it opens */
  child?: (p: ChildProcess) => void;
}

/** Stop an ssh child: SIGTERM, then SIGKILL when it is still there after 3 s. */
export function stopChild(p: ChildProcess): void {
  if (p.exitCode !== null || p.signalCode !== null) return;
  p.kill("SIGTERM");
  const t = setTimeout(() => { if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL"); }, 3000);
  p.once("exit", () => clearTimeout(t));
}

/** One remote forward from the host's loopback to this machine's localPort. Fails when ssh ends or says no port within
 *  timeoutMs. The options make it the same under any user config: INFO so ssh says the port, no shared master (a
 *  forward made in a master outlives this child). */
export function openTunnel(dest: string, localPort: number, o: TunnelOpts = {}): Promise<Tunnel> {
  const [cmd = "ssh", ...pre] = o.ssh ?? ["ssh"];
  const want = goodPort(o.remotePort) ? o.remotePort : 0;
  const args = [...pre, "-N", "-T", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=3",
    "-o", "ConnectTimeout=10", "-o", "LogLevel=DEBUG1", "-o", "ControlMaster=no", "-o", "ControlPath=none",
    "-R", `127.0.0.1:${want}:127.0.0.1:${localPort}`, "--", dest];
  // up only when the host says the port is bound there (ssh's debug1 line for a fixed port, "Allocated" for port 0): a host
  // that does not answer is not up (Fable 12-15)
  const said = /^Allocated port (\d+) for remote forward to 127\.0\.0\.1:(\d+)\s*$/m;
  const bound = /^debug1: remote forward success for: listen 127\.0\.0\.1:(\d+), connect 127\.0\.0\.1:(\d+)\s*$/m;
  return new Promise((done, fail) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    o.child?.(p);
    let err = "", settled = false, exited = false;
    const last = (): string => err.trim().split("\n").filter((l) => !l.startsWith("debug1:")).pop() ?? "";
    // close, not exit: stderr is drained by then, so the failure keeps ssh's last line
    const ended = new Promise<number | null>((end) => p.on("close", (code) => { exited = true; end(code); }));
    const up = (port: number): void => {
      settled = true;
      clearTimeout(timer);
      done({ remotePort: port, alive: () => !exited, close: () => stopChild(p), ended });
    };
    const stop = (why: string): void => { if (settled) return; settled = true; clearTimeout(timer); stopChild(p); fail(new Error(`ssh to ${dest}: ${why}`)); };
    const timer = setTimeout(() => stop(`no port after ${o.timeoutMs ?? 20_000} ms: ${last()}`), o.timeoutMs ?? 20_000);
    p.stderr?.on("data", (b: Buffer) => {
      if (settled) return; // up or failed: nothing more to read, and the buffer stops growing
      err = (err + b.toString()).slice(-8192);
      const m = said.exec(err);
      if (m && Number(m[2]) === localPort && goodPort(Number(m[1]))) { up(Number(m[1])); return; }
      const b2 = bound.exec(err);
      if (b2 && want > 0 && Number(b2[1]) === want && Number(b2[2]) === localPort) up(want);
    });
    p.on("error", (e) => stop(e.message));
    void ended.then((code) => stop(`ended with ${code}: ${last()}`));
  });
}

/** Where each host's tunnel is: its remote port, 0 while it is down. */
export interface TunnelState { [name: string]: { serverId: string; remotePort: number } }

/** A tunnel to each host, opened again after it ends (1 s, then twice as long each time, at most a minute, with jitter;
 *  an hour up starts the count again). A reconnect asks for the port it had. onChange: the state after each change.
 *  close (and this process's exit) stops every ssh child, also one still opening. */
export function keepTunnels(hosts: HostConf[], localPort: number, onChange: (s: TunnelState) => void, o: TunnelOpts = {}): { state: () => TunnelState; close: () => void } {
  const state: TunnelState = {};
  const kids = new Set<ChildProcess>();
  const waits = new Set<() => void>();
  let closed = false;
  const tell = (): void => { try { onChange({ ...state }); } catch { /* the owner's trouble; the tunnels go on */ } };
  const killAll = (): void => { for (const p of kids) { try { p.kill("SIGTERM"); } catch { /* gone */ } } };
  process.once("exit", killAll);
  for (const h of hosts) state[h.name] = { serverId: h.serverId, remotePort: 0 };
  const pause = (ms: number): Promise<void> => new Promise((r) => {
    const t = setTimeout(() => { waits.delete(wake); r(); }, ms);
    const wake = (): void => { clearTimeout(t); waits.delete(wake); r(); };
    waits.add(wake);
  });
  const keep = async (h: HostConf): Promise<void> => {
    let wait = 1000, had = h.port ?? 0;
    while (!closed) {
      const began = Date.now();
      const tries: number[] = h.port ? [h.port] : had ? [had, 0] : [0];
      for (const ask of tries) {
        if (closed) break;
        try {
          const t = await openTunnel(h.ssh, localPort, { ...o, remotePort: ask, child: (p) => { kids.add(p); p.once("close", () => kids.delete(p)); o.child?.(p); } });
          if (closed) { t.close(); return; }
          had = t.remotePort;
          state[h.name] = { serverId: h.serverId, remotePort: t.remotePort };
          tell();
          await t.ended;
          state[h.name] = { serverId: h.serverId, remotePort: 0 };
          if (!closed) tell();
          break;
        } catch { /* this port or the host is down: the next try, then the wait */ }
      }
      if (closed) return;
      if (Date.now() - began > 3_600_000) wait = 1000;
      await pause(wait * (0.75 + Math.random() / 2));
      wait = Math.min(wait * 2, 60_000);
    }
  };
  for (const h of hosts) void keep(h);
  return {
    state: () => ({ ...state }),
    close: () => {
      closed = true;
      process.removeListener("exit", killAll);
      for (const p of kids) stopChild(p);
      for (const w of [...waits]) w();
    },
  };
}
