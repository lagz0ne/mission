// The compaction keeper (docs/research/compact.md): beside the rotation keeper in the lead MCP, it looks at the agents of
// Mission's daemon and of each online host linked to it every minute, and sends "/compact" to an idle Claude or Codex agent with a
// big context a little before its prompt cache expires (src/mission/compact.ts planCompacts). The clock is the last
// model call in the agent's timeline, read only for a candidate whose snapshot changed since the last read; a daemon
// with no timeline goes by updatedAt. The text goes raw, with no sender (with one, Paseo wraps it as a chat message),
// and queued: never into a running turn. A call it handled is kept by host and agent, so one idle gap gets one
// "/compact". Nothing runs without "compact" in the config.
import { capsule, createScope, operation } from "@tinkered/core";

import { type CompactDue, compactCandidates, contextTokens, type Handled, type LastCall, lastModelCall, missionOver, planCompacts } from "mission-core/compact.ts";
import { cfg } from "mission-core/deps.ts";
import type { Config, Line, PaseoPort, PortAgent, PortTimelineItem } from "mission-core/types.ts";

const plan = operation({
  label: "compaction.plan",
  depends: { planCompacts },
  run: ({ planCompacts }, { input }: { input: { agents: PortAgent[]; bases: Record<string, string>; now: number; handled: Record<string, Handled>; calls: Record<string, LastCall> } }) => planCompacts.run({ input }),
});
const candidates = operation({
  label: "compaction.candidates",
  depends: { compactCandidates },
  run: ({ compactCandidates }, { input }: { input: { agents: PortAgent[]; bases: Record<string, string> } }) => compactCandidates.run({ input }),
});
const lastCall = operation({
  label: "compaction.last-call",
  depends: { lastModelCall },
  run: ({ lastModelCall }, { input }: { input: { items: PortTimelineItem[] } }) => lastModelCall.run({ input }),
});
const over = operation({
  label: "compaction.over",
  depends: { missionOver },
  run: ({ missionOver }, { input }: { input: { lines: Line[] } }) => missionOver.run({ input }),
});
const context = operation({
  label: "compaction.context",
  depends: { contextTokens },
  run: ({ contextTokens }, { input }: { input: { agent: PortAgent; bases: Record<string, string> } }) => contextTokens.run({ input }),
});
const compaction = capsule({ label: "compaction", config: { cfg }, exports: { plan, candidates, lastCall, over, context } });

export const COMPACT_MS = 60_000;
/** the timeline items read for the last model call: a turn's tail, and the "/compact" and compaction after it */
const TAIL = 30;

/** What the keeper needs of a daemon: its agents, a send, its providers' bases, the agents' timelines and queues. */
export type CompactPort = Pick<PaseoPort, "agents" | "send" | "providerBases" | "timeline" | "queued">;

export interface KeepCompacts {
  /** the config, or how to read it: read at each look, so "compact" turned on or off needs no restart */
  cfg: Config | (() => Config);
  /** the ports for one look: Mission's daemon and each online host linked to it (server/lead-mcp.ts, as the rotation keeper) */
  ports: () => Promise<{ ports: ({ name: string; id?: string; port: CompactPort } | { name: string; error: string })[]; close: () => Promise<void> }>;
  /** a lead this controller holds (its mission has a ledger here); none: every lead. A lead of another controller on a
   *  linked host is not compacted from here (that controller does it). */
  ours?: (lead: PortAgent) => boolean;
  /** the ledger lines of a lead's mission, read only for a lead that is due; null: none here (it is not skipped) */
  ledger?: (lead: PortAgent) => Line[] | null;
  /** an agent that a person is moving to another account (server/move-holds.ts): nothing is sent to it */
  held?: (host: string, id: string) => boolean;
  say?: (line: string) => void;
  now?: () => number;
  everyMs?: number;
}

/** A "/compact" the keeper sent: on which host, to which agent. */
export interface Sent extends CompactDue { host: string }

/** how long close waits for a look in flight (one stuck on a dead host must not hold a shutdown) */
export const CLOSE_MS = 10_000;

/** Starts the keeper; no "compact" in the config: a look does nothing. look: one look now (the tests call it). close:
 *  no more looks, once the look in flight (if any) has ended, or waitMs passed. */
export function keepCompacts(o: KeepCompacts): { look: () => Promise<Sent[]>; close: (waitMs?: number) => Promise<void> } {
  const now = o.now ?? Date.now;
  // a lead whose check throws (a label that is no path) is not ours; the others go on
  const ours = (a: PortAgent): boolean => { try { return (o.ours ?? (() => true))(a); } catch { return false; } };
  const err = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  let cfg: Config | null = typeof o.cfg === "function" ? null : o.cfg;
  const read = (): Config | null => {
    if (typeof o.cfg !== "function") return o.cfg;
    try { cfg = o.cfg(); } catch (e) { o.say?.(`compact: ${err(e)}; the last config stays`); }
    return cfg;
  };
  // per host (its id): agent id -> the "/compact" sent to it (src/mission/compact.ts Handled)
  const handled = new Map<string, Record<string, Handled>>();
  // per host: agent id -> its last call as its timeline said (null: the read failed, said once), and the updatedAt it was
  // read at: read again only on a change
  const read1 = new Map<string, Map<string, { updatedAt: string; call: LastCall | null }>>();
  let closed = false;
  const lookAt = async (c: Config, name: string, key: string, port: CompactPort): Promise<Sent[]> => {
    const [all, bases] = await Promise.all([
      port.agents("all"),
      port.providerBases?.().catch((e: unknown) => { o.say?.(`compact: ${name}: ${err(e)}; only "claude" counts as Claude there`); return {}; }) ?? {},
    ]);
    const agents = all.filter((a) => a.labels.role !== "lead" || ours(a));
    const known = read1.get(key) ?? new Map<string, { updatedAt: string; call: LastCall | null }>();
    read1.set(key, known);
    for (const id of known.keys()) if (!agents.some((a) => a.id === id)) known.delete(id);
    // the latest window's end, of the harnesses that are on
    const toMs = Math.max(0, c.compact?.claude?.toMin ?? 0, c.compact?.codex?.toMin ?? 0) * 60_000;
    const p = compaction({ cfg: c });
    const live = await createScope({ capsules: [p] }).ready;
    let due: CompactDue[];
    const had = handled.get(key) ?? {};
    // an agent gone from the daemon is forgotten
    const mine: Record<string, Handled> = {};
    handled.set(key, mine);
    try {
      for (const a of agents) {
        const h = had[a.id];
        // the least context seen since the send: a compaction lowers it, so a later turn shows as a rise
        if (h) mine[a.id] = { ...h, low: Math.min(h.low, live.run(p.context, { input: { agent: a, bases } }) ?? h.low) };
      }
      const calls: Record<string, LastCall> = {};
      for (const a of live.run(p.candidates, { input: { agents, bases } })) {
        const stamp = a.updatedAt ?? "", seen = known.get(a.id);
        if (seen && seen.updatedAt === stamp) { if (seen.call) calls[a.id] = seen.call; continue; }
        // the last call is never after updatedAt: one toMin ago or more is not due, and needs no read
        if (!port.timeline || now() - Date.parse(stamp) >= toMs) continue;
        try {
          const call = live.run(p.lastCall, { input: { items: (await port.timeline(a.id, TAIL)).entries } });
          known.set(a.id, { updatedAt: stamp, call });
          calls[a.id] = call;
        } catch (e) {
          known.set(a.id, { updatedAt: stamp, call: null });
          o.say?.(`compact: agent ${a.id.slice(0, 7)} on ${name}: ${err(e)}; its updatedAt stands for its last call`);
        }
      }
      due = live.run(p.plan, { input: { agents, bases, now: now(), handled: mine, calls } }).filter((one) => {
        // a lead whose mission is done or parked: said once for this call, and left
        const a = agents.find((x) => x.id === one.id);
        const lines = a?.labels.role === "lead" ? o.ledger?.(a) ?? null : null;
        const end = lines ? live.run(p.over, { input: { lines } }) : null;
        if (!a || !end?.over) return true;
        mine[one.id] = { stamp: one.stamp, sentAt: now(), low: one.tokens };
        o.say?.(`compact: agent ${one.id.slice(0, 7)} on ${name} (${a.labels.project}/${a.labels.mission}) left: ${end.why}`);
        return false;
      });
    } finally { await live.close(); }
    const sent: Sent[] = [];
    for (const one of due) {
      const line = `agent ${one.id.slice(0, 7)} on ${name} (${one.family}, context ${Math.round(one.tokens / 1000)}k tokens, idle ${Math.round(one.idleMin)} min)`;
      try {
        // a message waits in its queue, or the queue is held: not now (the next look asks again); a queue that cannot be
        // read sends nothing either (Codex runs "/compact" beside a turn: a queued message must not race it)
        if (await port.queued?.(one.id)) continue;
        // a person may have asked to move it while its queue was read
        if (o.held?.(key, one.id)) continue;
        // no sender: the raw "/compact", not a chat message; queue: after a turn that started meanwhile, never inside it
        await port.send(one.id, "/compact", { steer: false, from: "" });
        mine[one.id] = { stamp: one.stamp, sentAt: now(), low: one.tokens };
        sent.push({ ...one, host: name });
        o.say?.(`compact: sent to ${line}`);
      } catch (e) { o.say?.(`compact: not sent to ${line}: ${err(e)}`); }
    }
    return sent;
  };
  // each daemon in turn; one that fails says why, and the others go on
  const lookOnce = async (): Promise<Sent[]> => {
    const c = read();
    if (closed || !c?.compact) return [];
    const { ports, close } = await o.ports();
    try {
      const sent: Sent[] = [];
      for (const one of ports) {
        if ("error" in one) { o.say?.(`compact: ${one.name}: ${one.error}`); continue; }
        try { sent.push(...await lookAt(c, one.name, one.id ?? one.name, one.port)); }
        catch (e) { o.say?.(`compact: ${one.name}: ${err(e)}`); }
      }
      return sent;
    } finally { await close().catch(() => {}); }
  };
  let busy: Promise<Sent[]> | null = null, timer: ReturnType<typeof setInterval> | undefined;
  // one look at a time; a failed look says why and the next goes on
  const look = (): Promise<Sent[]> => (busy ??= lookOnce()
    .catch((e) => { o.say?.(`compact: ${err(e)}`); return []; })
    .finally(() => { busy = null; }));
  if ((typeof o.cfg === "function" || o.cfg.compact) && (o.everyMs ?? COMPACT_MS) > 0) {
    const t = setInterval(() => { void look(); }, o.everyMs ?? COMPACT_MS);
    // the timer does not keep the process up (a Node timer has unref; the DOM types say a number)
    const unref: unknown = Reflect.get(Object(t), "unref");
    if (typeof unref === "function") unref.call(t);
    timer = t;
  }
  return {
    look,
    close: async (waitMs = CLOSE_MS) => {
      closed = true;
      clearInterval(timer);
      if (!busy) return;
      let stop: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([busy.catch(() => {}), new Promise<void>((r) => { stop = setTimeout(r, waitMs); })]);
      clearTimeout(stop);
    },
  };
}
