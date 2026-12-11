// claim, free, who (2026-12-01 in the bash CLI): which mission changes which files in a shared checkout.
// A claim holds only while its mission has a live lead (not archived). A mission with no lead holds nothing.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Config } from "./config.ts";
import { actor, agentFiles, callerMission, type Ctx, die, globLedgers, lfile, type Mission, quit, scope, split } from "./ctx.ts";
import { bashKeys, cmp, collate, iso, padBytes, S, sl } from "./jq.ts";
import { type Line, parseLedger } from "./ledger.ts";
import { append } from "./ledger-cmds.ts";
import { flock } from "./lock.ts";

/** The files a ledger claims now, and by whom, in jq key order. null: the ledger cannot be read (jq fails: no claims). */
export function activeClaims(lines: readonly Line[]): Map<string, string> | null {
  const held = new Map<string, string>();
  for (const e of lines) {
    if (e.kind !== "claim" && e.kind !== "free") continue;
    if (!Array.isArray(e.files)) return null;
    for (const f of e.files) { if (e.kind === "claim") held.set(String(f), e.by); else held.delete(String(f)); }
  }
  return new Map([...held].sort((a, b) => cmp(a[0], b[0])));
}
function readClaims(file: string): string[] {
  try { return [...(activeClaims(parseLedger(readFileSync(file, "utf8"))) ?? new Map()).keys()]; } catch { return []; }
}
/** "<slug> <path>" for each claim held in the project's ledgers now (live lead or not), in glob order. */
export function claimsOf(cfg: Config, p: string): [string, string][] {
  const out: [string, string][] = [], dir = join(cfg.ledgerDir, p);
  for (const s of globLedgers(dir)) for (const f of readClaims(join(dir, s + ".jsonl"))) out.push([s, f]);
  return out;
}
/** {"<project>/<slug>": "<lead id>"} for each lead that is not archived, from the agent files (no daemon call). */
export function liveLeads(cfg: Config): Map<string, string> {
  const out = new Map<string, string>(), recs: Record<string, any>[] = [];
  for (const f of agentFiles(cfg, (n) => n.endsWith(".json"))) { try { recs.push(JSON.parse(readFileSync(f, "utf8"))); } catch { return new Map(); } }
  for (const r of recs) if (r?.archivedAt == null && r?.labels?.role === "lead" && (r.labels.project ?? "") !== "") out.set(`${r.labels.project}/${S(r.labels.mission)}`, r.id);
  return out;
}
/** realpath -m: a full path with the links of its existing part resolved; the missing part may not exist. */
function canon(p: string): string {
  let cur = "/";
  for (const part of (isAbsolute(p) ? p : resolve(p)).split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") { cur = dirname(cur); continue; }
    const next = join(cur, part);
    try { cur = realpathSync(next); } catch { cur = next; }
  }
  return cur;
}
/** The path as claims keep it, inside the checkout dir (no ./, no / at the end). */
export function cpath(c: Ctx, dir: string, arg: string): string {
  if (/[*?[]/.test(arg)) die(`no globs: give a file or a folder (${arg})`);
  let x = arg.startsWith("~") ? c.cfg.home + arg.slice(1) : arg;
  if (!isAbsolute(x)) x = `${dir}/${x}`;
  const r = relative(canon(dir), canon(x)) || ".";
  if (r.startsWith("..")) die(`${arg} is not in ${dir}`);
  if (r === ".") die("the whole checkout is too wide: give a file or a folder");
  return r;
}
const over = (a: string, b: string): boolean => a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
const short = (id: string): string => sl(id, 0, 7) ?? "";

/** claim <project/slug> <file or folder>...: this mission changes these files now */
export async function cmdClaim(c: Ctx, a: string[]): Promise<void> {
  const m = split(c, a[0]), args = a.slice(1);
  if (args.length === 0) die("give a file or a folder");
  scope(c, m);
  const dir = join(c.cfg.ledgerDir, m.p);
  mkdirSync(dir, { recursive: true });
  const free = await flock(join(dir, ".claims.lock"), 20, () => die(`another claim in ${m.p} runs now. Try again.`));
  try {
    const L = liveLeads(c.cfg), files: string[] = [], bad: string[] = [], took: string[] = [];
    for (const arg of args) {
      const x = cpath(c, m.dir, arg); files.push(x);
      for (const [o, y] of claimsOf(c.cfg, m.p)) {
        if (o === "" || o === m.s || !over(x, y)) continue;
        const k = `${m.p}/${o}`;
        if (L.has(k)) bad.push(`${x}: ${k} claims ${y} (lead ${short(L.get(k)!)}, live). Ask it: mission send ${k} "..."`);
        else took.push(`${x} (inside ${y} of ${k}, which has no lead)`);
      }
    }
    if (bad.length > 0) { for (const b of bad) c.e(b); die("not claimed. Do other work until that lead answers."); }
    append(lfile(c, m), { t: isoNow(c), by: actor(c), kind: "claim", files });
    c.w(`claimed for ${m.p}/${m.s}: ${files.join(" ")}`);
    for (const t of took) c.w(`free before, now yours: ${t}`);
  } finally { await free(); }
}

/** free <project/slug> <file or folder>... | --all: this mission is done with these files */
export async function cmdFree(c: Ctx, a: string[]): Promise<void> {
  const m = split(c, a[0]), args = a.slice(1);
  if (args.length === 0) die("give a file or a folder, or --all");
  scope(c, m);
  const held = readClaims(lfile(c, m));
  let files: string[] = [];
  if (args[0] === "--all") {
    if (held.length === 0) { c.w(`${m.p}/${m.s} holds no claim`); return; }
    files = held;
  } else for (const arg of args) {
    const x = cpath(c, m.dir, arg);
    if (!held.includes(x)) die(`${m.p}/${m.s} does not claim ${x}. It claims: ${held.join(" ")} `);
    files.push(x);
  }
  append(lfile(c, m), { t: isoNow(c), by: actor(c), kind: "free", files });
  c.w(`freed for ${m.p}/${m.s}: ${files.join(" ")}`);
}

/** The records of an agent whose id starts with id, in glob order. */
export function agentRecordsLike(cfg: Config, id: string): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  for (const f of agentFiles(cfg, (n) => n.startsWith(id) && n.endsWith(".json"))) { try { out.push(JSON.parse(readFileSync(f, "utf8"))); } catch { return []; } }
  return out;
}

/** The root of the git worktree a path is in, and the folder of its main checkout; null outside a worktree (a main
 *  checkout has a .git folder, a worktree a .git file that names <main>/.git/worktrees/<name>). A submodule's .git
 *  file names <...>/.git/worktrees/<name>/modules/<sub>: not a worktree root, so the walk goes on up. */
function worktreeRoot(at: string): { root: string; main: string } | null {
  for (let d = at.replace(/\/+$/, "") || "/", i = 0; i < 64; i++) {
    const g = join(d, ".git");
    if (existsSync(g)) {
      let text = "";
      try { text = readFileSync(g, "utf8"); } catch { return null; }  // a folder: a main checkout
      const m = /^gitdir: (.+)$/m.exec(text), at2 = m ? canon(isAbsolute(m[1]) ? m[1] : join(d, m[1])) : "", cut = at2.indexOf("/.git/worktrees/");
      const name = cut === -1 ? "" : at2.slice(cut + "/.git/worktrees/".length);
      if (name !== "" && !name.includes("/")) return { root: d, main: at2.slice(0, cut) };
    }
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
  return null;
}

/** The project a path is in, and the folder its claim paths start from: the worktree's root inside a git worktree of
 *  a project (create's spec T1502, MT4), else the project folder. p is "" in no project. */
function locate(c: Ctx, at: string): { p: string; dir: string } {
  const keys = bashKeys(Object.keys(c.cfg.projects)), w = worktreeRoot(at);
  let p = "", dir = "";
  if (w) for (const k of keys) if (canon(c.cfg.projects[k]) === w.main) { p = k; dir = w.root; }
  if (p === "") for (const k of keys) { const d = c.cfg.projects[k]; if (at.startsWith(d + "/")) { p = k; dir = d; } }
  return { p, dir };
}

/** who [<file or folder>...] | who @paseo-<id>: which mission claims it, and if its lead is live. No argument: all claims here. */
export async function cmdWho(c: Ctx, a: string[]): Promise<void> {
  const mine = callerMission(c), me = c.agentId && mine !== "/" ? mine : "";
  const first = a[0] ?? "";
  if (first.startsWith("@paseo-") || first.startsWith("paseo-")) {
    const id = first.replace(/^@/, "").replace(/^paseo-/, ""), r = agentRecordsLike(c.cfg, id)[0];
    // bash: cat of a glob that matches nothing fails, and set -e ends it before its "no such agent" line
    if (!r) quit();
    const name = (v: unknown): boolean => v != null && v !== false;
    if (r.archivedAt == null) c.w(`${first}: live (${S(name(r.title) ? r.title : name(r.labels?.mission) ? r.labels.mission : "agent")}). Ask it before you take its work.`);
    else c.w(`${first}: archived ${S(sl(r.archivedAt, 0, 16))}. Its tasks and claims are free: take them and log one line. Do not ask the human to wake it.`);
    return;
  }
  const base = locate(c, canon(first.startsWith("/") ? first : c.cwd) + "/"), keys = bashKeys(Object.keys(c.cfg.projects));
  if (base.p === "") die(`run it in a project checkout (${keys.map((k) => c.cfg.projects[k]).join(" ")}), or give a full path`);
  const L = liveLeads(c.cfg);
  if (a.length === 0) {
    for (const [o, y] of claimsOf(c.cfg, base.p)) {
      const k = `${base.p}/${o}`;
      c.w(`${padBytes(y, 48)} ${k} ${L.has(k) ? `lead ${short(L.get(k)!)}, live` : "no lead: free"}`);
    }
    return;
  }
  for (const arg of a) {
    // a full path finds its own checkout (main or a worktree); a relative one starts where the first did
    const own = arg.startsWith("/") ? locate(c, canon(arg) + "/") : base, { p, dir } = own.p !== "" ? own : base;
    const x = cpath(c, dir, arg);
    let hit = false;
    for (const [o, y] of claimsOf(c.cfg, p)) {
      if (o === "" || !over(x, y)) continue;
      hit = true;
      const k = `${p}/${o}`;
      if (k === me) c.w(`${x}: yours (${k} claims ${y})`);
      else if (L.has(k)) c.w(`${x}: ${k} claims ${y} (lead ${short(L.get(k)!)}, live). Ask it: mission send ${k} "..."`);
      else c.w(`${x}: free (${k} claims ${y}, but has no lead). Claim it: mission claim ${me || "<project>/<mission>"} ${x}`);
    }
    if (!hit) c.w(`${x}: free (no mission claims it)`);
  }
}
const isoNow = (c: Ctx): string => iso(c.now());
export type { Mission };
