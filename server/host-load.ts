// The load of home and of each linked host (f-place, the human 12-22 06:4x: smith at load 37-43 on 8 CPUs, the other
// hosts idle). Paseo's daemon has no call for it, so a host is read by one fixed script in a terminal there (server/
// term-run.ts, as start --host puts the mission command there): its CPUs, its 1-minute load and its free memory. The
// script is fixed text: nothing from outside goes in it. Its agents running now come from its daemon's list. A read is
// kept 60 s beside the ledgers, so starts close together ask once; a read that fails counts as down for that time.
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";

import type { Config, HostLoad } from "mission-core/types.ts";
import { daemonClient, portOn } from "./daemon-port.ts";
import { type HostEntry, hostWordsOf, joinHosts } from "./host-list.ts";
import { readLeadState } from "./lead-mcp.ts";
import { linkWithin } from "./host-start.ts";
import { termRunOn } from "./term-run.ts";
import { routedClient } from "./tunnel-client.ts";

/** What a host runs: fixed text, one line back. */
export const LOAD_SCRIPT = "printf 'mission-load cpus=%s load=%s mem=%s id=%s\\n' \"$(nproc 2>/dev/null)\" \"$(cut -d' ' -f1 /proc/loadavg 2>/dev/null)\" \"$(awk '/^MemAvailable:/{print $2}' /proc/meminfo 2>/dev/null)\" \"$(cat /etc/machine-id 2>/dev/null)\"";

/** One machine as read: its CPUs, its 1-minute load, its free memory (kB, 0 when not said), its agents running, and
 *  its machine id ("" when not said): a host on home's own machine (another daemon there) is no other place. */
export interface Read { cpus: number; load: number; memKb: number; agents: number; machine: string }

/** What LOAD_SCRIPT said; an Error when it said nothing that reads (no CPUs, no load). */
export function loadOf(out: string): { cpus: number; load: number; memKb: number; machine: string } {
  const m = /mission-load cpus=(\d+) load=(\d+(?:\.\d+)?) mem=(\d*)(?: id=([0-9a-f]*))?/.exec(out);
  const cpus = Number(m?.[1] ?? 0);
  if (!m || cpus < 1) throw new Error(out.trim() || "no answer");
  return { cpus, load: Number(m[2]), memKb: Number(m[3] || 0), machine: m[4] ?? "" };
}

/** How long a read is kept. */
export const KEEP_MS = 60_000;
/** How long one host's read may take before it counts as down. */
const READ_MS = 15_000;

type Kept = Record<string, { at: number; read: Read | null }>;
const keptFile = (ledgerDir: string): string => ledgerDir + "/.hosts-load.json";

/** A kept read as it must be: a time, and a read of finite numbers (at least one CPU), or null for down. */
function keptOk(x: unknown): x is Kept[string] {
  if (x === null || typeof x !== "object" || !("at" in x) || !Number.isFinite(x.at) || !("read" in x)) return false;
  const r = x.read;
  if (r === null) return true;
  if (typeof r !== "object") return false;
  const { cpus, load, memKb, agents, machine } = r as Record<string, unknown>;
  return typeof cpus === "number" && cpus >= 1 && [load, memKb, agents].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0) && typeof machine === "string";
}

/** The kept reads; an entry that does not read as one is left out, so its host is read again. */
function readKept(ledgerDir: string): Kept {
  try {
    const v: unknown = JSON.parse(readFileSync(keptFile(ledgerDir), "utf8"));
    if (v === null || typeof v !== "object") return {};
    return Object.fromEntries(Object.entries(v).filter(([, x]) => keptOk(x)));
  } catch { return {}; }
}

function writeKept(ledgerDir: string, kept: Kept): void {
  try {
    const tmp = keptFile(ledgerDir) + "." + process.pid + ".tmp";
    writeFileSync(tmp, JSON.stringify(kept));
    renameSync(tmp, keptFile(ledgerDir));
  } catch { /* the next start reads again */ }
}

/** p, or an Error after ms. */
async function inTime<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([p, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("no answer in time")), ms); })]); }
  finally { clearTimeout(timer); }
}

export interface LoadDeps {
  ledgerDir: string;
  /** the hosts by name, serverId and clones (the config joined with what Paseo links) */
  hosts: () => HostEntry[];
  now: () => number;
  /** reads one host by its serverId */
  read: (serverId: string) => Promise<Read>;
  /** reads home */
  home: () => Promise<Read>;
}

/** The loads a start picks from: home first, then each host with a clone of project, in the config's order. A host's
 *  read is kept KEEP_MS; one that fails, or takes READ_MS, is down; one on home's own machine is left out. */
export function hostLoadsOf(o: LoadDeps): (project: string) => Promise<HostLoad[]> {
  return async (project) => {
    const hosts = o.hosts().filter((h) => (h.projects[project] ?? "") !== "" && NAME.test(h.name));
    return hosts.length === 0 ? [] : loadsOf(o, hosts);
  };
}

/** Every host's load, for doctor's rows: home first, then each linked host, kept and left out as hostLoadsOf does; none
 *  when no host is linked. */
export function allLoadsOf(o: LoadDeps): () => Promise<HostLoad[]> {
  return async () => {
    const hosts = o.hosts().filter((h) => NAME.test(h.name));
    return hosts.length === 0 ? [] : loadsOf(o, hosts);
  };
}

/** A host name a line may say. */
const NAME = /^[a-z0-9][a-z0-9._-]*$/;

/** The loads of home and of these hosts. */
function loadsOf(o: LoadDeps, hosts: HostEntry[]): Promise<HostLoad[]> {
  return (async () => {
    const kept = readKept(o.ledgerDir), now = o.now();
    const as = (name: string, home: boolean, r: Read | null): HostLoad =>
      r ? { name, home, down: false, cpus: r.cpus, load: r.load, agents: r.agents } : { name, home, down: true, cpus: 0, load: 0, agents: 0 };
    const [home, ...far] = await Promise.all([
      inTime(o.home(), READ_MS).catch(() => null),
      ...hosts.map(async (h) => {
        const was = kept[h.serverId];
        if (was && now - was.at >= 0 && now - was.at < KEEP_MS) return was.read;
        const r = await inTime(o.read(h.serverId), READ_MS).catch(() => null);
        kept[h.serverId] = { at: now, read: r };
        return r;
      }),
    ]);
    writeKept(o.ledgerDir, kept);
    const mine = home?.machine ?? "";
    const others = hosts.map((h, i) => ({ h, r: far[i] ?? null })).filter((x) => mine === "" || x.r?.machine !== mine);
    return [as("home", true, home ?? null), ...others.map((x) => as(x.h.name, false, x.r))];
  })();
}

/** A machine id as kept: a hash, not the id itself. */
const machineMark = (id: string): string => (id === "" ? "" : createHash("sha256").update(id).digest("hex").slice(0, 16));

/** How long one step of a live read may take at most: the link's lists, and the script's terminal; all of them share
 *  one limit under READ_MS. */
const STEP_MS = 5_000, TERM_MS = 8_000;

/** Agents running now in a daemon's list. */
const running = (A: readonly { status: string }[]): number => A.filter((a) => a.status === "running").length;

/** The live reads: a host through its link (its agents, then the script in a terminal in a workspace there, one home
 *  made first), home from this machine and its daemon. */
export function liveReads(cfg: Config, env: Record<string, string | undefined>, ledgerDir: string): Pick<LoadDeps, "read" | "home"> {
  const within = linkWithin(cfg, env, ledgerDir);
  return {
    read: async (sid) => {
      // one time limit for all its steps, under READ_MS: a step gets what is left, so a late host is cut, never its
      // terminal left running
      const until = Date.now() + READ_MS - 1_000, left = (ms: number) => Math.max(250, Math.min(ms, until - Date.now()));
      const l = await inTime(within(sid), left(READ_MS));
      let w: { id: string; dir: string } | undefined, agents = 0;
      try {
        const spaces = await inTime(l.port.workspaces("all"), left(STEP_MS));
        w = spaces.find((x) => x.metadata["mission.host"] === sid) ?? spaces[0];
        agents = running(await inTime(l.port.agents("all"), left(STEP_MS)));
      } finally { await l.close().catch(() => {}); }
      if (!w) throw new Error("no workspace there for a terminal");
      // a terminal of its own, with a time limit under READ_MS: the run kills it at the end, a late one too
      const origin: any = await daemonClient({ ...cfg, socket: "" }, env, left(STEP_MS));
      try {
        const r = await inTime(routedClient(origin, sid), left(STEP_MS));
        try {
          const out = await termRunOn(r.c, { cwd: w.dir, workspaceId: w.id, name: "mission load", ms: left(TERM_MS) })(LOAD_SCRIPT, [], "");
          const read = loadOf(out.out);
          return { ...read, machine: machineMark(read.machine), agents };
        } finally { await r.close().catch(() => {}); }
      } finally { await Promise.resolve().then(() => origin.close()).catch(() => {}); }
    },
    home: async () => {
      const c: any = await daemonClient({ ...cfg, socket: "" }, env, 10_000);
      let machine = "";
      try { machine = machineMark(readFileSync("/etc/machine-id", "utf8").trim()); } catch { /* none: no host is left out as home's */ }
      try { return { cpus: availableParallelism(), load: loadavg()[0] ?? 0, memKb: 0, agents: running(await portOn(c).agents("all")), machine }; }
      finally { await Promise.resolve().then(() => c.close()).catch(() => {}); }
    },
  };
}

/** The loads a live start picks from (cmds/mission.ts). */
export function liveLoads(cfg: Config, env: Record<string, string | undefined>, ledgerDir: string, configFile: string): { hostLoads: (project: string) => Promise<HostLoad[]>; allLoads: () => Promise<HostLoad[]> } {
  const o: LoadDeps = {
    ledgerDir,
    hosts: () => joinHosts(hostWordsOf(configFile), readLeadState(ledgerDir)?.paseo ?? []),
    now: () => Date.now(),
    ...liveReads(cfg, env, ledgerDir),
  };
  return { hostLoads: hostLoadsOf(o), allLoads: allLoadsOf(o) };
}
