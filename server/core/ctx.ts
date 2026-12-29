import { launchStore } from "./launch-store.ts";
import { placedDoer, placeSays, startReasons } from "../../shared/crew.ts";
import { doerSince, pageIds, pageOnlyCap, mixedCap, remoteSlots } from "../../shared/doer-slots.ts";
// What a command needs from the outside: the config, the clock, who calls, how to run a check, how to reach Paseo.
import { farTrees } from "../../shared/far-lead.ts";
import type { Names } from "../../shared/names.ts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { collate } from "./jq.ts";
import { readLedger } from "./ledger.ts";
import { doerCapSays, pageText } from "./pair.ts";
import type { PaseoPort } from "./port.ts";

/** A command stops with a message, as "die" does in the bash CLI: "mission: <text>" on stderr, exit 1. */
export class Die extends Error {
  code: number;
  /** ends with no word, as bash does when set -e stops it */
  silent: boolean;
  constructor(message: string, code = 1, silent = false) { super(message); this.code = code; this.silent = silent; }
}
export const die = (message: string): never => { throw new Die(message); };
/** The bash CLI stops here with no word (set -e and pipefail on a failed read). Kept, so the behavior is the same. */
export const quit = (): never => { throw new Die("", 1, true); };

export interface Ctx {
  cfg: Config;
  /** the folder the command runs in ($PWD of the caller) */
  cwd: string;
  /** PASEO_AGENT_ID of the caller, or "" for a person at a shell */
  agentId: string;
  /** Trusted binding from home for a lead whose agent record lives on another host. */
  linkedMission?: string;
  /** names.json as this command read and checked it once (rename); the road shows a name from it, not from a new read */
  names?: Names;
  /** false: no real terminal, so a caller with no agent id reads only (roles-build); unset: code in this process */
  tty?: boolean;
  /** a far doer's call on its lead's token (x-mission-doer): a doer, not the lead */
  farDoer?: boolean;
  /** its host says that far agent is the reviewer (x-mission-role): it only narrows it to the reviewer's rules */
  farReviewer?: boolean;
  /** the id of the mission's lead when it runs on another host (its token is in the lead tokens file here), else null;
   *  unset: none */
  farLeadOf?(mission: string): string | null;
  /** which first doer requests the live controller of this machine starts (server/lead-state.ts); 0: surely none; undefined, or unset:
   *  not known, so nothing that needs its absence goes */
  controllerVersion?(): number | undefined | Promise<number | undefined>;
  /** TASK_ACTOR, or "" */
  taskActor: string;
  now(): number;
  /** one line (or one block) of output */
  w(text: string): void;
  /** one line for stderr: what the paseo CLI says there when the bash CLI calls it */
  e(text: string): void;
  /** runs a check in a folder, as: cd <dir> && timeout <seconds> bash -c <cmd>, with stdin closed. rc 124 = timeout */
  check(dir: string, cmd: string, seconds: string): Promise<{ rc: number; out: string }>;
  /** the provider of the calling agent as its daemon says it, when it is one for doers only (config doerOnly): its checks run in the box */
  boxed?: string;
  paseo(): Promise<PaseoPort>;
  /** a command that the app runs (src/mission), with this caller and its output here; gives its exit code (server/send-app.ts) */
  app?(argv: string[]): Promise<number>;
}

/** dir: where the mission works (its worktree, when it has one, else the project folder); hd: where its handoff is;
 *  wt: its worktree ("" or none: it works in the project folder). */
export interface Mission { p: string; s: string; dir: string; hd: string; wt?: string; br?: string }
export const lfile = (c: { cfg: Pick<Config, "ledgerDir"> }, m: { p: string; s: string }): string => join(c.cfg.ledgerDir, m.p, m.s + ".jsonl");
export const title = (m: Mission): string => `m: ${m.p}/${m.s}`;
export const hfile = (m: Mission): string => (m.s === "reporter" ? `${m.hd}/docs/handoff/${m.s}.md` : `docs/handoff/${m.s}.md`);
const isFile = (f: string): boolean => existsSync(f);

/** The folders of a ledger folder, in the order a bash glob gives them. */
export function globDirs(dir: string): string[] {
  try { return readdirSync(dir, { withFileTypes: true }).filter((d) => !d.name.startsWith(".")).map((d) => d.name).sort(collate); } catch { return []; }
}
/** The <slug> of each <slug>.jsonl in a folder, in glob order. */
export function globLedgers(dir: string): string[] {
  try { return readdirSync(dir).filter((n) => n.endsWith(".jsonl") && !n.startsWith(".")).sort(collate).map((n) => n.slice(0, -6)); } catch { return []; }
}

/** <project>/<slug> -> the mission. A slug belongs to one project only. */
export function split(c: Ctx, key: string | undefined): Mission {
  if (!key || !key.includes("/")) die("use <project>/<slug>, such as create/film-to-markets");
  const i = key!.indexOf("/"), p = key!.slice(0, i), s = key!.slice(i + 1), dir = c.cfg.projects[p] ?? "";
  if (!dir) die(`unknown project: ${p}`);
  const m: Mission = { p, s, dir, hd: s === "reporter" ? join(c.cfg.ledgerDir, "_reporter", p) : dir };
  if (s === "reporter" || isFile(lfile(c, m)) || isFile(`${dir}/docs/handoff/${s}.md`)) return inWorktree(c, m);
  let q = "";
  for (const d of globDirs(c.cfg.ledgerDir)) if (isFile(join(c.cfg.ledgerDir, d, s + ".jsonl"))) q = d;
  for (const [name, d] of Object.entries(c.cfg.projects)) if (isFile(`${d}/docs/handoff/${s}.md`)) q = name;
  if (q && q !== p) die(`${s} is a mission of ${q}, not ${p}. Use: ${q}/${s}`);
  return inWorktree(c, m);
}

/** The worktree the ledger names for a mission: the last "worktree: <dir> on <branch>" step, unless a "worktree gone:"
 *  step came after it, and its branch. dir "" for none (create's spec T1502, MT1). Read in every project: mission new
 *  makes a worktree in any git project, not only in one with worktrees in the config (new-new). */
export function worktreeOf(c: { cfg: Pick<Config, "ledgerDir"> }, m: { p: string; s: string }): { dir: string; br: string } {
  const none = { dir: "", br: "" };
  if (m.s === "reporter") return none;
  let text = "";
  try { text = readFileSync(lfile(c, m), "utf8"); } catch { return none; }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i] ?? "";
    if (!l.includes('"worktree')) continue;
    let x: Record<string, unknown>;
    try { x = JSON.parse(l); } catch { continue; }
    if (x.kind !== "step" || x.stream !== "-" || typeof x.text !== "string") continue;
    if (x.text.startsWith("worktree gone: ")) return none;
    const hit = /^worktree: (.+) on (\S+)$/.exec(x.text);
    if (hit) return { dir: hit[1] ?? "", br: hit[2] ?? "" };
  }
  return none;
}
/** The page the road sees, including when the lead works in a worktree. */
export function pageHands(cfg: Pick<Config, "ledgerDir" | "projects">, p: string, s: string): string[] {
  if (![p, s].every(x => /^[a-z0-9][a-z0-9._-]*$/.test(x)) || !cfg.projects[p]) return [];
  const { dir } = worktreeOf({ cfg }, { p, s });
  return pageIds(pageText({ hd: dir && isFile(dir) ? dir : cfg.projects[p], s })).filter(Boolean);
}
/** The worktree mission worktree made for the next lead of a mission (MT7): the dir of the last "worktree made: <dir> on
 *  <branch>; ..." step. "" for none. The mission works there only once a start takes it. */
export function worktreeMade(c: Ctx, m: { p: string; s: string }): string {
  if (m.s === "reporter") return "";
  let text = "";
  try { text = readFileSync(lfile(c, m), "utf8"); } catch { return ""; }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i] ?? "";
    if (!l.includes('"worktree made: ')) continue;
    try { const x = JSON.parse(l); const hit = x.kind === "step" && x.stream === "-" && typeof x.text === "string" ? /^worktree made: (.+) on \S+; /.exec(x.text) : null; if (hit) return hit[1] ?? ""; } catch { /* not JSON */ }
  }
  return "";
}
/** Where a mission's ledger says it works: "main" after a "checkout: main" step (mission new --main), "worktree" after a
 *  worktree step (made, taken or gone); the last one wins. "" when it says neither, as each mission before new-new. */
export function checkoutOf(c: Ctx, m: { p: string; s: string }): "main" | "worktree" | "" {
  let text = "";
  try { text = readFileSync(lfile(c, m), "utf8"); } catch { return ""; }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i] ?? "";
    if (!l.includes('"checkout: main"') && !l.includes('"worktree')) continue;
    let x: Record<string, unknown>;
    try { x = JSON.parse(l); } catch { continue; }
    if (x.kind !== "step" || x.stream !== "-" || typeof x.text !== "string") continue;
    if (x.text === "checkout: main") return "main";
    if (/^worktree( made| gone)?: /.test(x.text)) return "worktree";
  }
  return "";
}
/** The setup of a mission's worktree, or null when it works in the project folder. Its ledger decides first (a mission
 *  stays where it started, and one that worked in a worktree on a host gets one here), then the config. The reporter works in
 *  its own folder. */
export function worktreeSetup(c: Ctx, m: { p: string; s: string }): { setup: string } | null {
  if (m.s === "reporter") return null;
  const at = checkoutOf(c, m);
  if (at === "main") return null;
  return c.cfg.worktrees?.[m.p] ?? (at === "worktree" || farTrees(readLedger(lfile(c, m))).length > 0 ? { setup: "" } : null);
}
/** The mission as it works now: in its worktree while that is there (its own page and handoff too: MT3). */
function inWorktree(c: Ctx, m: Mission): Mission {
  const { dir: wt, br } = worktreeOf(c, m);
  return wt !== "" && isFile(wt) ? { ...m, dir: wt, hd: wt, wt, br } : m;
}

export const actor = (c: Ctx): string => (c.agentId ? `paseo-${c.agentId.slice(0, 7)}` : c.taskActor || "human");

// The agent files that the glob $HOME/.paseo/agents/<folder>/<name> finds, in the order of the glob: the whole path in
// the locale order, no hidden folder. keep picks the file names. While the other daemon runs (cfg.otherHome), its agents
// folder too, as src/mission/ctx.ts agentFiles reads it: a doer of that daemon has its record there.
export function agentFiles(cfg: Config, keep: (name: string) => boolean): string[] {
  const out: string[] = [];
  for (const root of [cfg.paseoHome, ...(cfg.otherHome ? [cfg.otherHome] : [])].map((h) => join(h, "agents"))) {
    let dirs: string[] = [];
    try { dirs = readdirSync(root).filter((d) => !d.startsWith(".")); } catch { continue; }
    for (const d of dirs) { try { for (const n of readdirSync(join(root, d))) if (!n.startsWith(".") && keep(n)) out.push(join(root, d, n)); } catch { /* not a folder */ } }
  }
  return out.sort(collate);
}
/** The records Paseo keeps of an agent on disk (labels, session). There is one, as a rule. */
export function agentRecords(cfg: Config, id: string): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  for (const f of agentFiles(cfg, (n) => n === id + ".json")) { try { out.push(JSON.parse(readFileSync(f, "utf8"))); } catch { /* a record that is not JSON counts as none */ } }
  return out;
}
export const agentRecord = (cfg: Config, id: string): Record<string, any> | null => agentRecords(cfg, id)[0] ?? null;
const missionOf = (r: Record<string, any> | null): string => (r ? `${r.labels?.project ?? ""}/${r.labels?.mission ?? ""}` : "");
/** The mission of the calling agent: its own labels, or those of its parent lead. */
export function callerMission(c: Ctx): string {
  if (c.linkedMission !== undefined) return c.linkedMission;
  const all = agentRecords(c.cfg, c.agentId), r = all[0] ?? null;
  // two records for one id: the bash CLI gets two lines and lets no write through. The same here.
  if (all.length > 1) return all.map(missionOf).join("\n");
  let m = missionOf(r);
  if (m === "/" || m === "") {
    const pid: string = r?.labels?.["paseo.parent-agent-id"] ?? "";
    if (pid) m = missionOf(agentRecord(c.cfg, pid));
  }
  return m;
}
/** The doers of a mission that count for doer-cap: agents of this host's Paseo labelled role=doer and the mission that Mission gave
 *  a place (shared/crew.ts placedDoer: the birth tag, or named, the ids of the page's Doer: line), not archived (one at rest counts: Paseo says closed when its turn ended; doer stop archives); each with its id and when it was made. */
export function missionDoers(cfg: Config, m: { p: string; s: string }, named: readonly string[]): { id: string; created: string }[] {
  const out = new Map<string, string>();
  for (const f of agentFiles(cfg, (n) => n.endsWith(".json"))) {
    let r: Record<string, any> | null = null;
    try { const raw = readFileSync(f, "utf8"); if (raw.includes('"doer"')) r = JSON.parse(raw); } catch { /* none */ }
    const l = r?.labels ?? {};
    // a birth tag that names another mission wins over the labels (mission doer start's liveDoers reads it so)
    if (r && l.role === "doer" && l.project === m.p && l.mission === m.s && (r.metadata?.mission?.key ?? `${m.p}/${m.s}`) === `${m.p}/${m.s}` && r.archivedAt == null && placedDoer({ id: String(r.id ?? ""), metadata: r.metadata }, `${m.p}/${m.s}`, named)) out.set(String(r.id ?? ""), doerSince({ createdAt: String(r.createdAt ?? ""), metadata: r.metadata }));
  }
  return [...out].map(([id, created]) => ({ id, created }));
}

/** The open leads of a mission here, by their records: labelled role=lead and the mission (what mission status reads
 *  for LEAD), not archived, not closed. who.ts counts a lead with no tag as born when it is the only one. The same as
 *  src/mission/ctx.ts missionLeads. */
export function missionLeads(cfg: Config, m: { p: string; s: string }): string[] {
  const out = new Set<string>();
  for (const f of agentFiles(cfg, (n) => n.endsWith(".json"))) {
    let r: Record<string, any> | null = null;
    // every record is parsed: a role written with a JSON escape is still "lead" (codex 12-22)
    try { r = JSON.parse(readFileSync(f, "utf8")); } catch { /* none */ }
    const l = r?.labels ?? {};
    if (r && l.role === "lead" && l.project === m.p && l.mission === m.s && r.archivedAt == null && r.lastStatus !== "closed") out.add(String(r.id ?? ""));
  }
  return [...out];
}

/** An agent writes only to the ledger of its own mission; a doer of it only as one of its first three (doer-cap). */
export function reserved(dir: string, key: string) {
  try { return remoteSlots(readFileSync(join(dir, ".doer-tokens.json"),"utf8"), key); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
}

export function scope(c: Ctx, m: { p: string; s: string; hd?: string }): void {
  if (!c.agentId) return;
  const mine = callerMission(c);
  if (mine !== `${m.p}/${m.s}`) die(`this ledger is ${m.p}/${m.s}. Your mission is ${mine || "none"}. Do not take its work. Ask its lead: mission send ${m.p}/${m.s} "..."`);
  // a doer here (a far one goes by its lead's token, and its record is on its host): at most MAX_DOERS (shared/doer-slots.ts), additional doers with reasons
  if (c.linkedMission !== undefined || agentRecord(c.cfg, c.agentId)?.labels?.role !== "doer") return;
  localCap(c, m, mine);
}

export function localCap(c: Ctx, m: {p:string; s:string; hd?:string}, mine: string) {
  const hd = m.hd ?? (m.s === "reporter" ? join(c.cfg.ledgerDir, "_reporter", m.p) : c.cfg.projects[m.p] ?? "");
  const remote = reserved(c.cfg.ledgerDir, mine);
  const page = pageText({ hd, s: m.s }), named = pageIds(page), doers = missionDoers(c.cfg, m, named);
  // a doer by its labels alone has no place, so none of the cap's either: who.ts refuses it. News and card ask nobody else
  if (!doers.some(a => a.id === c.agentId) && !named.some(id => id !== "" && c.agentId.startsWith(id))) { if (m.s === "reporter") die(placeSays([], c.agentId, mine)); return; }
  if (!remote.length && !doers.some(a => a.id === c.agentId)) {
    const refusal = pageOnlyCap(doers,page,c.agentId);
    if (refusal) die(refusal);
    return;
  }
  const says = mixedCap(doers, remote, page, c.agentId) ?? doerCapSays({ key: mine, doers, me: c.agentId, page, startReasons: startReasons(launchStore, c.cfg.ledgerDir, m) });
  if (says !== "") die(says);
}
