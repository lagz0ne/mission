// claim, free, who: which mission changes which files in a shared checkout.
// A claim holds only while its mission has a live lead (not archived). A mission with no lead holds nothing.
// A claim locks only inside one checkout. Across worktrees it is a notice, and git shows what each worktree changes
// (the human's yes 12-11, docs/handoff/road-loop.md "Claims in worktrees").
import { type Operation, operation, resource } from "@tinkered/core";

import { actor, agentFiles, agentIndex, agentRecords, callerMission, globLedgers, lfile, scope, split, worktreeOf } from "./ctx.ts";
import { gate } from "./who.ts";
import { caller, cfg, host } from "./deps.ts";
import { Die } from "./fail.ts";
import { readLedger } from "./ledger.ts";
import { append } from "./ledger-cmds.ts";
import { order, text } from "./text.ts";
import type { Line } from "./types.ts";

interface Claim { path: string; leg: string; by: unknown }

/** The plain claim and each leg hold their own paths. Keep a finished leg available to
 *  free --leg after done/cut, but never bring its paths back when the leg reopens. */
const reservations = resource({
  label: "claims.reservations",
  depends: { order },
  factory: ({ order }) => ({
    replay: (lines: readonly Line[], only?: string): Claim[] | null => {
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
      return out.sort((a, b) => order.cmp(a.path, b.path));
    },
    claimArgs: (a: string[]): { args: string[]; leg: string } => {
      const args = a.slice(1), i = args.indexOf("--leg");
      if (i < 0) return { args, leg: "" };
      const leg = args[i + 1];
      if (!leg || leg.startsWith("--") || args.lastIndexOf("--leg") !== i) throw new Die("give one leg after --leg");
      args.splice(i, 2);
      return { args, leg };
    },
  }),
});

/** The files a ledger claims now, in jq key order. null: the ledger cannot be read (jq fails: no claims). */
export const activeClaims = operation({
  label: "claims.active",
  depends: { reservations },
  run: ({ reservations }, { input }: { input: readonly Line[] }): string[] | null => {
    const claims = reservations.replay(input);
    return claims && [...new Set(claims.map(({ path }) => path))];
  },
});

/** The claims of a ledger file; none when it cannot be read. */
export const readClaims = operation({
  label: "claims.read",
  depends: { readLedger, reservations },
  run: ({ readLedger, reservations }, { input }: { input: { file: string; only?: string } }): Claim[] => {
    try { return reservations.replay(readLedger.run({ input: input.file }), input.only) ?? []; } catch { return []; }
  },
});

/** [slug, path, leg] for each claim held in the project's ledgers now (live lead or not), in glob order. */
export const claimsOf = operation({
  label: "claims.of",
  depends: { cfg, globLedgers, readClaims },
  run: ({ cfg, globLedgers, readClaims }, { input: p }: { input: string }): [string, string, string][] => {
    const out: [string, string, string][] = [], dir = `${cfg.ledgerDir}/${p}`;
    for (const s of globLedgers.run({ input: dir })) {
      for (const { path, leg } of readClaims.run({ input: { file: `${dir}/${s}.jsonl` } })) out.push([s, path, leg]);
    }
    return out;
  },
});

/** The leads on other hosts, from the tokens file: the mission, the agent id, the name a ledger gives it (<id7>@<host>) and
 *  the host (at: its name in the config, else the start of its serverId). A sender's token has no mission and is left out. The ones
 *  with a token first, then one that a move holds (it may still run there, so it counts as live), then parked: a retire
 *  could not archive it, so it may still run there, with no token. archived: of a parked one, the lead itself is archived,
 *  and only a doer or a reviewer of it may still run there. */
export const tokenLeads = operation({
  label: "claims.tokenLeads",
  depends: { cfg, host: host.required, text },
  run: ({ cfg, host, text: t }): { mission: string; agentId: string; name: string; at: string; parked: boolean; archived: boolean }[] => {
    let file: unknown = null;
    try { file = JSON.parse(host.get().read(`${cfg.ledgerDir}/.lead-tokens.json`) ?? "null"); } catch { /* none */ }
    const out: { mission: string; agentId: string; name: string; at: string; parked: boolean; archived: boolean }[] = [];
    for (const key of ["leads", "held", "parked"]) for (const l of Object.values(t.get(file, key) ?? {})) {
      const mission = t.get(l, "mission"), agentId = t.get(l, "agentId"), serverId = t.get(l, "serverId"), name = t.get(l, "name");
      if (typeof mission !== "string" || mission === "" || typeof agentId !== "string" || typeof serverId !== "string") continue;
      const at = typeof name === "string" ? name : serverId.slice(0, 8), archived = t.get(l, "archived");
      out.push({ mission, agentId, name: `${agentId.slice(0, 7)}@${at}`, at, parked: key === "parked", archived: key === "parked" && typeof archived === "string" && archived !== "" });
    }
    return out;
  },
});

/** "<project>/<slug>" -> the id of its lead, for each lead that is not archived, from the agent files (no daemon call). */
export const liveLeads = operation({
  label: "claims.liveLeads",
  depends: { agentIndex, tokenLeads },
  run: ({ agentIndex, tokenLeads }): Map<string, string> => {
    const out = new Map<string, string>(), all = agentIndex.run();
    // one record that is not JSON: jq -s fails in bash, and no lead here is live (the leads on other hosts still are)
    if (!all.some((a) => a.bad)) for (const a of all) if (a.live && a.role === "lead" && a.project !== "") out.set(`${a.project}/${a.mission}`, a.id7);
    // a lead on another host has no agent file here: it is live while its token is (server/lead-mcp.ts; retire ends it),
    // so its claims hold while its host is offline too
    for (const l of tokenLeads.run()) if (!l.parked && !out.has(l.mission)) out.set(l.mission, l.name);
    return out;
  },
});

/** What changedIn finds: [slug, path] of each changed file, and the slugs whose worktree git could not read. */
export interface Changed { files: [string, string][]; failed: string[] }
/** The helpers of the claims across worktrees: what a worktree changes, and how a long list of files reads. */
export const changes = resource({
  label: "claims.changes",
  depends: { host: host.required },
  factory: ({ host }) => ({
    /** The files of a worktree from its three git reads: changed since the merge base and still not as on origin/main,
     *  and the new ones (a new folder with a repo of its own comes as "dir/"). */
    changedFiles: (sinceBase: string[], notAsMain: string[], untracked: string[]): string[] => {
      const tip = new Set(notAsMain);
      return [...new Set([...sinceBase.filter((f) => tip.has(f)), ...untracked.map((f) => f.replace(/\/$/, ""))])].sort();
    },
    /** "a b c" or "a b c and 4 more": a folder claim can meet hundreds of changed files. */
    some: (fs: string[]): string => (fs.length <= 3 ? fs.join(" ") : `${fs.slice(0, 3).join(" ")} and ${fs.length - 3} more`),
    /** x is y, or under it, or over it: a claim meets a path. */
    over: (x: string, y: string): boolean => x === y || x.startsWith(y + "/") || y.startsWith(x + "/"),
    /** The changed files under or over x, by mission, in the order of the list. */
    changesAt: (files: [string, string][], x: string, skip: string): Map<string, string[]> => {
      const by = new Map<string, string[]>();
      for (const [o, y] of files) if (o !== skip && (x === y || x.startsWith(y + "/") || y.startsWith(x + "/"))) by.set(o, [...(by.get(o) ?? []), y]);
      return by;
    },
    /** One git read of a worktree, its NUL-split list; null when git fails. Git runs side by side: each call walks the
     *  worktree, and one after another they cost 20 ms a worktree. --no-optional-locks: a read never takes the
     *  index.lock of the lead that works there. */
    gitList: async (dir: string, args: string[]): Promise<string[] | null> => (await host.get().gitAsync(dir, ["--no-optional-locks", ...args]))?.split("\0").filter((f) => f !== "") ?? null,
  }),
});

/** For each live mission of the project that works in a worktree: the files it changes and origin/main lacks: changed
 *  since its merge base and still not as on origin/main (a squash ship of them counts as shipped), and new files. A
 *  rename counts as both paths. failed: the slugs whose worktree git could not read. Nothing without worktrees. */
export const changedIn = operation({
  label: "claims.changedIn",
  depends: { host: host.required, worktreeOf, changes },
  run: async ({ host, worktreeOf, changes: c }, { input }: { input: { p: string; live: Map<string, string> } }): Promise<Changed> => {
    // a mission in any project may have a worktree (new-new): each live one is looked at
    const h = host.get();
    const mb = ["diff", "--name-only", "-z", "--no-renames", "--merge-base", "origin/main"], tip = ["diff", "--name-only", "-z", "--no-renames", "origin/main"], news = ["ls-files", "-z", "--others", "--exclude-standard"];
    const each: Promise<[string, string[] | null]>[] = [];
    for (const k of [...input.live.keys()].sort()) {
      if (!k.startsWith(input.p + "/")) continue;
      const s = k.slice(input.p.length + 1), { dir } = worktreeOf.run({ input: { p: input.p, s } });
      if (dir === "" || !h.exists(dir)) continue;
      each.push(Promise.all([c.gitList(dir, mb), c.gitList(dir, tip), c.gitList(dir, news)]).then(([a, b, n]): [string, string[] | null] => [s, a && b && n ? c.changedFiles(a, b, n) : null]));
    }
    const out: Changed = { files: [], failed: [] };
    for (const [s, fs] of await Promise.all(each)) { if (fs === null) out.failed.push(s); else for (const f of fs) out.files.push([s, f]); }
    return out;
  },
});

/** A conflict that git merge-tree finds: the file (the caller's path), its kind (contents, modify/delete ...) and the
 *  caller's line ranges. */
export interface Conflict { file: string; kind: string; ranges: [number, number][] }
/** The conflicts of a mission's checkout: each with whom (origin/main or <project>/<slug>), and those git could not merge. */
export interface Conflicts { found: { with: string; c: Conflict }[]; failed: string[] }
/** The files a tool writes again after a rebase (tinker check --write, bun install): no clash between missions. */
const GENERATED = ["tinker.graph", "tinker.effects", "bun.lock"];
/** The pure parts of the conflicts by git merge-tree (docs/research/conflicts.md), as server/core/claims.ts has them. */
export const merges = resource({
  label: "claims.merges",
  depends: { order },
  factory: ({ order }) => {
    return {
      /** A file a tool writes again after a rebase: its conflict is no clash between missions. */
      generated: (f: string): boolean => GENERATED.includes(f.slice(f.lastIndexOf("/") + 1)),
      /** git merge-tree --write-tree -z: exit 0 or 1 and a tree first; else it failed (a bad ref exits 1 too, with nothing). */
      merged: (r: { code: number | null; out: string }): boolean => (r.code === 0 || r.code === 1) && /^[0-9a-f]{40,64}\0/.test(r.out),
      /** The result tree and the conflicts of a merge-tree -z --name-only output, one a file, generated files left out.
       *  The file of a message is its first path the caller changes, else its first path (git names a moved side d~HEAD). */
      mergeOut: (out: string, mine: Set<string>): { tree: string; conflicts: Conflict[] } => {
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
          if (file !== "" && !by.has(file) && !GENERATED.includes(file.slice(file.lastIndexOf("/") + 1))) by.set(file, { file, kind: m[1] ?? "", ranges: [] });
        }
        return { tree, conflicts: [...by.values()].sort((a, b) => order.cmp(a.file, b.file)) };
      },
      /** The caller's lines in each conflict, from git diff-tree -p -U0 <its HEAD> <result tree>: the result keeps the
       *  caller's lines as they were between "<<<<<<< " and "=======", so their old numbers are the caller's own. */
      rangesOf: (diff: string): Map<string, [number, number][]> => {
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
      },
      /** "conflicts with <whom> at your lines 12-30 88 (git merge-tree, commits only)." At most 3 ranges, then "and N
       *  more"; no ranges: the kind. With origin/main it ends "Rebase." */
      conflictText: (c: Conflict, whom: string): string => {
        const m: [number, number][] = [];
        for (const r of [...c.ranges].sort((a, b) => a[0] - b[0])) { const last = m[m.length - 1]; if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]); else m.push([r[0], r[1]]); }
        const t = m.slice(0, 3).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(" ") + (m.length > 3 ? ` and ${m.length - 3} more` : "");
        return `conflicts with ${whom}${m.length > 0 ? ` at your lines ${t}` : `: ${c.kind}`} (git merge-tree, commits only).${whom === "origin/main" ? " Rebase." : ""}`;
      },
      /** Lookback (docs/research/lookback.md, the human's yes 12-16): what the record of another mission says of a file:
       *  its notes and legs whose text names the full path (not a part of a longer one), newest first, 3 at most, each text cut to 160 characters. */
      lookback: (lines: readonly Line[], file: string, who: string): string[] => {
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
      },
    };
  },
});

/** Where the commits of mission s really conflict, by git merge-tree in memory (no worktree, no index is touched;
 *  docs/research/conflicts.md, the human's yes 12-16): its HEAD with origin/main, and with each other live worktree
 *  whose changed files meet its own. A file it conflicts on with origin/main, or the other branch does, is not blamed
 *  on the pair. Only commits: uncommitted files stay named by changedIn. Nothing outside a worktree. */
export const conflictsOf = operation({
  label: "claims.conflictsOf",
  depends: { host: host.required, worktreeOf, merges, order },
  run: async ({ host, worktreeOf, merges: g, order }, { input }: { input: { p: string; s: string; got: Changed; live: Map<string, string> } }): Promise<Conflicts> => {
    const h = host.get(), { p, s, got, live } = input, out: Conflicts = { found: [], failed: [] }, { dir } = worktreeOf.run({ input: { p, s } });
    const mine = new Set(got.files.filter(([o]) => o === s).map(([, f]) => f));
    if (dir === "" || !h.exists(dir) || mine.size === 0) return out;
    const run = (at: string, args: string[]) => h.gitRun(at, ["--no-optional-locks", ...args]);
    const MT = ["-c", "merge.conflictStyle=merge", "-c", "merge.renames=true", "merge-tree", "--write-tree", "-z", "--name-only"];
    const others: [string, string][] = [];
    for (const k of [...live.keys()].sort()) {
      const o = k.startsWith(p + "/") ? k.slice(p.length + 1) : "";
      if (o === "" || o === s) continue;
      const od = worktreeOf.run({ input: { p, s: o } }).dir;
      if (od !== "" && h.exists(od) && got.files.some(([x, f]) => x === o && mine.has(f) && !g.generated(f))) others.push([o, od]);
    }
    const [head, main] = await Promise.all([run(dir, ["rev-parse", "HEAD"]), run(dir, [...MT, "HEAD", "origin/main"])]);
    const oid = head.code === 0 ? head.out.trim() : "";
    if (oid === "" || !g.merged(main)) { out.failed.push("origin/main"); return out; }
    const atMain = g.mergeOut(main.out, mine), onMain = new Set(atMain.conflicts.map((x) => x.file));
    const pairs = await Promise.all(others.map(async ([o, od]) => ({ o, od, r: await run(od, [...MT, oid, "HEAD"]) })));
    const ranged = async (tree: string, cs: Conflict[]): Promise<void> => {
      if (cs.length === 0) return;
      const d = await run(dir, ["-c", "core.quotePath=false", "diff-tree", "-p", "-U0", "--no-renames", oid, tree, "--", ...cs.map((x) => x.file)]), rs = g.rangesOf(d.code === 0 ? d.out : "");
      for (const x of cs) x.ranges = rs.get(x.file) ?? [];
    };
    const late: Promise<void>[] = [ranged(atMain.tree, atMain.conflicts)];
    for (const x of atMain.conflicts) out.found.push({ with: "origin/main", c: x });
    for (const { o, od, r } of pairs) {
      if (!g.merged(r)) { out.failed.push(`${p}/${o}`); continue; }
      const at = g.mergeOut(r.out, mine), cs = at.conflicts.filter((x) => !onMain.has(x.file));
      if (cs.length === 0) continue;
      // the other branch against origin/main: a stale branch is not blamed on the pair
      const settle = async (): Promise<void> => {
        const theirs = new Set(got.files.filter(([x]) => x === o).map(([, f]) => f)), m = await run(od, [...MT, "origin/main", "HEAD"]);
        const stale = g.merged(m) ? new Set(g.mergeOut(m.out, theirs).conflicts.map((x) => x.file)) : new Set<string>();
        const keep = cs.filter((x) => !stale.has(x.file));
        await ranged(at.tree, keep);
        for (const x of keep) out.found.push({ with: `${p}/${o}`, c: x });
      };
      late.push(settle());
    }
    await Promise.all(late);
    out.found.sort((a, b) => order.cmp(a.c.file, b.c.file) || order.cmp(a.with, b.with));
    return out;
  },
});

/** realpath -m: a full path with the links of its existing part resolved; the missing part may not exist. */
export const canon = operation({
  label: "claims.canon",
  depends: { host: host.required },
  run: ({ host }, { input: p }: { input: string }): string => {
    let cur = "/";
    for (const part of p.split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") { cur = cur.slice(0, cur.lastIndexOf("/")) || "/"; continue; }
      const next = cur === "/" ? `/${part}` : `${cur}/${part}`;
      cur = host.get().realpath(next) ?? next;
    }
    return cur;
  },
});

/** The path as claims keep it, inside the checkout dir (no ./, no / at the end). */
export const cpath = operation({
  label: "claims.cpath",
  depends: { cfg, canon },
  run: ({ cfg, canon }, { input }: { input: { dir: string; arg: string } }): string => {
    const { dir, arg } = input;
    if (/[*?[]/.test(arg)) throw new Die(`no globs: give a file or a folder (${arg})`);
    let x = arg.startsWith("~") ? cfg.home + arg.slice(1) : arg;
    if (!x.startsWith("/")) x = `${dir}/${x}`;
    // the path from the checkout to the file, as path.relative gives it
    const from = canon.run({ input: dir }), to = canon.run({ input: x });
    const r = to === from ? "." : to.startsWith(from === "/" ? "/" : from + "/") ? to.slice(from === "/" ? 1 : from.length + 1) : "..";
    if (r.startsWith("..")) throw new Die(`${arg} is not in ${dir}`);
    if (r === ".") throw new Die("the whole checkout is too wide: give a file or a folder");
    return r;
  },
});

/** Takes the lock of a project's claims; gives the function that lets go. */
export const holdClaims = operation({
  label: "claims.hold",
  depends: { cfg, host: host.required },
  run: async (d, { input: p }: { input: string }): Promise<() => Promise<void>> => {
    const h = d.host.get(), dir = `${d.cfg.ledgerDir}/${p}`;
    h.mkdir(dir);
    const free = await h.flock(`${dir}/.claims.lock`, 20);
    if (free === "busy") throw new Die(`another claim in ${p} runs now. Try again.`);
    return free;
  },
});

/** claim <project/slug> <file or folder>... [--leg <leg>]: this mission changes these files now */
export const cmdClaim = operation({
  label: "cmd.claim",
  depends: { cfg, host: host.required, text, split, scope, gate, reservations, liveLeads, cpath, claimsOf, changedIn, changes, conflictsOf, merges, readLedger, lfile, append, actor, agentIndex, holdClaims },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<void> => {
    const h = d.host.get(), m = d.split.run({ input: a[0] }), { args, leg } = d.reservations.claimArgs(a);
    if (args.length === 0) throw new Die("give a file or a folder");
    d.scope.run({ input: m });
    d.gate.run({ input: { m, a: { cmd: "claim", leg } } });
    // git needs no lock: read the worktrees first, so a slow disk does not hold the claims of the project
    const L0 = d.liveLeads.run(), git = await d.changedIn.run({ input: { p: m.p, live: L0 } }), cf = await d.conflictsOf.run({ input: { p: m.p, s: m.s, got: git, live: L0 } });
    const free = await d.holdClaims.run({ input: m.p });
    try {
      const L = d.liveLeads.run();
      // a claim with no live lead holds nothing now, and holds again at the next start, also on a path that another
      // mission took in between (the human's yes 12-25). An agent file that cannot be read says nothing about the lead
      if (!L.has(`${m.p}/${m.s}`) && !d.agentIndex.run().some((x) => x.bad)) throw new Die(`${m.p}/${m.s} has no live lead, so a claim would hold nothing. Start it first: mission start ${m.p}/${m.s}`);
      const files: string[] = [], bad: string[] = [], took: string[] = [], told: string[] = [];
      // the checkout another mission works in: the same as this one's, and a claim there locks
      const where = (k: string): string => { try { return d.split.run({ input: k }).dir; } catch { return m.dir; } };
      // lookback under each conflict with a mission, for the first 5 only (docs/research/lookback.md)
      const backs = { n: 0, cut: false, seen: new Set<string>() };
      const back = (f: { with: string; c: Conflict }): string[] => {
        if (f.with === "origin/main" || backs.seen.has(`${f.with}\0${f.c.file}`)) return []; // one lookback a conflict, also when two paths cover it
        if (backs.n >= 5) { if (backs.cut) return []; backs.cut = true; return ["  (lookback for the first 5 conflicts only)"]; }
        backs.n++; backs.seen.add(`${f.with}\0${f.c.file}`);
        const who = `${f.with} (lead ${L.get(f.with) ?? ""}, live)`;
        let lines: readonly Line[]; // no ledger: no record; a line that is not JSON: it cannot be read, so it is not "no note"
        try { lines = d.readLedger.run({ input: `${d.cfg.ledgerDir}/${f.with}.jsonl` }); } catch { return [`  ${who}: its ledger cannot be read.`]; }
        return d.merges.lookback(lines, f.c.file, who);
      };
      let mine: Claim[] = [];
      if (leg) {
        const lines = d.readLedger.run({ input: d.lfile.run({ input: m }) });
        const current = lines.findLast((e) => e.kind === "leg" && e.leg === leg);
        if (!current) throw new Die(`no leg ${leg} on the road. Add it: mission leg ${m.p}/${m.s} ${leg} next "<what>"`);
        if (current.state === "done" || current.state === "cut") throw new Die(`leg ${leg} is ${current.state}`);
        const claims = d.reservations.replay(lines);
        if (!claims) throw new Die(`cannot read claims for ${m.p}/${m.s}`);
        mine = claims;
      }
      const claims = d.claimsOf.run({ input: m.p });
      for (const arg of args) {
        const x = d.cpath.run({ input: { dir: m.dir, arg } }); files.push(x);
        for (const held of mine) {
          if (held.leg && held.leg !== leg && d.changes.over(x, held.path))
            throw new Die(`${x}: leg ${held.leg} of ${m.p}/${m.s} claims ${held.path}. Not claimed.`);
        }
        for (const [o, y] of claims) {
          if (o === "" || o === m.s || !d.changes.over(x, y)) continue;
          const k = `${m.p}/${o}`, lead = L.get(k);
          if (lead === undefined) took.push(`${x} (inside ${y} of ${k}, which has no lead)`);
          else if (where(k) === m.dir) bad.push(`${x}: ${k} claims ${y} (lead ${lead}, live). Ask it: mission send ${k} "..."`);
          else told.push(`${x}: ${k} claims ${y} too (lead ${lead}, live), in another checkout.`);
        }
        for (const [o, ys] of d.changes.changesAt(git.files, x, m.s)) told.push(`${x}: ${m.p}/${o} changes ${d.changes.some(ys)} in its worktree (not on origin/main yet).`);
        for (const f of cf.found) if (d.changes.over(f.c.file, x)) told.push(`${x}: ${f.c.file} ${d.merges.conflictText(f.c, f.with)}`, ...back(f));
      }
      if (bad.length > 0) { for (const b of bad) h.err(b + "\n"); throw new Die("not claimed. Do other work until that lead answers."); }
      if (h.refreshDoer) {
        await h.refreshDoer();
        d.gate.run({ input: { m, a: { cmd: "claim", leg } } });
      }
      d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), kind: "claim", files, ...(leg ? { leg } : {}) } } });
      h.say(`claimed for ${m.p}/${m.s}${leg ? ` leg ${leg}` : ""}: ${files.join(" ")}`);
      for (const t of took) h.say(`free before, now yours: ${t}`);
      for (const t of told) h.say(t);
      for (const o of git.failed) if (o !== m.s) h.err(`git could not read the worktree of ${m.p}/${o}: what it changes is unknown\n`);
      for (const w of cf.failed) h.err(`git merge-tree failed for ${w}: its conflicts with you are unknown\n`);
    } finally { await free(); }
  },
});

/** free <project/slug> <file or folder>... | --all | --leg <leg>: this mission is done with these files */
export const cmdFree = operation({
  label: "cmd.free",
  depends: { host: host.required, text, split, scope, gate, reservations, readClaims, cpath, lfile, append, actor, holdClaims },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<void> => {
    const h = d.host.get(), m = d.split.run({ input: a[0] }), { args, leg } = d.reservations.claimArgs(a);
    if (!leg && args.length === 0) throw new Die("give a file or a folder, or --all");
    d.scope.run({ input: m });
    d.gate.run({ input: { m, a: { cmd: "free", leg } } });
    const unlock = await d.holdClaims.run({ input: m.p });
    try {
      const claims = d.readClaims.run({ input: { file: d.lfile.run({ input: m }), only: leg || undefined } });
      const held = [...new Set(claims.map(({ path }) => path))];
      const owner = `${m.p}/${m.s}${leg ? ` leg ${leg}` : ""}`;
      let files: string[] = [];
      if (args.length === 0 || args[0] === "--all") {
        if (held.length === 0) { h.say(`${owner} holds no claim`); return; }
        files = held;
      } else for (const arg of args) {
        const x = d.cpath.run({ input: { dir: m.dir, arg } });
        if (!held.includes(x)) throw new Die(`${owner} does not claim ${x}. It claims: ${held.join(" ")} `);
        files.push(x);
      }
      if (h.refreshDoer) {
        await h.refreshDoer();
        d.gate.run({ input: { m, a: { cmd: "free", leg } } });
      }
      d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), kind: "free", files, ...(leg ? { leg } : {}) } } });
      h.say(`freed for ${owner}: ${files.join(" ")}`);
    } finally { await unlock(); }
  },
});

/** The root of the git worktree a path is in, and the folder of its main checkout; null outside a worktree (a main
 *  checkout has a .git folder, a worktree a .git file that names <main>/.git/worktrees/<name>). A submodule's .git
 *  file names <...>/.git/worktrees/<name>/modules/<sub>: not a worktree root, so the walk goes on up. */
export const worktreeRoot = operation({
  label: "claims.worktreeRoot",
  depends: { host: host.required, canon },
  run: ({ host, canon }, { input: at }: { input: string }): { root: string; main: string } | null => {
    const h = host.get();
    for (let d = at.replace(/\/+$/, "") || "/", i = 0; i < 64; i++) {
      const g = `${d}/.git`;
      if (h.exists(g)) {
        if (h.isDir(g)) return null;
        const m = /^gitdir: (.+)$/m.exec(h.read(g) ?? ""), at2 = m?.[1] ? canon.run({ input: m[1].startsWith("/") ? m[1] : `${d}/${m[1]}` }) : "", cut = at2.indexOf("/.git/worktrees/");
        const name = cut === -1 ? "" : at2.slice(cut + "/.git/worktrees/".length);
        if (name !== "" && !name.includes("/")) return { root: d, main: at2.slice(0, cut) };
      }
      const up = d.slice(0, d.lastIndexOf("/")) || "/";
      if (up === d) return null;
      d = up;
    }
    return null;
  },
});

/** who [<file or folder>...] | who @paseo-<id>: which mission claims it or changes it in its worktree, and if its lead
 *  is live. No argument: all claims here, then each file a worktree changes that another live mission changes or claims. */
export const cmdWho = operation({
  label: "cmd.who",
  depends: { cfg, caller, host: host.required, text, split, callerMission, agentFiles, agentRecords, canon, liveLeads, tokenLeads, claimsOf, changedIn, changes, conflictsOf, merges, readLedger, worktreeOf, cpath, worktreeRoot },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<void> => {
    const t = d.text, h = d.host.get(), mine = d.callerMission.run(), me = d.caller.agentId && mine !== "/" ? mine : "";
    const first = a[0] ?? "";
    if (first.startsWith("@paseo-") || first.startsWith("paseo-")) {
      const id = first.replace(/^@/, "").replace(/^paseo-/, "");
      // a lead on another host, <id7>@<host>: live while its token is, as no agent file of it is here. By the tokens, not by
      // liveLeads: that keeps one name a mission, the short one when this machine has a record of it too (its other Paseo)
      const far = d.tokenLeads.run();
      // a retire could not archive it: it may still run there, so its work is not free
      const parked = (l: { mission: string; at: string; archived: boolean }): void => h.say(l.archived
        ? `${first}: archived, but parked (the lead of ${l.mission}, on host ${l.at}: a doer or a reviewer of it may still run there). Run mission retire ${l.mission} before you take its work.`
        : `${first}: parked (the lead of ${l.mission}, on host ${l.at}, that a retire could not archive: it may still run there). Run mission retire ${l.mission} when that host answers, before you take its work.`);
      if (id.includes("@")) {
        const hit = far.find((l) => l.name === id);
        if (hit?.parked) parked(hit);
        else if (hit) h.say(`${first}: live (the lead of ${hit.mission}, on another host). Ask it before you take its work.`);
        else h.say(`${first}: no lead on another host has this name now. Its tasks and claims are free: take them and log one line. Do not ask the human to wake it.`);
        return;
      }
      const r = d.agentRecords.run({ input: { id, exact: false } })[0];
      // no record here: its short name is the one of a lead on a host
      const tok = r || id.length < 7 ? undefined : far.find((l) => l.agentId.startsWith(id));
      if (tok?.parked) { parked(tok); return; }
      if (tok) { h.say(`${first}: live (the lead of ${tok.mission}, on host ${tok.at}). Ask it before you take its work.`); return; }
      // bash: cat of a glob that matches nothing fails, and set -e ends it before its "no such agent" line
      if (!r) throw new Die("", 1, true);
      const ti = t.get(r, "title"), mi = t.get(t.get(r, "labels"), "mission");
      // its record in the home of a daemon that has stopped (pastHome): no live lead, as agentIndex says (Fable 12-16)
      const past = d.cfg.pastHome ? `${d.cfg.pastHome}/agents/` : "", at = d.agentFiles.run({ input: { start: id, end: ".json" } })[0] ?? "";
      if (t.get(r, "archivedAt") == null && past !== "" && at.startsWith(past)) h.say(`${first}: not archived, on the Paseo daemon in ${d.cfg.pastHome ?? ""}, which has stopped. Its tasks and claims are free: take them and log one line. Do not ask the human to wake it.`);
      else if (t.get(r, "archivedAt") == null) h.say(`${first}: live (${t.S(ti != null && ti !== false ? ti : mi != null && mi !== false ? mi : "agent")}). Ask it before you take its work.`);
      else h.say(`${first}: archived ${t.S(t.sl(t.str(t.get(r, "archivedAt")), 0, 16))}. Its tasks and claims are free: take them and log one line. Do not ask the human to wake it.`);
      return;
    }
    const keys = t.bashKeys(Object.keys(d.cfg.projects));
    // the project a path is in, and the folder its claim paths start from: the worktree's root inside a git worktree
    // of a project (create's spec T1502, MT4), else the project folder. p is "" in no project.
    const locate = (at: string): { p: string; dir: string } => {
      const w = d.worktreeRoot.run({ input: at });
      let p = "", dir = "";
      if (w) for (const k of keys) if (d.canon.run({ input: d.cfg.projects[k] ?? "" }) === w.main) { p = k; dir = w.root; }
      if (p === "") for (const k of keys) { const pd = d.cfg.projects[k] ?? ""; if (at.startsWith(pd + "/")) { p = k; dir = pd; } }
      return { p, dir };
    };
    const base = locate(d.canon.run({ input: first.startsWith("/") ? first : d.caller.cwd }) + "/");
    if (base.p === "") throw new Die(`run it in a project checkout (${keys.map((k) => d.cfg.projects[k] ?? "").join(" ")}), or give a full path`);
    const L = d.liveLeads.run();
    const gitOf = new Map<string, Promise<Changed>>(), git = (p: string): Promise<Changed> => {
      const had = gitOf.get(p);
      if (had) return had;
      const got = d.changedIn.run({ input: { p, live: L } });
      gitOf.set(p, got);
      return got;
    };
    // the conflicts of the mission whose worktree this is (docs/research/conflicts.md); none in the main folder
    const memo: { cf: Promise<Conflicts> | null } = { cf: null };
    // lookback under each conflict with a mission, for the first 5 only (docs/research/lookback.md)
    const backs = { n: 0, cut: false, seen: new Set<string>() };
    const back = (f: { with: string; c: Conflict }): string[] => {
      if (f.with === "origin/main" || backs.seen.has(`${f.with}\0${f.c.file}`)) return []; // one lookback a conflict, also when two paths cover it
      if (backs.n >= 5) { if (backs.cut) return []; backs.cut = true; return ["  (lookback for the first 5 conflicts only)"]; }
      backs.n++; backs.seen.add(`${f.with}\0${f.c.file}`);
      const who = `${f.with} (lead ${L.get(f.with) ?? ""}, live)`;
      let lines: readonly Line[]; // no ledger: no record; a line that is not JSON: it cannot be read, so it is not "no note"
      try { lines = d.readLedger.run({ input: `${d.cfg.ledgerDir}/${f.with}.jsonl` }); } catch { return [`  ${who}: its ledger cannot be read.`]; }
      return d.merges.lookback(lines, f.c.file, who);
    };
    const conflicts = (): Promise<Conflicts> => {
      if (memo.cf) return memo.cf;
      // the caller is where it runs, not a path it names: who <a path in another worktree> says nothing of "your lines"
      let s = "";
      const here = locate(d.canon.run({ input: d.caller.cwd }) + "/");
      for (const k of [...L.keys()].sort()) {
        const o = k.startsWith(base.p + "/") ? k.slice(base.p.length + 1) : "", w = o !== "" ? d.worktreeOf.run({ input: { p: base.p, s: o } }).dir : "";
        if (here.p === base.p && w !== "" && d.canon.run({ input: w }) === d.canon.run({ input: here.dir })) { s = o; break; }
      }
      memo.cf = s === "" ? Promise.resolve({ found: [], failed: [] }) : git(base.p).then((got) => d.conflictsOf.run({ input: { p: base.p, s, got, live: L } }));
      return memo.cf;
    };
    // a lead on a host that a retire or a start parked: it may still run there, so what its mission claims is not called
    // free. Said here alone: for a claim it counts as none, or it would hold its files for good
    const parkedLead = (key: string) => d.tokenLeads.run().find((l) => l.parked && l.mission === key);
    // Only read worker labels when a leg appears, once for all requested paths.
    let workers: Map<string, string> | undefined;
    const assignment = (key: string, leg: string): string => {
      if (!leg) return "";
      if (!workers) {
        workers = new Map();
        const past = d.cfg.pastHome ? `${d.cfg.pastHome}/agents/` : "";
        for (const file of d.agentFiles.run({ input: { start: "", end: ".json" } })) {
          if (past && file.startsWith(past)) continue;
          let r: unknown;
          try { r = JSON.parse(h.read(file) ?? ""); } catch { continue; }
          const labels = t.obj(t.get(r, "labels")), id = t.get(r, "id");
          if (t.get(r, "archivedAt") == null && labels.role === "worker" && typeof labels.leg === "string" && typeof id === "string")
            workers.set(`${String(labels.project)}/${String(labels.mission)}/${labels.leg}`, id);
        }
      }
      return `, leg ${leg}, worker ${workers.get(`${key}/${leg}`) ?? "unassigned"}`;
    };
    if (a.length === 0) {
      const claims = d.claimsOf.run({ input: base.p });
      for (const [o, y, leg] of claims) {
        const k = `${base.p}/${o}`, lead = L.get(k);
        const away = lead === undefined ? parkedLead(k) : undefined;
        h.say(`${t.padBytes(y, 48)} ${k} ${lead !== undefined ? `lead ${lead}, live` : away ? `lead ${away.name}, ${away.archived ? "archived; a doer may still run there" : "parked"}` : "no lead: free"}${assignment(k, leg)}`);
      }
      // a file a worktree changes, and another live mission changes or claims it too
      const got = await git(base.p), ch = got.files, files = [...new Set(ch.map(([, f]) => f))].sort();
      for (const f of files) {
        const who = new Set(ch.filter(([, g]) => g === f).map(([o]) => o));
        for (const [o, y] of claims) if (o !== "" && L.has(`${base.p}/${o}`) && d.changes.over(f, y)) who.add(o);
        if (who.size > 1) h.say(`${t.padBytes(f, 48)} touched by ${[...who].sort().map((o) => `${base.p}/${o}`).join(" ")} (claims, and worktree changes not on origin/main).`);
      }
      const cf = await conflicts();
      for (const f of cf.found) { h.say(`${t.padBytes(f.c.file, 48)} ${d.merges.conflictText(f.c, f.with)}`); for (const l of back(f)) h.say(l); }
      for (const o of got.failed) h.err(`git could not read the worktree of ${base.p}/${o}: what it changes is unknown\n`);
      for (const w of cf.failed) h.err(`git merge-tree failed for ${w}: its conflicts with you are unknown\n`);
      return;
    }
    // the same checkout: both paths canonical (a ledger keeps the path as written); unknown counts as the same, so it asks
    const same = (k: string, at: string): boolean => { try { return d.canon.run({ input: d.split.run({ input: k }).dir }) === d.canon.run({ input: at }); } catch { return true; } };
    for (const arg of a) {
      // a full path finds its own checkout (main or a worktree); a relative one starts where the first did
      const own = arg.startsWith("/") ? locate(d.canon.run({ input: arg }) + "/") : base, { p, dir } = own.p !== "" ? own : base;
      const x = d.cpath.run({ input: { dir, arg } });
      let hit = false;
      for (const [o, y, leg] of d.claimsOf.run({ input: p })) {
        if (o === "" || !(x === y || x.startsWith(y + "/") || y.startsWith(x + "/"))) continue;
        hit = true;
        const k = `${p}/${o}`, lead = L.get(k), away = lead === undefined ? parkedLead(k) : undefined;
        const claim = `${k} claims ${y}${assignment(k, leg)}`;
        if (k === me) h.say(`${x}: yours (${claim})`);
        // the claim of a mission in another checkout (a worktree) is a notice: no ask (the human 12-16)
        else if (lead !== undefined) h.say(same(k, dir) ? `${x}: ${claim} (lead ${lead}, live). Ask it: mission send ${k} "..."` : `${x}: ${claim} too (lead ${lead}, live), in another checkout.`);
        else if (away?.archived) h.say(`${x}: ${claim}, and its lead ${away.agentId.slice(0, 7)} on host ${away.at} is archived, but a doer or a reviewer of it may still run there. Run mission retire ${k} before you take its work.`);
        else if (away) h.say(`${x}: ${claim}, and its lead ${away.agentId.slice(0, 7)} is parked on host ${away.at}: it may still run there. Run mission retire ${k} when that host answers, before you take its work.`);
        else h.say(`${x}: free (${claim}, but has no lead). Claim it: mission claim ${me || "<project>/<mission>"} ${x}`);
      }
      const got = await git(p);
      for (const [o, ys] of d.changes.changesAt(got.files, x, "")) {
        hit = true;
        const k = `${p}/${o}`;
        h.say(k === me ? `${x}: yours (your worktree changes ${d.changes.some(ys)})` : `${x}: ${k} changes ${d.changes.some(ys)} in its worktree (not on origin/main yet).`);
      }
      if (p === base.p) for (const f of (await conflicts()).found) if (d.changes.over(f.c.file, x)) { hit = true; h.say(`${x}: ${f.c.file} ${d.merges.conflictText(f.c, f.with)}`); for (const l of back(f)) h.say(l); }
      if (!hit && got.failed.length > 0) h.say(`${x}: no mission claims it, but git could not read the worktree of ${got.failed.map((o) => `${p}/${o}`).join(" ")}: unknown there`);
      else if (!hit) h.say(`${x}: free (no mission claims it)`);
    }
    const ran = memo.cf;
    if (ran) for (const w of (await ran).failed) h.err(`git merge-tree failed for ${w}: its conflicts with you are unknown\n`);
  },
});
