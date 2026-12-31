// Recovery for the mission lead, separate from Project chat. Keep the latest state of each leg only. A wake says something new, or it
// does not go out: not what the lead wrote itself, not what was sent before, also over a restart (mission/mediator-2, leg wake-repeats).
import { createHash } from "node:crypto";
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capsule, createScope, operation } from "@tinkered/core";
import { turnLimits } from "mission-core/accounts.ts";
import type { Line, PortAgent } from "mission-core/types.ts";
import { dependencies, needsWatch } from "../shared/review.ts";
import type { MailPort } from "./mediator.ts";

/** One leg as its last line says it. id: that line's own mark, the same after a restart; by, at: who wrote it, and when; n: its place among the lines of the road. stopped: who
 *  stopped its worker; corrected: who wrote a correction of the human on it, whose new leg line names the doer. */
export type WatchRow = { state: string; waits: string[]; worker: string; review: string; id: string; by: string; at: number; n: number; stopped?: string; corrected?: { t: string; by: string } };
export type WatchRoad = Map<string, WatchRow>;
/** The lines this reads beside those of a leg, told from their text: a correction of the human. */
export const CORRECTION = /"text"\s*:\s*"human:/i;
export function track(road: WatchRoad, line: Line) {
  const text = String(line.text ?? ""), by = String(line.by ?? ""), t = String(line.t ?? "");
  const stop = line.kind === "step" && /^decided: doer (\S+) (start|adopt|stop):/.exec(text);
  if (stop) for (const l of road.values()) if (l.worker === stop[1]) { if (stop[2] === "stop") l.stopped = by; else delete l.stopped; }
  if (typeof line.leg !== "string") return;
  const old = road.get(line.leg);
  if (line.kind === "note" && old && /^human:\s*\S/i.test(text)) old.corrected = { t, by };
  if (line.kind !== "leg" || typeof line.state !== "string") return;
  // a cut leg waits on nothing: its mark is its own line only
  const waits = line.state === "cut" ? [] : typeof line.waits === "string" ? dependencies(line.waits) : old?.state === "cut" ? [] : old?.waits ?? [];
  const worker = typeof line.worker === "string" ? line.worker : "", review = typeof line.review === "string" ? line.review : "";
  road.set(line.leg, { state: line.state, waits, worker, review, id: hash([t, by, line.leg, line.state, review, worker, waits, text]).slice(0, 16),
    by: old?.corrected?.t === t ? old.corrected.by : by, at: Date.parse(t), n: 1 + Math.max(0, ...[...road.values()].map((l) => l.n)), ...(worker !== "" && worker === old?.worker && old.stopped !== undefined ? { stopped: old.stopped } : {}) });
}
/** What a wake on a leg is about: its line, and the lines of what it waits on. */
const about = (road: WatchRoad, l: WatchRow): string => [l, ...l.waits.flatMap((w) => road.get(w) ?? [])].map((x) => x.id).join(":");
const hash = (x: unknown): string => createHash("sha256").update(JSON.stringify(x)).digest("hex");

function verified(rows: PortAgent[], key: string, role: string, worker: string) {
  const found = rows.filter(a => a.labels?.role === role && a.labels.project + "/" + a.labels.mission === key &&
    (!worker || a.id === worker) && a.status !== "archived");
  const a = found[0], tag = a?.metadata?.mission as Record<string, unknown> | undefined;
  if (!a || found.length !== 1 || tag?.key !== key || (tag.role ?? "lead") !== role ||
    (tag.workspace && tag.workspace !== a.workspaceId) || !["idle","running"].includes(a.status)) return;
  return a;
}

/** A send with no answer goes again after this long when the chat does not have it: the word to a lead, and the one to stop work on a cut leg. */
const AGAIN_MS = 30 * 60_000, CUT_AGAIN_MS = 5 * 60_000;
/** How often a doer at rest is looked at, whose leg the lead wrote on last. */
const REST_MS = 10 * 60_000;
/** How long after a stated end the word on a doer that waited for it still waits: the account keeper looks each minute, and tells it to go on itself. */
const BACK_MS = 3 * 60_000;
const limits = operation({ label: "review-watch.limits", depends: { turnLimits }, run: ({ turnLimits }, { input }: { input: { agents: PortAgent[]; now: number } }) => turnLimits.run({ input: { ...input, all: true } }) });
const reads = capsule({ label: "review-watch", config: {}, exports: { limits } })({});
/** Until when the lead hears nothing of a leg whose doer stopped on a usage limit that says when it ends, by doer. */
async function waitsUntil(doers: PortAgent[], now: number): Promise<Map<string, number>> {
  const agents = doers.filter(a => a.lastError && a.status !== "running" && a.busy !== true);
  if (!agents.length) return new Map();
  const live = await createScope({ capsules: [reads] }).ready;
  try { return new Map((await live.run(reads.limits, { input: { agents, now } })).flatMap(l => (l.stated && l.agent ? [[l.agent, l.until + BACK_MS] as const] : []))); }
  finally { await live.close(); }
}
/** told: what needs no word any more on a leg (about); there: the one whose worker was seen after it; ran: the one after which it worked. out: the sends that got no answer. */
type Out = { id: string; key: string; agent: string; at: number; cut: boolean; legs: [slot: string, line: string][] };
type Known = { told?: string; there?: string; ran?: string };
type Saved = { version: 1; since: number; legs: Record<string, Known>; out: Out[] };
/** What a file of this version holds, without the entries that are damaged; null: it is none. */
function keptWakes(raw: unknown): Saved | null {
  const obj = (x: unknown): Record<string, unknown> => (x !== null && typeof x === "object" && !Array.isArray(x) ? { ...x } : {}), text = (x: unknown): x is string => typeof x === "string";
  const { version, since, legs, out } = obj(raw);
  if (version !== 1 || typeof since !== "number" || !Number.isFinite(since)) return null;
  return { version, since, legs: Object.fromEntries(Object.entries(obj(legs)).map(([slot, l]) => [slot, Object.fromEntries(Object.entries(obj(l)).filter(([, v]) => text(v)))])),
    out: (Array.isArray(out) ? out : []).filter((x: unknown): x is Out => {
      const o = obj(x);
      return [o.id, o.key, o.agent].every(text) && Number.isFinite(o.at) && Math.abs(Number(o.at)) <= 8.64e15 && typeof o.cut === "boolean" && Array.isArray(o.legs) && o.legs.every((l) => Array.isArray(l) && l.length === 2 && l.every(text));
    }) };
}

export function reviewWatch(dir: string, now: () => number, say?: (s: string) => void) {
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
    const first: Saved = { version: 1, since, legs: {}, out: [] };
    save(first);
    return saved = first;
  };
  return async (key: string, ledger: string, offset: number, ino: number, road: WatchRoad, open: () => Promise<MailPort>) => {
    if (key.endsWith("/reporter") || !/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/.test(key)) return 0;
    let count = 0, state: Saved;
    const wait = (e: unknown): void => say?.(`review watch for ${key} waits: ${String(e)}`);
    try { state = load(); } catch (e) { wait(e); return 0; }
    if (unsaved) try { save(state); } catch (e) { wait(e); }
    const known = (slot: string) => state.legs[slot] ??= {};
    let roster: Promise<PortAgent[]> | undefined;
    // a send with no answer may have arrived: it counts as sent once the chat has it, and goes again much later when it has not
    for (const o of state.out.filter(o => o.key === key && (due.get(o.id) ?? 0) <= now())) {
      due.set(o.id, now() + CUT_AGAIN_MS);
      let seen: boolean | undefined;
      try {
        const port = await open();
        await (roster ??= port.port.agents("all"));
        const host = port.owner(o.agent), daemon = host && port.at(host);
        seen = daemon ? await daemon.messageSeen?.(o.agent, o.id, new Date(o.at).toISOString()) : false;
      } catch (e) { wait(e); }
      if (!seen && now() - o.at < (o.cut ? CUT_AGAIN_MS : AGAIN_MS)) continue;
      // it says nothing of a line that came after it
      if (seen) for (const [slot, line] of o.legs) { const l = road.get(slot.slice(key.length + 1)); if (l && line === about(road, l)) known(slot).told = line; }
      state.out = state.out.filter(x => x !== o);
      due.delete(o.id);
      try { save(state); } catch (e) { wait(e); }
    }
    const groups = new Map<string, { slot: string; row: WatchRow; line: string; old: boolean }[]>();
    for (const [leg, l] of road) {
      const cut = l.review === "cut" && l.state === "cut" && !!l.worker;
      const blocked = l.waits.some(w => !["done","cut"].includes(road.get(w)?.state ?? ""));
      if (!l.review || (!cut && !needsWatch(l.state, false, blocked))) continue;
      const slot = key + "/" + leg, line = about(road, l);
      if (state.legs[slot]?.told === line || (due.get(slot + line) ?? 0) > now()
        || state.out.some(o => o.legs.some(([s, x]) => s === slot && x === line))) continue;
      // of a line from before the first start only a doer that works and then leaves its leg is news
      const old = [l, ...l.waits.flatMap(w => road.get(w) ?? [])].every(x => !(x.at >= state.since));
      if (old && (cut || l.state !== "now" || !l.worker || l.review === "ready")) continue;
      const recipient = cut ? l.worker : "";
      const group = groups.get(recipient) ?? [];
      group.push({ slot, row: l, line, old });
      groups.set(recipient, group);
    }
    for (const [worker, group] of groups) {
      for (const { slot, line } of group) due.set(slot + line, now() + 60000);
      try {
        const port = await open(), rows = await (roster ??= port.port.agents("all"));
        const cut = !!worker, role = cut ? "doer" : "lead";
        const target = verified(rows, key, role, worker);
        if (!target) continue;
        const host = port.owner(target.id), daemon = host && port.at(host);
        if (!daemon) continue;
        const same = verified(await daemon.agents("all"), key, role, worker);
        if (!same || same.id !== target.id) continue;
        const active = (a: PortAgent) => a.status === "running" || a.busy === true || !!a.asks?.length;
        const before = JSON.stringify(state.legs), me = "paseo-" + same.id.slice(0, 7), mine = (by?: string) => by?.split("@")[0] === me;
        const at = (id: string) => rows.find(a => a.id === id && a.status !== "archived");
        /** Whether a leg has something new for the lead. */
        const news = ({ slot, row, line, old }: typeof group[number]): boolean => {
          const doer = at(row.worker), works = !!doer && active(doer) && !doer.asks?.length, had = state.legs[slot]?.told?.split(":") ?? [], own = had[0] === row.id;
          // what another one wrote on a leg that it waits on, after its own line: from before it the lead knew
          const freed = row.waits.flatMap(w => road.get(w) ?? []).some(x => x.n > row.n && !mine(x.by) && !had.includes(x.id));
          if (!old && (freed || (!own && !mine(row.by)))) {
            if (row.review === "ready") return true;
            if (works) return false;
            if (freed || !mine(row.stopped)) return true;
            known(slot).told = line;
            return false;
          }
          // the lead knows this line. What it cannot know is that the doer worked on after it and rests, or went
          if (works) return false;
          if (!own && row.state === "now" && row.review !== "ready" && row.worker && !mine(row.stopped)) {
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
          if (had?.there !== row.id) known(slot).there = row.id;
          if (ran && had?.ran !== row.id) known(slot).ran = row.id;
        }
        // a doer that waits for a stated end can do nothing before it, and neither can the lead: one word for all its legs, after it
        const back = cut || active(same) ? new Map<string, number>() : await waitsUntil(group.flatMap(g => at(g.row.worker) ?? []), now());
        const held = ({ slot, row, line }: typeof group[number]): boolean => {
          const until = row.stopped === undefined ? back.get(row.worker) ?? 0 : 0;
          // looked at again at the same moment for all its legs, so that they make one word when it goes on before its end
          if (until > now()) due.set(slot + line, Math.min(until, (Math.floor(now() / REST_MS) + 1) * REST_MS));
          return until > now();
        };
        const actionable = cut ? group : active(same) ? [] : group.filter(g => !held(g) && news(g));
        if (JSON.stringify(state.legs) !== before) {
          // a leg that is gone or done needs no memory
          for (const slot of Object.keys(state.legs)) if (slot.startsWith(key + "/") && ["done", undefined].includes(road.get(slot.slice(key.length + 1))?.state)) delete state.legs[slot];
          save(state);
        }
        if (!actionable.length) continue;
        // A replacement may have taken the leg during the daemon reads. Never interrupt a changed assignment.
        const current = statSync(ledger);
        if (current.size !== offset || current.ino !== ino) continue;
        const legs = actionable.map(({ slot, line }): [string, string] => [slot, line]);
        const out: Out = { id: hash([legs, same.id, now()]), key, agent: same.id, at: now(), cut, legs };
        const text = cut ? "Mission control: a leg you owned was cut. Stop that work now. Read your road before any push. Continue only independent assigned work." :
          "Mission recovery: read your road, current corrections and evidence. Review returned work or recover an unowned leg. No human mandate. Stay silent unless the human needs a decision, a blocker needs their help, or a requested outcome is verified.";
        // kept first: a send that is cut off by a restart is asked for in the chat then
        try { save({ ...state, out: [...state.out, out] }); } catch (e) { wait(e); continue; }
        state.out.push(out);
        due.set(out.id, now() + 60000);
        await daemon.send(same.id, text, { steer: cut && !same.asks?.length, from: "mission", messageId: out.id });
        for (const [slot, line] of legs) { known(slot).told = line; due.delete(slot + line); }
        state.out = state.out.filter(x => x !== out);
        due.delete(out.id);
        count++;
        save(state);
      } catch (e) { wait(e); }
    }
    return count;
  };
}
