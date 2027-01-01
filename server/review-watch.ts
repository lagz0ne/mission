// Recovery for the mission lead, separate from Project chat. Keep the latest state of each leg only. A wake says something new, or it
// does not go out: not what the lead wrote itself, not what was sent before, also over a restart (mission/mediator-2, leg wake-repeats).
import { createHash } from "node:crypto";
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capsule, createScope, operation } from "@tinkered/core";
import { GO_LIMIT, goTime, turnLimits } from "mission-core/accounts.ts";
import { jobAtLimit } from "./doer-heal.ts";
import { type GoStop, stopOf, isGoStop, sameEnd } from "./go-stop.ts";
import type { Line, PaseoPort, PortAgent } from "mission-core/types.ts";
import { dependencies, needsWatch } from "../shared/review.ts";
import type { Word } from "./goal-loop.ts";
import type { MailPort } from "./mediator.ts";

/** One leg as its last line says it. id: that line's own mark, the same after a restart; by, at: who wrote it, and when; n: its place among the lines of the road. stopped: who
 *  stopped its worker; corrected: who wrote a correction of the human on it, whose new leg line names the doer. ready: the commit that came back; left: the last blocker or question of its worker. */
export type WatchRow = { state: string; waits: string[]; worker: string; review: string; id: string; by: string; at: number; n: number; stopped?: string; corrected?: { t: string; by: string }; ready?: Back; left?: Back };
/** What a doer brought to its lead. is: the commit, or a mark of its words; id: the line that brought it; since: who wrote what can answer it from then on. */
type Back = { is: string; id: string; at: number; since: string[] };
export type WatchRoad = Map<string, WatchRow>;
/** The lines this reads beside those of a leg: a correction of the human, a blocker of the doer, an answer of the lead. */
export const NOTE = /"kind"\s*:\s*"note"/;
/** How a doer begins a note that its lead must act on. */
export const LEFT = /^(found:\s*)?(blocked|blocker|question|missing|needs?)\b/i;
export function track(road: WatchRoad, line: Line) {
  const text = String(line.text ?? ""), by = String(line.by ?? ""), t = String(line.t ?? "");
  const stop = line.kind === "step" && /^decided: doer (\S+) (start|adopt|stop):/.exec(text);
  if (stop) for (const l of road.values()) if (l.worker === stop[1]) { if (stop[2] === "stop") l.stopped = by; else delete l.stopped; }
  if (typeof line.leg !== "string") return;
  const old = road.get(line.leg);
  if (line.kind === "note" && old && /^human:\s*\S/i.test(text)) old.corrected = { t, by };
  if (line.kind === "note" && old) {
    // the lead's note answers a blocker, not when it only writes down what the human said; no note answers a return
    if (!/^human:/i.test(text)) old.left?.since.push(by);
    const is = hash(text);
    if (LEFT.test(text) && writer(by) === short(old.worker) && old.left?.is !== is) old.left = { is, id: hash([t, by, line.leg, text]), at: Date.parse(t), since: [] };
  }
  if (line.kind !== "leg" || typeof line.state !== "string") return;
  // a cut leg waits on nothing: its mark is its own line only
  const waits = line.state === "cut" ? [] : typeof line.waits === "string" ? dependencies(line.waits) : old?.state === "cut" ? [] : old?.waits ?? [];
  const worker = typeof line.worker === "string" ? line.worker : "", review = typeof line.review === "string" ? line.review : "";
  const id = hash([t, by, line.leg, line.state, review, worker, waits, text]).slice(0, 16), at = Date.parse(t);
  // any other leg line between two ready lines makes the second one a new return, also of the same commit; a leg that left now was sent back, so the same words are new then
  let ready = review === "ready" && old?.review === "ready" ? old.ready : undefined;
  const left = line.state === "now" ? old?.left : undefined, is = /^ready for check ([0-9a-f]{7})/i.exec(text)?.[1]?.toLowerCase() ?? id;
  for (const b of [ready, left]) b?.since.push(by);
  if (review === "ready" && ready?.is !== is) ready = { is, id, at, since: [by] };
  road.set(line.leg, { state: line.state, waits, worker, review, id, ...(ready ? { ready } : {}), ...(left ? { left } : {}),
    by: old?.corrected?.t === t ? old.corrected.by : by, at, n: 1 + Math.max(0, ...[...road.values()].map((l) => l.n)), ...(worker !== "" && worker === old?.worker && old.stopped !== undefined ? { stopped: old.stopped } : {}) });
}
/** What a wake on a leg is about: its line, and the lines of what it waits on. */
const about = (road: WatchRoad, l: WatchRow): string => [l, ...l.waits.flatMap((w) => road.get(w) ?? [])].map((x) => x.id).join(":");
const hash = (x: unknown): string => createHash("sha256").update(JSON.stringify(x)).digest("hex");
/** What a doer brought that the lead hears of once, whoever says it: a commit that is ready for check, or a blocker or a question; at: the time of its line. */
export type Brought = { leg: string; what: "ready" | "left"; at: number };
/** The id of a message that tells of these, the same from the watch and from the goal loop, also after a restart: Paseo takes an id once. rest: what else the message says. */
export const markId = (key: string, marks: Brought[], rest: unknown[] = []): string => hash([key, marks.map((m) => [m.leg, m.what, m.at]).sort(), ...rest]);
/** An agent as the ledger names it, and the one that wrote a line, without its host. */
export const short = (id: string): string => "paseo-" + id.slice(0, 7), writer = (by: string): string => by.split("@")[0] ?? "";

/** able: the states in which the caller takes it. */
export function verified(rows: PortAgent[], key: string, role: string, worker: string, able: readonly string[] = ["idle", "running"]) {
  const found = rows.filter(a => a.labels?.role === role && a.labels.project + "/" + a.labels.mission === key &&
    (!worker || a.id === worker) && a.status !== "archived");
  const a = found[0], tag = a?.metadata?.mission as Record<string, unknown> | undefined;
  if (!a || found.length !== 1 || tag?.key !== key || (tag.role ?? "lead") !== role ||
    (tag.workspace && tag.workspace !== a.workspaceId) || !able.includes(a.status)) return;
  return a;
}

/** A send with no answer goes again after this long when the chat does not have it: the word to a lead, and the one to stop work on a cut leg. */
const AGAIN_MS = 30 * 60_000, CUT_AGAIN_MS = 5 * 60_000;
/** How often a doer at rest is looked at, whose leg the lead wrote on last. */
const REST_MS = 10 * 60_000;
/** How long after a stated end the word on a doer that waited for it still waits: the account keeper looks each minute, and tells it to go on itself. */
const BACK_MS = 3 * 60_000;
/** The lead waits in silence for a stated end that is at most this far from the stop. A later one, as of a weekly limit, is no plan: it must be able to ask for another builder. */
const NEAR_MS = 5 * 60 * 60_000;
const limits = operation({ label: "review-watch.limits", depends: { turnLimits }, run: ({ turnLimits }, { input }: { input: { agents: PortAgent[]; now: number } }) => turnLimits.run({ input: { ...input, all: true } }) });
const reads = capsule({ label: "review-watch", config: {}, exports: { limits } })({});
/** A doer that stopped on a usage limit that says when it ends: until when the word on its legs waits, that end, and if it is far from the stop. told: the lead heard of that end. */
type Rest = { until: number; end: number; far: boolean; told?: boolean };
async function waitsUntil(doers: PortAgent[], now: number, counted: (a: PortAgent) => Promise<Rest>): Promise<Map<string, Rest>> {
  const stopped = doers.filter(a => a.lastError && a.status !== "running" && (a.busy !== true || jobAtLimit(a))), go = stopped.filter(a => GO_LIMIT.test(a.lastError ?? "")), agents = stopped.filter(a => !go.includes(a));
  const back = new Map(await Promise.all(go.map(async a => [a.id, await counted(a)] as const)));
  if (!agents.length) return back;
  const live = await createScope({ capsules: [reads] }).ready;
  try { for (const l of await live.run(reads.limits, { input: { agents, now } })) if (l.stated && l.agent) back.set(l.agent, { until: l.until + BACK_MS, end: l.until, far: l.until - (l.changed ?? now) > NEAR_MS }); }
  finally { await live.close(); }
  return back;
}
/** told: what needs no word any more on a leg (about); there: the one whose worker was seen after it; ran: the one after which it worked. ready, left: the line that brought the commit, or the
 *  blocker, that the lead heard of, from this watch or from the goal loop; upto: the time of that blocker; far: the stop with a far end that it heard of. out: the sends that got no answer; a line in it is a mark "left <id>" or "far <id>" when it says only that. */
type Out = { id: string; key: string; agent: string; at: number; cut: boolean; legs: [slot: string, line: string][] };
type Known = { told?: string; there?: string; ran?: string; ready?: string; left?: string; upto?: string; far?: string };
/** The last stop of a doer on OpenCode Go (server/go-stop.ts). told: the lead heard of its end. An older version drops these. */
type Stop = GoStop & { told?: boolean };
type Saved = { version: 1; since: number; legs: Record<string, Known>; out: Out[]; stops: Record<string, Stop> };
/** What a file of this version holds, without the entries that are damaged; null: it is none. */
function keptWakes(raw: unknown): Saved | null {
  const obj = (x: unknown): Record<string, unknown> => (x !== null && typeof x === "object" && !Array.isArray(x) ? { ...x } : {}), text = (x: unknown): x is string => typeof x === "string";
  const { version, since, legs, out, stops } = obj(raw);
  if (version !== 1 || typeof since !== "number" || !Number.isFinite(since)) return null;
  return { version, since, legs: Object.fromEntries(Object.entries(obj(legs)).map(([slot, l]) => [slot, Object.fromEntries(Object.entries(obj(l)).filter(([, v]) => text(v)))])),
    out: (Array.isArray(out) ? out : []).filter((x: unknown): x is Out => {
      const o = obj(x);
      return [o.id, o.key, o.agent].every(text) && Number.isFinite(o.at) && Math.abs(Number(o.at)) <= 8.64e15 && typeof o.cut === "boolean" && Array.isArray(o.legs) && o.legs.every((l) => Array.isArray(l) && l.length === 2 && l.every(text));
    }), stops: Object.fromEntries(Object.entries(obj(stops)).filter((x): x is [string, Stop] => isGoStop(x[1]))) };
}

/** A doer that stopped on a usage limit. end: when that ends, if it is stated. open: this watch still reads when that is. */
export type LimitEnd = { end?: number; open?: boolean };
/** told: the lead of this mission got a word of this watch on these legs, sent then. listed: the agents that a look read. going: the goal loop sends this mark now and has no answer yet. */
export function reviewWatch(dir: string, now: () => number, say?: (s: string) => void, told?: (key: string, words: Word[]) => void, listed?: (rows: PortAgent[]) => void, going: (key: string, mark: Brought) => boolean = () => false, hidden: (key: string, worker: string, rows: readonly PortAgent[], port: MailPort) => Promise<boolean> = async () => false) {
  const file = join(dir, ".review-wakes.json"), due = new Map<string, number>(), since = Math.floor(now() / 1000) * 1000;
  // missing: the legs whose worker one look did not list
  const missing = new Set<string>();
  // unsaved: the last write failed, so the next look writes again
  let saved: Saved | undefined, unsaved = false;
  const save = (s: Saved): void => {
    unsaved = true;
    const tmp = file + "." + process.pid + ".tmp";
    writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    renameSync(tmp, file);
    unsaved = false;
  };
  /** The first start knows nothing of what was sent before: a line from before it is taken as told. */
  const load = (): Saved => {
    if (saved) return saved;
    let raw: unknown = null;
    try { raw = JSON.parse(readFileSync(file, "utf8")); }
    catch (e) { if (!(e instanceof SyntaxError) && (e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    const had = keptWakes(raw);
    if (had) return saved = had;
    const first: Saved = { version: 1, since, legs: {}, out: [], stops: {} };
    save(first);
    return saved = first;
  };
  /** Those of these doers that stopped on a usage limit. The end of a stop on OpenCode Go is the one that this watch keeps, when it has one. */
  const ends = async (key: string, doers: PortAgent[]): Promise<Map<string, LimitEnd>> => {
    const out = new Map<string, LimitEnd>(), agents = doers.filter(a => {
      if (!a.lastError || a.status === "running" || a.busy === true) return false;
      const stop = GO_LIMIT.test(a.lastError) ? load().stops[key + " " + a.id] : undefined;
      if (stop?.open) out.set(a.id, { open: true }); else if (stop?.end) out.set(a.id, { end: stop.end });
      return !out.has(a.id);
    });
    if (!agents.length) return out;
    const live = await createScope({ capsules: [reads] }).ready;
    try { for (const l of await live.run(reads.limits, { input: { agents, now: now() } })) if (l.agent && !l.refused) out.set(l.agent, l.stated ? { end: l.until } : {}); }
    finally { await live.close(); }
    return out;
  };
  const look = async (key: string, ledger: string, offset: number, ino: number, road: WatchRoad, open: () => Promise<MailPort>) => {
    if (key.endsWith("/reporter") || !/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/.test(key)) return 0;
    let count = 0, state: Saved;
    const wait = (e: unknown): void => say?.(`review watch for ${key} waits: ${String(e)}`);
    try { state = load(); } catch (e) { wait(e); return 0; }
    if (unsaved) try { save(state); } catch (e) { wait(e); }
    const known = (slot: string) => state.legs[slot] ??= {}, legOf = (slot: string) => road.get(slot.slice(key.length + 1));
    const heard = (slot: string, line: string, at: number): void => {
      const [, what, id] = /^(left|far) (.+)$/.exec(line) ?? [], l = legOf(slot);
      if (what === "left" || what === "far") known(slot)[what] = id;
      if (what === "left" && l?.left?.id === id) known(slot).upto = String(l.left.at);
      const [worker, end] = what === "far" ? id!.split(" ") : [], stop = state.stops[key + " " + worker];
      if (stop && String(stop.end) === end) stop.told = true;
      if (what) return;
      // it says nothing of a line that came after it
      if (l && line === about(road, l)) Object.assign(known(slot), { told: line }, l.review === "ready" && l.ready ? { ready: l.ready.id } : {}, l.left && l.left.at <= at ? { left: l.left.id, upto: String(l.left.at) } : {});    };
    /** What the goal loop has to know of a word: each leg of it, and whether it says that its work came back. */
    const named = (legs: [slot: string, line: string][], at: number): Word[] => legs.map(([slot, line]) => { const l = legOf(slot); return { leg: slot.slice(key.length + 1), at, ready: l?.review === "ready" && line === about(road, l) }; });
    /** What a word says that a doer brought, when the lead did not hear it yet. */
    const markOf = ([slot, line]: [slot: string, line: string]): Brought | undefined => {
      const l = legOf(slot), leg = slot.slice(key.length + 1), had = state.legs[slot];
      if (line.startsWith("left ")) return l?.left && l.left.id === line.slice(5) ? { leg, what: "left", at: l.left.at } : undefined;
      return l?.review === "ready" && l.ready && had?.ready !== l.ready.id && line === about(road, l) ? { leg, what: "ready", at: l.ready.at } : undefined;
    };
    const sending = (slot: string, line: string): boolean => state.out.some(o => o.legs.some(([s, x]) => s === slot && x === line));
    let roster: Promise<PortAgent[]> | undefined;
    const list = async (port: PaseoPort): Promise<PortAgent[]> => { const rows = await port.agents("all"); listed?.(rows); return rows; };
    // a send with no answer may have arrived: it counts as sent once the chat has it, and goes again much later when it has not
    for (const o of state.out.filter(o => o.key === key && (due.get(o.id) ?? 0) <= now())) {
      due.set(o.id, now() + CUT_AGAIN_MS);
      let seen: boolean | undefined;
      try {
        const port = await open();
        await (roster ??= list(port.port));
        const host = port.owner(o.agent), daemon = host && port.at(host);
        seen = daemon ? await daemon.messageSeen?.(o.agent, o.id, new Date(o.at).toISOString()) : false;
      } catch (e) { wait(e); }
      if (!seen && now() - o.at < (o.cut ? CUT_AGAIN_MS : AGAIN_MS)) continue;
      if (seen) for (const [slot, line] of o.legs) heard(slot, line, o.at);
      if (seen && !o.cut) told?.(key, named(o.legs, o.at));
      state.out = state.out.filter(x => x !== o);
      due.delete(o.id);
      try { save(state); } catch (e) { wait(e); }
    }
    type Leg = { slot: string; row: WatchRow; line: string; old: boolean };
    // held: the legs that a doer has. Its stop on a limit is about them all, also about those the lead heard of
    const groups = new Map<string, Leg[]>(), held: Leg[] = [], quiet = "rest " + key;
    for (const [leg, l] of road) {
      const cut = l.review === "cut" && l.state === "cut" && !!l.worker;
      const blocked = l.waits.some(w => !["done","cut"].includes(road.get(w)?.state ?? ""));
      if (!l.review || (!cut && !needsWatch(l.state, false, blocked))) continue;
      const slot = key + "/" + leg, line = about(road, l);
      // of a line from before the first start only a doer that works and then leaves its leg is news
      const old = [l, ...l.waits.flatMap(w => road.get(w) ?? [])].every(x => !(x.at >= state.since)), told = state.legs[slot]?.told === line;
      if (!cut && l.state === "now" && l.worker) held.push({ slot, row: l, line, old });
      if (told && !cut && l.state === "now" && l.worker && l.review !== "ready" && (due.get(quiet) ?? 0) <= now() && !groups.has("")) groups.set("", []);
      if (told || (due.get(slot + line) ?? 0) > now() || sending(slot, line)) continue;
      if (old && (cut || l.state !== "now" || !l.worker || l.review === "ready")) continue;
      const recipient = cut ? l.worker : "";
      const group = groups.get(recipient) ?? [];
      group.push({ slot, row: l, line, old });
      groups.set(recipient, group);
    }
    for (const [worker, group] of groups) {
      for (const { slot, line } of group) due.set(slot + line, now() + 60000);
      if (!worker) due.set(quiet, now() + REST_MS);
      try {
        const port = await open(), rows = await (roster ??= list(port.port));
        const cut = !!worker, role = cut ? "doer" : "lead";
        // a builder whose host does not answer is not known to be gone, or at rest: the goal loop's rule (server/goal-loop.ts hides)
        const unseen = new Set<string>();
        if (!cut) for (const id of new Set([...group, ...held].map(g => g.row.worker))) if (id && await hidden(key, id, rows, port)) unseen.add(id);
        const target = verified(rows, key, role, worker);
        if (!target) continue;
        const host = port.owner(target.id), daemon = host && port.at(host);
        if (!daemon) continue;
        const same = verified(await daemon.agents("all"), key, role, worker);
        if (!same || same.id !== target.id) continue;
        // one that stopped on a usage limit does not work, also when a background job of it runs on
        const active = (a: PortAgent) => a.status === "running" || (a.busy === true && !jobAtLimit(a)) || !!a.asks?.length;
        // a lead that only waits for its doer to end is busy for Paseo as long as that doer works: it can hear what came back before that (01-01, 00:47 to 01:34)
        const waits = same.status !== "running" && active(same) && !same.asks?.length;
        const before = JSON.stringify([state.legs, state.stops]), mine = (by?: string) => by !== undefined && writer(by) === short(same.id);
        const at = (id: string) => rows.find(a => a.id === id && a.status !== "archived");
        /** A blocker or a question of a doer that the lead did not hear of, answer or write on after it: the line that tells of it. */
        const unheard = (slot: string, { left: b }: WatchRow): string[] => (b && b.at >= state.since && !b.since.some(mine) && state.legs[slot]?.left !== b.id ? ["left " + b.id] : []);
        /** Whether a leg has something new for the lead. */
        const news = ({ slot, row, line, old }: Leg): boolean => {
          const doer = at(row.worker), works = !!doer && active(doer) && !doer.asks?.length, had = state.legs[slot]?.told?.split(":") ?? [], own = had[0] === row.id;
          // what another one wrote on a leg that it waits on, after its own line: from before it the lead knew
          const freed = row.waits.flatMap(w => road.get(w) ?? []).some(x => x.n > row.n && !mine(x.by) && !had.includes(x.id));
          // its own line says nothing of it while its host is silent, as while its turn runs; a return and what another one wrote do
          if (unseen.has(row.worker) && row.state === "now" && row.review !== "ready" && !freed && writer(row.by) === short(row.worker)) return false;
          if (!old && (freed || (!own && !mine(row.by)))) {
            if (row.review === "ready") {
              // while the doer's turn runs the goal loop brings it, as a report
              if (!freed && row.ready && state.legs[slot]?.ready === row.ready.id) { known(slot).told = line; return false; }
              return doer?.status !== "running";
            }
            if (works) return false;
            if (freed || !mine(row.stopped)) return true;
            known(slot).told = line;
            return false;
          }
          // the lead knows this line. What it cannot know is that the doer worked on after it and rests, or went
          if (works) return false;
          if (!own && row.state === "now" && row.review !== "ready" && row.worker && !mine(row.stopped)) {
            if (unseen.has(row.worker)) { missing.delete(slot + row.id); due.set(slot + line, now() + REST_MS); return false; }
            // one look that does not list it does not say that it went; on a line from before the first start it can be gone for long
            if (doer ? state.legs[slot]?.ran === row.id : missing.has(slot + row.id)) return true;
            if (!doer && (!old || state.legs[slot]?.there === row.id)) missing.add(slot + row.id);
            due.set(slot + line, now() + REST_MS);
            return false;
          }
          known(slot).told = line;
          return false;
        };
        if (!cut) for (const { slot, row, old } of group) {
          const doer = at(row.worker), had = state.legs[slot];
          if (!doer) continue;
          missing.delete(slot + row.id);
          // its last change is also a new title, or a human who opened its chat: it counts only at the first look after the line, for a turn that ended before it
          const ran = active(doer) || Date.parse(doer.lastUserMessageAt ?? "") > (old ? state.since : row.at) || (!old && had?.there !== row.id && Date.parse(doer.updatedAt ?? "") > row.at);
          // the same words after it worked are another stop
          const stop = state.stops[key + " " + doer.id];
          if (stop?.of && !doer.lastError) stop.of = "";
          if (had?.there !== row.id) known(slot).there = row.id;
          if (ran && had?.ran !== row.id) known(slot).ran = row.id;
        }
        /** The end that a doer on OpenCode Go waits for: one for each stop, whatever a later look reads of its time. */
        const counted = async (a: PortAgent): Promise<Rest> => {
          const on = port.owner(a.id), items = (await (on ? port.at(on) : undefined)?.timeline?.(a.id, 8).catch(() => null))?.entries ?? null;
          const name = key + " " + a.id, had = state.stops[name], when = (x?: string | null) => Date.parse(x ?? "") || undefined;
          const stop: Stop = stopOf(had, { asked: when(a.lastUserMessageAt), error: a.lastError ?? "", changed: when(a.updatedAt) }, items, now());
          state.stops[name] = stop;
          if (stop.open) {
            due.set(quiet, now() + 60_000);
            return { until: now() + 60_000, end: 0, far: false };
          }
          // no stop was known here, as after an older version: the word itself says what the lead heard, on a leg or in a send with no answer
          if (!had?.end) {
            const marks = [...Object.entries(state.legs).flatMap(([s, k]) => (s.startsWith(key + "/") ? k.far ?? [] : [])), ...state.out.flatMap(o => o.legs.map(([, x]) => x.slice(4)))];
            stop.end = marks.filter(m => m.startsWith(a.id + " ")).map(m => Number(m.split(" ")[1])).find(end => sameEnd(end, stop.unit, stop)) ?? stop.end;
          }
          const { ms, unit } = goTime(a.lastError ?? "")!;
          return { until: stop.end + BACK_MS, end: stop.end, far: ms + unit > NEAR_MS, told: stop.told };
        };
        // a doer that waits for a stated end can do nothing before it: one word for all its legs, after it
        const back = cut || active(same) ? new Map<string, Rest>() : await waitsUntil([...new Set([...group, ...held].flatMap(g => at(g.row.worker) ?? []))], now(), counted);
        const rest = ({ row }: Leg): Rest | undefined => { const r = row.stopped === undefined ? back.get(row.worker) : undefined; return r && r.until > now() ? r : undefined; };
        /** What the lead hears of a leg before that end: what it can act on alone and did not hear of, or write on after it; and one time that the end is far. */
        const early = ({ slot, row, line }: Leg, r: Rest): string[] => {
          const had = state.legs[slot], open = (b?: Back) => b && b.at >= state.since && !b.since.some(mine), far = "far " + row.worker + " " + r.end;
          return [...(row.review === "ready" && open(row.ready) && had?.told !== line && had?.ready !== row.ready?.id ? [line] : []),
            ...unheard(slot, row),
            ...(r.far && !r.told && !state.out.some(o => o.key === key && o.legs.some(([, x]) => x === far)) && !Object.entries(state.legs).some(([s, k]) => s.startsWith(key + "/") && "far " + k.far === far) ? [far] : [])].filter(x => !sending(slot, x));
        };
        const says: [slot: string, line: string][] = cut ? group.map(g => [g.slot, g.line]) : [];
        if (!cut && waits) { for (const g of group) if (g.row.review === "ready" && news(g)) says.push([g.slot, g.line]); }
        else if (!cut && !active(same)) {
          for (const g of group) if (!rest(g) && news(g)) says.push([g.slot, g.line]);
          for (const g of new Map([...group, ...held].map(g => [g.slot, g])).values()) {
            const r = rest(g);
            if (!r) continue;
            const lines = early(g, r);
            says.push(...lines.map((x): [string, string] => [g.slot, x]));
            // work that it answered, or heard of with this commit, needs no word after the end either
            if (g.row.review === "ready" && !lines.includes(g.line) && !sending(g.slot, g.line)) known(g.slot).told = g.line;
            // all its legs are looked at again at the same moment, so that they make one word when it goes on before its end
            if (!lines.length) due.set(g.slot + g.line, Math.min(r.until, now() + REST_MS));
          }
        }
        if (JSON.stringify([state.legs, state.stops]) !== before) {
          // a leg that is gone or done needs no memory
          for (const slot of Object.keys(state.legs)) if (slot.startsWith(key + "/") && ["done", undefined].includes(road.get(slot.slice(key.length + 1))?.state)) delete state.legs[slot];
          // nor is the stop of a doer that is gone for long
          for (const [name, s] of Object.entries(state.stops)) if (name.startsWith(key + " ") && !at(name.split(" ")[1]!) && s.end + 30 * 24 * 60 * 60_000 < now()) delete state.stops[name];
          save(state);
        }
        // what a doer asked is in the ledger: it goes also while its host is silent, when no goal report can bring it
        if (!cut && (waits || !active(same))) for (const { slot, row } of held) if (unseen.has(row.worker)) says.push(...unheard(slot, row).filter(x => !sending(slot, x) && !says.some(([s, y]) => s === slot && y === x)).map((x): [string, string] => [slot, x]));
        // what a doer brought goes to the lead once: one that the goal loop sends now waits for that answer
        const marks = new Map(cut ? [] : says.flatMap((x): [typeof x, Brought][] => { const m = markOf(x); return m ? [[x, m]] : []; }));
        for (const [x, m] of marks) if (going(key, m)) { says.splice(says.indexOf(x), 1); marks.delete(x); }
        if (!says.length) continue;
        // A replacement may have taken the leg during the daemon reads. Never interrupt a changed assignment.
        const current = statSync(ledger);
        if (current.size !== offset || current.ino !== ino) continue;
        const out: Out = { id: marks.size ? markId(key, [...marks.values()], marks.size === says.length ? [] : [says.filter(x => !marks.has(x)), now()]) : hash([says, same.id, now()]), key, agent: same.id, at: now(), cut, legs: says };
        const stops = new Set(says.flatMap(([, x]) => (x.startsWith("far ") ? [x.split(" ")[1] ?? ""] : []))), asks = says.flatMap(([slot, x]) => (x.startsWith("left ") ? [slot.slice(key.length + 1)] : []));
        const text = cut ? "Mission control: a leg you owned was cut. Stop that work now. Read your road before any push. Continue only independent assigned work." :
          "Mission recovery: read your road, current corrections and evidence. Review returned work or recover an unowned leg. No human mandate. Stay silent unless the human needs a decision, a blocker needs their help, or a requested outcome is verified." +
          (asks.length ? ` A doer left a blocker or a question on: ${asks.join(", ")}.` : "") +
          [...stops].map(id => ` Doer ${id.slice(0, 7)} stopped on a usage limit until ${new Date(back.get(id)?.end ?? 0).toISOString().slice(0, 16).replace("T", " ")} UTC. A reset date is not a plan: ask for another builder for its legs, or bring the human one choice (another builder, or wait and until when).`).join("");
        // kept first: a send that is cut off by a restart is asked for in the chat then
        try { save({ ...state, out: [...state.out, out] }); } catch (e) { wait(e); continue; }
        state.out.push(out);
        due.set(out.id, now() + 60000);
        // Paseo knows this id with other words: the lead has it
        await daemon.send(same.id, text, { steer: cut && !same.asks?.length, from: "mission", messageId: out.id }).catch((e: unknown) => { if (!marks.size || !String(e).includes("agent_request_key_conflict")) throw e; });
        if (!cut) told?.(key, named(says, out.at));
        for (const [slot, line] of says) { heard(slot, line, out.at); due.delete(slot + line); }
        state.out = state.out.filter(x => x !== out);
        due.delete(out.id);
        count++;
        save(state);
      } catch (e) { wait(e); }
    }
    return count;
  };
  /** The goal loop told the lead what a doer brought while its turn ran: the lead needs no second word on it. */
  const brought = (key: string, m: Brought, row: WatchRow | undefined): void => {
    const s = load(), k = s.legs[key + "/" + m.leg] ??= {};
    if (m.what === "ready") { if (row?.ready?.at === m.at) k.ready = row.ready.id; }
    else { if (row?.left?.at === m.at) k.left = row.left.id; k.upto = String(Math.max(m.at, Number(k.upto ?? 0))); }
    save(s);
  };
  /** What the lead has of a mark. "told": a word on it came; "going": this watch sent one and has no answer yet. */
  const has = (key: string, m: Brought, row: WatchRow | undefined): "told" | "going" | "" => {
    const s = load(), slot = key + "/" + m.leg, k = s.legs[slot];
    if (m.what === "ready" ? row?.ready?.at === m.at && k?.ready === row.ready.id : m.at <= Number(k?.upto ?? 0)) return "told";
    return s.out.some((o) => !o.cut && o.at >= m.at && o.legs.some(([x, line]) => x === slot && !line.startsWith("far ") && (m.what === "left" || (!line.startsWith("left ") && row?.review === "ready" && row.ready?.at === m.at)))) ? "going" : "";
  };
  return { look, ends, brought, has };
}
