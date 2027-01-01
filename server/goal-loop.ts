// The goal loop (mission/mediator-2, the human's word of 12-31): doers report, the lead is woken at 15 minutes of silence, the manager at 30.
// server/mediator.ts calls it in each look, with every ledger already read. It asks no agent, has no timer of its own and no stop hook.
//  - Work stands still (work is ready or taken and nobody works): the lead once, then the manager once. A lead that can not hear is tried again, and the manager hears why.
//  - A doer works and writes nothing: the lead once. The manager never: work goes on. When that doer stops, the times of the first rule start at the stop.
//  - Ready work that nobody touched and no reviewer reads stands still too, also while its doer works on another leg: the lead once, then the manager once, for each ready mark.
//  - A doer's report, ready mark, blocker or question goes to the lead while the doer's turn runs. When the turn ends, Paseo tells the lead.
// A word counts as told only when Paseo took it. The agents are read only when a time limit is reached.
// A silence from before the first start of this program is told to nobody: an install makes no flood.
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pageAt } from "mission-core/mission-page.ts";
import type { Line, PaseoPort, PortAgent } from "mission-core/types.ts";
import { clock, goalCheck, goalReports, type Own, standsStill } from "../shared/manager-send.ts";
import { dependencies, parks } from "../shared/review.ts";
import { tellManager } from "./manager-updates.ts";
import type { MailPort } from "./mediator.ts";
import { tryFlock } from "./core/lock.ts";
import { type Brought, LEFT, type LimitEnd, markId, short, verified, writer } from "./review-watch.ts";

const MIN = 60_000;
/** The human's word of 12-31: 15 for leaders, 30 for the manager. */
export const LEAD_MS = 15 * MIN, MANAGER_MS = 30 * MIN;
/** The gap between a turn that ends and the next one is no stop. An agent that works and changed nothing for this long sits in one command: it can not report. */
const SETTLE_MS = 5 * MIN;
/** A limit that ends within this time is waited for in silence: the window of one account. A later end is no plan. */
const SOON_MS = 5 * 60 * MIN;
/** How often the agents are read at most. */
const EACH_MS = MIN;
/** How often a manager is looked for that is not there, a lead that can not hear when its manager heard, and a doer that waits for the end of a limit. */
const ALONE_MS = 10 * MIN;
/** A lead that is not listed for this long is gone: one list without it proves nothing. */
const GONE_MS = 5 * MIN;
/** A background job with no turn and no report for this long is no work, and neither is a turn of any agent with no change and no line in the ledger. Short turns with no report do not keep the manager out for longer either. */
const JOB_MS = 120 * MIN;
/** A report this young waits: the turn that wrote it may end now, and then Paseo tells the lead. */
const FRESH_MS = 30_000;
/** A send with no answer goes again, the same id and words, for this long. Then the chat is asked: when it does not have it, nobody was told. */
const AGAIN_MS = 10 * MIN;

/** mark: when its doer set it ready for check, as long as nobody else wrote on it; open: when that leg could be read again, after an ask or a hold; said: the last note or leg line on it, whoever wrote it. */
type Leg = { state: string; review: string; waits: string[]; at: number; worker: string; goals: number[]; said: number; mark?: number; open?: number };
type Report = { leg: string; by: string; at: number; text: string };
/** What waits for the lead. brought: it is a ready mark, or a blocker or question; over: somebody answered it, or a newer mark took its place. */
type Waits = Report & { n: number; brought?: "ready" | "left"; over?: true };
/** One mission as its ledger says it. moved: when work last moved; reported: when a doer last wrote a line; readySince: when work last became ready after none was. */
export interface Work {
  legs: Map<string, Leg>; retired: boolean; moved: number; reported: number; readySince: number;
  /** its doers as the ledger names them, those that somebody stopped, and the last line of each */
  doers: Set<string>; stopped: Set<string>; lines: Map<string, number>;
  /** the last line of each agent, also of a reviewer */
  wrote: Map<string, number>;
  /** the last note of a doer; the reports that wait, and how many there were in all */
  last?: Report; reports: Waits[]; count: number;
  /** how many lines were read */
  read: number;
}
export const noWork = (): Work => ({ legs: new Map(), retired: false, moved: 0, reported: 0, readySince: 0, doers: new Set(), stopped: new Set(), lines: new Map(), wrote: new Map(), reports: [], count: 0, read: 0 });

/** The lines that say more than that their writer lives, told from their text before they are parsed. */
const SAYS = /"kind"\s*:\s*"(?:leg|note|result|sent)"|"text"\s*:\s*"(?:decided: doer|retired:|restarted:|host:|worktree:) ?/;
const BY = /"by"\s*:\s*"(paseo-[^"\\]+)"/, AT = /"t"\s*:\s*"([^"\\]+)"/;
const OPEN = new Set(["now", "next", "ask"]);
/** A leg hold, or hold-<why>, that is ask: the human said wait. */
const HOLD = /^hold(-|$)/;
/** The "Done when" lines that a leg serves: "goal line 2", "goal lines 1, 3 and 4". */
const GOAL = /\bgoal lines?:?\s+(\d{1,2}(?:\s*(?:,|and|&)\s*\d{1,2})*)/i;

const ready = (w: Work): string[] =>
  [...w.legs].filter(([, l]) => (l.state === "now" || l.state === "next") && l.review !== "recheck" && !l.waits.some((x) => OPEN.has(w.legs.get(x)?.state ?? ""))).map(([id]) => id);
const onHold = (w: Work): boolean => [...w.legs].some(([id, l]) => HOLD.test(id) && l.state === "ask");

/** What was brought on a leg needs no word any more. */
const answered = (w: Work, leg: string, what?: "ready"): void => { for (const r of w.reports) if (r.leg === leg && r.brought && (!what || r.brought === what)) r.over = true; };
/** Reads one line of a ledger as it is on disk. Each line of a doer is a sign of life. Moved is: a leg is taken, ready for check, returned or done; a stream closes with a check that passed. */
export function readWork(w: Work, raw: string): void {
  w.read++;
  if (!SAYS.test(raw)) {
    wrote(w, writer(BY.exec(raw)?.[1] ?? ""), Date.parse(AT.exec(raw)?.[1] ?? ""));
    return;
  }
  let l: Line;
  try { const v: unknown = JSON.parse(raw); if (!v || typeof v !== "object" || Array.isArray(v)) return; l = v as Line; } catch { return; }
  const at = Date.parse(String(l.t)), text = String(l.text ?? ""), by = writer(String(l.by ?? ""));
  if (!Number.isFinite(at)) return;
  const [, id = typeof l.worker === "string" ? l.worker : "", did] = (l.kind === "step" && /^decided: doer (\S+) (start|adopt|stop):/.exec(text)) || [];
  if (id) w.doers.add(short(id));
  if (did === "stop") w.stopped.add(short(id)); else if (did) w.stopped.delete(short(id));
  wrote(w, by, at);
  const parked = parks(l);
  const again = (): void => { w.readySince = at; for (const x of w.legs.values()) if (x.mark) x.open = at; };
  if (parked === false && w.retired) again();
  if (parked !== undefined) w.retired = parked;
  if (l.kind === "result" && l.when === "close" && l.res === "ok") w.moved = Math.max(w.moved, at);
  if (typeof l.leg !== "string") return;
  const old = w.legs.get(l.leg), goals = GOAL.exec(text)?.[1]?.match(/\d+/g)?.map(Number).slice(0, 3) ?? old?.goals ?? [];
  if (l.kind === "note") {
    if (old) { old.goals = goals; old.said = at; }
    if (!w.doers.has(by)) { if (old && by.startsWith("paseo-")) { delete old.mark; answered(w, l.leg); } return; }
    if (/^human:/i.test(text)) return;
    w.last = { leg: l.leg, by, at, text: text.replace(/^report:\s*/i, "") };
    const left = LEFT.test(text);
    if (left || /^report:/i.test(text)) w.reports.push({ ...w.last, n: ++w.count, ...(left ? { brought: "left" } : {}) });
    return;
  }
  if (l.kind !== "leg" || typeof l.state !== "string") return;
  const review = typeof l.review === "string" ? l.review : "", worker = typeof l.worker === "string" ? l.worker : "";
  const waits = l.state === "cut" ? [] : typeof l.waits === "string" ? dependencies(l.waits) : old?.state === "cut" ? [] : old?.waits ?? [];
  const had = new Set(ready(w)), news = old?.state !== l.state || old.review !== review, own = w.doers.has(by), mark = review === "ready" && own ? at : undefined;
  w.legs.set(l.leg, { state: l.state, review, waits, worker, goals, at: news ? at : old.at, ...(mark ? { mark } : {}), said: at });
  answered(w, l.leg, own ? "ready" : undefined);
  if (mark) w.reports.push({ leg: l.leg, by, at, text, n: ++w.count, brought: "ready" });
  if (news && (l.state === "now" || (l.state === "done" && old !== undefined && old.review !== "recheck") || (review === "back" && old?.review === "ready"))) w.moved = Math.max(w.moved, at);
  const now = ready(w);
  for (const x of now) if (!had.has(x) && x !== l.leg && w.legs.get(x)!.mark) w.legs.get(x)!.open = at;
  if (HOLD.test(l.leg) && old?.state === "ask" && l.state !== "ask") again(); else if (!had.size && now.length) w.readySince = at;
}
const wrote = (w: Work, by: string, at: number): void => {
  if (!by.startsWith("paseo-") || !Number.isFinite(at)) return;
  w.wrote.set(by, Math.max(w.wrote.get(by) ?? 0, at));
  if (w.doers.has(by)) { w.reported = Math.max(w.reported, at); w.lines.set(by, Math.max(w.lines.get(by) ?? 0, at)); }
};

/** What the ledger cannot say. works: an agent of the mission has a turn, a queue or a job (one with an open permission waits, it does not work); builds: one that is not the lead has a turn.
 *  touched: the last change of the lead; stop: when the last of the others stopped. limit: no doer can work, and one stopped on a usage limit. out: when the first of them is back, if that is stated.
 *  jobs: those with nothing but a background job, or a turn that changes nothing and does not end, for so long that it counts as no work. deaf: why the lead can not hear; until: the end of its usage limit, if that is stated.
 *  doers: those that have a leg and work, and since when. */
export interface Facts {
  works: boolean; builds: boolean; touched: number; stop: number; limit?: boolean; out?: number; jobs?: { id: string; at: number; turn?: boolean; began?: number }[]; deaf?: Deaf;
  /** when one of the others last did real work: it is at work now, and was for some minutes, or it stopped after that */
  did?: number;
  /** when the newest of the turns that do not end began, or this program when that was later */
  hung?: number;
  doers?: { id: string; touched: number; asked: number }[];
  /** the lead has a turn now; a reviewer of the mission works; the last stop of one */
  leads?: boolean; reads?: boolean; read?: number;
  /** the first moment at which a turn that runs now can count as one that does not end */
  soon?: number;
}
export type Deaf = { why: string; until?: number };
/** What was told of one mission, kept over a restart. since: the start of the silence; lead, manager: when each heard of it, 0 for not yet. out: the last stated end of a limit.
 *  legs: in this silence, when the lead heard of each leg by a word that named only some; lead is then still 0.
 *  work: since when each agent works; did: when each stopped after real work.
 *  hung: the start of the newest turn that did not end and was a silence of its own.
 *  ready, readyUp: of each ready mark ("<leg> <time>") when the lead and when the manager heard of it.
 *  began: when each doer began to work; mute: of each doer the start of the silence that the lead heard of; rest, asked: when each agent at rest stopped, and the last message to it then; given: how many reports are dealt with.
 *  list: when its agents are read again at the latest, to find a turn that does not end.
 *  on: where each builder and lead of it was last listed: "" this machine, a host's serverId, NOWHERE: the host where it was answered without it. head: its lead as last seen. */
export interface Told { since: number; lead: number; manager: number; legs: Record<string, number>; out?: number; began: Record<string, number>; mute: Record<string, number>; rest: Record<string, number>; asked: Record<string, number>; work: Record<string, number>; did: Record<string, number>; ready: Record<string, number>; readyUp: Record<string, number>; given: number; hung?: number; list?: number; on?: Record<string, string>; head?: string }
export const untold = (given = 0): Told => ({ since: 0, lead: 0, manager: 0, legs: {}, began: {}, mute: {}, rest: {}, asked: {}, work: {}, did: {}, ready: {}, readyUp: {}, given });
/** each: of every leg its last note or change, and when the lead was told of it, 0 for no receipt in this silence; deaf: why the lead can not be reached now. mute: the doers that work and write nothing, each with the start of its silence. ready: the ready marks it tells of.
 *  check: it comes for them alone, not for a silence; only: somebody works on, so it says nothing of work that stands still. */
export type Wake = { to: "lead" | "manager"; since: number; legs: string[]; why: string; goals: number[]; each: Record<string, Own>; deaf?: string; mute?: Record<string, number>; ready?: string[]; check?: true; only?: true };
/** What a send tells of one mission: it counts only when Paseo took it. given: the reports; words: those of them that the review watch must not say again. */
type Mark = { key: string; since: number; mute?: Record<string, number>; given?: number[]; words?: Brought[]; ready?: string[]; only?: true };

/** Brings the silence up to date. A report, a move, work that became ready or a limit that ended starts a new one. start: the first start of this program; an older silence counts as told. */
function silence(w: Work, t: Told, now: number, start: number): void {
  let since = Math.max(w.moved, w.reported, w.readySince, t.since);
  if (t.out !== undefined && t.out <= now && t.out > since + (leadAt(w, t) ? SETTLE_MS : 0)) since = t.out;
  if (since === t.since && since > 0) return;
  const old = since < start ? start : 0;
  Object.assign(t, { since, lead: old, manager: old, legs: {} });
}

/** A word of the review watch on one leg, sent then. ready: it says that its work came back. */
export type Word = { leg: string; at: number; ready: boolean };
/** When the lead heard of a leg in this silence; 0: no word named it. A ready mark has its own word. */
function heardOf(w: Work, t: Told, id: string): number {
  const mark = w.legs.get(id)?.mark ?? 0, named = t.legs[id] ?? 0;
  return t.ready[`${id} ${mark}`] || [named, t.lead].find((x) => x > 0 && x >= mark) || 0;
}
/** The lead heard other words of Mission in this silence (server/review-watch.ts). Each counts for the leg that it names, not for the others. */
export function heard(w: Work, t: Told, words: readonly Word[], now: number, start: number): void {
  silence(w, t, now, start);
  const wait = waiting(w, t, now, start);
  for (const x of words) {
    if (x.at >= t.since) t.legs[x.leg] ||= x.at;
    for (const m of wait) if (x.ready && m.id === x.leg && x.at >= m.from) t.ready[m.key] ||= x.at;
  }
}
/** When the lead had heard of all the ready work in this silence; 0: not yet. */
function leadAt(w: Work, t: Told): number {
  const all = t.lead ? [t.lead] : ready(w).map((id) => heardOf(w, t, id));
  return all.every((x) => x > 0) ? Math.max(0, ...all) : 0;
}

/** The ready marks that nobody touched, each with the moment from which it waits; Infinity while a reviewer works. One from before the first start of this program is told to nobody. */
function waiting(w: Work, t: Told, now: number, start: number, f: Partial<Facts> = {}): { key: string; id: string; from: number }[] {
  return ready(w).flatMap((id) => {
    const l = w.legs.get(id)!;
    return !l.mark || l.mark < start ? [] : [{ id, key: `${id} ${l.mark}`, from: f.reads ? Infinity : Math.max(l.mark, l.open ?? 0, f.read ?? 0, t.out !== undefined && t.out <= now ? t.out : 0) }];
  });
}

/** A limit with an end that is waited for in silence: near, or over for less than some minutes, in which its agent goes on by itself. */
const near = (end: number | undefined, now: number, after = 0): boolean => end !== undefined && now < end + after && end - now <= SOON_MS;
/** Since when a doer that works is silent. */
const silentFrom = (w: Work, t: Told, id: string, now: number): number => Math.max(t.began[id] ?? now, w.lines.get(short(id)) ?? 0);
/** When work began to stand still: at the last word of the ledger, or when the last builder stopped after it. */
const stoodFrom = (t: Told, f: Facts): number => Math.max(t.since, f.stop);

/** The wake that is due now, or null. It changes only what the looks saw (since, out, began); told() marks a wake as told. */
export function due(w: Work, t: Told, now: number, start: number, f: Facts): Wake | null {
  if (f.out !== undefined) t.out = f.out; else if ((t.out ?? 0) > now) delete t.out;
  // a doer that worked before the first start of all is silent from that start on
  t.began = Object.fromEntries((f.doers ?? []).map((d) => [d.id, t.began[d.id] ?? Math.max(start, Math.min(d.asked || now, now))]));
  silence(w, t, now, start);
  // the silence is older than this program, and one did real work after its start: what comes after that is new. A short turn that wrote nothing, as the answer to a role text, is none.
  if (t.since < start && t.lead === start && t.manager === start && (f.did ?? 0) >= start) Object.assign(t, { lead: 0, manager: 0, legs: {} });
  // a turn that does not end, when nobody else works, is a silence of its own, whatever was told before: once for each such turn
  if (!f.works && (f.hung ?? 0) > (t.hung ?? 0)) Object.assign(t, { lead: 0, manager: 0, legs: {}, ready: {}, readyUp: {}, hung: f.hung });
  const legs = ready(w);
  if (!legs.length || w.retired || onHold(w) || near(t.out, now) || near(f.deaf?.until, now, SETTLE_MS)) return null;
  const mute = (f.doers ?? []).map((d) => ({ ...d, from: silentFrom(w, t, d.id, now) })).filter((d) => now - d.touched < SETTLE_MS && now - d.from >= LEAD_MS && d.from > (t.mute[d.id] ?? 0));
  const leg = (id: string): Leg => w.legs.get(id)!;
  // a mark is told once: those of a new return are others
  const marks = new Set([...w.legs].flatMap(([id, l]) => (l.mark ? [`${id} ${l.mark}`] : []))), current = (x: Record<string, number>): Record<string, number> => Object.fromEntries(Object.entries(x).filter(([k]) => marks.has(k)));
  t.ready = current(t.ready); t.readyUp = current(t.readyUp);
  const wait = waiting(w, t, now, start, f), settled = now - f.touched >= SETTLE_MS;
  /** The marks that one has to hear of now; those that are due some minutes later come in the same message. */
  const marked = (had: Record<string, number>, after: number, also: (key: string) => boolean = () => true): typeof wait => {
    const all = f.leads || !settled ? [] : wait.filter((x) => !had[x.key] && also(x.key));
    return all.some((x) => now - x.from >= after) ? all.filter((x) => now - x.from >= after - SETTLE_MS) : [];
  };
  const some = (had: Record<string, number>): boolean => legs.some((id) => !(leg(id).mark && had[`${id} ${leg(id).mark}`]));
  const rests = !f.works && settled, still = now - stoodFrom(t, f);
  const lead = leadAt(w, t), first = !lead && rests && still >= LEAD_MS, forLead = f.deaf ? [] : marked(t.ready, LEAD_MS);
  const second = !t.manager && rests && some(t.readyUp) && (lead ? now - lead >= LEAD_MS && (still >= MANAGER_MS || now - t.since >= JOB_MS) : !!f.deaf && still >= MANAGER_MS);
  const forManager = marked(t.readyUp, MANAGER_MS, (k) => (t.ready[k] ? now - t.ready[k] >= LEAD_MS : !!f.deaf));
  const to = !f.deaf && (mute.length || first || forLead.length) ? "lead" : second || forManager.length ? "manager" : null;
  if (!to) return null;
  const quiet = to === "lead" && mute.length > 0, stands = to === "lead" ? first : second, check = !quiet && !stands;
  const due = stands ? wait.filter((x) => x.from <= now) : to === "lead" ? forLead : forManager, names = new Set(due.map((x) => x.id));
  const begun = (l: Leg): number => Number(l.review === "ready" || l.review === "back" || l.state === "now");
  // the leg of the silent doer first, then what was begun, then the newest
  const his = (l: Leg): number => Number(quiet && l.state === "now" && mute.some((d) => d.id === l.worker));
  // and first of all what no word named yet: a wake names three
  const un = (id: string): number => Number(!heardOf(w, t, id));
  legs.sort((a, b) => his(leg(b)) - his(leg(a)) || (check ? Number(names.has(b)) - Number(names.has(a)) : 0) || un(b) - un(a) || begun(leg(b)) - begun(leg(a)) || leg(b).at - leg(a).at);
  const top = leg(legs[0]!);
  const why = quiet ? "a doer works and does not report" + (names.size ? ", and ready work waits for the lead's check" : "") : check ? "it waits for the lead's check" : t.since === t.out ? "the usage limit of its builder ended and nobody went on"
    : f.jobs?.length ? f.jobs.map((x) => `agent ${x.id.slice(0, 7)} ${x.turn ? "has a turn that does not end, and wrote nothing" : "has only a background job, with no turn and no report"} since ${clock(x.at, now)}`).join(", ")
    : f.limit ? "its builder stopped on a usage limit" + (f.out ? ` until ${clock(f.out, now)}` : "")
    : top.review === "ready" ? "it waits for the lead's check" : top.review === "back" ? "it was returned and nobody took it" : top.state === "now" ? "it is taken and nobody works on it" : "it is ready and has no builder";
  return { to, since: quiet ? Math.min(...mute.map((d) => d.from)) : check ? Math.min(...due.map((x) => x.from)) : t.since, legs, why, goals: top.goals, each: Object.fromEntries(legs.map((id) => [id, { said: leg(id).said, told: heardOf(w, t, id) }])), ...(due.length ? { ready: due.map((x) => x.key) } : {}), ...(check ? { check } : {}), ...(f.works ? { only: true } : {}), ...(f.deaf ? { deaf: f.deaf.why } : {}), ...(quiet ? { mute: Object.fromEntries(mute.map((d) => [d.id, d.from])) } : {}) };
}
/** Marks what a send told, now that Paseo took it. A word on a silent doer says that somebody works: when that doer stops, the lead and the manager have their whole time from there. */
export function told(t: Told, to: "lead" | "manager", m: Mark, now: number): void {
  for (const k of m.ready ?? []) (to === "lead" ? t.ready : t.readyUp)[k] ||= now;
  if (m.mute) { for (const [id, from] of Object.entries(m.mute)) t.mute[id] = Math.max(t.mute[id] ?? 0, from); Object.assign(t, { lead: 0, manager: 0, legs: {} }); }
  else if (!m.given && !m.only && t.since === m.since) { if (to === "manager") t.manager = now; else t.lead ||= now; }
}
/** The first moment at which something can be due, by the ledger alone. */
export function limitOf(w: Work, t: Told, now: number, start: number): number {
  if (w.retired || onHold(w) || !ready(w).length) return Infinity;
  silence(w, t, now, start);
  const mine = [...w.legs.values()].filter((l) => l.state === "now" && l.review !== "ready" && l.worker !== "").map((l) => ({ id: l.worker, from: Math.max(w.lines.get(short(l.worker)) ?? l.at, start) }));
  const marks = waiting(w, t, now, start).map((x) => (!t.ready[x.key] ? x.from + LEAD_MS : !t.readyUp[x.key] ? Math.max(x.from + MANAGER_MS, t.ready[x.key]! + LEAD_MS) : Infinity));
  return Math.min(!leadAt(w, t) ? t.since + LEAD_MS : !t.manager ? t.since + MANAGER_MS : Infinity, ...marks, ...mine.map((d) => (t.mute[d.id] ?? 0) >= d.from ? Infinity : d.from + LEAD_MS));
}
/** The first moment at which something can be due, after a look at the agents that told nothing more. Infinity: not before the ledger grows. */
export function nextLook(w: Work, t: Told, now: number, start: number, f: Facts): number {
  if (near(t.out, now)) return now + ALONE_MS;
  if (near(f.deaf?.until, now, SETTLE_MS)) return Math.min(f.deaf!.until! + SETTLE_MS, now + ALONE_MS);
  const lead = leadAt(w, t);
  let at = Infinity;
  if (!lead || !t.manager) {
    // after a stop there is time; a job, or the turn of the lead, can end with no trace in the ledger
    if (f.works) at = Math.max(Math.min(now + (f.builds ? LEAD_MS : SETTLE_MS), f.soon ?? Infinity), now + EACH_MS);
    else {
      const from = stoodFrom(t, f), then = lead ? Math.max(Math.min(from + MANAGER_MS, t.since + JOB_MS), lead + LEAD_MS) : t.manager ? now + ALONE_MS : from + LEAD_MS;
      at = Math.max(then, f.touched + SETTLE_MS, now + EACH_MS);
    }
  }
  // a turn that runs now can be one that does not end, also when all was told before it
  if (f.soon !== undefined && Number.isFinite(f.soon)) at = Math.min(at, Math.max(f.soon, now + EACH_MS));
  // the turn of a reviewer, or of the lead, ends with no trace in the ledger
  for (const x of waiting(w, t, now, start, f)) if (!t.ready[x.key] || !t.readyUp[x.key]) at = Math.min(at, f.reads || f.leads ? now + SETTLE_MS
    : Math.max(t.ready[x.key] ? Math.max(x.from + MANAGER_MS, t.ready[x.key]! + LEAD_MS) : f.deaf ? (t.readyUp[x.key] ? now + ALONE_MS : x.from + MANAGER_MS) : x.from + LEAD_MS, f.touched + SETTLE_MS, now + EACH_MS));
  for (const d of f.doers ?? []) { const from = silentFrom(w, t, d.id, now); if (from > (t.mute[d.id] ?? 0)) at = Math.min(at, Math.max(from + LEAD_MS, now + (now - d.touched < SETTLE_MS ? EACH_MS : SETTLE_MS))); }
  return at;
}

/** A mission in one look: its ledger, how far it was read, and what it says. */
export interface Seen { file: string; off: number; ino: number; work: Work }
/** A send that Paseo did not take yet: it goes again with this id and these words, also after a restart, and Paseo takes an id once. marks: what it tells, once it is taken. */
type Out = { id: string; to: "lead" | "manager"; key: string; agent: string; text: string; at: number; marks: Mark[] };
type Saved = { version: 1; start: number; missions: Record<string, Told>; out: Out[] };
/** What a file of this version holds; null: it is none, or damaged. Then this is a first start: silences from before now are told to nobody. */
function kept(raw: unknown): Saved | null {
  const s = raw as Saved | null, num = (...x: unknown[]): boolean => x.every((v) => typeof v === "number" && Number.isFinite(v)), all = (x: unknown): boolean => !!x && typeof x === "object" && !Array.isArray(x) && num(...Object.values(x));
  if (s?.version !== 1 || !num(s.start) || !Array.isArray(s.out) || !s.missions || typeof s.missions !== "object") return null;
  const ok = Object.values(s.missions).every((t) => num(t?.since, t?.lead, t?.manager, t?.given, t?.out ?? 0, t?.hung ?? 0, t?.list ?? 0) && [t.legs, t.began, t.mute, t.rest, t.asked, t.work, t.did, t.ready, t.readyUp].every(all))
    && s.out.every((x) => [x?.id, x?.to, x?.key, x?.agent, x?.text].every((v) => typeof v === "string") && num(x.at) && Array.isArray(x.marks)
      && x.marks.every((m) => typeof m?.key === "string" && num(m.since) && (m.mute === undefined || all(m.mute)) && (m.given === undefined || (Array.isArray(m.given) && num(...m.given))) && (m.words === undefined || (Array.isArray(m.words) && m.words.every((v) => typeof v?.leg === "string" && typeof v.what === "string" && num(v.at)))) && (m.ready === undefined || (Array.isArray(m.ready) && m.ready.every((v) => typeof v === "string")))));
  return ok ? s : null;
}
/** An agent that is gone: every host that could hide it answered without it. */
const NOWHERE = "-";
/** Which silent hosts can hide this agent. was: where it was last listed; never listed: it may be on any of them. A host that was
 *  not asked has not answered; one that the config does not know any more hides nothing. */
export function hides(was: string | undefined, silent: readonly string[], port: MailPort): string[] {
  if (was === undefined) return [...silent];
  if (was === NOWHERE) return [];
  if (was === "") return silent.filter((h) => !port.isHost?.(h));
  const name = port.hostOf?.(was);
  if (name) return silent.filter((h) => h === name);
  return port.knows?.(was) ? [`host ${was.slice(0, 12)}`] : [];
}
/** Keeps where a listed agent is: the linked host that lists it, also when this machine shows a copy. It is this machine's only
 *  when no host that could have it is silent. */
async function keepPlace(on: Record<string, string>, id: string, port: MailPort): Promise<void> {
  const at = port.owner(id), host = port.linked?.(id) ?? (at === "home" || at === "beside" ? undefined : at);
  if (host !== undefined) on[id] = host;
  else if (at !== undefined && !hides(on[id], await port.port.silent?.(id) ?? [], port).length) on[id] = "";
}
/** The silent hosts that can hide this agent: none when it is listed. on keeps where it was listed, or that it is nowhere when
 *  the host where it was answered without it, whatever else is silent. */
async function seek(on: Record<string, string>, id: string, rows: readonly PortAgent[], port: MailPort): Promise<string[]> {
  if (rows.some((a) => a.id === id)) {
    await keepPlace(on, id, port);
    // the row of one whose linked host is silent is only the copy that this machine shows
    return on[id] ? hides(on[id], await port.port.silent?.(id) ?? [], port) : [];
  }
  const was = on[id], may = hides(was, await port.port.silent?.(id) ?? [], port);
  // a host that this look did not ask may only be not known yet: its place stays, and the next look asks it again
  if (!may.length && (!was || port.hostOf?.(was))) on[id] = NOWHERE;
  return may;
}
/** Paseo closes the chat of an agent that rests for an hour, and opens it for a message: a closed lead or manager can hear. */
const HEARS = ["idle", "running", "closed"], THERE = [...HEARS, "error", "initializing"];

/** ends: the agents of a mission that stopped on a usage limit (server/review-watch.ts). moving: a person moves this lead to another account now.
 *  brought: the lead heard this from here; has: "told" or "going" when the review watch says it, or did (server/review-watch.ts). One record for both, so a mark goes once.
 *  It gives the number of sends Paseo took, and the projects whose manager heard that work stands still. */
export function goalLoop(o: { dir: string; now: () => number; say?: (line: string) => void; ends: (key: string, agents: PortAgent[]) => Promise<Map<string, LimitEnd>>; brought?: (key: string, mark: Brought, file: string) => void; has?: (key: string, mark: Brought, file: string) => string; moving?: (key: string) => boolean }) {
  const file = join(o.dir, ".goal-loop.json"), start = Math.floor(o.now() / 1000) * 1000;
  let saved: Saved | undefined, disk = "", newborn = false, looked = -Infinity;
  /** when a manager that is not there is looked for again; the reports that need no send any more; what the log said last of a thing that lasts */
  const later = new Map<string, number>(), over = new Set<string>(), log = new Map<string, string>();
  /** of each mission: when its agents are read next, and how long its ledger was then; since when its lead is not there; its lead as last seen */
  const plan = new Map<string, { at: number; read: number }>(), gone = new Map<string, number>();
  const once = (what: string, line: string): void => { if (log.get(what) !== line) o.say?.("goal loop: " + line); log.set(what, line); };
  const save = (s: Saved): void => {
    const text = JSON.stringify(s);
    if (text === disk) return;
    const tmp = file + "." + process.pid + ".tmp";
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, file);
    disk = text;
  };
  const load = (): Saved => {
    if (saved) return saved;
    let text = "", raw: unknown = null;
    try { text = readFileSync(file, "utf8"); raw = JSON.parse(text); }
    catch (e) { if (!(e instanceof SyntaxError) && (e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    const had = kept(raw);
    if (had) { disk = text; return saved = had; }
    const first: Saved = { version: 1, start, missions: {}, out: [] };
    save(first);
    newborn = true;
    return saved = first;
  };
  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  const runs = (a: PortAgent): boolean => a.status === "running", free = (a: PortAgent): boolean => !runs(a) && !a.asks?.length;
  const works = (a: PortAgent): boolean => (runs(a) || a.busy === true) && !a.asks?.length;
  const ms = (x: string | undefined): number => Date.parse(x ?? "") || 0;
  const given = (key: string, n: number): string => key + " " + n;
  const markOf = (r: Waits): Brought[] => (r.brought ? [{ leg: r.leg, what: r.brought, at: r.at }] : []), has = (key: string, m: Seen, r: Waits): string => markOf(r).map((x) => o.has?.(key, x, m.file) ?? "").join("");
  /** The reports that go now. What comes close together goes in one message, but the first one waits 2 minutes at most. */
  const ripe = (all: Waits[], now: number): Waits[] => { const old = all.filter((r) => now - r.at >= FRESH_MS); return old.length === all.length || old.some((r) => now - r.at >= 4 * FRESH_MS) ? old : []; };

  /** woken: the missions whose lead heard words of the review watch, and which. listed: the agents, when this look read them already. */
  const look = async (missions: ReadonlyMap<string, Seen>, woken: Map<string, Word[]>, open: () => Promise<MailPort>, listed?: readonly PortAgent[]): Promise<{ sent: number; stood: Set<string> }> => {
    const now = o.now(), stood = new Set<string>(), state = load();
    let sent = 0;
    const toldOf = (key: string): Told => state.missions[key] ??= untold();
    for (const [key, words] of [...woken]) { const m = missions.get(key); if (m) { heard(m.work, toldOf(key), words, now, state.start); woken.delete(key); } }
    // the clock went back: the next look is now, not later
    if (looked > now) { looked = -Infinity; plan.clear(); later.clear(); }
    const want = [...missions].filter(([key, m]) => {
      if (key.endsWith("/reporter") || !m.work.legs.size || m.work.retired) return false;
      const t = toldOf(key), limit = limitOf(m.work, t, now, state.start), p = plan.get(key), next = p?.read === m.work.read ? p.at : limit;
      // a list that costs nothing also shows a doer that began again after all was told. One list in two hours finds each turn that does not end in time
      return next <= now || (ready(m.work).length > 0 && (t.list === undefined ? now - state.start >= JOB_MS : t.list <= now || t.list > now + JOB_MS)) || ripe(m.work.reports.filter((r) => r.n > t.given && !r.over && !has(key, m, r)), now).length > 0 || (ready(m.work).length > 0 && (newborn || (!!listed && next === Infinity)));
    });
    if ((!listed && now - looked < EACH_MS) || (!want.length && !state.out.length)) { save(state); return { sent, stood }; }
    const port = await open(), roster = listed ?? await port.port.agents("all");
    const first = newborn;
    looked = now; newborn = false;
    /** One message, kept first: a restart sends the same id again, never a second message. It counts as told when Paseo took it. */
    const deliver = async (x: Out, send: () => Promise<unknown>): Promise<void> => {
      if (!state.out.includes(x)) { state.out.push(x); try { save(state); } catch (e) { state.out.pop(); throw e; } }
      await send();
      sent++;
      took(x, now);
    };
    const took = (x: Out, at: number): void => {
      for (const m of x.marks) { const t = toldOf(m.key), seen = missions.get(m.key), w = seen?.work; told(t, x.to, m, at); for (const n of m.given ?? []) over.add(given(m.key, n)); if (seen) for (const x of m.words ?? []) o.brought?.(m.key, x, seen.file); if (w) upTo(m.key, w, t); }
      log.delete(x.to + " " + x.key);
      drop(x);
    };
    const drop = (x: Out): void => { state.out = state.out.filter((y) => y !== x); save(state); };
    const upTo = (key: string, w: Work, t: Told): void => { while (over.has(given(key, t.given + 1))) over.delete(given(key, ++t.given)); w.reports = w.reports.filter((r) => r.n > t.given); };
    const ask = (daemon: PaseoPort, x: Out): Promise<unknown> => daemon.send(x.agent, x.text, { steer: false, from: "mission", messageId: x.id }).catch((e: unknown) => { if (!String(e).includes("agent_request_key_conflict")) throw e; });
    const UNTAKEN = "Paseo did not take the message to it";
    /** A word to a lead. It gives why the lead can not hear it; "": it went, or the next look decides again. */
    const toLead = async (key: string, m: Seen, lead: PortAgent, text: string, mark: Omit<Mark, "key" | "since">, id = ""): Promise<string> => {
      const at = port.owner(lead.id), daemon = at && port.at(at), [p = "", s = ""] = key.split("/");
      // one that is on its way: no second one beside it
      if (state.out.some((x) => x.to === "lead" && x.key === key)) return UNTAKEN;
      if (!daemon) return "";
      // a start or a move of this lead holds its lock: the word waits for the next look
      const lock = o.moving?.(key) ? "busy" : await tryFlock(join(o.dir, p, `.${s}.lock`), 0, true);
      if (lock === "busy") return "it is started or moved to another account now";
      try {
        const same = verified(await daemon.agents("all"), key, "lead", "", HEARS), disk = statSync(m.file);
        // it has a turn now, or the ledger says more: the next look decides again
        if (!same || same.id !== lead.id || !free(same) || disk.size !== m.off || disk.ino !== m.ino) return "";
        const x: Out = { id: id || crypto.randomUUID(), to: "lead", key, agent: lead.id, text, at: now, marks: [{ key, since: toldOf(key).since, ...mark }] };
        try { await deliver(x, () => ask(daemon, x)); } catch (e) {
          if (!state.out.includes(x)) throw e;
          once("lead " + key, `the word to the lead of ${key} waits: ${why(e)}`);
          return UNTAKEN;
        }
        return "";
      } finally { await lock(); }
    };
    for (const x of [...state.out]) try {
      // the silence it tells of is over
      const marks = (m: Mark): boolean => (m.ready ?? []).some((k) => { const [leg = "", at] = k.split(" "); return missions.get(m.key)?.work.legs.get(leg)?.mark === Number(at); });
      if (x.marks.every((m) => !m.given && !m.mute && (m.only || toldOf(m.key).since !== m.since) && !marks(m))) { drop(x); continue; }
      const at = port.owner(x.agent), daemon = at && port.at(at);
      if (now - x.at > AGAIN_MS) { if (daemon && await daemon.messageSeen?.(x.agent, x.id, new Date(x.at).toISOString())) took(x, x.at); else if (daemon || !x.agent || !(await port.port.silent?.(x.agent) ?? []).length) drop(x); continue; }
      if (x.to === "manager") { if (await tellManager(o.dir, x.key, async () => ({ port, roster: [...roster] }), x.text, x.id, HEARS) === "busy") continue; stood.add(x.key); sent++; took(x, now); }
      else if (daemon && verified([...roster], x.key, "lead", x.agent, HEARS)) await deliver(x, () => ask(daemon, x));
    } catch (e) { once(x.to + " " + x.key, `the word to the ${x.to} of ${x.key} waits: ${why(e)}`); }
    const still = new Map<string, { key: string; wake: Wake }[]>();
    for (const [key, m] of want) try {
      const w = m.work, t = toldOf(key), rows = roster.filter((a) => a.status !== "archived" && `${a.labels?.project}/${a.labels?.mission}` === key), leads = rows.filter((a) => a.labels?.role === "lead"), lead = verified(rows, key, "lead", "", THERE);
      const wait = (at: number): void => { plan.set(key, { at, read: w.read }); };
      // kept as the retry of a minute until the agents of this mission were seen: a restart must not wait two hours for a host that was silent
      wait(now + EACH_MS); t.list = now + EACH_MS;
      const doers = rows.filter((a) => a.labels?.role === "doer" && !w.stopped.has(short(a.id))), building = [...w.legs.values()].filter((l) => l.state === "now" && l.review !== "ready" && l.worker !== "");
      // a host that does not answer: nothing is known of its agents, so nothing is told. Only the host where a builder or the
      // lead of this mission was can hide it
      const silent = new Set<string>(), head = lead?.id ?? t.head ?? "";
      // where each was last listed is kept while a leg or the lead's place names it, also while that leg waits for a check
      const named = new Set([...[...w.legs.values()].map((l) => l.worker), head]), on = Object.fromEntries(Object.entries(t.on ?? {}).filter(([id]) => named.has(id)));
      for (const a of roster) if (named.has(a.id)) await keepPlace(on, a.id, port);
      // one that goes while its leg waits for a check is gone too, but only the builder of a leg that is built can hold the mission
      const builds = new Set(building.map((l) => l.worker));
      for (const id of new Set([...w.legs.values()].filter((l) => OPEN.has(l.state) && l.worker !== "").map((l) => l.worker))) {
        const may = await seek(on, id, roster, port);
        if (builds.has(id)) for (const h of may) silent.add(h);
      }
      if (!leads.length) {
        // a lead started anew may be where no look has seen it: on this machine, or on a host with a lead's token of this mission
        const held = new Set((port.leadHosts?.(key) ?? []).map((s) => port.hostOf?.(s)));
        for (const h of await seek(on, head, roster, port)) silent.add(h);
        for (const h of await port.port.silent?.(head) ?? []) if (!port.isHost?.(h) || held.has(h)) silent.add(h);
      } else if (lead && !port.at(port.owner(lead.id) ?? "")) silent.add("the host of its lead");
      else if (lead) for (const h of await seek(on, lead.id, roster, port)) silent.add(h);
      Object.assign(t, { on, ...(head ? { head } : {}) });
      if (silent.size) { once("away " + key, `${key} waits: ${[...silent].join(", ")} does not answer`); gone.delete(key); continue; }
      log.delete("away " + key);
      if (lead) gone.delete(key); else if (!gone.has(key)) gone.set(key, now);
      const out = await o.ends(key, lead ? [...doers, lead] : doers), stopped = lead && out.get(lead.id);
      // the review watch says in some minutes when that stop ends
      if (doers.some((a) => out.get(a.id)?.open)) continue;
      const deaf: Deaf | undefined = !lead ? { why: leads.length > 1 ? `it is listed ${leads.length} times` : "it is not listed" }
        : stopped ? { why: "it stopped on a usage limit " + (stopped.end ? "until " + clock(stopped.end, now) : "with no known end"), ...(stopped.end ? { until: stopped.end } : {}) }
        : lead.status === "error" ? { why: "it stopped on an error" } : lead.asks?.length ? { why: "it waits on an open question" } : lead.status === "initializing" ? { why: "it starts now" } : undefined;
      const limit = doers.length > 0 && doers.every((a) => out.has(a.id)), back = limit ? doers.flatMap((a) => out.get(a.id)!.end ?? []) : [];
      // the first stop that a look saw counts: a new title, or a person who opens the chat, changes the time of an agent at rest too
      const rest: Record<string, number> = {}, asked: Record<string, number> = {};
      for (const a of rows) if (!runs(a)) { const q = ms(a.lastUserMessageAt), same = t.rest[a.id] !== undefined && t.asked[a.id] === q; rest[a.id] = same ? t.rest[a.id]! : ms(a.updatedAt); asked[a.id] = q; }
      // one that worked at the first look of all began before it
      const work: Record<string, number> = {}, did: Record<string, number> = {};
      for (const a of rows) {
        const from = t.rest[a.id] === undefined ? t.work[a.id] : undefined;
        if (runs(a)) work[a.id] = from ?? (ms(a.activeTurnAt) || (first ? state.start - SETTLE_MS : now));
        const end = !runs(a) && from !== undefined && rest[a.id]! - from >= SETTLE_MS ? rest[a.id] : t.did[a.id];
        if (end) did[a.id] = end;
      }
      Object.assign(t, { rest, asked, work, did });
      // of an agent at rest the job counts from its stop, of a turn from its last change, or from the start of this program; both from its last line, when that is later
      const busy = rows.filter(works).map((a) => {
        const began = runs(a) ? Math.max(ms(a.activeTurnAt) || work[a.id]!, state.start) : undefined;
        return { id: a.id, at: Math.max(rest[a.id] ?? Math.max(began!, ms(a.updatedAt)), w.wrote.get(short(a.id)) ?? 0), ...(began ? { turn: true, began } : {}) };
      });
      const jobs = busy.filter((x) => now - x.at >= JOB_MS), old = new Set(jobs.map((x) => x.id)), stuck = jobs.some((x) => x.turn), lost = jobs.find((x) => x.turn && x.id === lead?.id);
      // one that only waits for an agent does not work when that agent has a turn that does not end
      const at = (a: PortAgent): boolean => works(a) && !old.has(a.id) && !(stuck && !runs(a) && !a.jobOnly), others = rows.filter((a) => a.labels?.role !== "lead");
      const facts: Facts = { works: rows.some(at), builds: others.some((a) => runs(a) && at(a)), touched: Math.max(0, ...leads.map((a) => ms(a.updatedAt))), stop: Math.max(0, ...others.map((a) => rest[a.id] ?? 0)), did: Math.max(0, ...others.map((a) => (runs(a) && now - work[a.id]! >= SETTLE_MS ? now : did[a.id] ?? 0))), limit, jobs, hung: Math.max(0, ...jobs.map((x) => x.began ?? 0)),
        leads: leads.some((a) => runs(a) && at(a)), soon: Math.min(...busy.filter((x) => x.turn && !old.has(x.id)).map((x) => x.at + JOB_MS)), reads: rows.some((a) => a.labels?.role === "reviewer" && at(a)), read: Math.max(0, ...rows.filter((a) => a.labels?.role === "reviewer").map((a) => rest[a.id] ?? 0)),
        ...(back.length ? { out: Math.min(...back) } : {}), ...(deaf ? { deaf } : lost ? { deaf: { why: `its turn does not end, and it wrote nothing since ${clock(lost.at, now)}` } } : {}),
        doers: doers.filter((a) => at(a) && building.some((l) => l.worker === a.id)).map((a) => ({ id: a.id, touched: ms(a.updatedAt), asked: work[a.id] ?? ms(a.lastUserMessageAt) })) };
      const local = lead && ["home", "beside"].includes(port.owner(lead.id) ?? "") ? lead.cwd : "";
      const goalsOf = (goals: number[]): { n: number; text?: string }[] => {
        const items = local && goals.length ? pageAt(key.split("/")[1] ?? "", (path) => { try { return readFileSync(join(local, path), "utf8"); } catch { return null; } }).items : [];
        return goals.map((n) => ({ n, ...(items[n - 1] ? { text: items[n - 1] } : {}) }));
      };
      // the reports: one for a turn that ended is Paseo's to tell
      const fresh = w.reports.filter((r) => r.n > t.given && !over.has(given(key, r.n)));
      for (const r of fresh) if (r.over || has(key, m, r) === "told" || r.at < state.start || !doers.some((a) => short(a.id) === r.by && runs(a))) over.add(given(key, r.n));
      const give = ripe(fresh.filter((r) => !over.has(given(key, r.n)) && !has(key, m, r)), now), words = give.flatMap(markOf);
      upTo(key, w, t);
      // a ledger that was written again has fewer
      if (t.given > w.count) t.given = w.count;
      if (give.length && lead && !deaf && free(lead)) await toLead(key, m, lead, goalReports(key, give.map((r) => ({ ...r, by: r.by.slice(6), goals: goalsOf(w.legs.get(r.leg)?.goals ?? []) }))), { given: give.map((r) => r.n), words }, markId(key, words, give.filter((r) => !r.brought).map((r) => [r.leg, r.at, r.text])));
      let wake = due(w, t, now, state.start, facts);
      if (wake?.to === "lead" && lead && free(lead)) {
        const no = await toLead(key, m, lead, goalCheck(key, wake, goalsOf(wake.goals), w.last && { ...w.last, by: w.last.by.slice(6) }, now), { ...(wake.mute ? { mute: wake.mute } : {}), ...(wake.ready ? { ready: wake.ready } : {}), ...(wake.only ? { only: true } : {}) });
        wake = no ? due(w, t, now, state.start, { ...facts, deaf: { why: no } }) : null;
      }
      if (wake?.to === "manager" && !(facts.deaf && !lead && now - gone.get(key)! < GONE_MS)) { const p = key.split("/")[0]!; still.set(p, [...(still.get(p) ?? []), { key, wake }]); }
      wait(nextLook(w, t, now, state.start, facts));
      t.list = Math.max(now + EACH_MS, Math.min(now + JOB_MS, facts.soon ?? Infinity));
      log.delete("look " + key);
    } catch (e) { once("look " + key, `${key}: ${why(e)}; the other missions go on`); }
    for (const [p, rows] of still) {
      const again = later.get(p) ?? 0;
      if (state.out.some((x) => x.to === "manager" && x.key === p)) continue;
      if (again > now) { for (const { key } of rows) plan.set(key, { at: again, read: missions.get(key)!.work.read }); continue; }
      const x: Out = { id: crypto.randomUUID(), to: "manager", key: p, agent: "", text: standsStill(rows.map(({ key, wake }) => ({ key, ...wake })), now), at: now, marks: rows.map(({ key, wake }) => ({ key, since: toldOf(key).since, ...(wake.ready ? { ready: wake.ready } : {}), ...(wake.only ? { only: true } : {}) })) };
      try {
        const got = await tellManager(o.dir, p, async () => ({ port, roster: [...roster] }), x.text, x.id, HEARS, (at, id) => { if (at === "asked") { x.agent = id; state.out.push(x); try { save(state); } catch (e) { state.out.pop(); throw e; } } });
        if (got === "busy") continue;
        sent++;
        stood.add(p);
        took(x, now);
        for (const { key } of rows) plan.delete(key);
      } catch (e) {
        if (!state.out.includes(x)) later.set(p, now + ALONE_MS);
        once("manager " + p, `the manager of ${p}: ${why(e)}`);
      }
    }
    save(state);
    return { sent, stood };
  };
  /** A report with this mark is on its way: it has no answer yet. */
  const going = (key: string, mark: Brought): boolean => load().out.some((x) => x.key === key && x.marks.some((m) => m.words?.some((v) => v.leg === mark.leg && v.what === mark.what && v.at === mark.at)));
  /** The hosts where a builder or the lead of an open leg was listed: the port asks them, also with no lead's token there. */
  const hosts = (key: string, w: Work): string[] => {
    const t = load().missions[key], ids = new Set([...w.legs.values()].filter((l) => OPEN.has(l.state)).map((l) => l.worker));
    if (w.retired || !ids.size) return [];
    ids.add(t?.head ?? "");
    return Object.entries(t?.on ?? {}).flatMap(([id, at]) => (ids.has(id) && at !== "" && at !== NOWHERE ? [at] : []));
  };
  /** For the review watch, which reads the agents more often: whether a silent host can hide this builder. Where it is listed is kept here, for both. */
  const hidden = async (key: string, id: string, rows: readonly PortAgent[], port: MailPort): Promise<boolean> => {
    const state = load(), t = state.missions[key] ??= untold(), on = { ...t.on };
    const may = await seek(on, id, rows, port);
    if (on[id] !== t.on?.[id]) { t.on = on; save(state); }
    return may.length > 0;
  };
  return Object.assign(look, { going, hosts, hidden });
}
