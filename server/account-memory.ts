// What the keepers of the lead MCP know together of a daemon's accounts and agents: the rotation (server/rotation.ts) and
// the Codex watch (server/codex-watch.ts) look at the same agents each minute, each on its own. One memory for both, so
// that neither moves an agent the other just moved, and neither sends one to an account the other saw run out.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

import { LIMIT, type Limit } from "mission-core/accounts.ts";
import type { PaseoPort, PortAgent } from "mission-core/types.ts";

/** A move asked for is not asked again while the agent is still on the account it was asked to leave (the switch waits for
 *  the turn's end; a second ask sends its prompt twice), for this long at most: Paseo may have dropped it. As long, an
 *  agent stays where one keeper put it: the other does not move it on, unless its turn failed there, and never back. */
export const ASKED_MS = 6 * 3_600_000;
/** An agent told to go on is not told again, nor moved by the other keeper, for this long; one asked to move is not told. */
export const TOLD_MS = 10 * 60_000;
/** A switch starts at once when no turn runs: one that waits longer than this did not start. */
export const START_MS = 2 * 60_000;

/** The longest usage window there is: a limit read from the file holds no longer than this after it was found. */
export const LONGEST_MS = 7 * 24 * 3_600_000;

export type Keeper = "rotation" | "Codex watch";
/** Why a move is not sent that needs no word: it is on its way. */
export const ON_ITS_WAY: readonly string[] = ["its move is asked already", "its move is under way", "a switch waits in its queue"];

/** What a keeper reads of an agent to move it. */
type Moved = Pick<PortAgent, "id" | "provider" | "status" | "lastError" | "updatedAt">;

export interface AccountMemory {
  /** Keeps the limits just found of these accounts of a host until their reset; gives those that still hold, also the
   *  ones found at an earlier look or by the other keeper (the agent moved away and its error went). fresh: an account
   *  out whose limit no fresh was told yet, also one the other keeper saw first. good: the accounts a reading or a
   *  heartbeat shows with room, and when: a limit an earlier controller left in the file goes on one that is TOLD_MS newer
   *  than it (a restart cleared it before there was a file; a reading can lag a little), and back hears it. */
  limits(host: string, found: Limit[], ids: string[], fresh?: (l: Limit) => void, good?: { id: string; at: number }[], back?: (id: string) => void): Limit[];
  /** What the other keeper did with an agent. why: this keeper leaves it where it is; "": it may move it. not: the
   *  accounts the other took it off, where it does not go back. */
  held(by: Keeper, host: string, a: Moved): { why: string; not: string[] };
  /** Sends a move to an account, once: right before it the agent is read again. Gives "" when it was sent, or why it was
   *  not: the agent is gone, is on another provider than planned, a move of it is under way, queued or asked before, or
   *  the other keeper holds it. An agent or a queue that does not read fails, and nothing is sent; a daemon with no
   *  queue call is not one (port.switching says false). idle: only an agent
   *  with no turn running. */
  move(by: Keeper, host: string, port: Pick<PaseoPort, "agents" | "switching">, planned: Moved, to: string, send: () => Promise<void>, idle?: boolean): Promise<string>;
  /** Tells an agent to go on, unless it was told, or asked to move, less than TOLD_MS ago. Gives whether it was sent. */
  tell(by: Keeper, host: string, id: string, send: () => Promise<unknown>): Promise<boolean>;
}

/** One move a keeper asked for. failed: its call failed, or never ended (the controller stopped in it), but the daemon may
 *  have it all the same. seen: the agent's own last change then, by its host's clock. */
interface Ask { by: Keeper; from: string; to: string; at: number; failed: boolean; seen: string }

/** One account that is out: until when, and when that was found. */
interface Out { until: number; at: number }

/** What the memory keeps over a restart of the controller: no text of an agent, no secret. */
interface Kept { version: 1; outs: [string, [string, Out][]][]; known: string[]; asks: [string, Ask[]][]; told: [string, { by: Keeper; at: number }][] }
export interface MemoryStore { read(): unknown; write(kept: Kept): void }

/** The memory's file, written whole each time. One that is not there or does not read is an empty memory. */
export function memoryFile(file: string): MemoryStore {
  return {
    read: () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } },
    write: (kept) => {
      const tmp = file + "." + process.pid;
      writeFileSync(tmp, JSON.stringify(kept), { mode: 0o600 });
      renameSync(tmp, file);
    },
  };
}

const get = (o: unknown, k: string): unknown => (o !== null && typeof o === "object" ? Reflect.get(o, k) : undefined);
const pairs = (v: unknown): [string, unknown][] => (Array.isArray(v) ? v.flatMap((p): [string, unknown][] => (Array.isArray(p) && typeof p[0] === "string" ? [[p[0], p[1]]] : [])) : []);
const keeperOf = (v: unknown): Keeper | null => (v === "rotation" || v === "Codex watch" ? v : null);
const askOf = (v: unknown): Ask[] => {
  const by = keeperOf(get(v, "by")), from = get(v, "from"), to = get(v, "to"), at = get(v, "at"), seen = get(v, "seen");
  return by && typeof from === "string" && typeof to === "string" && typeof at === "number"
    ? [{ by, from, to, at, failed: get(v, "failed") !== false, seen: typeof seen === "string" ? seen : "" }] : [];
};

const account = (provider: string | undefined): string => (provider ?? "").split("/")[0] ?? "";
const running = (a: Pick<PortAgent, "status">): boolean => a.status === "running" || a.status === "initializing";
const minute = (at: number): string => new Date(at).toISOString().slice(0, 16) + "Z";

/** store: where it is kept over a restart; none: only in this process. say: hears a store that does not write (the
 *  memory in this process goes on). */
export function accountMemory(now: () => number = Date.now, store?: MemoryStore, say?: (line: string) => void): AccountMemory {
  const outs = new Map<string, Map<string, Out>>();
  // the outs an earlier controller found, as long as this one has not seen them itself
  const old = new Set<string>();
  // the outs a fresh was told
  const known = new Set<string>();
  // every move of an agent asked within ASKED_MS, by both keepers, the oldest first
  const asks = new Map<string, Ask[]>();
  const told = new Map<string, { by: Keeper; at: number }>();
  const moving = new Set<string>();
  const keyOf = (host: string, id: string): string => host + "\n" + id;
  const kept = store?.read();
  if (get(kept, "version") === 1) {
    // a time ahead of now was written before the clock was set back: it would hold for longer than it says
    const past = (at: unknown): at is number => typeof at === "number" && at <= now() + START_MS;
    for (const [host, list] of pairs(get(kept, "outs"))) outs.set(host, new Map(pairs(list).flatMap(([id, o]): [string, Out][] => {
      const until = get(o, "until"), at = get(o, "at");
      if (typeof until !== "number" || !past(at)) return [];
      old.add(keyOf(host, id));
      return [[id, { until: Math.min(until, at + LONGEST_MS), at }]];
    })));
    const names = get(kept, "known");
    for (const k of Array.isArray(names) ? names : []) if (typeof k === "string") known.add(k);
    for (const [key, list] of pairs(get(kept, "asks"))) asks.set(key, (Array.isArray(list) ? list : []).flatMap(askOf).filter((x) => past(x.at)));
    for (const [key, word] of pairs(get(kept, "told"))) {
      const by = keeperOf(get(word, "by")), at = get(word, "at");
      if (by && past(at)) told.set(key, { by, at });
    }
  }
  let wrote = JSON.stringify(kept ?? null), unsaid = true;
  const keep = (): void => {
    if (!store) return;
    for (const key of [...asks.keys()]) asked(key);
    for (const [key, word] of told) if (now() - word.at >= TOLD_MS) told.delete(key);
    const all: Kept = { version: 1, outs: [...outs].filter(([, m]) => m.size > 0).map(([h, m]) => [h, [...m]]), known: [...known], asks: [...asks], told: [...told] };
    const text = JSON.stringify(all);
    if (text === wrote) return;
    try { store.write(all); wrote = text; unsaid = true; }
    catch (e) {
      if (unsaid) say?.(`accounts: the memory of moves and limits was not kept, a restart forgets it: ${e instanceof Error ? e.message : String(e)}`);
      unsaid = false;
    }
  };
  const asked = (key: string): Ask[] => {
    const live = (asks.get(key) ?? []).filter((x) => now() - x.at < ASKED_MS);
    if (live.length > 0) asks.set(key, live); else asks.delete(key);
    return live;
  };
  const held = (by: Keeper, host: string, a: Moved): { why: string; not: string[] } => {
    const key = keyOf(host, a.id), here = account(a.provider), all = asked(key);
    const not = all.filter((x) => x.by !== by && x.from !== here).map((x) => x.from);
    const word = told.get(key);
    if (word && word.by !== by && now() - word.at < TOLD_MS) return { why: `the ${word.by} told it to go on at ${minute(word.at)}`, not };
    const put = all.findLast((x) => x.to === here);
    if (!put || put.by === by) return { why: "", not };
    // a turn that failed there since says the account does not carry it: it may go on to another. Both times are the
    // agent's own, by its host's clock: this controller's may be ahead of it or behind
    const at = Date.parse(a.updatedAt ?? "");
    const failed = (a.status === "error" || LIMIT.test(a.lastError ?? "")) && Number.isFinite(at) && !(at <= Date.parse(put.seen));
    return { why: failed ? "" : `the ${put.by} moved it to ${here} at ${minute(put.at)}: it stays there for ${ASKED_MS / 3_600_000} h`, not };
  };
  return {
    limits: (host, found, ids, fresh, good, back) => {
      const have = outs.get(host) ?? new Map<string, Out>();
      outs.set(host, have);
      for (const l of found) {
        if (!ids.includes(l.id) || l.until <= now()) continue;
        old.delete(keyOf(host, l.id));
        if (l.until > (have.get(l.id)?.until ?? 0)) have.set(l.id, { until: l.until, at: now() });
      }
      const drop = (id: string): void => { have.delete(id); known.delete(keyOf(host, id)); old.delete(keyOf(host, id)); };
      for (const [id, x] of have) {
        if (x.until <= now()) drop(id);
        else if (old.has(keyOf(host, id)) && good?.some((g) => g.id === id && g.at >= x.at + TOLD_MS)) { drop(id); back?.(id); }
      }
      const live = [...have].filter(([id]) => ids.includes(id)).map(([id, x]) => ({ id, until: x.until }));
      if (fresh) for (const l of live) if (!known.has(keyOf(host, l.id))) { known.add(keyOf(host, l.id)); fresh(l); }
      keep();
      return live;
    },
    held,
    move: async (by, host, port, planned, to, send, idle = false) => {
      const key = keyOf(host, planned.id), from = account(planned.provider), goal = account(to);
      const last = asked(key).findLast((x) => !x.failed);
      if (last?.from === from) {
        if (running(planned) || now() - last.at <= START_MS) return "its move is asked already";
        // asked, with no turn it could wait for. In the queue still: it did not start. Not there: Paseo dropped it, or
        // the agent moved and somebody moved it back since
        return await port.switching?.(planned.id).catch(() => false) ? "a switch waits in its queue and no turn runs"
          : `the ${last.by} asked its move to ${last.to} at ${minute(last.at)} and it is on ${from}: no second move before ${minute(last.at + ASKED_MS)}`;
      }
      // held until the call itself ends, also when the caller stopped waiting for it
      if (moving.has(key)) return "its move is under way";
      moving.add(key);
      try {
        // the queue first: a switch that leaves it after this read shows in the agent's provider
        if (await port.switching?.(planned.id)) return "a switch waits in its queue" + (running(planned) ? "" : " and no turn runs");
        const a = (await port.agents("all")).find((x) => x.id === planned.id);
        if (!a) return "it is gone";
        if (a.provider !== planned.provider) return `it is on ${a.provider ?? "no provider"} now`;
        if (idle && running(a)) return "a turn runs again";
        const { why, not } = held(by, host, a);
        if (why !== "") return why;
        if (not.includes(goal)) return `the other keeper took it off ${goal} less than ${ASKED_MS / 3_600_000} h ago`;
        const ask: Ask = { by, from, to: goal, at: now(), failed: true, seen: a.updatedAt ?? "" };
        asks.set(key, [...asked(key), ask]);
        // kept before the call: a controller that stops in it knows the move as one that may have come
        keep();
        await send();
        ask.failed = false;
        keep();
        return "";
      } finally { moving.delete(key); }
    },
    tell: async (by, host, id, send) => {
      const key = keyOf(host, id), at = Math.max(asked(key).at(-1)?.at ?? 0, told.get(key)?.at ?? 0);
      if (moving.has(key) || now() - at < TOLD_MS) return false;
      // before the call: one that fails may have come all the same
      told.set(key, { by, at: now() });
      keep();
      await send();
      return true;
    },
  };
}
