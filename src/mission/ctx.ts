import { placedDoer, placeSays, startReason } from "../../shared/crew.ts";
import { doerSince, pageIds, pageOnlyCap, mixedCap, remoteSlots } from "../../shared/doer-slots.ts";
// What each command needs to know: which mission a key names, who calls, which agent records Paseo keeps.
import { type Operation, operation } from "@tinkered/core";

import { farTrees } from "../../shared/far-lead.ts";
import { caller, cfg, host } from "./deps.ts";
import { doerCap, pageText } from "./doer-cap.ts";
import { Die } from "./fail.ts";
import { readLedger } from "./ledger.ts";
import { text } from "./text.ts";
import type { RemoteCheckout } from "./types.ts";

/** dir: where the mission works (its worktree, when it has one, else the project folder); hd: where its handoff is;
 *  wt: its worktree ("" or none: it works in the project folder). */
export interface Mission { p: string; s: string; dir: string; hd: string; wt?: string; br?: string }

/** A ledger line as JSON.parse gives it: its fields read as unknown, each narrowed where it is used. */
type RawLine = { kind?: unknown; stream?: unknown; text?: unknown } | null;

/** The ledger file of a mission. */
export const lfile = operation({
  label: "ctx.lfile",
  depends: { cfg },
  run: ({ cfg }, { input }: { input: { p: string; s: string } }): string => `${cfg.ledgerDir}/${input.p}/${input.s}.jsonl`,
});

/** The last host step wins, even if it says "here" or carries no checkout. Older lead
 *  registrations need the directory from this step. It may exist only on the other host. */
export const hostNote = operation({
  label: "lead.hostNote",
  depends: { text, lfile, readLedger },
  run: (d, { input: m }: Operation.Ctx<Mission>): { name: string; gen: number; checkout?: RemoteCheckout; noted: boolean } => {
    const lines = d.readLedger.run({ input: d.lfile.run({ input: m }) });
    const last = d.text.last(lines.filter(x => x.stream === "-" && x.kind === "step" && /^host: \S/.test(d.text.S(x.text))));
    const s = last ? d.text.S(last.text) : "", name = /^host: (\S+)/.exec(s)?.[1] ?? "";
    const gen = Number(/; gen (\d+)\)$/.exec(s)?.[1] ?? "0");
    const where = /^host: \S+ \((worktree|main folder) (.+) there; gen \d+\)$/.exec(s);
    const checkout = where?.[2] ? { dir: where[2], branch: where[1] === "worktree" ? "m-" + m.s : "" } : undefined;
    // noted: the ledger has a host note, "host: here" too: a pin (src/mission/place.ts)
    return { name: name === "here" ? "" : name, gen, checkout, noted: Boolean(last) };
  },
});

/** The folders of a folder, in the order a bash glob gives them (no hidden ones). */
export const globDirs = operation({
  label: "ctx.globDirs",
  depends: { host: host.required, text },
  run: ({ host, text: t }, { input }: { input: string }): string[] => {
    const h = host.get();
    return (h.list(input) ?? []).filter((d) => !d.startsWith(".") && h.isDir(`${input}/${d}`)).sort(t.collate);
  },
});
/** The <slug> of each <slug>.jsonl in a folder, in glob order. */
export const globLedgers = operation({
  label: "ctx.globLedgers",
  depends: { host: host.required, text },
  run: ({ host, text: t }, { input }: { input: string }): string[] =>
    (host.get().list(input) ?? []).filter((n) => n.endsWith(".jsonl") && !n.startsWith(".")).sort(t.collate).map((n) => n.slice(0, -6)),
});

/** The worktree the ledger names for a mission: the last "worktree: <dir> on <branch>" step, unless a "worktree gone:"
 *  step came after it, and its branch. dir "" for none (create's spec T1502, MT1). Read in every project: mission new
 *  makes a worktree in any git project, not only in one with worktrees in the config (new-new). */
export const worktreeOf = operation({
  label: "ctx.worktreeOf",
  depends: { cfg, host: host.required },
  run: ({ cfg, host }, { input: m }: { input: { p: string; s: string } }): { dir: string; br: string } => {
    const f = `${cfg.ledgerDir}/${m.p}/${m.s}.jsonl`, none = { dir: "", br: "" };
    if (m.s === "reporter" || !host.get().exists(f)) return none;
    for (const l of host.get().linesFromEnd(f)) {
      if (!l.includes('"worktree')) continue;
      let x: RawLine;
      try { x = JSON.parse(l); } catch { continue; }
      if (x?.kind !== "step" || x.stream !== "-" || typeof x.text !== "string") continue;
      if (x.text.startsWith("worktree gone: ")) return none;
      const hit = /^worktree: (.+) on (\S+)$/.exec(x.text);
      if (hit) return { dir: hit[1] ?? "", br: hit[2] ?? "" };
    }
    return none;
  },
});

/** The worktree mission worktree made for the next lead of a mission (MT7): the dir of the last "worktree made: <dir> on
 *  <branch>; ..." step. "" for none. The mission works there only once a start takes it. */
export const worktreeMade = operation({
  label: "ctx.worktreeMade",
  depends: { cfg, host: host.required },
  run: ({ cfg, host }, { input: m }: { input: { p: string; s: string } }): string => {
    const f = `${cfg.ledgerDir}/${m.p}/${m.s}.jsonl`;
    if (m.s === "reporter" || !host.get().exists(f)) return "";
    for (const l of host.get().linesFromEnd(f)) {
      if (!l.includes('"worktree made: ')) continue;
      try {
        const x: RawLine = JSON.parse(l);
        const hit = x?.kind === "step" && x.stream === "-" && typeof x.text === "string" ? /^worktree made: (.+) on \S+; /.exec(x.text) : null;
        if (hit) return hit[1] ?? "";
      } catch { /* not JSON */ }
    }
    return "";
  },
});

/** <project>/<slug> -> the mission. A slug belongs to one project only. */
/** Where a mission's ledger says it works: "main" after a "checkout: main" step (mission new --main), "worktree" after a
 *  worktree step (made, taken or gone); the last one wins. "" when it says neither, as each mission before new-new. */
export const checkoutOf = operation({
  label: "ctx.checkoutOf",
  depends: { cfg, host: host.required },
  run: ({ cfg, host }, { input: m }: { input: { p: string; s: string } }): "main" | "worktree" | "" => {
    const f = `${cfg.ledgerDir}/${m.p}/${m.s}.jsonl`;
    if (!host.get().exists(f)) return "";
    for (const l of host.get().linesFromEnd(f)) {
      if (!l.includes('"checkout: main"') && !l.includes('"worktree')) continue;
      let x: RawLine;
      try { x = JSON.parse(l); } catch { continue; }
      if (x?.kind !== "step" || x.stream !== "-" || typeof x.text !== "string") continue;
      if (x.text === "checkout: main") return "main";
      if (/^worktree( made| gone)?: /.test(x.text)) return "worktree";
    }
    return "";
  },
});

/** The setup of a mission's worktree, or null when it works in the project folder. Its ledger decides first (a mission
 *  stays where it started, and one that worked in a worktree on a host gets one here), then the config. The reporter works in
 *  its own folder. */
export const worktreeSetup = operation({
  label: "ctx.worktreeSetup",
  depends: { cfg, checkoutOf, readLedger, lfile },
  run: ({ cfg, checkoutOf, readLedger, lfile }, { input: m }: { input: { p: string; s: string } }): { setup: string } | null => {
    if (m.s === "reporter") return null;
    const at = checkoutOf.run({ input: m });
    if (at === "main") return null;
    return cfg.worktrees?.[m.p] ?? (at === "worktree" || farTrees(readLedger.run({ input: lfile.run({ input: m }) })).length > 0 ? { setup: "" } : null);
  },
});

export const split = operation({
  label: "ctx.split",
  depends: { cfg, host: host.required, globDirs, worktreeOf },
  run: ({ cfg, host, globDirs, worktreeOf }, { input }: { input: string | undefined }): Mission => {
    const key = input ?? "";
    if (!key.includes("/")) throw new Die("use <project>/<slug>, such as create/film-to-markets");
    const i = key.indexOf("/"), p = key.slice(0, i), s = key.slice(i + 1), dir = cfg.projects[p] ?? "";
    if (!dir) throw new Die(`unknown project: ${p}`);
    const m: Mission = { p, s, dir, hd: s === "reporter" ? `${cfg.ledgerDir}/_reporter/${p}` : dir };
    const h = host.get();
    // the mission as it works now: in its worktree while that is there (its own page and handoff too: MT3)
    const inWt = (): Mission => { const { dir: wt, br } = worktreeOf.run({ input: m }); return wt !== "" && h.exists(wt) ? { ...m, dir: wt, hd: wt, wt, br } : m; };
    if (s === "reporter" || h.exists(`${cfg.ledgerDir}/${p}/${s}.jsonl`) || h.exists(`${dir}/docs/handoff/${s}.md`)) return inWt();
    let q = "";
    for (const d of globDirs.run({ input: cfg.ledgerDir })) if (h.exists(`${cfg.ledgerDir}/${d}/${s}.jsonl`)) q = d;
    for (const [name, d] of Object.entries(cfg.projects)) if (h.exists(`${d}/docs/handoff/${s}.md`)) q = name;
    if (q && q !== p) throw new Die(`${s} is a mission of ${q}, not ${p}. Use: ${q}/${s}`);
    return inWt();
  },
});

/** Who writes a line: paseo-<id7>, TASK_ACTOR or human. */
export const actor = operation({
  label: "ctx.actor",
  depends: { caller },
  // a lead on another host: its id and the host's name, so a line says where it was written (a plain string still)
  run: ({ caller }): string => (caller.remote ? `paseo-${caller.agentId.slice(0, 7)}@${caller.remote.name}` : caller.agentId ? `paseo-${caller.agentId.slice(0, 7)}` : caller.taskActor || "human"),
});

/** The agent files of the glob $HOME/.paseo/agents/<folder>/<name>, in glob order (the whole path, in the locale order;
 *  no hidden folder). input: the start of the file name ("" for all) and its end. While two daemons run (cmds/mission.ts
 *  gives the config the other's home as otherHome), the other's agents folder too; and after it stopped, while its
 *  folder is there (pastHome), as the leads before the move wrote the ledgers. */
export const agentFiles = operation({
  label: "ctx.agentFiles",
  depends: { cfg, host: host.required, text },
  run: ({ cfg, host, text: t }, { input }: { input: { start: string; end: string } }): string[] => {
    const h = host.get(), out: string[] = [];
    const other = cfg.otherHome || cfg.pastHome || "";
    for (const root of [cfg.paseoHome, ...(other === "" ? [] : [other])].map((x) => `${x}/agents`)) {
      for (const d of (h.list(root) ?? []).filter((x) => !x.startsWith("."))) {
        for (const n of h.list(`${root}/${d}`) ?? []) if (!n.startsWith(".") && n.startsWith(input.start) && n.endsWith(input.end)) out.push(`${root}/${d}/${n}`);
      }
    }
    return out.sort(t.collate);
  },
});
/** The agent files of the daemons that run: this home's, and the other daemon's while it runs (otherHome); not those
 *  of a daemon that stopped (pastHome). who.ts reads an agent's record from them: a doer of the daemon beside this one
 *  has its record in that home (the go-live blocker, 12-22). As server/core/ctx.ts agentFiles reads them. */
export const liveAgentFiles = operation({
  label: "ctx.liveAgentFiles",
  depends: { cfg, agentFiles },
  run: ({ cfg, agentFiles }, { input }: { input: { start: string; end: string } }): string[] => {
    const past = cfg.otherHome || !cfg.pastHome ? "" : `${cfg.pastHome}/agents/`;
    return agentFiles.run({ input }).filter((f) => past === "" || !f.startsWith(past));
  },
});
/** The records Paseo keeps of agents on disk, as JSON objects. exact: the file is <id>.json; else its name starts with id.
 *  A record that is not JSON: skipped when exact, else none at all (jq -s fails). */
export const agentRecords = operation({
  label: "ctx.agentRecords",
  depends: { host: host.required, agentFiles, text },
  run: ({ host, agentFiles, text: t }, { input }: { input: { id: string; exact: boolean } }): Record<string, unknown>[] => {
    const out: Record<string, unknown>[] = [];
    const files = input.exact ? agentFiles.run({ input: { start: input.id + ".json", end: ".json" } }).filter((f) => f.endsWith("/" + input.id + ".json"))
      : agentFiles.run({ input: { start: input.id, end: ".json" } });
    for (const f of files) {
      try { out.push(t.obj(JSON.parse(host.get().read(f) ?? ""))); } catch { if (!input.exact) return []; }
    }
    return out;
  },
});

/** What the claims read of one agent record: is it live, and the labels of a lead. bad: the file is not JSON. */
/** gen and created: for the gen of the next lead (cache v3; v2 had neither). */
export interface AgentFacts { bad: boolean; live: boolean; role: string; project: string; mission: string; id7: string; gen: string; created: string }
/** The facts of every agent record, in glob order. Reading and parsing all records costs about 60 ms (hundreds of
 *  files, megabytes of JSON), so each file's facts are kept in a cache file (cfg.cacheDir) under its stat: mtime, ctime,
 *  size and inode; a file whose stat changed is read again. As git does with its index, an entry is trusted only when
 *  the file changed 2 s or more before the cache file was written (by the times of the disk, not of the command):
 *  a later change in the same tick of the clock could keep its stat. */
export const agentIndex = operation({
  label: "ctx.agentIndex",
  depends: { cfg, host: host.required, text, agentFiles },
  run: ({ cfg, host, text: t, agentFiles }): AgentFacts[] => {
    const h = host.get(), cf = `${cfg.cacheDir}/agents.json`, written = h.stat(cf)?.mtime ?? 0;
    const old: Record<string, [string, AgentFacts]> = {};
    try {
      const v: unknown = JSON.parse(h.read(cf) ?? "");
      if (t.get(v, "v") === 4) {
        for (const [k, e] of Object.entries(t.obj(t.get(v, "files")))) {
          const key = t.get(e, "0"), x = t.get(e, "1");
          if (typeof key === "string")
            old[k] = [key, { bad: t.get(x, "bad") === true, live: t.get(x, "live") === true, role: t.str(t.get(x, "role")), project: t.str(t.get(x, "project")), mission: t.str(t.get(x, "mission")), id7: t.str(t.get(x, "id7")), gen: t.str(t.get(x, "gen")), created: t.str(t.get(x, "created")) }];
        }
      }
    } catch { /* no cache yet */ }
    const keep: Record<string, [string, AgentFacts]> = {}, out: AgentFacts[] = [];
    // a record in the home of a daemon that has stopped (pastHome) is no live lead: it counts for gens and authors only
    // (Fable 12-16: an unarchived lead there would hold its claims for good); not in the cache, which outlives the word
    const past = cfg.pastHome ? `${cfg.pastHome}/agents/` : "", seen = (f: string, x: AgentFacts): AgentFacts => (past !== "" && f.startsWith(past) ? { ...x, live: false } : x);
    let changed = false;
    for (const f of agentFiles.run({ input: { start: "", end: ".json" } })) {
      let facts: AgentFacts = { bad: true, live: false, role: "", project: "", mission: "", id7: "", gen: "", created: "" };
      const st = h.stat(f);
      // a file gone since the list: bash (jq -s) fails on it, and no lead is live
      if (st === null) { out.push(facts); changed = true; continue; }
      const key = `${st.mtime} ${st.ctime} ${st.size} ${st.ino}`, hit = old[f];
      if (hit && hit[0] === key && st.ctime < written - 2000) { keep[f] = hit; out.push(seen(f, hit[1])); continue; }
      try {
        const r: unknown = JSON.parse(h.read(f) ?? ""), l = t.get(r, "labels"), role = t.get(l, "role"), p = t.get(l, "project");
        facts = { bad: false, live: t.get(r, "archivedAt") == null, role: typeof role === "string" ? role : "", project: p == null ? "" : t.S(p),
          mission: t.S(t.get(l, "mission")), id7: t.sl(t.str(t.get(r, "id")), 0, 7) ?? "", gen: typeof t.get(l, "gen") === "number" ? String(t.get(l, "gen")) : t.str(t.get(l, "gen")), created: t.str(t.get(r, "createdAt")) };
      } catch { /* bad stays true */ }
      out.push(seen(f, facts));
      changed = true;
      keep[f] = [key, facts];
    }
    if (changed || Object.keys(old).length !== Object.keys(keep).length) h.replace(cf, JSON.stringify({ v: 4, files: keep }));
    return out;
  },
});

/** The doers of a mission that count for doer-cap: agents of this host's Paseo labelled role=doer and the mission, not
 *  archived, not closed; each with its id and when it was made. */
/** The open leads of a mission here (both daemons while both run), by their records: labelled role=lead and the mission (what mission status reads
 *  for LEAD), not archived, not closed. who.ts counts a lead with no tag as born when it is the only one. The same as
 *  server/core/ctx.ts missionLeads. */
export const missionLeads = operation({
  label: "ctx.missionLeads",
  depends: { host: host.required, agentIndex, liveAgentFiles, text },
  run: ({ host, agentIndex, liveAgentFiles, text: t }, { input: m }: { input: { p: string; s: string } }): string[] => {
    const out = new Set<string>();
    for (const x of agentIndex.run().filter((a) => a.live && a.role === "lead" && a.project === m.p && a.mission === m.s)) {
      for (const f of liveAgentFiles.run({ input: { start: x.id7, end: ".json" } })) {
        let r: unknown = null;
        try { r = JSON.parse(host.get().read(f) ?? ""); } catch { /* no lead */ }
        const l = t.get(r, "labels"), ours = t.get(l, "role") === "lead" && t.str(t.get(l, "project")) === m.p && t.str(t.get(l, "mission")) === m.s;
        if (ours && t.get(r, "archivedAt") == null && t.get(r, "lastStatus") !== "closed") out.add(t.str(t.get(r, "id")));
      }
    }
    return [...out];
  },
});

export const missionDoers = operation({
  label: "ctx.missionDoers",
  depends: { host: host.required, agentIndex, liveAgentFiles, text },
  run: ({ host, agentIndex, liveAgentFiles, text: t }, { input: m }: { input: { p: string; s: string; named: readonly string[] } }): { id: string; created: string }[] => {
    const ours = (r: unknown): boolean => {
      const l = t.get(r, "labels"), mine = t.get(l, "role") === "doer" && t.str(t.get(l, "project")) === m.p && t.str(t.get(l, "mission")) === m.s;
      // a birth tag that names another mission wins over the labels (mission doer start's liveDoers reads it so)
      const born = t.get(t.get(t.get(r, "metadata"), "mission"), "key") ?? `${m.p}/${m.s}`;
      // not archived; one at rest (Paseo says closed when its turn ended) counts: doer stop archives. With a place by its tag or by
      // named, the ids of the page's Doer: line: labels alone take none (shared/crew.ts placedDoer)
      return mine && born === `${m.p}/${m.s}` && t.get(r, "archivedAt") == null && placedDoer({ id: t.str(t.get(r, "id")), metadata: { mission: t.get(t.get(r, "metadata"), "mission") } }, `${m.p}/${m.s}`, m.named);
    };
    // the records of the daemons that run, as server/core reads them; a file that is no JSON is no doer and hides none
    const out = new Map<string, string>();
    for (const x of agentIndex.run().filter((a) => a.live && a.role === "doer" && a.project === m.p && a.mission === m.s)) {
      for (const f of liveAgentFiles.run({ input: { start: x.id7, end: ".json" } })) {
        let r: unknown = null;
        try { r = JSON.parse(host.get().read(f) ?? ""); } catch { /* no doer */ }
        if (ours(r)) out.set(t.str(t.get(r, "id")), doerSince({ createdAt: t.str(t.get(r, "createdAt")), metadata: { mission: t.get(t.get(r, "metadata"), "mission") } }));
      }
    }
    return [...out].map(([id, created]) => ({ id, created }));
  },
});

/** doer-cap at the write gate: "" when this doer may write to m, else the line that refuses it. The page is read from
 *  m.hd, or, when the command gave none (a reporter's news and card), where split puts it. */
export const doerGate = operation({
  label: "ctx.doerGate",
  depends: { cfg, host: host.required, missionDoers, doerCap, pageText },
  run: (d, { input }: { input: { m: { p: string; s: string; hd?: string }; key: string; me: string } }): string => {
    const { m } = input;
    const hd = m.hd ?? (m.s === "reporter" ? `${d.cfg.ledgerDir}/_reporter/${m.p}` : d.cfg.projects[m.p] ?? "");
    const remote = remoteSlots(d.host.get().read(d.cfg.ledgerDir + "/.doer-tokens.json", true), input.key);
    const page = d.pageText.run({ input: { hd, s: m.s } }), named = pageIds(page), doers = d.missionDoers.run({ input: { p: m.p, s: m.s, named } });
    // a doer by its labels alone has no place, so none of the cap's either: who.ts refuses it. News and card ask nobody else
    if (!doers.some(a => a.id === input.me) && !named.some(id => id !== "" && input.me.startsWith(id))) return m.s === "reporter" ? placeSays([], input.me, input.key) : "";
    if (!remote.length && !doers.some(a => a.id === input.me)) return pageOnlyCap(doers, page, input.me);
    return mixedCap(doers, remote, page, input.me) ?? d.doerCap.run({ input: { key: input.key, doers, me: input.me, page, startReason: startReason(d.host.get().launchStore, d.cfg.ledgerDir, m, input.me) } });
  },
});

/** The mission of the calling agent: its own labels, or those of its parent lead. "" for none. */
export const callerMission = operation({
  label: "ctx.callerMission",
  depends: { caller, agentRecords, text },
  run: ({ caller, agentRecords, text: t }): string => {
    // a lead on another host: its token named its mission (server/lead-mcp.ts); no agent file of it is here
    if (caller.remote) return caller.remote.mission;
    const missionOf = (r: unknown): string => { const l = t.get(r, "labels"); return r ? `${t.str(t.get(l, "project"))}/${t.str(t.get(l, "mission"))}` : ""; };
    const all = agentRecords.run({ input: { id: caller.agentId, exact: true } }), r = all[0] ?? null;
    // two records for one id: the bash CLI gets two lines and lets no write through. The same here.
    if (all.length > 1) return all.map(missionOf).join("\n");
    let m = missionOf(r);
    if (m === "/" || m === "") {
      const pid = t.str(t.get(t.get(r, "labels"), "paseo.parent-agent-id"));
      if (pid) m = missionOf(agentRecords.run({ input: { id: pid, exact: true } })[0] ?? null);
    }
    return m;
  },
});

/** An agent writes only to the ledger of its own mission; a doer of it only as one of its first two (doer-cap). */
export const scope = operation({
  label: "ctx.scope",
  depends: { caller, callerMission, agentRecords, doerGate, text },
  run: (d, { input: m }: { input: { p: string; s: string; hd?: string } }): void => {
    const { caller } = d;
    if (!caller.agentId) return;
    const mine = d.callerMission.run();
    if (mine !== `${m.p}/${m.s}`) throw new Die(`this ledger is ${m.p}/${m.s}. Your mission is ${mine || "none"}. Do not take its work. Ask its lead: mission send ${m.p}/${m.s} "..."`);
    // a doer here (a far one goes by its lead's token, and its record is on its host): at most 3, additional doers with reasons
    const me = d.agentRecords.run({ input: { id: caller.agentId, exact: true } })[0];
    if (caller.remote || d.text.get(d.text.get(me, "labels"), "role") !== "doer") return;
    const says = d.doerGate.run({ input: { m, key: mine, me: caller.agentId } });
    if (says !== "") throw new Die(says);
  },
});
