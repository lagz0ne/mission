// Recovery for the mission lead, separate from Project chat. Keep the latest state of each leg only. A wake says something new, or it
// does not go out: not what the lead wrote itself, not what was sent before, also over a restart (mission/mediator-2, leg wake-repeats).
import { createHash } from "node:crypto";
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Line, PortAgent } from "mission-core/types.ts";
import { dependencies, needsWatch } from "../shared/review.ts";
import type { MailPort } from "./mediator.ts";

/** One leg as its last line says it. id: that line's own mark, the same after a restart; by, at: who wrote it, and when. stopped: who
 *  stopped its worker; corrected: who wrote a correction of the human on it, whose new leg line names the doer. */
export type WatchRow = { state: string; waits: string[]; worker: string; review: string; id: string; by: string; at: number; stopped?: string; corrected?: { t: string; by: string } };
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
  const waits = typeof line.waits === "string" ? dependencies(line.waits) : old?.state === "cut" ? [] : old?.waits ?? [];
  const worker = typeof line.worker === "string" ? line.worker : "", review = typeof line.review === "string" ? line.review : "";
  road.set(line.leg, { state: line.state, waits, worker, review, id: hash([t, by, line.state, review, worker, waits, text]).slice(0, 16),
    by: old?.corrected?.t === t ? old.corrected.by : by, at: Date.parse(t), ...(worker !== "" && worker === old?.worker && old.stopped !== undefined ? { stopped: old.stopped } : {}) });
}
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
/** told: the line of a leg that needs no word any more; there: the one whose worker was seen after it; ran: the one after which it worked. out: the sends that got no answer. */
type Out = { id: string; key: string; agent: string; at: number; cut: boolean; legs: [slot: string, line: string][] };
type Saved = { version: 1; since: number; legs: Record<string, { told?: string; there?: string; ran?: string }>; out: Out[] };

export function reviewWatch(dir: string, now: () => number, say?: (s: string) => void) {
  const file = join(dir, ".review-wakes.json"), due = new Map<string, number>(), since = Math.floor(now() / 1000) * 1000;
  let saved: Saved | undefined;
  const save = (s: Saved): void => {
    const tmp = file + "." + process.pid + ".tmp";
    writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    renameSync(tmp, file);
  };
  /** The first start knows nothing of what was sent before: a line from before it is taken as told. */
  const load = (): Saved => {
    if (saved) return saved;
    let raw: Partial<Saved> | null = null;
    try { raw = JSON.parse(readFileSync(file, "utf8")); }
    catch (e) { if (!(e instanceof SyntaxError) && (e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    if (raw?.version === 1 && typeof raw.since === "number" && raw.legs && Array.isArray(raw.out)) return saved = raw as Saved;
    const first: Saved = { version: 1, since, legs: {}, out: [] };
    save(first);
    return saved = first;
  };
  return async (key: string, ledger: string, offset: number, ino: number, road: WatchRoad, open: () => Promise<MailPort>) => {
    if (key.endsWith("/reporter") || !/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/.test(key)) return 0;
    let count = 0, state: Saved;
    const wait = (e: unknown): void => say?.(`review watch for ${key} waits: ${String(e)}`);
    try { state = load(); } catch (e) { wait(e); return 0; }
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
      if (seen) for (const [slot, line] of o.legs) known(slot).told = line;
      state.out = state.out.filter(x => x !== o);
      due.delete(o.id);
      try { save(state); } catch (e) { wait(e); }
    }
    const groups = new Map<string, { slot: string; leg: string; row: WatchRow; old: boolean }[]>();
    for (const [leg, l] of road) {
      const cut = l.review === "cut" && l.state === "cut" && !!l.worker;
      const blocked = l.waits.some(w => !["done","cut"].includes(road.get(w)?.state ?? ""));
      if (!l.review || (!cut && !needsWatch(l.state, false, blocked))) continue;
      const slot = key + "/" + leg;
      if (state.legs[slot]?.told === l.id || (due.get(slot + l.id) ?? 0) > now()
        || state.out.some(o => o.legs.some(([s, line]) => s === slot && line === l.id))) continue;
      // of a line from before the first start only a doer that works and then leaves its leg is news
      const old = [l, ...l.waits.flatMap(w => road.get(w) ?? [])].every(x => !(x.at >= state.since));
      if (old && (cut || l.state !== "now" || !l.worker || l.review === "ready")) continue;
      const recipient = cut ? l.worker : "";
      const group = groups.get(recipient) ?? [];
      group.push({ slot, leg, row: l, old });
      groups.set(recipient, group);
    }
    for (const [worker, group] of groups) {
      for (const { slot, row } of group) due.set(slot + row.id, now() + 60000);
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
        const news = ({ slot, row, old }: typeof group[number]): boolean => {
          const doer = at(row.worker), works = !!doer && active(doer) && !doer.asks?.length;
          if (!old && ![row, ...row.waits.flatMap(w => road.get(w) ?? [])].every(x => mine(x.by))) {
            if (row.review === "ready") return true;
            if (works) return false;
            if (!mine(row.stopped)) return true;
            known(slot).told = row.id;
            return false;
          }
          // the lead knows this line. What it cannot know is that the doer worked on after it and rests, or went
          if (works) return false;
          if (row.state === "now" && row.review !== "ready" && row.worker && !mine(row.stopped)) {
            if (doer) {
              if (state.legs[slot]?.ran === row.id) return true;
              due.set(slot + row.id, now() + REST_MS);
              return false;
            }
            if (state.legs[slot]?.there === row.id) return true;
          }
          known(slot).told = row.id;
          return false;
        };
        if (!cut) for (const { slot, row, old } of group) {
          const doer = at(row.worker), had = state.legs[slot];
          if (!doer) continue;
          // its last change is also a new title, or a human who opened its chat: it counts only at the first look after the line, for a turn that ended before it
          const ran = active(doer) || Date.parse(doer.lastUserMessageAt ?? "") > (old ? state.since : row.at) || (!old && had?.there !== row.id && Date.parse(doer.updatedAt ?? "") > row.at);
          if (had?.there !== row.id) known(slot).there = row.id;
          if (ran && had?.ran !== row.id) known(slot).ran = row.id;
        }
        const actionable = cut ? group : active(same) ? [] : group.filter(news);
        if (JSON.stringify(state.legs) !== before) {
          // a leg that is gone or done needs no memory
          for (const slot of Object.keys(state.legs)) if (slot.startsWith(key + "/") && ["done", undefined].includes(road.get(slot.slice(key.length + 1))?.state)) delete state.legs[slot];
          save(state);
        }
        if (!actionable.length) continue;
        // A replacement may have taken the leg during the daemon reads. Never interrupt a changed assignment.
        const current = statSync(ledger);
        if (current.size !== offset || current.ino !== ino) continue;
        const legs = actionable.map(({ slot, row }): [string, string] => [slot, row.id]);
        const out: Out = { id: hash([legs, same.id, now()]), key, agent: same.id, at: now(), cut, legs };
        const text = cut ? "Mission control: a leg you owned was cut. Stop that work now. Read your road before any push. Continue only independent assigned work." :
          "Mission recovery: read your road, current corrections and evidence. Review returned work or recover an unowned leg. No human mandate. Stay silent unless the human needs a decision, a blocker needs their help, or a requested outcome is verified.";
        // kept first: a send that is cut off by a restart is asked for in the chat then
        try { save({ ...state, out: [...state.out, out] }); } catch (e) { wait(e); continue; }
        state.out.push(out);
        due.set(out.id, now() + 60000);
        await daemon.send(same.id, text, { steer: cut && !same.asks?.length, from: "", messageId: out.id });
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
