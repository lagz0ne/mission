// The lead hooks: what a lead is told when its turn ends while a leg of its road is ready (the hold of the goal loop),
// when it ends with a report that has no road while its road changed, and when its context was compacted. The plugin and the hooks of Claude
// Code both use the road nudge, so both say the same; the hold is the Stop hook's alone (Paseo cannot hold a turn back).
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { HIDDEN_PREFIX } from "../../shared/hidden-lines.ts";
import { DOER_ROLE } from "../../shared/doer-brief.ts";
import { markOf, minuteOf, newRoad, printsAt, printsFile, type Road, takeLine } from "../../shared/road-mark.ts";
import type { Config } from "./config.ts";
import { agentFiles, agentRecords } from "./ctx.ts";
import { S } from "./jq.ts";
import { type Leg, type Line, legs, lstate, namedFor, readLedger, wordFor } from "./ledger.ts";
import { putWhole, textAt } from "./road-print.ts";
import { leadOf as bornLead, ownerOf, soleLead } from "./who.ts";

export interface Lead { project: string; mission: string }
/** The mission of a lead, from the labels of its agent; null for each other agent. */
export function leadOf(labels: Record<string, unknown> | null | undefined): Lead | null {
  const L = labels ?? {};
  return L.role === "lead" && typeof L.project === "string" && L.project !== "" && typeof L.mission === "string" && L.mission !== "" ? { project: L.project, mission: L.mission } : null;
}

/** The mission of a doer, from the labels of its agent (role=doer, as mission doer start sets them); null for each
 *  other agent. */
export function doerOf(labels: Record<string, unknown> | null | undefined): Lead | null {
  const L = labels ?? {};
  return L.role === "doer" && typeof L.project === "string" && L.project !== "" && typeof L.mission === "string" && L.mission !== "" ? { project: L.project, mission: L.mission } : null;
}

/** The word after "WAITING:" on the last line of the text a turn ended with, as written; null when it ends with no such line. */
function waitsOn(lastMessage: string): string | null {
  const end = String(lastMessage || "").trim().split("\n").filter((x) => x.trim()).pop() || "";
  return /^\W*WAITING:\s*(human|jobs|workers)/i.exec(end)?.[1] ?? null;
}

/** What the hold and the road nudge need of the text a turn ended with: its end word as written (null: none), and
 *  whether it shows a road or a board. A lead on another host sends only these to home, never the text
 *  (docs/research/mediator-2/far-hold.md). shown: the time of the road it shows whole, as its header says it
 *  (MM-DD HH:MM). alone: the text is the end line and nothing else. worker: a doer or worker of the mission runs where
 *  that lead runs. session: the session of the provider, when the hook knows it. again: the turn was sent back once: it is
 *  only read, not judged. */
export interface TurnFacts { end: string | null; road: boolean; board: boolean; shown?: string; alone?: boolean; worker?: boolean; session?: string; again?: boolean }
const ROAD_HEAD = /^(.*) · road · (\d\d-\d\d \d\d:\d\d) UTC\W*$/;
/** The facts of a text for the lead of this mission (key). A road counts only by a header line that names the mission, as
 *  mission road prints it: "<key> · road · <time> UTC", or "<name> (<key>) · road ·" for one with a name people see. It
 *  is shown whole when its last leg line (◎) comes before another header. A reporter has no road: for it any road counts.
 *  The shim on another host reads a text the same way (server/lead-shim.ts factsIn). */
export function turnFacts(lastMessage: string, key: string): TurnFacts {
  const msg = String(lastMessage || "").replace(HIDDEN_PREFIX, ""), lines = msg.split("\n"), end = waitsOn(msg);
  let road = key.endsWith("/reporter") && msg.includes("· road ·"), shown = "", open = "";
  for (const line of lines) {
    const head = ROAD_HEAD.exec(line), name = (head?.[1] ?? "").replace(/^[^\p{L}\p{N}]+/u, "");
    if (head) open = name === key || name.endsWith(` (${key})`) ? head[2] ?? "" : "";
    if (open === "") continue;
    road = true;
    if (/^\W*◎/.test(line)) { shown = open; open = ""; }
  }
  return { end, road, board: msg.includes("· board ·"), ...(shown !== "" ? { shown } : {}), ...(end !== null && lines.filter((x) => x.trim() !== "").length === 1 ? { alone: true } : {}) };
}
/** Facts that came from another host, as home takes them: an end word that is no WAITING word counts as none. */
export function factsOf(x: unknown): TurnFacts {
  const o = x !== null && typeof x === "object" ? (x as Record<string, unknown>) : {};
  const end = typeof o.end === "string" && /^(human|jobs|workers)$/i.test(o.end) ? o.end : null;
  const session = sessionOf(o.session), shown = typeof o.shown === "string" && /^\d\d-\d\d \d\d:\d\d$/.test(o.shown) ? o.shown : "";
  return { end, road: o.road === true, board: o.board === true, ...(shown !== "" ? { shown } : {}), ...(o.alone === true ? { alone: true } : {}), worker: o.worker === true, ...(session !== "" ? { session } : {}), ...(o.again === true ? { again: true } : {}) };
}
const sessionOf = (x: unknown): string => (typeof x === "string" && /^[\w.-]{1,80}$/.test(x) ? x : "");

/** The legs of a mission as the last lines of its ledger leave them (shared/road-mark.ts takeLine). A leg line of the bash
 *  CLI has no waits: such a leg waits on nothing. No ledger: no legs. words: the human's words on the legs too. */
const LEG_LINE = /"kind"\s*:\s*"leg"/, HUMAN_NOTE = /"text"\s*:\s*"human:/i;
function roadOf(cfg: Config, L: Lead, words: boolean): Road {
  const road = newRoad();
  for (const x of (textAt(join(cfg.ledgerDir, L.project, L.mission + ".jsonl")) ?? "").split("\n")) {
    // most lines are neither a leg line nor the human's word: only a line that may be one is parsed (with or without
    // spaces after its colons)
    if (!LEG_LINE.test(x) && !(words && HUMAN_NOTE.test(x))) continue;
    try { takeLine(road, JSON.parse(x)); } catch { /* a line that is not JSON */ }
  }
  return road;
}

/** A small file for each agent under ~/.cache/lead-budget; "" for an id that is no agent id. */
const leadFile = (cfg: Config, dir: string, agentId: string): string => (/^[A-Za-z0-9-]{1,80}$/.test(agentId) ? join(cfg.home, ".cache", "lead-budget", dir, agentId + ".json") : "");
/** What the chat of a lead showed last of its road: one small file for each agent, written at the end of a turn that
 *  shows the road. It holds a hash of what each leg said then. */
interface Shown { key: string; road: string; session: string }
const shownFile = (cfg: Config, agentId: string): string => leadFile(cfg, "road-shown", agentId);
function lastShown(cfg: Config, agentId: string): Shown | null {
  try { const x = JSON.parse(readFileSync(shownFile(cfg, agentId), "utf8")); return typeof x?.key === "string" && typeof x.road === "string" ? { key: x.key, road: x.road, session: sessionOf(x.session) } : null; } catch { return null; }
}
/** How long a leg line can wait for the lock of the road after it took its time, in ms (ledger-cmds.ts). */
const LOCK_WAIT = 20_000;
/** The mark of the road a turn showed, as the ledger was when it was printed; null when that is not known. The print
 *  itself kept it (road-print.ts): its header names the minute. Two prints of one minute that differ: not known which one.
 *  No print kept (another agent printed it, or a build from before this did): the ledger as it is now, unless a leg line or
 *  a word of the human came in that minute or later, or so short before it that it could still wait for the road's lock. */
function markShown(cfg: Config, key: string, shown: string, agentId: string, now: number, road: () => Road): string | null {
  const at = minuteOf(shown, now);
  if (at === null) return null;
  const prints = printsAt(textAt(printsFile(cfg.home, agentId)), key, at);
  return prints.length > 0 ? (prints.length === 1 ? prints[0]?.mark ?? null : null) : road().last >= at - LOCK_WAIT ? null : markOf(road(), createHash);
}
/** What is known of the turn before this one. end: when it ended, in ms, as the one that sends the nudge saw it; null
 *  when it saw none, or one that lies ahead (the clock went back). shown: the time of the print it showed, or of the last
 *  one a turn before it showed. */
interface Before { end: number | null; shown: number | null }
/** The one print of the road a turn shows; undefined when it is not known, or two prints of its minute differ. */
function printOf(cfg: Config, key: string, facts: TurnFacts, agentId: string, now: number): { t: number; mark: string } | undefined {
  const at = facts.shown === undefined ? null : minuteOf(facts.shown, now);
  const prints = at === null ? [] : printsAt(textAt(printsFile(cfg.home, agentId)), key, at);
  return prints.length === 1 ? prints[0] : undefined;
}
/** The turn before this one; it keeps this one for the next: "<end> <the print it showed>". The Stop hook that only holds
 *  (--hold-only) does not: it sees the same end as the plugin, just before. So the print is kept here and not with the mark
 *  of keepShown, which that hook writes too: the plugin would take the road of this turn for one of the turn before. */
function turnBefore(cfg: Config, L: Lead, facts: TurnFacts, agentId: string, now: () => number): Before {
  const file = leadFile(cfg, "turn-ended", agentId);
  if (L.mission === "reporter" || file === "") return { end: null, shown: null };
  const [end, was] = (textAt(file) ?? "").split(" ").map((x) => Number.parseInt(x, 10) || null), shown = was ?? null;
  const print = printOf(cfg, `${L.project}/${L.mission}`, facts, agentId, now())?.t ?? shown;
  try { putWhole(file, `${now()}${print === null ? "" : ` ${print}`}\n`); } catch { /* no end known: a road counts as one of its own turn */ }
  return { end: end == null || end > now() ? null : end, shown };
}
/** How much later than it was the end of a turn can be seen, in ms: Paseo can stand still, and a far lead's stop comes home. */
const END_LATE = 60_000;
/** Does a turn show an old road: a print of an earlier turn, and the road says something else now. Only a print that is
 *  known tells it. It is of an earlier turn when one showed it, or when it was made more than END_LATE before the end of
 *  the turn before. A road printed in this turn is good, also when a leg changed after it, by whoever: the lead cannot
 *  know that, each new print could be late again, and the next quiet turn is asked for the road. */
function oldRoad(cfg: Config, key: string, facts: TurnFacts, agentId: string, before: Before, now: () => number, road: () => Road): boolean {
  const p = printOf(cfg, key, facts, agentId, now());
  return p !== undefined && (p.t === before.shown || (before.end !== null && p.t < before.end - END_LATE)) && p.mark !== markOf(road(), createHash);
}
/** Keeps the road a turn showed; one whose words are not known leaves no record. A new session of the agent showed none
 *  yet: the record of the one before it goes. A compaction keeps the session, so its record stays. The plugin knows no
 *  session: it keeps the one of the Stop hook. A reporter shows a board, and has no record. */
function keepShown(cfg: Config, L: Lead, facts: TurnFacts, agentId: string, now: () => number, road: () => Road): void {
  const file = shownFile(cfg, agentId), key = `${L.project}/${L.mission}`;
  if (L.mission === "reporter" || file === "") return;
  const was = lastShown(cfg, agentId), session = facts.session ?? was?.session ?? "";
  try {
    if (facts.shown !== undefined) {
      const mark = markShown(cfg, key, facts.shown, agentId, now(), road);
      if (mark === null) rmSync(file, { force: true });
      else putWhole(file, JSON.stringify({ key, road: mark, session }));
    } else if (was !== null && was.session !== session) rmSync(file, { force: true });
  } catch { /* no record: the next report is asked for its road */ }
}
/** The road of a mission, read once for all that one turn end asks of it. */
function roadOnce(cfg: Config, L: Lead, facts: TurnFacts): () => Road {
  let got: Road | undefined;
  // the human's words count only for a turn that shows a road or reports: the others read the leg lines alone
  return () => (got ??= roadOf(cfg, L, facts.end !== null || facts.shown !== undefined));
}

/** Does a doer or a worker of this mission run now: an agent with the label role=doer (docs/research/mediator-2/doer.md)
 *  or role=worker (worker.md), and this project and mission, running, by the record Paseo keeps of it on disk in one of the homes.
 *  Only a home whose daemon runs counts (live): a daemon that stopped leaves records that say "running" for good. */
function workerRuns(cfg: Config, L: Lead, homes: readonly string[], live: (home: string) => boolean): boolean {
  for (const home of homes) if (live(home)) for (const f of agentFiles({ ...cfg, paseoHome: home, otherHome: "" }, (n) => n.endsWith(".json"))) {
    try {
      const text = readFileSync(f, "utf8");
      if (!text.includes('"worker"') && !text.includes('"doer"') && !text.includes('"reviewer"')) continue;
      const r = JSON.parse(text), l = r.labels ?? {};
      if ((l.role === "doer" || l.role === "reviewer" || l.role === "worker") && l.project === L.project && l.mission === L.mission && !r.archivedAt && (r.lastStatus === "running" || r.lastStatus === "initializing")) return true;
    } catch { /* a record that does not read is no worker */ }
  }
  return false;
}

/**
 * The hold of the goal loop (the human, 12-21: a mission, once given, runs on until its goal is met or it is retired).
 * A lead may end a turn only when nothing can move. A leg is ready when it is now or next and no leg it waits on is
 * ask, now or next. While a leg is ready, a turn end is held, unless a worker of the mission runs (the lead waits on
 * it). An ask lets the turn end only when each leg left waits on it: an ask beside a ready leg does not (the
 * cross-review, 12-21). Gives what to tell the lead, or null when the turn may end. A reporter has no road of its own.
 * Each hold is one line in ~/.cache/lead-budget/loop-hold.log; the log of the road nudge keeps its own count.
 */
export function loopHold(cfg: Config, L: Lead, lastMessage: string, agentId: string, homes: readonly string[] = [cfg.paseoHome], now: () => number = Date.now, live: (home: string) => boolean = () => true): string | null {
  const facts = turnFacts(lastMessage, `${L.project}/${L.mission}`);
  return holdOn(cfg, L, facts, agentId, homes, now, live, roadOnce(cfg, L, facts));
}
function holdOn(cfg: Config, L: Lead, facts: TurnFacts, agentId: string, homes: readonly string[], now: () => number, live: (home: string) => boolean, of: () => Road): string | null {
  if (L.mission === "reporter") return null;
  const road = of().legs, ids = Object.keys(road), open = (id: string): boolean => /^(ask|now|next)$/.test(road[id]?.state ?? "");
  const free = (state: string): string[] => ids.filter((id) => road[id].state === state && !road[id].waits.some(open));
  // the legs in work first: they are what the lead goes on with
  const ready = [...free("now"), ...free("next")];
  if (ready.length === 0) return null;
  const kind = facts.end?.toLowerCase() ?? "none", ps = `${L.project}/${L.mission}`;
  // the lead says a job runs (a shell job, CI, a worker): its word ends the turn, as the hold text promises. Holding it
  // made each such turn ~37 s longer and pushed reports later (speed.1, 12-21: 15 of 18 holds were WAITING: jobs).
  if (kind === "jobs" || kind === "workers") return null;
  // last, as it reads each record of the homes: most turn ends never get here. A lead on another host says whether
  // one runs there (its workers are in that host's Paseo).
  if (facts.worker === true || workerRuns(cfg, L, homes, live)) return null;
  try {
    const dir = join(cfg.home, ".cache", "lead-budget");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "loop-hold.log"), `${new Date(now()).toISOString()} ${String(agentId).slice(0, 7)} ${ps} ${kind} ready:${ready.join(",")}\n`);
  } catch { /* the log is not worth a failure */ }
  return `Go on. Ready on your road: ${ready.length > 4 ? `${ready.slice(0, 4).join(", ")} and ${ready.length - 4} more` : ready.join(", ")}. No doer of ${ps} runs. Review returned work or assign the next build to a registered Mission doer. If no doer is available or dispatch fails, record the blocker and ask for access. Never implement it yourself or substitute a session subagent. `
    + "A turn ends only when nothing can move: a leg is ask (WAITING: human - <the pin of the question, or its ask leg when no pin stands, your pick>), a job runs (WAITING: jobs - <what runs>), or each leg is done or cut (WAITING: human - retire). "
    + `A leg that waits on another leg: mission leg ${ps} <leg> next "<what>" --waits <leg>.`;
}

/**
 * The road nudge. A turn of a lead that ends with "WAITING: human|jobs" is a report to the human. It must show the
 * road (the output of "mission road", or the board for a reporter), and it must not say "jobs" while a leg waits on the
 * human. Gives what to tell the lead, or null when the report is good or the turn is no report.
 * A print of an earlier turn that says something else than the road now does not count as a road (oldRoad).
 * With nothing new the end line alone is enough (the rules, "Nothing new: only the end line."): that line, with no other
 * word, is good while nothing changed that the short road shows (road-mark.ts markOf) since the road this chat showed last. No record of a shown road counts as changed.
 * Each nudge is one line in ~/.cache/lead-budget/road-nudge.log, the file the bash hook wrote, so one count goes on.
 */
export function roadNudge(cfg: Config, L: Lead, lastMessage: string, agentId: string, now: () => number = Date.now): string | null {
  const facts = turnFacts(lastMessage, `${L.project}/${L.mission}`), road = roadOnce(cfg, L, facts);
  keepShown(cfg, L, facts, agentId, now, road);
  return nudgeOn(cfg, L, facts, agentId, now, road, turnBefore(cfg, L, facts, agentId, now));
}
/** A turn that a nudge started: it is not judged, but the road it shows counts as shown. */
export function roadSeen(cfg: Config, L: Lead, lastMessage: string, agentId: string, now: () => number = Date.now): void {
  const facts = turnFacts(lastMessage, `${L.project}/${L.mission}`);
  keepShown(cfg, L, facts, agentId, now, roadOnce(cfg, L, facts));
  turnBefore(cfg, L, facts, agentId, now);
}
function nudgeOn(cfg: Config, L: Lead, facts: TurnFacts, agentId: string, now: () => number, of: () => Road, before: Before | null): string | null {
  const word = facts.end;
  if (word === null) return null;
  const kind = word.toLowerCase(), ps = `${L.project}/${L.mission}`, road = of().legs;
  const hasRoad = Object.keys(road).length > 0, asks = Object.keys(road).filter((k) => road[k].state === "ask");
  // A reporter shows the board of its project, not a road, and has no questions of its own.
  const rep = L.mission === "reporter", was = facts.alone !== true || rep || !hasRoad ? null : lastShown(cfg, agentId), same = was !== null && was.key === ps && was.road === markOf(of(), createHash);
  const old = !rep && before !== null && oldRoad(cfg, ps, facts, agentId, before, now, of), noRoad = old || (!facts.road && !(rep && facts.board) && !same), hidden = !rep && kind !== "human" && asks.length > 0;
  if (!noRoad && !hidden) return null;
  try {
    const dir = join(cfg.home, ".cache", "lead-budget");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "road-nudge.log"), `${new Date(now()).toISOString()} ${String(agentId).slice(0, 7)} ${ps} ${kind} ${!hasRoad ? "no-road" : old ? "old-road-in-report" : noRoad ? "no-road-in-report" : "ok-road"}${hidden ? " ask-hidden:" + asks.join(",") : ""}\n`);
  } catch { /* the log is not worth a failure */ }
  const parts: string[] = [];
  if (!hasRoad) parts.push(`Your mission has no road yet. Write it from the mission page and plan, from the start to the end, in order: mission leg ${ps} <leg> done|now|next|ask "<what>".`);
  else if (old) parts.push(`Your report to the human shows an old print of the road: the road changed after it. Run: mission road ${ps}.`);
  else if (noRoad) parts.push(rep ? `Your report to the human has no board. Run: mission board ${L.project}.` : `Your report to the human has no road. Run: mission road ${ps}.`);
  if (hidden) parts.push(`Legs on your road wait on the human: ${asks.join(", ")}. Your end line says WAITING: ${word}, so the human does not see it. End with: WAITING: human - <the pin of the question, or its ask leg when no pin stands, your pick>, even while jobs run. A leg that does not wait on the human now: mission leg ${ps} <leg> next "<what>" [--after <leg>].`);
  // not the whole report again: the human has read its news; a second copy made each miss a doubled report (leg six,
  // the human's yes 12-08: 47 of them since 12-01 in road-nudge.log)
  parts.push(!hasRoad || noRoad
    ? `Then send only the output of ${rep ? `mission board ${L.project}` : `mission road ${ps}`}, in a code block, and the end line. Do not send the report again: the human has read the news.`
    : "Then send only the end line. Do not send the report again: the human has read the news.");
  return parts.join(" ");
}

/** The first record Paseo keeps of an agent names its mission, as the bash hook read it. */
const leadByRecord = (cfg: Config, agentId: string): Lead | null => leadOf(agentRecords(cfg, agentId)[0]?.labels);
/** The same over more than one home of Paseo: the first home that has a record of the agent names its mission. */
const leadIn = (cfg: Config, agentId: string, homes: readonly string[]): Lead | null => {
  for (const home of homes) { const all = agentRecords({ ...cfg, paseoHome: home, otherHome: "" }, agentId); if (all.length > 0) return leadOf(all[0].labels); }
  return null;
};

/** The mission whose held mail a prompt of this agent takes (quiet-mail): its one record, not archived, is a lead by
 *  birth, as who.ts counts one (level 2): mission start tagged it for the mission, or it is the mission's only open lead
 *  here and steered a leg of it. A label the agent set on itself takes no mail (codex round 1). Else null. */
export const mailLeadIn = (cfg: Config, agentId: string, homes: readonly string[]): Lead | null => {
  // every home at once: a lead of the other daemon makes an untagged one no sole lead (codex round 2)
  const c = { ...cfg, paseoHome: homes[0] ?? cfg.paseoHome, otherHome: homes[1] ?? "" }, all = agentRecords(c, agentId), r = all[0];
  const L = all.length === 1 && r !== undefined && r.archivedAt == null ? leadOf(r.labels) : null;
  if (r === undefined || L === null) return null;
  const m = { p: L.project, s: L.mission };
  return bornLead(r, `${m.p}/${m.s}`, soleLead({ cfg: c }, r, m)) ? L : null;
};

/** Is this agent a lead: on another host, by the token file its start put there (server/lead-shim.ts, a fixed folder
 *  under home); at home, by the record Paseo keeps of it. An id that is no agent id, or a record that does not read: no. */
export function isLeadAgent(cfg: Config, agentId: string, home: string): boolean {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(agentId)) return false;
  if (home !== "" && existsSync(join(home, ".local", "state", "mission", "leads", agentId + ".json"))) return true;
  try { return leadByRecord(cfg, agentId) !== null; } catch { return false; }
}

/** Does this agent work for a mission, so that an agent it starts needs a place from Mission (the crew door): its lead, a doer or
 *  a reviewer, by the birth tag that Mission writes, else by the labels. The project's chat (mission "reporter") is the
 *  human's, and so is what it starts. */
export function crewAgent(cfg: Config, agentId: string, home: string): boolean {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(agentId)) return false;
  if (home !== "" && existsSync(join(home, ".local", "state", "mission", "leads", agentId + ".json"))) return true;
  try {
    return agentRecords(cfg, agentId).some((r) => {
      const tag = r?.metadata?.mission, l = r?.labels ?? {}, key = typeof tag?.key === "string" ? tag.key : `${l.project ?? ""}/${l.mission ?? ""}`;
      const role = typeof tag?.key === "string" ? tag.role ?? "lead" : l.role;
      return /^[^/]+\/[^/]+$/.test(key) && !key.endsWith("/reporter") && ["lead", "doer", "reviewer"].includes(role);
    });
  } catch { return false; }
}

/**
 * The Stop hook of Claude Code: gets the event as JSON, gives the answer to print. "" lets the turn end.
 * more.homes: the homes of Paseo that hold the records of the lead and of its workers. The agents Mission starts in its
 * own daemon have theirs in that daemon's home, not in cfg.paseoHome (bin/mission-hook gives both).
 * more.live: does the daemon of a home run. The workers of a home whose daemon stopped do not count (bin/mission-hook
 * gives "running" of server/daemon-port.ts); the record of the lead is read in each home.
 * more.holdOnly: the hold alone, no road nudge ("mission-hook stop --hold-only", as mission-setup writes it where Paseo
 * loads the mission plugin: the plugin sends the road nudge after the turn, and a lead is not told twice).
 */
export function stopHook(cfg: Config, agentId: string, input: string, now: () => number = Date.now, more: { homes?: readonly string[]; live?: (home: string) => boolean; holdOnly?: boolean } = {}): string {
  let h: any;
  try { h = JSON.parse(input); } catch { return ""; }
  // agent_id: a helper inside the session, not the lead. stop_hook_active: this turn was sent back once already: only
  // the road it shows is kept.
  if (!h || h.agent_id || !agentId) return "";
  const all = [...new Set(more.homes ?? [cfg.paseoHome])], L = leadIn(cfg, agentId, all);
  if (!L) return "";
  const session = sessionOf(h.session_id), facts: TurnFacts = { ...turnFacts(h.last_assistant_message, `${L.project}/${L.mission}`), ...(session !== "" ? { session } : {}), ...(h.stop_hook_active ? { again: true } : {}) };
  const reason = holdReason(cfg, L, facts, agentId, { homes: all, now, ...(more.live ? { live: more.live } : {}), ...(more.holdOnly ? { holdOnly: true } : {}) });
  return reason === null ? "" : JSON.stringify({ decision: "block", reason });
}

/** What the Stop hook tells a lead, from the facts of its turn: the hold first (a lead with a ready leg goes on; it does
 *  not mend a report that it should not send yet), then the road nudge unless holdOnly. null: the turn may end. Home
 *  answers a lead on another host with this too (server/lead-mcp.ts mission/hold). */
export function holdReason(cfg: Config, L: Lead, facts: TurnFacts, agentId: string, o: { homes?: readonly string[]; live?: (home: string) => boolean; holdOnly?: boolean; now?: () => number } = {}): string | null {
  const now = o.now ?? Date.now, road = roadOnce(cfg, L, facts), before = o.holdOnly ? null : turnBefore(cfg, L, facts, agentId, now);
  keepShown(cfg, L, facts, agentId, now, road);
  if (facts.again === true) return null;
  return holdOn(cfg, L, facts, agentId, o.homes ?? [cfg.paseoHome], now, o.live ?? (() => true), road) ?? (o.holdOnly ? null : nudgeOn(cfg, L, facts, agentId, now, road, before));
}

/** Runs a mission command and gives what it printed. */
export type Run = (argv: string[]) => Promise<{ code: number; stdout: string }>;
/** How long each command of the hook may take, in seconds, as the bash hook gave them with "timeout". */
export const HOOK_SECONDS = { ledger: 20, road: 20, board: 30, rules: 10, leg: 20, pin: 20 };
/** A command that takes too long counts as failed, with no output (exit 124, as "timeout" gives): the rest of the hook still speaks. */
const within = (run: Run, argv: string[], seconds: number): Promise<{ code: number; stdout: string }> => new Promise((done) => {
  const timer = setTimeout(() => done({ code: 124, stdout: "" }), seconds * 1000);
  run(argv).then((r) => { clearTimeout(timer); done(r); }, () => { clearTimeout(timer); done({ code: 1, stdout: "" }); });
});

/** The text after a compaction, from the mission commands. Self-contained: a lead in a private home runs it as a script
 *  (compactScript), so both kinds of lead are told the same. */
function compactKit() {
  const cut = (text: string): string => text.replace(/\n+$/, "");
  type Ran = { code: number; stdout: string };
  // the memory of the mission (mission road <key> --memory, memory-build): "" when it has none, or the read fails (a
  // mission CLI from before the flag says so on stderr and exits 1)
  async function memoryOf(k: string, run: (argv: string[]) => Ran | Promise<Ran>): Promise<string> {
    const r = await run(["road", k, "--memory"]), out = r.code === 0 ? cut(r.stdout) : "";
    return out.startsWith("Memory of ") && !/^Memory of \S+: none yet/.test(out) ? out + "\n\n" : "";
  }
  // the pins of the chat (the human, 12-25): what stands there is not said again; "" when there are none, or the CLI is
  // from before pins
  async function pinsText(k: string, run: (argv: string[]) => Ran | Promise<Ran>): Promise<string> {
    const r = await run(["pin", k]), out = r.code === 0 ? cut(r.stdout) : "";
    return /^Pins of \S+: \d/.test(out) ? out + "\n\n" : "";
  }
  async function compactText(p: string, s: string, run: (argv: string[]) => Ran | Promise<Ran>): Promise<string> {
    const ledger = await run(["ledger", `${p}/${s}`]);
    if (ledger.code !== 0) return "";
    const road = await run(["road", `${p}/${s}`]), pins = await pinsText(`${p}/${s}`, run), memory = s === "reporter" ? "" : await memoryOf(`${p}/${s}`, run);
    let text = `Your context was just compacted. The ledger is the source of truth for open work and the road, not the summary.\n${road.code === 0 ? cut(road.stdout) : ""}\n\n${pins}${memory}${cut(ledger.stdout)}\nBefore you act on a stream, run: mission ledger ${p}/${s} --verify\nYour next report to the human starts with: mission road ${p}/${s}\n`;
    if (s === "reporter") {
      // a reporter also gets the board of its project, so it does not build it again from memory
      const board = await run(["board", p]);
      text += `\nThe board of ${p} now:\n${board.code === 0 ? cut(board.stdout) : ""}\nNext: mission news ${p} --mark. Your next report starts with: mission board ${p}\n`;
      text += `\nYour rules (the summary can drop them):\n${cut((await run(["rules", `${p}/reporter`])).stdout)}\n`;
    } else text += `\nOnly a registered Mission doer builds, validates and fixes. If dispatch fails, record the blocker and ask for access. Never take over or use session subagents.\n\nYour mission rules (the summary can drop them):\n${cut((await run(["rules", `${p}/${s}`])).stdout)}\n`;
    return text;
  }
  return { compactText, memoryOf };
}
export const { compactText, memoryOf } = compactKit();

/** The road a doer runs, in the order of its road (the bin's road is the app's, src/mission/ledger.ts legs): a leg
 *  under a leg on the trunk follows it, as --under says in the leg's life since its last cut. road: the hook's valid leg
 *  lines only (doerText). Cut legs are not on it. */
function doerRoad(road: readonly Line[]): Leg[] {
  const L = legs(road);
  const underOf = (id: string): string | null => {
    const e = road.filter((l) => l.leg === id), z = e[e.length - 1], c = z?.state === "cut" ? -1 : e.map((x) => x.state).lastIndexOf("cut");
    const u = e.slice(c + 1).reverse().find((x) => typeof x.under === "string")?.under;
    return typeof u === "string" && u !== "" ? u : null;
  };
  const U = new Map(L.map((g) => [g.leg, underOf(g.leg)] as const)), live = (id: string | null | undefined): boolean => L.some((p) => p.leg === id && p.state !== "cut");
  const top = (g: Leg): boolean => { const u = U.get(g.leg); return u == null || !(live(u) && (U.get(u) == null || !live(U.get(u)))); };
  const order = L.every(top) ? L : L.filter(top).flatMap((p) => [p, ...L.filter((c) => !top(c) && U.get(c.leg) === p.leg)]);
  return order.filter((g) => g.state !== "cut");
}

/** A doer after a compaction (memory-build: before, it got nothing): the legs it took and holds now, the memory of the
 *  mission, and the open streams of its legs; no road duty and no rules text (its brief holds them). Read from the
 *  ledger here: the card of another doer's leg, or another doer's streams, are not its work (codex round 1). "" when
 *  the mission has no ledger. */
async function doerText(cfg: Config, D: Lead, agentId: string, run: (argv: string[]) => Promise<{ code: number; stdout: string }>): Promise<string> {
  const k = `${D.project}/${D.mission}`, file = join(cfg.ledgerDir, D.project, D.mission + ".jsonl");
  if (!existsSync(file)) return "";
  const all = readLedger(file), me = `paseo-${agentId.slice(0, 7)}`;
  // the hook's own view of the ledger (a ledger line can hold any JSON; codex round 4): leg lines only with a leg name
  // (letters, digits, . _ -: safe in the stream matchers) and a state of the road, for the road and the owners alike;
  // stream lines only with a stream name that is a string, and a check that is no string reads as text
  const legLines = all.filter((l) => l.kind === "leg" && typeof l.leg === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(l.leg) && /^(done|now|next|ask|cut)$/.test(S(l.state)));
  const lines = all.filter((l) => l.kind !== "leg" && (l.stream == null || typeof l.stream === "string")).map((l) => (l.check == null || typeof l.check === "string" ? l : { ...l, check: S(l.check) }));
  // a ledger line can hold any JSON: a text that is no string prints as the plain road prints it (an object as JSON)
  const line = (v: unknown, n: number): string => { const c = Array.from((v == null || v === false ? "" : S(v)).replace(/\s*\n\s*/g, " / ")); return c.length > n ? c.slice(0, n - 1).join("") + "…" : c.join(""); };
  const R = doerRoad(legLines), own = R.filter((g) => g.state === "now" && ownerOf(legLines, g.leg) === me);
  // each open stream has one leg, as the road finds it (its --leg, else its name, else a word and its name); a stream
  // the road gives no leg by them is no doer's; a stream name that is no string is no name
  const home = (x: { leg: unknown; stream: unknown }): string =>
    typeof x.stream !== "string" ? "" : typeof x.leg === "string" && x.leg !== "" && R.some((g) => g.leg === x.leg) ? x.leg : R.find((g) => namedFor(S(x.stream), g.leg))?.leg ?? R.find((g) => wordFor(S(x.stream), g.leg))?.leg ?? "";
  const legText = own.length === 0 ? `No leg of ${k} is yours now: check your assignment against mission road ${k} --all. If none, ask your lead.`
    : own.map((g) => `Your leg: ${g.leg} (now): ${line(g.text, 300)}\nIts card: mission leg show ${k} ${g.leg}`).join("\n");
  const open = lstate(lines).filter((x) => x.open && own.some((g) => g.leg === home(x)));
  const streams = open.length === 0 ? ["  none"] : open.map((x) => `  · ${line(x.stream, 60)}: ${line(x.last, 160)}`);
  const memory = await memoryOf(k, run);
  return `Your context was just compacted. The ledger is the source of truth for your leg and the open work, not the summary.\n${DOER_ROLE}${legText}\n\n${memory}Your open streams:\n${streams.join("\n")}\nBefore you act on a stream, run: mission ledger ${k} --verify\n`;
}


/**
 * The SessionStart hook of Claude Code after a compaction: a lead gets its road, the memory of its mission, its open
 * streams and its rules again; a doer its leg, the memory and the open streams. The summary can drop them; the ledger
 * cannot. Gives the text to print; "" for a session that is neither.
 */
export async function sessionStartHook(cfg: Config, agentId: string, run: Run, seconds: Partial<Record<keyof typeof HOOK_SECONDS, number>> = HOOK_SECONDS): Promise<string> {
  if (!agentId) return "";
  const all = agentRecords(cfg, agentId);
  // two records for one id name no lead: the bash hook read two roles there, and neither was "lead"
  const L = all.length === 1 ? leadOf(all[0].labels) : null, D = all.length === 1 && !L ? doerOf(all[0].labels) : null;
  const timed = (argv: string[]) => within(run, argv, seconds[argv[0] as keyof typeof HOOK_SECONDS] ?? 20);
  if (D) return doerText(cfg, D, agentId, timed);
  if (!L) return "";
  return compactText(L.project, L.mission, timed);
}

/** The same hook for a lead in a private home (server/isolated.ts), as a script that loads no module of Mission: its
 *  mission is MISSION_KEY of its launch, and "mission" on its PATH is the shell Mission gave it. "" when there is none. */
export const compactScript = (): string => `"use strict";
const k = (${compactKit.toString()})();
const SECONDS = ${JSON.stringify(HOOK_SECONDS)};
const { spawnSync } = require("node:child_process");
const run = (argv) => {
  try {
    const r = spawnSync("mission", argv, { encoding: "utf8", timeout: SECONDS[argv[0]] * 1000, killSignal: "SIGKILL", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] });
    if (r.error && r.error.code === "ETIMEDOUT") return { code: 124, stdout: "" };
    return r.error || r.status === null ? { code: 1, stdout: "" } : { code: r.status, stdout: r.stdout };
  } catch { return { code: 1, stdout: "" }; }
};
const m = /^([^/\\s]+)\\/([^/\\s]+)$/.exec(process.env.MISSION_KEY || "");
(m ? k.compactText(m[1], m[2], run) : Promise.resolve("")).then((out) => { if (out !== "") process.stdout.write(out); }, () => {});
`;
