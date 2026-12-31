// The goal loop (mission/mediator-2, the human's word of 12-31): doers report, the lead is woken at 15 minutes of silence, the manager at 30.
// server/mediator.ts calls it in each look, with every ledger already read. It asks no agent, has no timer of its own and no stop hook.
//  - Work stands still (work is ready or taken and nobody works): the lead once, then the manager once.
//  - A doer works and writes nothing: the lead once. The manager never: work goes on.
//  - A doer's report goes to the lead while the doer's turn runs. When the turn ends, Paseo tells the lead.
// A silence from before the first start of this program is told to nobody: an install makes no flood.
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pageAt } from "mission-core/mission-page.ts";
import type { Line, PortAgent } from "mission-core/types.ts";
import { goalCheck, goalReports, standsStill } from "../shared/manager-send.ts";
import { dependencies, parks } from "../shared/review.ts";
import { tellManager } from "./manager-updates.ts";
import type { MailPort } from "./mediator.ts";
import { tryFlock } from "./core/lock.ts";
import { type LimitEnd, short, verified, writer } from "./review-watch.ts";

const MIN = 60_000;
/** The human's word of 12-31: 15 for leaders, 30 for the manager. */
export const LEAD_MS = 15 * MIN, MANAGER_MS = 30 * MIN;
/** The gap between a turn that ends and the next one is no stop. An agent that works and changed nothing for this long sits in one command: it can not report. */
const SETTLE_MS = 5 * MIN;
/** A limit that ends within this time is waited for in silence: the window of one account. A later end is no plan. */
const SOON_MS = 5 * 60 * MIN;
/** How often the agents are read while a mission needs it. */
const EACH_MS = MIN;
/** How often a mission is looked at whose lead is not listed, and a manager is looked for that is not there. */
const ALONE_MS = 10 * MIN;
/** A report this young waits: the turn that wrote it may end now, and then Paseo tells the lead. */
const FRESH_MS = 30_000;
/** A send with no answer goes again, the same id and words, for this long. Then it counts as sent. */
const AGAIN_MS = 10 * MIN;

type Leg = { state: string; review: string; waits: string[]; at: number; worker: string; goals: number[] };
type Report = { leg: string; by: string; at: number; text: string };
/** One mission as its ledger says it. moved: when work last moved; reported: when a doer last wrote a line; readySince: when work last became ready after none was. */
export interface Work {
  legs: Map<string, Leg>; retired: boolean; moved: number; reported: number; readySince: number;
  /** its doers as the ledger names them, those that somebody stopped, and the last line of each */
  doers: Set<string>; stopped: Set<string>; lines: Map<string, number>;
  /** the last note of a doer; the reports that wait, and how many there were in all */
  last?: Report; reports: (Report & { n: number })[]; count: number;
}
export const noWork = (): Work => ({ legs: new Map(), retired: false, moved: 0, reported: 0, readySince: 0, doers: new Set(), stopped: new Set(), lines: new Map(), reports: [], count: 0 });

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

/** Reads one line of a ledger as it is on disk. Each line of a doer is a sign of life. Moved is: a leg is taken, ready for check, returned or done; a stream closes with a check that passed. */
export function readWork(w: Work, raw: string): void {
  if (!SAYS.test(raw)) {
    const by = writer(BY.exec(raw)?.[1] ?? "");
    if (w.doers.has(by)) wrote(w, by, Date.parse(AT.exec(raw)?.[1] ?? ""));
    return;
  }
  let l: Line;
  try { const v: unknown = JSON.parse(raw); if (!v || typeof v !== "object" || Array.isArray(v)) return; l = v as Line; } catch { return; }
  const at = Date.parse(String(l.t)), text = String(l.text ?? ""), by = writer(String(l.by ?? ""));
  if (!Number.isFinite(at)) return;
  const [, id = typeof l.worker === "string" ? l.worker : "", did] = (l.kind === "step" && /^decided: doer (\S+) (start|adopt|stop):/.exec(text)) || [];
  if (id) w.doers.add(short(id));
  if (did === "stop") w.stopped.add(short(id)); else if (did) w.stopped.delete(short(id));
  if (w.doers.has(by)) wrote(w, by, at);
  const parked = parks(l);
  if (parked === false && w.retired) w.readySince = at;
  if (parked !== undefined) w.retired = parked;
  if (l.kind === "result" && l.when === "close" && l.res === "ok") w.moved = Math.max(w.moved, at);
  if (typeof l.leg !== "string") return;
  const old = w.legs.get(l.leg), goals = GOAL.exec(text)?.[1]?.match(/\d+/g)?.map(Number).slice(0, 3) ?? old?.goals ?? [];
  if (l.kind === "note") {
    if (old) old.goals = goals;
    if (!w.doers.has(by) || /^human:/i.test(text)) return;
    w.last = { leg: l.leg, by, at, text: text.replace(/^report:\s*/i, "") };
    if (/^report:/i.test(text)) w.reports.push({ ...w.last, n: ++w.count });
    return;
  }
  if (l.kind !== "leg" || typeof l.state !== "string") return;
  const review = typeof l.review === "string" ? l.review : "", worker = typeof l.worker === "string" ? l.worker : "";
  const waits = l.state === "cut" ? [] : typeof l.waits === "string" ? dependencies(l.waits) : old?.state === "cut" ? [] : old?.waits ?? [];
  const had = ready(w).length > 0, news = old?.state !== l.state || old.review !== review;
  w.legs.set(l.leg, { state: l.state, review, waits, worker, goals, at: news ? at : old.at });
  if (news && (l.state === "now" || (l.state === "done" && old !== undefined && old.review !== "recheck") || (review === "back" && old?.review === "ready"))) w.moved = Math.max(w.moved, at);
  if ((!had && ready(w).length > 0) || (HOLD.test(l.leg) && old?.state === "ask" && l.state !== "ask")) w.readySince = at;
}
const wrote = (w: Work, by: string, at: number): void => { if (Number.isFinite(at)) { w.reported = Math.max(w.reported, at); w.lines.set(by, Math.max(w.lines.get(by) ?? 0, at)); } };

/** What the ledger cannot say. works: an agent of the mission has a turn, a queue or a job (one with an open permission waits, it does not work). touched: the last change of one of
 *  them (it goes on while an agent works, and stands still in one long command). limit: no doer can work, and one stopped on a usage limit. out: when the first of them is back, if that is stated.
 *  doers: those that have a leg and work. */
export interface Facts { works: boolean; touched: number; limit?: boolean; out?: number; doers?: { id: string; touched: number }[] }
/** What was told of one mission, kept over a restart. since: the start of the silence; lead, manager: when each heard of it, 0 for not yet. out: the last stated end of a limit.
 *  began: when each doer began to work, as the looks saw it; mute: of each doer the start of the silence that the lead heard of; given: how many reports are dealt with. */
export interface Told { since: number; lead: number; manager: number; out?: number; began: Record<string, number>; mute: Record<string, number>; given: number }
export const untold = (given = 0): Told => ({ since: 0, lead: 0, manager: 0, began: {}, mute: {}, given });
export type Wake = { to: "lead" | "manager"; since: number; legs: string[]; why: string; goals: number[]; told: number; mute?: string[] };

/** Brings the silence up to date. A report, a move, work that became ready or a limit that ended starts a new one. start: the first start of this program; an older silence counts as told. */
function silence(w: Work, t: Told, now: number, start: number): void {
  let since = Math.max(w.moved, w.reported, w.readySince, t.since);
  if (t.out !== undefined && t.out <= now && t.out > since + (t.lead ? SETTLE_MS : 0)) since = t.out;
  if (since === t.since && since > 0) return;
  const old = since < start ? start : 0;
  Object.assign(t, { since, lead: old, manager: old });
}

/** The lead heard another word of Mission in this silence (server/review-watch.ts): it needs no goal check beside it. */
export function heard(w: Work, t: Told, now: number, start: number): void { silence(w, t, now, start); t.lead ||= now; }

/** The wake that is due now, or null. It changes only what the looks saw (since, out, began); told() marks a wake as told. */
export function due(w: Work, t: Told, now: number, start: number, f: Facts, first = false): Wake | null {
  if (f.out !== undefined) t.out = f.out; else if ((t.out ?? 0) > now) delete t.out;
  // a doer that works at the first start of all may be silent for long: that silence is old too
  t.began = Object.fromEntries((f.doers ?? []).map((d) => [d.id, t.began[d.id] ?? (first ? start - 1 : now)]));
  silence(w, t, now, start);
  const legs = ready(w);
  if (!legs.length || w.retired || onHold(w) || (t.out !== undefined && t.out > now && t.out - now <= SOON_MS)) return null;
  const from = (id: string): number => Math.max(t.began[id] ?? now, w.lines.get(short(id)) ?? 0);
  const mute = (f.doers ?? []).filter((d) => from(d.id) >= start && now - d.touched < SETTLE_MS && now - from(d.id) >= LEAD_MS && t.mute[d.id] !== from(d.id)).map((d) => d.id);
  const rests = !f.works && now - f.touched >= SETTLE_MS;
  const to = mute.length || (!t.lead && now - t.since >= LEAD_MS && rests) ? "lead"
    : t.lead && !t.manager && now - t.since >= MANAGER_MS && now - t.lead >= MANAGER_MS - LEAD_MS && rests ? "manager" : null;
  if (!to) return null;
  const leg = (id: string): Leg => w.legs.get(id)!, begun = (l: Leg): number => Number(l.review === "ready" || l.review === "back" || l.state === "now");
  // the leg of the silent doer first, then what was begun, then the newest
  const his = (l: Leg): number => Number(l.state === "now" && mute.includes(l.worker));
  legs.sort((a, b) => his(leg(b)) - his(leg(a)) || begun(leg(b)) - begun(leg(a)) || leg(b).at - leg(a).at);
  const top = leg(legs[0]!);
  const why = mute.length ? "a doer works and does not report" : t.since === t.out ? "the usage limit of its builder ended and nobody went on" : f.limit ? "its builder stopped on a usage limit"
    : top.review === "ready" ? "it waits for the lead's check" : top.review === "back" ? "it was returned and nobody took it" : top.state === "now" ? "it is taken and nobody works on it" : "it is ready and has no builder";
  return { to, since: mute.length ? Math.min(...mute.map(from)) : t.since, legs, why, goals: top.goals, told: t.lead, ...(mute.length ? { mute } : {}) };
}
/** A silent doer that the lead hears of is also its word on this silence of the mission: when that doer then stops, the manager is next. */
export function told(w: Work, t: Told, k: Wake, now: number): void {
  for (const id of k.mute ?? []) t.mute[id] = Math.max(t.began[id] ?? now, w.lines.get(short(id)) ?? 0);
  if (k.to === "manager") t.manager = now; else t.lead ||= now;
}
/** Whether the agents must be read for this mission: something can be due that the ledger alone does not rule out. */
export function needs(w: Work, t: Told, now: number, start: number): boolean {
  if (w.retired) return false;
  silence(w, t, now, start);
  return w.reports.some((r) => r.n > t.given && now - r.at >= FRESH_MS) || [...w.legs.values()].some((l) => l.state === "now" && l.review !== "ready" && l.worker !== "")
    || (ready(w).length > 0 && ((!t.manager && now - t.since >= LEAD_MS) || (t.out ?? 0) > now));
}

/** A mission in one look: its ledger, how far it was read, and what it says. */
export interface Seen { file: string; off: number; ino: number; work: Work }
/** A send that got no answer yet: it goes again with this id and these words, also after a restart, and Paseo takes an id once. */
type Out = { id: string; to: "lead" | "manager"; key: string; agent: string; text: string; at: number };
type Saved = { version: 1; start: number; missions: Record<string, Told>; out: Out[] };
/** What a file of this version holds; null: it is none, or damaged. Then this is a first start: silences from before now are told to nobody. */
function kept(raw: unknown): Saved | null {
  const s = raw as Saved | null, num = (...x: unknown[]): boolean => x.every((v) => typeof v === "number" && Number.isFinite(v)), all = (x: unknown): boolean => !!x && typeof x === "object" && !Array.isArray(x) && num(...Object.values(x));
  if (s?.version !== 1 || !num(s.start) || !Array.isArray(s.out) || !s.missions || typeof s.missions !== "object") return null;
  const ok = Object.values(s.missions).every((t) => num(t?.since, t?.lead, t?.manager, t?.given, t?.out ?? 0) && all(t.began) && all(t.mute))
    && s.out.every((x) => [x?.id, x?.to, x?.key, x?.agent, x?.text].every((v) => typeof v === "string") && num(x.at));
  return ok ? s : null;
}

/** ends: the doers of a mission that stopped on a usage limit (server/review-watch.ts). moving: a person moves this lead to another account now.
 *  It gives the number of sends Paseo took, and the projects whose manager heard that work stands still. */
export function goalLoop(o: { dir: string; now: () => number; say?: (line: string) => void; ends: (key: string, doers: PortAgent[]) => Promise<Map<string, LimitEnd>>; moving?: (key: string) => boolean }) {
  const file = join(o.dir, ".goal-loop.json"), start = Math.floor(o.now() / 1000) * 1000;
  let saved: Saved | undefined, disk = "", newborn = false, looked = -Infinity;
  /** when a mission, or a manager, that is not there is looked at again; the reports that need no send any more; what the log said of each manager */
  const later = new Map<string, number>(), over = new Set<string>(), log = new Map<string, string>();
  const waits = (what: string, now: number): boolean => { const at = later.get(what) ?? 0; return at > now && at <= now + ALONE_MS; };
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

  return async (missions: ReadonlyMap<string, Seen>, woken: Set<string>, open: () => Promise<MailPort>): Promise<{ sent: number; stood: Set<string> }> => {
    const now = o.now(), stood = new Set<string>(), state = load();
    let sent = 0;
    const toldOf = (key: string): Told => state.missions[key] ??= untold();
    for (const key of [...woken]) { const m = missions.get(key); if (m) { heard(m.work, toldOf(key), now, state.start); woken.delete(key); } }
    // the clock went back: the next look is now, not later
    if (looked > now) looked = -Infinity;
    const want = [...missions].filter(([key, m]) => !key.endsWith("/reporter") && m.work.legs.size > 0 && !waits(key, now) && needs(m.work, toldOf(key), now, state.start));
    if (now - looked < EACH_MS || (!want.length && !state.out.length)) { save(state); return { sent, stood }; }
    looked = now;
    const port = await open(), roster = await port.port.agents("all"), first = newborn && now - start < EACH_MS;
    newborn = false;
    /** Kept first, then sent: a restart between the two sends the same id again, never a second message. commit marks it as told; a file that can not be written sends nothing. */
    const keep = (x: Out, t: Told[], commit: () => void): void => {
      const before = t.map((one) => structuredClone(one));
      commit();
      state.out.push(x);
      try { save(state); } catch (e) { t.forEach((one, i) => Object.assign(one, before[i])); state.out.pop(); throw e; }
    };
    const done = (x: Out): void => { state.out = state.out.filter((y) => y !== x); save(state); };
    const toLead = async (key: string, m: Seen, lead: PortAgent, text: string, commit: () => void): Promise<void> => {
      const at = port.owner(lead.id), daemon = at && port.at(at), [p = "", s = ""] = key.split("/");
      if (!daemon || o.moving?.(key)) return;
      // a start or a move of this lead holds its lock: the word waits for the next look
      const lock = await tryFlock(join(o.dir, p, `.${s}.lock`), 0, true);
      if (lock === "busy") return;
      try {
        const same = verified(await daemon.agents("all"), key, "lead", ""), disk = statSync(m.file);
        // it has a turn now, or the ledger says more: the next look decides again
        if (!same || same.id !== lead.id || !free(same) || disk.size !== m.off || disk.ino !== m.ino) return;
        const x: Out = { id: crypto.randomUUID(), to: "lead", key, agent: lead.id, text, at: now };
        keep(x, [toldOf(key)], commit);
        await daemon.send(lead.id, text, { steer: false, from: "mission", messageId: x.id }).catch((e: unknown) => { if (!String(e).includes("agent_request_key_conflict")) throw e; });
        sent++;
        done(x);
      } finally { await lock(); }
    };
    for (const x of [...state.out]) try {
      if (now - x.at > AGAIN_MS) { done(x); continue; }
      if (x.to === "manager") { if (await tellManager(o.dir, x.key, async () => ({ port, roster }), x.text, x.id) === "busy") continue; stood.add(x.key); }
      else {
        const at = port.owner(x.agent), daemon = at && port.at(at);
        if (!daemon || !verified(roster, x.key, "lead", x.agent)) continue;
        await daemon.send(x.agent, x.text, { steer: false, from: "mission", messageId: x.id }).catch((e: unknown) => { if (!String(e).includes("agent_request_key_conflict")) throw e; });
      }
      sent++;
      done(x);
    } catch (e) { o.say?.(`goal loop: the word on ${x.key} waits: ${why(e)}`); }
    const still = new Map<string, { key: string; wake: Wake }[]>();
    for (const [key, m] of want) try {
      const w = m.work, t = toldOf(key), rows = roster.filter((a) => a.status !== "archived" && `${a.labels?.project}/${a.labels?.mission}` === key), lead = verified(roster, key, "lead", "");
      // no lead that can hear it, or a doer on a host that does not answer now: nothing is known, so nothing is told
      if (!lead) { later.set(key, now + ALONE_MS); continue; }
      const doers = rows.filter((a) => a.labels?.role === "doer" && !w.stopped.has(short(a.id))), building = [...w.legs.values()].filter((l) => l.state === "now" && l.review !== "ready" && l.worker !== "");
      let away = false;
      for (const id of new Set(building.map((l) => l.worker))) if (!rows.some((a) => a.id === id) && (await port.port.silent?.(id) ?? []).length > 0) away = true;
      if (away) continue;
      const out = await o.ends(key, doers);
      // the review watch says in some minutes when that stop ends
      if ([...out.values()].some((x) => x.open)) continue;
      const limit = doers.length > 0 && doers.every((a) => out.has(a.id)), back = limit ? [...out.values()].flatMap((x) => x.end ?? []) : [];
      const changed = (a: PortAgent): number => Date.parse(a.updatedAt ?? "") || 0;
      const facts: Facts = { works: rows.some(works), touched: Math.max(0, ...rows.map(changed)), limit, ...(back.length ? { out: Math.min(...back) } : {}),
        doers: doers.filter((a) => works(a) && building.some((l) => l.worker === a.id)).map((a) => ({ id: a.id, touched: changed(a) })) };
      const near = ["home", "beside"].includes(port.owner(lead.id) ?? "");
      const goalsOf = (goals: number[]): { n: number; text?: string }[] => {
        const items = near && goals.length ? pageAt(key.split("/")[1] ?? "", (path) => { try { return readFileSync(join(lead.cwd, path), "utf8"); } catch { return null; } }).items : [];
        return goals.map((n) => ({ n, ...(items[n - 1] ? { text: items[n - 1] } : {}) }));
      };
      // the reports: one for a turn that ended is Paseo's to tell
      const name = (r: { n: number }): string => key + " " + r.n, fresh = w.reports.filter((r) => r.n > t.given && !over.has(name(r)));
      for (const r of fresh) if (r.at < state.start || !doers.some((a) => short(a.id) === r.by && runs(a))) over.add(name(r));
      const give = fresh.filter((r) => !over.has(name(r)) && now - r.at >= FRESH_MS), upTo = (): void => { while (over.has(key + " " + (t.given + 1))) over.delete(key + " " + ++t.given); w.reports = w.reports.filter((r) => r.n > t.given); };
      upTo();
      // a ledger that was written again has fewer
      if (t.given > w.count) t.given = w.count;
      if (give.length && free(lead)) await toLead(key, m, lead, goalReports(key, give.map((r) => ({ ...r, by: r.by.slice(6), goals: goalsOf(w.legs.get(r.leg)?.goals ?? []) }))), () => { for (const r of give) over.add(name(r)); upTo(); });
      const wake = due(w, t, now, state.start, facts, first);
      if (!wake) continue;
      if (wake.to === "lead") { if (free(lead)) await toLead(key, m, lead, goalCheck(key, wake, goalsOf(wake.goals), w.last && { ...w.last, by: w.last.by.slice(6) }, now), () => told(w, t, wake, now)); }
      else { const p = key.split("/")[0]!; still.set(p, [...(still.get(p) ?? []), { key, wake }]); }
    } catch (e) { o.say?.(`goal loop: ${key}: ${why(e)}; the other missions go on`); }
    for (const [p, rows] of still) if (!waits("manager " + p, now)) try {
      const x: Out = { id: crypto.randomUUID(), to: "manager", key: p, agent: "", text: standsStill(rows.map(({ key, wake }) => ({ key, ...wake })), now), at: now };
      const got = await tellManager(o.dir, p, async () => ({ port, roster }), x.text, x.id, (at) => {
        if (at === "asked") keep(x, rows.map((r) => toldOf(r.key)), () => { for (const { key, wake } of rows) told(missions.get(key)!.work, toldOf(key), wake, now); });
      });
      if (got === "busy") continue;
      sent++;
      stood.add(p);
      done(x);
      log.delete(p);
    } catch (e) {
      later.set("manager " + p, now + ALONE_MS);
      if (log.get(p) !== why(e)) o.say?.(`goal loop: the manager of ${p}: ${why(e)}`);
      log.set(p, why(e));
    }
    save(state);
    return { sent, stood };
  };
}
