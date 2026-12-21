#!/usr/bin/env bun
// health: one read-only look at the Paseo daemon and Mission against limits, cheap enough for a timer.
// Exit 0 all ok, 1 a limit is crossed (TRIP), 2 no trip but a check could not be read (unknown), or bad arguments.
// Usage: bun scripts/health.ts [--json] [--limits <file.json>] [--repo <dir>] [--paseo-home <dir>]... [--no-systemd]
//   --repo        the checkout whose .claude/worktrees are counted (default: the main checkout of this repo)
//   --paseo-home  a Paseo home (repeatable). Default: the union, without repeats, of PASEO_HOME when set, the config's
//                 paseoHome (else ~/.paseo) and Mission's own daemon home (MISSION_DAEMON_HOME, else the config's
//                 daemonHome, else under XDG_DATA_HOME), as server/daemon-port.ts resolves them. PASEO_HOME adds a
//                 home, it never hides one. Each home: paseo.db (+ -wal) size, worktrees count.
//   --no-systemd  skip the systemd and journal collectors (memory, restarts, journal checks)
//   --json        one JSON object instead of the table
//   --limits      the limits file. Default: $XDG_CONFIG_HOME/mission/health.json (else ~/.config/...) when it exists,
//                 else the defaults below.
// Limits file (JSON; every key optional; numbers finite and >= 0; sizes as bytes or "512M", "2G"):
//   memoryBudget        { "<unit>": size } budget for MemoryCurrent per user unit, merged over the defaults
//                       (paseo.service, mission.slice). The units checked are the keys of the merged map, plus the
//                       units found at run time (with --no-systemd, none): the live Paseo daemon's (from its home's
//                       paseo.pid, while it runs and names Paseo, and that process's cgroup) and the Mission app's active
//                       mission-app* services; their journal lines count too. So a box adds its own other units here
//                       (e.g. its auth or mcp services). A budget of 0 means 0.
//   memoryHighFraction  current must stay under this fraction of MemoryHigh / MemoryMax, and of the limit systemd gives
//                       the unit through its slices or the box's memory (EffectiveMemoryHigh / EffectiveMemoryMax,
//                       systemd 256 on; an older one shows none, and only a budget or the unit's own limit applies) (0.9)
//   tmpOldCount         most mission-* / mt-* entries in the temp dir not modified for tmpOldHours (50)
//   tmpOldHours         age that makes a temp entry old (2)
//   tmpfsPct            most used % of the temp dir's filesystem when it is tmpfs (50)
//   staleWorktrees      most worktrees that are clean, merged into origin/main and idle (5)
//   worktreeIdleHours   idle time that makes a worktree stale (24)
//   rootPct             most used % of the root filesystem (80)
//   paseoDbBytes        largest paseo.db + paseo.db-wal per Paseo home ("2G")
//   journalLinesPerHour most journal lines in the last hour of one checked unit or unit under mission.slice (20000)
// Read-only and light on slow disks: sizes by stat on named files only (no content reads of any db), a count of entries
// for a worktrees folder (no du), journal counted from one field per line for the checked units, git without locks
// and one worktree at a time. Commands that walk the disk (du on old temp entries, git status) run under nice, and
// ionice where the IO scheduler honours it (mq-deadline does not). Every command has a timeout.
// Each check is a pure function of collected facts, so tests feed fixtures; a failed collector makes its check unknown.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { daemonHomes, running } from "../server/daemon-port.ts";

export type Status = "ok" | "trip" | "unknown" | "info";
export interface Proc { pid: number; comm: string; rss: number }
export interface Check { name: string; value: string; limit: string; status: Status; note?: string; top?: Proc[] }
export interface Limits {
  memoryBudget: Record<string, number>; memoryHighFraction: number; tmpOldCount: number; tmpOldHours: number; tmpfsPct: number;
  staleWorktrees: number; worktreeIdleHours: number; rootPct: number; paseoDbBytes: number; journalLinesPerHour: number;
}

const K = 1024, M = K * K, G = M * K;
export const MISSION_SLICE = "mission.slice";
export const DEFAULTS: Limits = {
  memoryBudget: { "paseo.service": 28 * G, [MISSION_SLICE]: 16 * G },
  memoryHighFraction: 0.9, tmpOldCount: 50, tmpOldHours: 2, tmpfsPct: 50, staleWorktrees: 5, worktreeIdleHours: 24,
  rootPct: 80, paseoDbBytes: 2 * G, journalLinesPerHour: 20000,
};

const nonNeg = (n: number, what: string): number => {
  if (!Number.isFinite(n) || n < 0) throw new Error(what + ": not a finite number >= 0");
  return n;
};
/** "512M", "2G", "1.5g", 1024 -> bytes. Throws on anything else ("1.2.3", negatives, NaN). */
export function size(v: unknown): number {
  if (typeof v === "number") return nonNeg(v, "size " + v);
  const m = /^\s*(\d+(?:\.\d+)?)\s*([KMGT]?)(?:i?B)?\s*$/i.exec(String(v));
  if (!m) throw new Error("not a size: " + String(v));
  return Math.round(Number(m[1]) * ({ "": 1, K, M, G, T: G * K } as Record<string, number>)[(m[2] ?? "").toUpperCase()]!);
}

export function mergeLimits(raw: Record<string, unknown>): Limits {
  const out: Limits = { ...DEFAULTS, memoryBudget: { ...DEFAULTS.memoryBudget } };
  for (const [k, v] of Object.entries(raw)) {
    if (!Object.hasOwn(DEFAULTS, k)) throw new Error("unknown limit key: " + k);
    if (k === "memoryBudget") {
      if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error("memoryBudget: not an object");
      for (const [u, b] of Object.entries(v as Record<string, unknown>)) out.memoryBudget[u] = size(b);
    } else if (k === "paseoDbBytes") out.paseoDbBytes = size(v);
    else if (typeof v !== "number") throw new Error(k + ": not a number");
    else (out as unknown as Record<string, number>)[k] = nonNeg(v, k);
  }
  return out;
}

export const human = (b: number): string =>
  b >= G ? (b / G).toFixed(1) + "G" : b >= M ? (b / M).toFixed(0) + "M" : b >= K ? (b / K).toFixed(0) + "K" : String(b) + "B";
const unknown = (name: string, why: string, limit = "-"): Check => ({ name, value: "?", limit, status: "unknown", note: why });

// ---- pure checks ----

/** systemd numbers: "infinity" and "[not set]" are no limit (undefined). */
export function sysNum(v: string | undefined): number | undefined {
  if (v === undefined || v === "" || v === "infinity" || v.startsWith("[")) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n < 2 ** 63 - 2 ? n : undefined;
}

export interface UnitFacts { unit: string; props: Record<string, string> | null; error?: string; top?: Proc[] }

export function memoryCheck(f: UnitFacts, l: Limits): Check {
  const name = "memory " + f.unit;
  const budget = l.memoryBudget[f.unit];
  const bl = budget === undefined ? "-" : human(budget);
  if (!f.props) return unknown(name, f.error ?? "systemctl failed", bl);
  if (f.props.LoadState === "not-found") return { name, value: "-", limit: bl, status: "info", note: "unit not on this box" };
  const cur = sysNum(f.props.MemoryCurrent);
  if (cur === undefined) return unknown(name, "MemoryCurrent " + (f.props.MemoryCurrent ?? "missing") + (f.props.ActiveState ? " (" + f.props.ActiveState + ")" : ""), bl);
  const caps: number[] = budget === undefined ? [] : [budget];
  for (const p of ["MemoryHigh", "MemoryMax", "EffectiveMemoryHigh", "EffectiveMemoryMax"]) { const n = sysNum(f.props[p]); if (n !== undefined) caps.push(n * l.memoryHighFraction); }
  const limit = caps.length ? Math.min(...caps) : undefined;
  const peak = sysNum(f.props.MemoryPeak);
  const note = [peak !== undefined ? "peak " + human(peak) : "", "restarts " + (f.props.NRestarts ?? "?")].filter(Boolean).join(", ");
  return { name, value: human(cur), limit: limit === undefined ? "-" : human(limit), status: limit !== undefined && cur >= limit ? "trip" : "ok", note, top: f.top };
}

export function restartsCheck(fs: UnitFacts[]): Check {
  const parts = fs.filter((f) => f.props && f.props.NRestarts !== undefined && f.props.LoadState !== "not-found").map((f) => f.unit + "=" + f.props!.NRestarts);
  if (parts.length === 0) return fs.every((f) => f.props) ? { name: "restarts", value: "-", limit: "report", status: "info" } : unknown("restarts", "no unit read");
  return { name: "restarts", value: parts.join(" "), limit: "report", status: "info" };
}

export interface TmpEntry { name: string; mtimeMs: number }
export interface TmpFacts { dir: string; entries: TmpEntry[] | null; error?: string; oldBytes?: number | null }
export const isMissionTmp = (n: string): boolean => n.startsWith("mission-") || n.startsWith("mt-");
export function oldTmp(entries: TmpEntry[], now: number, l: Limits): TmpEntry[] {
  return entries.filter((e) => isMissionTmp(e.name) && now - e.mtimeMs > l.tmpOldHours * 3_600_000);
}
export function tmpCheck(f: TmpFacts, now: number, l: Limits): Check {
  const name = "tmp-old", limit = String(l.tmpOldCount);
  if (!f.entries) return unknown(name, f.error ?? "temp dir unreadable", limit);
  const old = oldTmp(f.entries, now, l);
  const sz = f.oldBytes == null ? "" : ", " + human(f.oldBytes);
  return { name, value: old.length + sz, limit, status: old.length > l.tmpOldCount ? "trip" : "ok", note: "mission-*/mt-* not modified for " + l.tmpOldHours + " h" };
}

export interface DfFacts { usedPct: number | null; fstype?: string; target?: string; error?: string }
/** onlyTmpfs: the limit applies only when the filesystem is tmpfs; any other is reported (info). */
export function pctCheck(name: string, f: DfFacts, max: number, onlyTmpfs = false): Check {
  if (f.usedPct == null) return unknown(name, f.error ?? "df failed", max + "%");
  const note = [f.fstype, f.target].filter(Boolean).join(" ") || undefined;
  if (onlyTmpfs && f.fstype !== "tmpfs") return { name, value: f.usedPct + "%", limit: "report", status: "info", note: (note ? note + ", " : "") + "not tmpfs" };
  return { name, value: f.usedPct + "%", limit: max + "%", status: f.usedPct >= max ? "trip" : "ok", note };
}

/** unreadable: git failed or timed out on it (other than merge-base's plain "not an ancestor"), or no git dir. */
export interface Worktree { path: string; merged: boolean | null; idleHours: number | null; clean: boolean | null; unreadable?: boolean }
export interface WorktreeFacts { worktrees: Worktree[] | null; error?: string }
export function staleWorktrees(ws: Worktree[], l: Limits): Worktree[] {
  return ws.filter((w) => w.merged === true && w.clean === true && w.idleHours !== null && w.idleHours > l.worktreeIdleHours);
}
export function worktreeCheck(f: WorktreeFacts, l: Limits): Check {
  const name = "worktrees-stale", limit = String(l.staleWorktrees);
  if (!f.worktrees) return unknown(name, f.error ?? "git worktree list failed", limit);
  const stale = staleWorktrees(f.worktrees, l), bad = f.worktrees.filter((w) => w.unreadable).length;
  const note = "clean, in origin/main, idle > " + l.worktreeIdleHours + " h" + (bad ? "; " + bad + " unreadable" : "");
  const status: Status = stale.length > l.staleWorktrees ? "trip" : bad > 0 ? "unknown" : "ok";
  return { name, value: stale.length + " of " + f.worktrees.length, limit, status, note };
}

export interface DbFacts { home: string; db: number | null; wal: number | null; error?: string; worktrees?: number | null; worktreesError?: string }
// worktrees: the count of entries in <home>/worktrees (no du: a size walk is too heavy for a timer on slow disks)
export function dbCheck(f: DbFacts, l: Limits): Check {
  const name = "paseo-db " + f.home, limit = human(l.paseoDbBytes);
  if (f.error) return unknown(name, f.error, limit);
  if (f.db === null) return { name, value: "absent", limit, status: "info", note: "no paseo.db in this home" };
  const total = f.db + (f.wal ?? 0);
  return { name, value: human(total), limit, status: total >= l.paseoDbBytes ? "trip" : "ok", note: "db " + human(f.db) + ", wal " + human(f.wal ?? 0) };
}
export function paseoWorktreesCheck(f: DbFacts): Check | null {
  const name = "paseo-worktrees " + f.home;
  if (f.worktreesError) return unknown(name, f.worktreesError, "report");
  if (f.worktrees == null) return null;
  return { name, value: f.worktrees + " entries", limit: "report", status: "info" };
}

export interface JournalFacts { counts: Record<string, number> | null; error?: string }
/** Output of journalctl -o cat --output-fields=_SYSTEMD_USER_UNIT (one unit name per line; blank: no unit): counts by unit. */
export function countJournal(text: string): Record<string, number> {
  const c: Record<string, number> = {};
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    const u = line.trim() || "(none)";
    c[u] = (c[u] ?? 0) + 1;
  }
  return c;
}
/** Only the units that are checked: the named ones and those under mission.slice. */
export function pickUnits(counts: Record<string, number>, units: readonly string[], underSlice: readonly string[]): Record<string, number> {
  const keep = new Set([...units, ...underSlice]);
  return Object.fromEntries(Object.entries(counts).filter(([u]) => keep.has(u)));
}
export function journalCheck(f: JournalFacts, l: Limits): Check {
  const name = "journal-1h", limit = String(l.journalLinesPerHour) + "/unit";
  if (!f.counts) return unknown(name, f.error ?? "journalctl failed", limit);
  const rows = Object.entries(f.counts).filter(([u]) => u !== "(none)").sort((a, b) => b[1] - a[1]);
  const [top, n] = rows[0] ?? ["-", 0];
  const over = rows.filter(([, c]) => c > l.journalLinesPerHour);
  return { name, value: n + " " + top, limit, status: over.length ? "trip" : "ok",
    note: (over.length ? "over: " + over.map(([u, c]) => u + "=" + c).join(" ") : rows.slice(1, 3).map(([u, c]) => u + "=" + c).join(" ")) || undefined };
}

export function exitCode(cs: Check[]): 0 | 1 | 2 {
  return cs.some((c) => c.status === "trip") ? 1 : cs.some((c) => c.status === "unknown") ? 2 : 0;
}

export function table(cs: Check[]): string {
  const w = (k: "name" | "value" | "limit") => Math.max(k.length, ...cs.map((c) => c[k].length));
  const [a, b, c] = [w("name"), w("value"), w("limit")];
  const tag = (s: Status) => (s === "trip" ? "TRIP" : s);
  const lines = [["check".padEnd(a), "value".padEnd(b), "limit".padEnd(c), "state"].join("  ")];
  for (const x of cs) {
    lines.push([x.name.padEnd(a), x.value.padEnd(b), x.limit.padEnd(c), tag(x.status).padEnd(7), x.note ?? ""].join("  ").trimEnd());
    if (x.top?.length) lines.push(" ".repeat(a + 2) + "top: " + x.top.map((p) => p.comm + "(" + p.pid + ") " + human(p.rss)).join(", "));
  }
  return lines.join("\n");
}

/** The default Paseo homes: PASEO_HOME when set, plus the live home and Mission's own daemon home, without repeats. */
export function defaultHomes(env: Record<string, string | undefined>): string[] {
  const h = daemonHomes(env), out: string[] = [];
  for (const p of [env.PASEO_HOME, h.live, h.own]) if (p && !out.some((x) => resolve(x) === resolve(p))) out.push(p);
  return out;
}
/** The unit a process runs in: the last service or scope in its cgroup v2 path ("0::/.../app.slice/x.service"), or "". */
export function unitOfCgroup(text: string): string {
  const path = text.split("\n").find((l) => l.startsWith("0::"))?.slice(3) ?? "";
  return path.split("/").filter((p) => /\.(service|scope)$/.test(p)).at(-1) ?? "";
}
/** The units of systemctl list-units --plain --no-legend: the first word of each line. */
export const parseUnitList = (text: string): string[] => text.split("\n").map((l) => l.trim().split(/\s+/)[0] ?? "").filter(Boolean);
/** The Mission app's services: its package and its traces are "mission-app" (app/package.json). */
export const APP_UNITS = "mission-app*.service";
/**
 * The units to sample that no limits file names: the live Paseo daemon's (its home's paseo.pid, that pid's cgroup) and
 * the Mission app's active services. A pid file is trusted only while its daemon runs (`alive`: the pid and its socket
 * are there) and the pid's command names Paseo: a pid used again by another process is not sampled as Paseo. Each read
 * that fails finds nothing; the run goes on.
 */
export async function activeUnits(env: Record<string, string | undefined>, io: { read: (path: string) => string; list: () => Promise<string>; alive: (home: string) => boolean }): Promise<string[]> {
  const out: string[] = [];
  try {
    const live = daemonHomes(env).live;
    const pid: unknown = JSON.parse(io.read(join(live, "paseo.pid"))).pid;
    if (typeof pid === "number" && Number.isInteger(pid) && pid > 0 && io.alive(live) && /paseo/i.test(io.read("/proc/" + pid + "/cmdline"))) {
      const u = unitOfCgroup(io.read("/proc/" + pid + "/cgroup"));
      if (u) out.push(u);
    }
  } catch { /* no live daemon, or it is gone */ }
  try { out.push(...parseUnitList(await io.list())); } catch { /* systemctl failed: the app is not found */ }
  return out;
}
/** The units checked: the budget's, then the ones found, each once. */
export const checkedUnits = (l: Limits, found: readonly string[]): string[] => [...new Set([...Object.keys(l.memoryBudget), ...found])];

/** The default limits file: XDG_CONFIG_HOME (else ~/.config) / mission / health.json. */
export const defaultLimitsPath = (env: Record<string, string | undefined>, home: string): string =>
  join(env.XDG_CONFIG_HOME || join(home, ".config"), "mission", "health.json");

// ---- collectors (each catches its own failure) ----

class RunError extends Error {
  readonly code: number | null;
  constructor(msg: string, code: number | null) { super(msg); this.code = code; }
}
async function run(cmd: string[], ms = 5000, cwd?: string): Promise<string> {
  const p = Bun.spawn({ cmd, cwd, stdout: "pipe", stderr: "pipe", timeout: ms, killSignal: "SIGKILL", env: { ...process.env, LC_ALL: "C", SYSTEMD_PAGER: "", PAGER: "cat" } });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0 || p.signalCode) throw new RunError(cmd[0] + " " + (p.signalCode ? "timed out" : "exit " + code) + (err.trim() ? ": " + err.trim().split("\n")[0] : ""), p.signalCode ? null : code);
  return out;
}
/** A command that walks the disk: lowest CPU priority, and the idle IO class where the scheduler honours it. */
const low = (cmd: string[]): string[] => ["ionice", "-c3", "nice", "-n19", ...cmd];
const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Splits systemctl show output for several units into blocks keyed by Id. */
export function parseShow(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const block of text.split(/\n\s*\n/)) {
    const props: Record<string, string> = {};
    for (const line of block.split("\n")) { const i = line.indexOf("="); if (i > 0) props[line.slice(0, i)] = line.slice(i + 1); }
    if (props.Id) out[props.Id] = props;
  }
  return out;
}

/** The cgroup dirs under a unit's cgroup (itself first), at most 5 deep. */
function cgroupDirs(cg: string): string[] {
  const dirs: string[] = [];
  const walk = (d: string, depth: number) => {
    dirs.push(d);
    if (depth > 4) return;
    try { for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) walk(join(d, e.name), depth + 1); } catch { /* gone */ }
  };
  walk(join("/sys/fs/cgroup", cg), 0);
  return dirs;
}
function cgroupPids(dirs: string[]): number[] {
  const pids: number[] = [];
  for (const d of dirs) try { for (const s of readFileSync(join(d, "cgroup.procs"), "utf8").split("\n")) if (s) pids.push(Number(s)); } catch { /* gone */ }
  return pids;
}
export function topProcs(pids: number[], n = 3): Proc[] {
  const ps: Proc[] = [];
  for (const pid of pids) {
    try {
      const s = readFileSync("/proc/" + pid + "/status", "utf8");
      const rss = /^VmRSS:\s+(\d+)\s*kB/m.exec(s), comm = /^Name:\s+(.*)$/m.exec(s);
      if (rss) ps.push({ pid, comm: comm?.[1] ?? "?", rss: Number(rss[1]) * K });
    } catch { /* exited */ }
  }
  return ps.sort((a, b) => b.rss - a.rss).slice(0, n);
}

async function collectUnits(units: string[]): Promise<{ facts: UnitFacts[]; underSlice: string[] }> {
  const underSlice: string[] = [];
  try {
    const shown = parseShow(await run(["systemctl", "--user", "show", ...units, "-p", "Id,LoadState,ActiveState,MemoryCurrent,MemoryPeak,MemoryHigh,MemoryMax,EffectiveMemoryHigh,EffectiveMemoryMax,NRestarts,ControlGroup"]));
    const facts = units.map((unit): UnitFacts => {
      const props = shown[unit];
      if (!props) return { unit, props: null, error: "not in systemctl output" };
      let top: Proc[] | undefined;
      try {
        if (props.ControlGroup) {
          const dirs = cgroupDirs(props.ControlGroup);
          top = topProcs(cgroupPids(dirs));
          if (unit === MISSION_SLICE) for (const d of dirs.slice(1)) { const b = d.split("/").pop() ?? ""; if (/\.(service|scope)$/.test(b)) underSlice.push(b); }
        }
      } catch { /* top is extra */ }
      return { unit, props, top };
    });
    return { facts, underSlice };
  } catch (e) { return { facts: units.map((unit) => ({ unit, props: null, error: why(e) })), underSlice }; }
}

async function collectTmp(now: number, l: Limits): Promise<TmpFacts> {
  const dir = tmpdir();
  try {
    const entries: TmpEntry[] = [];
    for (const name of readdirSync(dir)) {
      if (!isMissionTmp(name)) continue;
      try { entries.push({ name, mtimeMs: statSync(join(dir, name)).mtimeMs }); } catch { /* gone */ }
    }
    const old = oldTmp(entries, now, l);
    let oldBytes: number | null = old.length ? null : 0;
    if (old.length) {
      try { oldBytes = Number(/^(\d+)\s+total$/m.exec(await run(low(["du", "-sbc", ...old.map((e) => join(dir, e.name))]), 4000))?.[1] ?? NaN); if (!Number.isFinite(oldBytes)) oldBytes = null; } catch { oldBytes = null; }
    }
    return { dir, entries, oldBytes };
  } catch (e) { return { dir, entries: null, error: why(e) }; }
}

export function parseDf(text: string): DfFacts {
  const row = text.trim().split("\n")[1]?.trim().split(/\s+/);
  if (!row || row.length < 3) throw new Error("df: no row");
  const pct = Number(row[1]!.replace("%", ""));
  if (!Number.isFinite(pct)) throw new Error("df: bad percent");
  return { fstype: row[0], usedPct: pct, target: row.slice(2).join(" ") };
}
async function collectDf(path: string): Promise<DfFacts> {
  try { return parseDf(await run(["df", "--output=fstype,pcent,target", path], 3000)); } catch (e) { return { usedPct: null, error: why(e) }; }
}

async function collectWorktrees(repo: string, now: number): Promise<WorktreeFacts> {
  try {
    const base = join(repo, ".claude", "worktrees") + "/";
    const list = await run(["git", "-C", repo, "worktree", "list", "--porcelain"], 4000);
    const paths = list.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9)).filter((p) => p.startsWith(base));
    const out: Worktree[] = [];
    for (const path of paths) { // one at a time: the disks are slow and shared
      const w: Worktree = { path, merged: null, idleHours: null, clean: null };
      try {
        const gd = /^gitdir:\s*(.*)$/m.exec(readFileSync(join(path, ".git"), "utf8"))?.[1]?.trim();
        if (gd) {
          const g = resolve(path, gd);
          const ts = ["index", "HEAD", join("logs", "HEAD")].map((f) => { try { return statSync(join(g, f)).mtimeMs; } catch { return 0; } });
          if (Math.max(...ts) > 0) w.idleHours = (now - Math.max(...ts)) / 3_600_000;
        }
      } catch { /* no .git file */ }
      if (w.idleHours === null) { w.unreadable = true; out.push(w); continue; }
      try { await run(["git", "-C", path, "merge-base", "--is-ancestor", "HEAD", "origin/main"], 3000); w.merged = true; }
      catch (e) { if (e instanceof RunError && e.code === 1) w.merged = false; else w.unreadable = true; }
      if (w.merged && w.idleHours > 0) {
        try { w.clean = (await run(low(["git", "--no-optional-locks", "-C", path, "status", "--porcelain"]), 4000)).trim() === ""; }
        catch { w.unreadable = true; }
      }
      out.push(w);
    }
    return { worktrees: out };
  } catch (e) { return { worktrees: null, error: why(e) }; }
}

async function collectDb(home: string, label: string): Promise<DbFacts> {
  const f: DbFacts = { home: label, db: null, wal: null };
  try {
    const db = join(home, "paseo.db"), wal = db + "-wal";
    if (existsSync(db)) f.db = statSync(db).size;
    if (existsSync(wal)) f.wal = statSync(wal).size;
  } catch (e) { f.error = why(e); }
  const wt = join(home, "worktrees");
  if (existsSync(wt)) {
    try { f.worktrees = readdirSync(wt).length; } catch (e) { f.worktreesError = why(e); }
  }
  return f;
}

/** Matches joined by "+" (or): each named unit, and every unit under mission.slice by its _SYSTEMD_USER_SLICE. */
async function collectJournal(units: string[]): Promise<{ text: string | null; error?: string }> {
  try { return { text: await run(["journalctl", "--user", ...units.flatMap((u) => ["_SYSTEMD_USER_UNIT=" + u, "+"]), "_SYSTEMD_USER_SLICE=" + MISSION_SLICE, "--since", "-1h", "-o", "cat", "--output-fields=_SYSTEMD_USER_UNIT", "--no-pager"], 7000) }; }
  catch (e) { return { text: null, error: why(e) }; }
}

async function mainRepo(): Promise<string> {
  const here = dirname(new URL(import.meta.url).pathname);
  const common = (await run(["git", "-C", here, "rev-parse", "--path-format=absolute", "--git-common-dir"], 3000)).trim();
  return dirname(common);
}

export async function main(argv: string[]): Promise<number> {
  let json = false, systemd = true, limitsFile = "", repo = "";
  const homes: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--json") { json = true; continue; }
    if (a === "--no-systemd") { systemd = false; continue; }
    if (a !== "--limits" && a !== "--repo" && a !== "--paseo-home") { console.error("unknown argument: " + a); return 2; }
    const v = argv[++i];
    if (v === undefined || v === "" || v.startsWith("--")) { console.error(a + " needs a value"); return 2; }
    if (a === "--limits") limitsFile = v; else if (a === "--repo") repo = v; else homes.push(v);
  }
  const home = homedir();
  const tilde = (p: string) => (p.startsWith("~/") || p === "~" ? join(home, p.slice(1)) : resolve(p));
  const show = (p: string) => (p === home || p.startsWith(home + "/") ? "~" + p.slice(home.length) : p);
  let l = DEFAULTS;
  if (!limitsFile && existsSync(defaultLimitsPath(process.env, home))) limitsFile = defaultLimitsPath(process.env, home);
  if (limitsFile) {
    try { l = mergeLimits(JSON.parse(readFileSync(tilde(limitsFile), "utf8"))); } catch (e) { console.error("limits: " + why(e)); return 2; }
  }
  if (homes.length === 0) homes.push(...defaultHomes(process.env));
  const found = systemd
    ? await activeUnits(process.env, { read: (p) => readFileSync(p, "utf8"), alive: running, list: () => run(["systemctl", "--user", "list-units", "--type=service", "--state=active", "--plain", "--no-legend", APP_UNITS], 3000) })
    : [];
  const units = checkedUnits(l, found);
  const now = Date.now();
  const repoP = repo ? Promise.resolve().then(() => realpathSync(tilde(repo))) : mainRepo();
  const [unitsR, journalR, tmp, tmpDf, rootDf, wts, dbs] = await Promise.all([
    systemd ? collectUnits(units) : null, systemd ? collectJournal(units) : null,
    collectTmp(now, l), collectDf(tmpdir()), collectDf("/"),
    repoP.then((r) => collectWorktrees(r, now), (e) => ({ worktrees: null, error: why(e) }) as WorktreeFacts),
    Promise.all(homes.map((h) => collectDb(tilde(h), show(tilde(h))))),
  ]);
  const checks: Check[] = [];
  if (unitsR) checks.push(...unitsR.facts.map((u) => memoryCheck(u, l)), restartsCheck(unitsR.facts));
  checks.push(tmpCheck(tmp, now, l), pctCheck("tmp-fs", tmpDf, l.tmpfsPct, true), worktreeCheck(wts, l), pctCheck("disk-root", rootDf, l.rootPct),
    ...dbs.flatMap((d) => [dbCheck(d, l), paseoWorktreesCheck(d)].filter((c): c is Check => c !== null)));
  if (unitsR && journalR) {
    checks.push(journalCheck(journalR.text === null ? { counts: null, error: journalR.error } : { counts: pickUnits(countJournal(journalR.text), units, unitsR.underSlice) }, l));
  }
  const code = exitCode(checks);
  if (json) console.log(JSON.stringify({ at: new Date(now).toISOString(), exit: code, checks }));
  else console.log(table(checks));
  return code;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
