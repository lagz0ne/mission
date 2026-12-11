// claim, free, who: which mission changes which files in a shared checkout.
// A claim holds only while its mission has a live lead (not archived). A mission with no lead holds nothing.
import { type Operation, operation } from "@tinkered/core";

import { actor, agentIndex, agentRecords, callerMission, globLedgers, lfile, scope, split } from "./ctx.ts";
import { caller, cfg, host } from "./deps.ts";
import { Die } from "./fail.ts";
import { readLedger } from "./ledger.ts";
import { append } from "./ledger-cmds.ts";
import { order, text } from "./text.ts";
import type { Line } from "./types.ts";

/** The files a ledger claims now, in jq key order. null: the ledger cannot be read (jq fails: no claims). */
export const activeClaims = operation({
  label: "claims.active",
  depends: { order },
  run: ({ order }, { input }: { input: readonly Line[] }): string[] | null => {
    const held = new Map<string, unknown>();
    for (const e of input) {
      if (e.kind !== "claim" && e.kind !== "free") continue;
      if (!Array.isArray(e.files)) return null;
      for (const f of e.files) { if (e.kind === "claim") held.set(String(f), e.by); else held.delete(String(f)); }
    }
    return [...held.keys()].sort(order.cmp);
  },
});

/** The files a ledger file claims now; none when it cannot be read. */
export const readClaims = operation({
  label: "claims.read",
  depends: { readLedger, activeClaims },
  run: ({ readLedger, activeClaims }, { input: file }: { input: string }): string[] => {
    try { return activeClaims.run({ input: readLedger.run({ input: file }) }) ?? []; } catch { return []; }
  },
});

/** [slug, path] for each claim held in the project's ledgers now (live lead or not), in glob order. */
export const claimsOf = operation({
  label: "claims.of",
  depends: { cfg, globLedgers, readClaims },
  run: ({ cfg, globLedgers, readClaims }, { input: p }: { input: string }): [string, string][] => {
    const out: [string, string][] = [], dir = `${cfg.ledgerDir}/${p}`;
    for (const s of globLedgers.run({ input: dir })) for (const f of readClaims.run({ input: `${dir}/${s}.jsonl` })) out.push([s, f]);
    return out;
  },
});

/** "<project>/<slug>" -> the id of its lead, for each lead that is not archived, from the agent files (no daemon call). */
export const liveLeads = operation({
  label: "claims.liveLeads",
  depends: { agentIndex },
  run: ({ agentIndex }): Map<string, string> => {
    const out = new Map<string, string>(), all = agentIndex.run();
    // one record that is not JSON: jq -s fails in bash, and no lead is live
    if (all.some((a) => a.bad)) return out;
    for (const a of all) if (a.live && a.role === "lead" && a.project !== "") out.set(`${a.project}/${a.mission}`, a.id7);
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

/** claim <project/slug> <file or folder>...: this mission changes these files now */
export const cmdClaim = operation({
  label: "cmd.claim",
  depends: { cfg, host: host.required, text, split, scope, liveLeads, cpath, claimsOf, lfile, append, actor },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<void> => {
    const h = d.host.get(), m = d.split.run({ input: a[0] }), args = a.slice(1);
    if (args.length === 0) throw new Die("give a file or a folder");
    d.scope.run({ input: m });
    const dir = `${d.cfg.ledgerDir}/${m.p}`;
    h.mkdir(dir);
    const free = await h.flock(`${dir}/.claims.lock`, 20);
    if (free === "busy") throw new Die(`another claim in ${m.p} runs now. Try again.`);
    try {
      const L = d.liveLeads.run(), files: string[] = [], bad: string[] = [], took: string[] = [];
      for (const arg of args) {
        const x = d.cpath.run({ input: { dir: m.dir, arg } }); files.push(x);
        for (const [o, y] of d.claimsOf.run({ input: m.p })) {
          if (o === "" || o === m.s || !(x === y || x.startsWith(y + "/") || y.startsWith(x + "/"))) continue;
          const k = `${m.p}/${o}`, lead = L.get(k);
          if (lead !== undefined) bad.push(`${x}: ${k} claims ${y} (lead ${lead}, live). Ask it: mission send ${k} "..."`);
          else took.push(`${x} (inside ${y} of ${k}, which has no lead)`);
        }
      }
      if (bad.length > 0) { for (const b of bad) h.err(b + "\n"); throw new Die("not claimed. Do other work until that lead answers."); }
      d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), kind: "claim", files } } });
      h.say(`claimed for ${m.p}/${m.s}: ${files.join(" ")}`);
      for (const t of took) h.say(`free before, now yours: ${t}`);
    } finally { await free(); }
  },
});

/** free <project/slug> <file or folder>... | --all: this mission is done with these files */
export const cmdFree = operation({
  label: "cmd.free",
  depends: { host: host.required, text, split, scope, readClaims, cpath, lfile, append, actor },
  run: (d, { input: a, clock }: Operation.Ctx<string[]>): void => {
    const h = d.host.get(), m = d.split.run({ input: a[0] }), args = a.slice(1);
    if (args.length === 0) throw new Die("give a file or a folder, or --all");
    d.scope.run({ input: m });
    const held = d.readClaims.run({ input: d.lfile.run({ input: m }) });
    let files: string[] = [];
    if (args[0] === "--all") {
      if (held.length === 0) { h.say(`${m.p}/${m.s} holds no claim`); return; }
      files = held;
    } else for (const arg of args) {
      const x = d.cpath.run({ input: { dir: m.dir, arg } });
      if (!held.includes(x)) throw new Die(`${m.p}/${m.s} does not claim ${x}. It claims: ${held.join(" ")} `);
      files.push(x);
    }
    d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), kind: "free", files } } });
    h.say(`freed for ${m.p}/${m.s}: ${files.join(" ")}`);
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

/** who [<file or folder>...] | who @paseo-<id>: which mission claims it, and if its lead is live. No argument: all claims here. */
export const cmdWho = operation({
  label: "cmd.who",
  depends: { cfg, caller, host: host.required, text, callerMission, agentRecords, canon, liveLeads, claimsOf, cpath, worktreeRoot },
  run: (d, { input: a }: Operation.Ctx<string[]>): void => {
    const t = d.text, h = d.host.get(), mine = d.callerMission.run(), me = d.caller.agentId && mine !== "/" ? mine : "";
    const first = a[0] ?? "";
    if (first.startsWith("@paseo-") || first.startsWith("paseo-")) {
      const id = first.replace(/^@/, "").replace(/^paseo-/, ""), r = d.agentRecords.run({ input: { id, exact: false } })[0];
      // bash: cat of a glob that matches nothing fails, and set -e ends it before its "no such agent" line
      if (!r) throw new Die("", 1, true);
      const ti = t.get(r, "title"), mi = t.get(t.get(r, "labels"), "mission");
      if (t.get(r, "archivedAt") == null) h.say(`${first}: live (${t.S(ti != null && ti !== false ? ti : mi != null && mi !== false ? mi : "agent")}). Ask it before you take its work.`);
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
    if (a.length === 0) {
      for (const [o, y] of d.claimsOf.run({ input: base.p })) {
        const k = `${base.p}/${o}`, lead = L.get(k);
        h.say(`${t.padBytes(y, 48)} ${k} ${lead !== undefined ? `lead ${lead}, live` : "no lead: free"}`);
      }
      return;
    }
    for (const arg of a) {
      // a full path finds its own checkout (main or a worktree); a relative one starts where the first did
      const own = arg.startsWith("/") ? locate(d.canon.run({ input: arg }) + "/") : base, { p, dir } = own.p !== "" ? own : base;
      const x = d.cpath.run({ input: { dir, arg } });
      let hit = false;
      for (const [o, y] of d.claimsOf.run({ input: p })) {
        if (o === "" || !(x === y || x.startsWith(y + "/") || y.startsWith(x + "/"))) continue;
        hit = true;
        const k = `${p}/${o}`, lead = L.get(k);
        if (k === me) h.say(`${x}: yours (${k} claims ${y})`);
        else if (lead !== undefined) h.say(`${x}: ${k} claims ${y} (lead ${lead}, live). Ask it: mission send ${k} "..."`);
        else h.say(`${x}: free (${k} claims ${y}, but has no lead). Claim it: mission claim ${me || "<project>/<mission>"} ${x}`);
      }
      if (!hit) h.say(`${x}: free (no mission claims it)`);
    }
  },
});
