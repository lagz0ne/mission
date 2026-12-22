// claim, free, who (2026-12-01 in the bash CLI): which mission changes which files in a shared checkout.
// A claim holds only while its mission has a live lead (not archived). A mission with no lead holds nothing.
// A claim locks only inside one checkout. Across worktrees it is a notice, and git shows what each worktree changes
// (the human's yes 12-11, docs/handoff/road-loop.md "Claims in worktrees").
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Config } from "./config.ts";
import { actor, agentFiles, callerMission, type Ctx, Die, die, globLedgers, lfile, type Mission, quit, scope, split, worktreeOf } from "./ctx.ts";
import { bashKeys, cmp, collate, iso, padBytes, S, sl } from "./jq.ts";
import { type Line, parseLedger, readLedger } from "./ledger.ts";
import { append } from "./ledger-cmds.ts";
import { flock } from "./lock.ts";
import { gate } from "./who.ts";

interface Claim { path: string; leg: string; by: string }

/** The plain claim and each leg hold their own paths. Keep a finished leg available to
 *  free --leg after done/cut, but never bring its paths back when the leg reopens. */
function replay(lines: readonly Line[], only?: string): Claim[] | null {
  const held = new Map<string, Map<string, Claim>>(), ended = new Set<string>();
  for (const e of lines) {
    const leg = typeof e.leg === "string" ? e.leg : "";
    if (e.kind === "leg" && leg) {
      if (e.state === "done" || e.state === "cut") ended.add(leg);
      else if (ended.delete(leg)) held.delete(leg);
    }
    if (e.kind !== "claim" && e.kind !== "free") continue;
    if (!Array.isArray(e.files)) return null;
    const paths = held.get(leg) ?? new Map<string, Claim>();
    held.set(leg, paths);
    for (const f of e.files) {
      const path = String(f);
      if (e.kind === "claim") paths.set(path, { path, leg, by: e.by });
      else if (leg) paths.delete(path);
      else for (const owner of held.values()) owner.delete(path); // plain free and retire release the mission's path
    }
  }
  const out: Claim[] = [];
  for (const [leg, paths] of held) if (only === undefined ? !ended.has(leg) : leg === only) for (const claim of paths.values()) out.push(claim);
  return out.sort((a, b) => cmp(a.path, b.path));
}

function claimArgs(a: string[]): { args: string[]; leg: string } {
  const args = a.slice(1), i = args.indexOf("--leg");
  if (i < 0) return { args, leg: "" };
  const leg = args[i + 1];
  if (!leg || leg.startsWith("--") || args.lastIndexOf("--leg") !== i) throw new Die("give one leg after --leg");
  args.splice(i, 2);
  return { args, leg };
}

/** The files a ledger claims now, and by whom, in jq key order. null: the ledger cannot be read (jq fails: no claims). */
export function activeClaims(lines: readonly Line[]): Map<string, string> | null {
  const claims = replay(lines);
  return claims && new Map(claims.map(({ path, by }) => [path, by]));
}
function readClaims(file: string, only?: string): Claim[] {
  try { return replay(parseLedger(readFileSync(file, "utf8")), only) ?? []; } catch { return []; }
}
/** [slug, path, leg] for each claim held in the project's ledgers now (live lead or not), in glob order. */
export function claimsOf(cfg: Config, p: string): [string, string, string][] {
  const out: [string, string, string][] = [], dir = join(cfg.ledgerDir, p);
  for (const s of globLedgers(dir)) for (const { path, leg } of readClaims(join(dir, s + ".jsonl"))) out.push([s, path, leg]);
  return out;
}
/** {"<project>/<slug>": "<lead id>"} for each lead that is not archived, from the agent files (no daemon call). */
export function liveLeads(cfg: Config): Map<string, string> {
  const out = new Map<string, string>(), recs: Record<string, any>[] = [];
  for (const f of agentFiles(cfg, (n) => n.endsWith(".json"))) { try { recs.push(JSON.parse(readFileSync(f, "utf8"))); } catch { return new Map(); } }
  for (const r of recs) if (r?.archivedAt == null && r?.labels?.role === "lead" && (r.labels.project ?? "") !== "") out.set(`${r.labels.project}/${S(r.labels.mission)}`, r.id);
  return out;
}
/** What changedIn finds: [slug, path] of each changed file, and the slugs whose worktree git could not read. */
export interface Changed { files: [string, string][]; failed: string[] }
/** The files of a worktree from its three git reads: changed since the merge base and still not as on origin/main, and
 *  the new ones (a new folder with a repo of its own comes as "dir/"). */
export const changedFiles = (sinceBase: string[], notAsMain: string[], untracked: string[]): string[] => {
  const tip = new Set(notAsMain);
  return [...new Set([...sinceBase.filter((f) => tip.has(f)), ...untracked.map((f) => f.replace(/\/$/, ""))])].sort();
};
/** "a b c" or "a b c and 4 more": a folder claim can meet hundreds of changed files. */
export const some = (fs: string[]): string => (fs.length <= 3 ? fs.join(" ") : `${fs.slice(0, 3).join(" ")} and ${fs.length - 3} more`);
/** The changed files under or over x, by mission, in the order of the list. */
export const changesAt = (files: [string, string][], x: string, skip: string): Map<string, string[]> => {
  const by = new Map<string, string[]>();
  for (const [o, y] of files) if (o !== skip && (x === y || x.startsWith(y + "/") || y.startsWith(x + "/"))) by.set(o, [...(by.get(o) ?? []), y]);
  return by;
};

/** For each live mission of the project that works in a worktree: the files it changes and origin/main lacks: changed
 *  since its merge base and still not as on origin/main (a squash ship of them counts as shipped), and new files. A
 *  rename counts as both paths. failed: the slugs whose worktree git could not read. Nothing without worktrees: a mission in any project may have
 *  one (new-new), so each live one is looked at. */
export async function changedIn(c: Ctx, p: string, live: Map<string, string>): Promise<Changed> {
  const mb = ["diff", "--name-only", "-z", "--no-renames", "--merge-base", "origin/main"], tip = ["diff", "--name-only", "-z", "--no-renames", "origin/main"], news = ["ls-files", "-z", "--others", "--exclude-standard"];
  // a hook's GIT_DIR or GIT_INDEX_FILE would win over -C dir
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "GIT_DIR" && k !== "GIT_WORK_TREE" && k !== "GIT_INDEX_FILE"));
  const each: Promise<[string, string[] | null]>[] = [];
  for (const k of [...live.keys()].sort()) {
    if (!k.startsWith(p + "/")) continue;
    const s = k.slice(p.length + 1), { dir } = worktreeOf(c, { p, s });
    if (dir === "" || !existsSync(dir)) continue;
    // git runs side by side: each call walks the worktree, and one after another they cost 20 ms a worktree.
    // --no-optional-locks: a read never takes the index.lock of the lead that works there
    const z = (args: string[]): Promise<string[] | null> => new Promise((done) => {
      const g = spawn("git", ["-C", dir, "--no-optional-locks", ...args], { stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, env }), chunks: Buffer[] = [];
      g.stdout.on("data", (b: Buffer) => chunks.push(b));
      g.on("error", () => done(null));
      g.on("close", (code) => done(code === 0 ? Buffer.concat(chunks).toString("utf8").split("\0").filter((f) => f !== "") : null));
    });
    each.push(Promise.all([z(mb), z(tip), z(news)]).then(([a, b, cc]): [string, string[] | null] => [s, a && b && cc ? changedFiles(a, b, cc) : null]));
  }
  const out: Changed = { files: [], failed: [] };
  for (const [s, fs] of await Promise.all(each)) { if (fs === null) out.failed.push(s); else for (const f of fs) out.files.push([s, f]); }
  return out;
}
/** A conflict that git merge-tree finds: the file (the caller's path), its kind (contents, modify/delete ...) and the
 *  caller's line ranges. */
export interface Conflict { file: string; kind: string; ranges: [number, number][] }
/** The conflicts of a mission's checkout: each with whom (origin/main or <project>/<slug>), and those git could not merge. */
export interface Conflicts { found: { with: string; c: Conflict }[]; failed: string[] }
/** A file a tool writes again after a rebase: its conflict is no clash between missions. */
export const generated = (f: string): boolean => ["tinker.graph", "tinker.effects", "bun.lock"].includes(f.slice(f.lastIndexOf("/") + 1));
/** git merge-tree --write-tree -z: exit 0 or 1 and a tree first; else it failed (a bad ref exits 1 too, with nothing). */
const merged = (r: { code: number | null; out: string }): boolean => (r.code === 0 || r.code === 1) && /^[0-9a-f]{40,64}\0/.test(r.out);
/** The result tree and the conflicts of a merge-tree -z --name-only output, one a file, generated files left out. The
 *  file of a message is its first path the caller changes, else its first path (git names a moved side d~HEAD). */
export function mergeOut(out: string, mine: Set<string>): { tree: string; conflicts: Conflict[] } {
  const z = out.split("\0"), tree = z[0] ?? "", by = new Map<string, Conflict>();
  let i = z.indexOf("", 1);
  if (i === -1) return { tree, conflicts: [] };
  // a message counts only when one of its paths is conflicted: some notices (a directory rename) are not
  const hit = new Set(z.slice(1, i));
  for (i++; i < z.length;) {
    const n = Number(z[i]);
    if (!Number.isInteger(n) || n < 1) break;
    const paths = z.slice(i + 1, i + 1 + n), m = /^CONFLICT \((.+)\)$/.exec(z[i + 1 + n] ?? "");
    i += n + 3;
    if (!m) continue;
    if (!paths.some((f) => hit.has(f))) continue;
    const file = paths.find((f) => mine.has(f)) ?? paths[0] ?? "";
    if (file !== "" && !by.has(file) && !generated(file)) by.set(file, { file, kind: m[1] ?? "", ranges: [] });
  }
  return { tree, conflicts: [...by.values()].sort((a, b) => cmp(a.file, b.file)) };
}
/** The caller's lines in each conflict, from git diff-tree -p -U0 <its HEAD> <result tree>: the result keeps the caller's
 *  lines as they were between "<<<<<<< " and "=======", so their old numbers are the caller's own. Counting down the
 *  merged file is wrong: lines the other side added above shift it (docs/research/conflicts.md). */
export function rangesOf(diff: string): Map<string, [number, number][]> {
  const out = new Map<string, [number, number][]>();
  let file = "", head = false, cur = 0, start = 0;
  for (const raw of diff.split("\n")) {
    const l = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (l.startsWith("diff --git ")) { file = ""; head = true; start = 0; continue; }
    const h = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(l);
    if (h) { head = false; const a = Number(h[1]); cur = h[2] === "0" ? a + 1 : a; continue; }
    if (head) { if (l.startsWith("+++ ")) file = l.startsWith("+++ b/") ? l.slice(6).replace(/\t$/, "") : ""; continue; }
    if (file === "") continue;
    if (l.startsWith("-")) cur++;
    else if (l.startsWith("+<<<<<<< ")) start = cur;
    else if (l.startsWith("+=======") && start > 0) { out.set(file, [...(out.get(file) ?? []), [start, Math.max(start, cur - 1)]]); start = 0; }
  }
  return out;
}
/** "conflicts with <whom> at your lines 12-30 88 (git merge-tree, commits only)." At most 3 ranges, then "and N more";
 *  no ranges: the kind. With origin/main it ends "Rebase." */
export function conflictText(c: Conflict, whom: string): string {
  const m: [number, number][] = [];
  for (const r of [...c.ranges].sort((a, b) => a[0] - b[0])) { const last = m[m.length - 1]; if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]); else m.push([r[0], r[1]]); }
  const t = m.slice(0, 3).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(" ") + (m.length > 3 ? ` and ${m.length - 3} more` : "");
  return `conflicts with ${whom}${m.length > 0 ? ` at your lines ${t}` : `: ${c.kind}`} (git merge-tree, commits only).${whom === "origin/main" ? " Rebase." : ""}`;
}
/** Lookback (docs/research/lookback.md, the human's yes 12-16): what the record of another mission says of a file:
 *  its notes and legs whose text names the full path (not a part of a longer one), newest first, 3 at most, each text cut to 160 characters. */
export function lookback(lines: readonly Line[], file: string, who: string): string[] {
  const seen = new Set<string>(), hits: string[] = [], named = new RegExp(`(^|[^\\w./-])${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/-]|\\.\\w)`);
  for (let i = lines.length - 1; i >= 0 && hits.length < 3; i--) {
    const e = lines[i], text = e?.text, kind = e?.kind, leg = e?.leg, t = e?.t;
    if ((kind !== "note" && kind !== "leg") || typeof text !== "string" || !named.test(text)) continue;
    const key = `${kind}\0${String(leg)}\0${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const one = text.replace(/\s+/g, " "), cs = [...one], cut = cs.length > 160 ? `${cs.slice(0, 160).join("")}…` : one;
    const when = typeof t === "string" ? `${t.slice(5, 10)} ${t.slice(11, 16)}` : "";
    hits.push(`  ${who}, ${when} ${kind === "note" ? `note on ${String(leg)}` : `leg ${String(leg)}`}: ${cut}`);
  }
  return hits.length > 0 ? hits : [`  ${who}: no note or leg names ${file}.`];
}
/** git -C dir <args>, as changedIn runs it: its exit code (null: it did not run, or took 10 s) and its stdout. */
function gitRun(dir: string, args: string[]): Promise<{ code: number | null; out: string }> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "GIT_DIR" && k !== "GIT_WORK_TREE" && k !== "GIT_INDEX_FILE"));
  return new Promise((done) => {
    const g = spawn("git", ["-C", dir, "--no-optional-locks", ...args], { stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, env }), chunks: Buffer[] = [];
    g.stdout.on("data", (b: Buffer) => chunks.push(b));
    g.on("error", () => done({ code: null, out: "" }));
    g.on("close", (code) => done({ code, out: Buffer.concat(chunks).toString("utf8") }));
  });
}
/** Where the commits of mission s really conflict, by git merge-tree in memory (no worktree, no index is touched;
 *  docs/research/conflicts.md, the human's yes 12-16): its HEAD with origin/main, and with each other live worktree
 *  whose changed files meet its own. A file it conflicts on with origin/main, or the other branch does, is not blamed
 *  on the pair. Only commits: uncommitted files stay named by changedIn. Nothing outside a worktree. */
export async function conflictsOf(c: Ctx, p: string, s: string, got: Changed, live: Map<string, string>): Promise<Conflicts> {
  const out: Conflicts = { found: [], failed: [] }, { dir } = worktreeOf(c, { p, s });
  const mine = new Set(got.files.filter(([o]) => o === s).map(([, f]) => f));
  if (dir === "" || !existsSync(dir) || mine.size === 0) return out;
  const MT = ["-c", "merge.conflictStyle=merge", "-c", "merge.renames=true", "merge-tree", "--write-tree", "-z", "--name-only"];
  const others: [string, string][] = [];
  for (const k of [...live.keys()].sort()) {
    const o = k.startsWith(p + "/") ? k.slice(p.length + 1) : "";
    if (o === "" || o === s) continue;
    const od = worktreeOf(c, { p, s: o }).dir;
    if (od !== "" && existsSync(od) && got.files.some(([x, f]) => x === o && mine.has(f) && !generated(f))) others.push([o, od]);
  }
  const [head, main] = await Promise.all([gitRun(dir, ["rev-parse", "HEAD"]), gitRun(dir, [...MT, "HEAD", "origin/main"])]);
  const oid = head.code === 0 ? head.out.trim() : "";
  if (oid === "" || !merged(main)) { out.failed.push("origin/main"); return out; }
  const atMain = mergeOut(main.out, mine), onMain = new Set(atMain.conflicts.map((x) => x.file));
  const pairs = await Promise.all(others.map(async ([o, od]) => ({ o, od, r: await gitRun(od, [...MT, oid, "HEAD"]) })));
  const ranged = async (tree: string, cs: Conflict[]): Promise<void> => {
    if (cs.length === 0) return;
    const d = await gitRun(dir, ["-c", "core.quotePath=false", "diff-tree", "-p", "-U0", "--no-renames", oid, tree, "--", ...cs.map((x) => x.file)]), rs = rangesOf(d.code === 0 ? d.out : "");
    for (const x of cs) x.ranges = rs.get(x.file) ?? [];
  };
  const late: Promise<void>[] = [ranged(atMain.tree, atMain.conflicts)];
  for (const x of atMain.conflicts) out.found.push({ with: "origin/main", c: x });
  for (const { o, od, r } of pairs) {
    if (!merged(r)) { out.failed.push(`${p}/${o}`); continue; }
    const at = mergeOut(r.out, mine), cs = at.conflicts.filter((x) => !onMain.has(x.file));
    if (cs.length === 0) continue;
    late.push((async () => {
      // the other branch against origin/main: a stale branch is not blamed on the pair
      const theirs = new Set(got.files.filter(([x]) => x === o).map(([, f]) => f)), m = await gitRun(od, [...MT, "origin/main", "HEAD"]);
      const stale = merged(m) ? new Set(mergeOut(m.out, theirs).conflicts.map((x) => x.file)) : new Set<string>();
      const keep = cs.filter((x) => !stale.has(x.file));
      await ranged(at.tree, keep);
      for (const x of keep) out.found.push({ with: `${p}/${o}`, c: x });
    })());
  }
  await Promise.all(late);
  out.found.sort((a, b) => cmp(a.c.file, b.c.file) || cmp(a.with, b.with));
  return out;
}
/** realpath -m: a full path with the links of its existing part resolved; the missing part may not exist. */
export function canon(p: string): string {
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

/** claim <project/slug> <file or folder>... [--leg <leg>]: this mission changes these files now */
export async function cmdClaim(c: Ctx, a: string[]): Promise<void> {
  const m = split(c, a[0]), { args, leg } = claimArgs(a);
  if (args.length === 0) die("give a file or a folder");
  scope(c, m);
  gate(c, m, { cmd: "claim", leg });
  const dir = join(c.cfg.ledgerDir, m.p);
  mkdirSync(dir, { recursive: true });
  // git needs no lock: read the worktrees first, so a slow disk does not hold the claims of the project
  const L0 = liveLeads(c.cfg), git = await changedIn(c, m.p, L0), cf = await conflictsOf(c, m.p, m.s, git, L0);
  const free = await flock(join(dir, ".claims.lock"), 20, () => die(`another claim in ${m.p} runs now. Try again.`));
  try {
    const L = liveLeads(c.cfg), files: string[] = [], bad: string[] = [], took: string[] = [], told: string[] = [];
    // the checkout another mission works in: the same as this one's, and a claim there locks
    const where = (k: string): string => { try { return split(c, k).dir; } catch { return m.dir; } };
    // lookback under each conflict with a mission, for the first 5 only (docs/research/lookback.md)
    const backs = { n: 0, cut: false, seen: new Set<string>() };
    const back = (f: { with: string; c: Conflict }): string[] => {
      if (f.with === "origin/main" || backs.seen.has(`${f.with}\0${f.c.file}`)) return []; // one lookback a conflict, also when two paths cover it
      if (backs.n >= 5) { if (backs.cut) return []; backs.cut = true; return ["  (lookback for the first 5 conflicts only)"]; }
      backs.n++; backs.seen.add(`${f.with}\0${f.c.file}`);
      const at = f.with.indexOf("/");
      const who = `${f.with} (lead ${short(L.get(f.with) ?? "")}, live)`;
      let lines: Line[]; // no ledger: no record; a line that is not JSON: it cannot be read, so it is not "no note"
      try { lines = readLedger(join(c.cfg.ledgerDir, f.with.slice(0, at), `${f.with.slice(at + 1)}.jsonl`)); } catch { return [`  ${who}: its ledger cannot be read.`]; }
      return lookback(lines, f.c.file, who);
    };
    let mine: Claim[] = [];
    if (leg) {
      const lines = readLedger(lfile(c, m));
      const current = lines.findLast((e) => e.kind === "leg" && e.leg === leg);
      if (!current) throw new Die(`no leg ${leg} on the road. Add it: mission leg ${m.p}/${m.s} ${leg} next "<what>"`);
      if (current.state === "done" || current.state === "cut") throw new Die(`leg ${leg} is ${current.state}`);
      const claims = replay(lines);
      if (!claims) throw new Die(`cannot read claims for ${m.p}/${m.s}`);
      mine = claims;
    }
    const claims = claimsOf(c.cfg, m.p);
    for (const arg of args) {
      const x = cpath(c, m.dir, arg); files.push(x);
      for (const held of mine) {
        if (held.leg && held.leg !== leg && over(x, held.path))
          throw new Die(`${x}: leg ${held.leg} of ${m.p}/${m.s} claims ${held.path}. Not claimed.`);
      }
      for (const [o, y] of claims) {
        if (o === "" || o === m.s || !over(x, y)) continue;
        const k = `${m.p}/${o}`;
        if (!L.has(k)) took.push(`${x} (inside ${y} of ${k}, which has no lead)`);
        else if (where(k) === m.dir) bad.push(`${x}: ${k} claims ${y} (lead ${short(L.get(k)!)}, live). Ask it: mission send ${k} "..."`);
        else told.push(`${x}: ${k} claims ${y} too (lead ${short(L.get(k)!)}, live), in another checkout.`);
      }
      for (const [o, ys] of changesAt(git.files, x, m.s)) told.push(`${x}: ${m.p}/${o} changes ${some(ys)} in its worktree (not on origin/main yet).`);
      for (const f of cf.found) if (over(f.c.file, x)) told.push(`${x}: ${f.c.file} ${conflictText(f.c, f.with)}`, ...back(f));
    }
    if (bad.length > 0) { for (const b of bad) c.e(b); die("not claimed. Do other work until that lead answers."); }
    append(lfile(c, m), { t: isoNow(c), by: actor(c), kind: "claim", files, ...(leg ? { leg } : {}) });
    c.w(`claimed for ${m.p}/${m.s}${leg ? ` leg ${leg}` : ""}: ${files.join(" ")}`);
    for (const t of took) c.w(`free before, now yours: ${t}`);
    for (const t of told) c.w(t);
    for (const o of git.failed) if (o !== m.s) c.e(`git could not read the worktree of ${m.p}/${o}: what it changes is unknown`);
    for (const w of cf.failed) c.e(`git merge-tree failed for ${w}: its conflicts with you are unknown`);
  } finally { await free(); }
}

/** free <project/slug> <file or folder>... | --all | --leg <leg>: this mission is done with these files */
export async function cmdFree(c: Ctx, a: string[]): Promise<void> {
  const m = split(c, a[0]), { args, leg } = claimArgs(a);
  if (!leg && args.length === 0) throw new Die("give a file or a folder, or --all");
  scope(c, m);
  gate(c, m, { cmd: "free", leg });
  const dir = join(c.cfg.ledgerDir, m.p);
  if (leg) mkdirSync(dir, { recursive: true });
  const unlock = leg ? await flock(join(dir, ".claims.lock"), 20, () => die(`another claim in ${m.p} runs now. Try again.`)) : undefined;
  try {
    const claims = readClaims(lfile(c, m), leg || undefined);
    const held = [...new Set(claims.map(({ path }) => path))];
    const owner = `${m.p}/${m.s}${leg ? ` leg ${leg}` : ""}`;
    let files: string[] = [];
    if (args.length === 0 || args[0] === "--all") {
      if (held.length === 0) { c.w(`${owner} holds no claim`); return; }
      files = held;
    } else for (const arg of args) {
      const x = cpath(c, m.dir, arg);
      if (!held.includes(x)) die(`${owner} does not claim ${x}. It claims: ${held.join(" ")} `);
      files.push(x);
    }
    append(lfile(c, m), { t: isoNow(c), by: actor(c), kind: "free", files, ...(leg ? { leg } : {}) });
    c.w(`freed for ${owner}: ${files.join(" ")}`);
  } finally { await unlock?.(); }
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

/** who [<file or folder>...] | who @paseo-<id>: which mission claims it or changes it in its worktree, and if its lead
 *  is live. No argument: all claims here, then each file a worktree changes that another live mission changes or claims. */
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
  const L = liveLeads(c.cfg), gitOf = new Map<string, Promise<Changed>>();
  const git = (p: string): Promise<Changed> => { const had = gitOf.get(p); if (had) return had; const got = changedIn(c, p, L); gitOf.set(p, got); return got; };
  // the conflicts of the mission whose worktree this is (docs/research/conflicts.md); none in the main folder
  const memo: { cf: Promise<Conflicts> | null } = { cf: null };
  // lookback under each conflict with a mission, for the first 5 only (docs/research/lookback.md)
  const backs = { n: 0, cut: false, seen: new Set<string>() };
  const back = (f: { with: string; c: Conflict }): string[] => {
    if (f.with === "origin/main" || backs.seen.has(`${f.with}\0${f.c.file}`)) return []; // one lookback a conflict, also when two paths cover it
    if (backs.n >= 5) { if (backs.cut) return []; backs.cut = true; return ["  (lookback for the first 5 conflicts only)"]; }
    backs.n++; backs.seen.add(`${f.with}\0${f.c.file}`);
    const at = f.with.indexOf("/");
    const who = `${f.with} (lead ${short(L.get(f.with) ?? "")}, live)`;
    let lines: Line[]; // no ledger: no record; a line that is not JSON: it cannot be read, so it is not "no note"
    try { lines = readLedger(join(c.cfg.ledgerDir, f.with.slice(0, at), `${f.with.slice(at + 1)}.jsonl`)); } catch { return [`  ${who}: its ledger cannot be read.`]; }
    return lookback(lines, f.c.file, who);
  };
  const conflicts = (): Promise<Conflicts> => {
    if (memo.cf) return memo.cf;
    // the caller is where it runs, not a path it names: who <a path in another worktree> says nothing of "your lines"
    let s = "";
    const here = locate(c, canon(c.cwd) + "/");
    for (const k of [...L.keys()].sort()) {
      const o = k.startsWith(base.p + "/") ? k.slice(base.p.length + 1) : "", w = o !== "" ? worktreeOf(c, { p: base.p, s: o }).dir : "";
      if (here.p === base.p && w !== "" && canon(w) === canon(here.dir)) { s = o; break; }
    }
    memo.cf = s === "" ? Promise.resolve({ found: [], failed: [] }) : git(base.p).then((got) => conflictsOf(c, base.p, s, got, L));
    return memo.cf;
  };
  // Only read worker labels when a leg appears, once for all requested paths.
  let workers: Map<string, string> | undefined;
  const assignment = (key: string, leg: string): string => {
    if (!leg) return "";
    if (!workers) {
      workers = new Map();
      // A broken file must not hide unrelated workers. Keep prefix lookup's all-or-nothing behavior.
      for (const file of agentFiles(c.cfg, (n) => n.endsWith(".json"))) {
        let r: Record<string, any>;
        try { r = JSON.parse(readFileSync(file, "utf8")); } catch { continue; }
        const labels = r?.labels;
        if (r?.archivedAt == null && labels?.role === "worker" && typeof labels.leg === "string" && typeof r.id === "string")
          workers.set(`${labels.project}/${labels.mission}/${labels.leg}`, r.id);
      }
    }
    return `, leg ${leg}, worker ${workers.get(`${key}/${leg}`) ?? "unassigned"}`;
  };
  if (a.length === 0) {
    const claims = claimsOf(c.cfg, base.p);
    for (const [o, y, leg] of claims) {
      const k = `${base.p}/${o}`;
      c.w(`${padBytes(y, 48)} ${k} ${L.has(k) ? `lead ${short(L.get(k)!)}, live` : "no lead: free"}${assignment(k, leg)}`);
    }
    // a file a worktree changes, and another live mission changes or claims it too
    const got = await git(base.p), ch = got.files, files = [...new Set(ch.map(([, f]) => f))].sort();
    for (const f of files) {
      const who = new Set(ch.filter(([, g]) => g === f).map(([o]) => o));
      for (const [o, y] of claims) if (o !== "" && L.has(`${base.p}/${o}`) && over(f, y)) who.add(o);
      if (who.size > 1) c.w(`${padBytes(f, 48)} touched by ${[...who].sort().map((o) => `${base.p}/${o}`).join(" ")} (claims, and worktree changes not on origin/main).`);
    }
    const cf = await conflicts();
    for (const f of cf.found) { c.w(`${padBytes(f.c.file, 48)} ${conflictText(f.c, f.with)}`); for (const l of back(f)) c.w(l); }
    for (const o of got.failed) c.e(`git could not read the worktree of ${base.p}/${o}: what it changes is unknown`);
    for (const w of cf.failed) c.e(`git merge-tree failed for ${w}: its conflicts with you are unknown`);
    return;
  }
  // the same checkout: both paths canonical (a ledger keeps the path as written); unknown counts as the same, so it asks
  const same = (k: string, at: string): boolean => { try { return canon(split(c, k).dir) === canon(at); } catch { return true; } };
  for (const arg of a) {
    // a full path finds its own checkout (main or a worktree); a relative one starts where the first did
    const own = arg.startsWith("/") ? locate(c, canon(arg) + "/") : base, { p, dir } = own.p !== "" ? own : base;
    const x = cpath(c, dir, arg);
    let hit = false;
    for (const [o, y, leg] of claimsOf(c.cfg, p)) {
      if (o === "" || !over(x, y)) continue;
      hit = true;
      const k = `${p}/${o}`;
      const claim = `${k} claims ${y}${assignment(k, leg)}`;
      if (k === me) c.w(`${x}: yours (${claim})`);
      // the claim of a mission in another checkout (a worktree) is a notice: no ask (the human 12-16)
      else if (L.has(k)) c.w(same(k, dir) ? `${x}: ${claim} (lead ${short(L.get(k)!)}, live). Ask it: mission send ${k} "..."` : `${x}: ${claim} too (lead ${short(L.get(k)!)}, live), in another checkout.`);
      else c.w(`${x}: free (${claim}, but has no lead). Claim it: mission claim ${me || "<project>/<mission>"} ${x}`);
    }
    const got = await git(p);
    for (const [o, ys] of changesAt(got.files, x, "")) {
      hit = true;
      const k = `${p}/${o}`;
      c.w(k === me ? `${x}: yours (your worktree changes ${some(ys)})` : `${x}: ${k} changes ${some(ys)} in its worktree (not on origin/main yet).`);
    }
    if (p === base.p) for (const f of (await conflicts()).found) if (over(f.c.file, x)) { hit = true; c.w(`${x}: ${f.c.file} ${conflictText(f.c, f.with)}`); for (const l of back(f)) c.w(l); }
    if (!hit && got.failed.length > 0) c.w(`${x}: no mission claims it, but git could not read the worktree of ${got.failed.map((o) => `${p}/${o}`).join(" ")}: unknown there`);
    else if (!hit) c.w(`${x}: free (no mission claims it)`);
  }
  const ran = memo.cf;
  if (ran) for (const w of (await ran).failed) c.e(`git merge-tree failed for ${w}: its conflicts with you are unknown`);
}
const isoNow = (c: Ctx): string => iso(c.now());
export type { Mission };
