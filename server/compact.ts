// The compaction keeper (docs/research/compact.md): beside the rotation keeper in the lead MCP, it looks at the agents of
// Mission's daemon and of each online host linked to it every minute, and sends "/compact" to an idle Claude agent with a
// big context a little before its prompt cache expires (src/mission/compact.ts planCompacts). The text goes raw, with no
// sender (with one, Paseo wraps it as a chat message), and queued: never into a running turn. A call it handled is kept
// by host and agent, so one idle gap gets one "/compact". Nothing runs without "compact" in the config.
import { capsule, createScope, operation } from "@tinkered/core";

import { type CompactDue, planCompacts } from "mission-core/compact.ts";
import { cfg } from "mission-core/deps.ts";
import type { Config, PaseoPort, PortAgent } from "mission-core/types.ts";

const plan = operation({
  label: "compaction.plan",
  depends: { planCompacts },
  run: ({ planCompacts }, { input }: { input: { agents: PortAgent[]; bases: Record<string, string>; now: number; handled: Record<string, string> } }) => planCompacts.run({ input }),
});
const compaction = capsule({ label: "compaction", config: { cfg }, exports: { plan } });

export const COMPACT_MS = 60_000;

/** What the keeper needs of a daemon: its agents, a send, and its providers' bases. */
export type CompactPort = Pick<PaseoPort, "agents" | "send" | "providerBases">;

export interface KeepCompacts {
  /** the config, or how to read it: read at each look, so "compact" turned on or off needs no restart */
  cfg: Config | (() => Config);
  /** the ports for one look: Mission's daemon and each online host linked to it (server/lead-mcp.ts, as the rotation keeper) */
  ports: () => Promise<{ ports: ({ name: string; id?: string; port: CompactPort } | { name: string; error: string })[]; close: () => Promise<void> }>;
  say?: (line: string) => void;
  now?: () => number;
  everyMs?: number;
}

/** A "/compact" the keeper sent: on which host, to which agent. */
export interface Sent extends CompactDue { host: string }

/** Starts the keeper; no "compact" in the config: a look does nothing. look: one look now (the tests call it). */
export function keepCompacts(o: KeepCompacts): { look: () => Promise<Sent[]>; close: () => void } {
  const now = o.now ?? Date.now;
  const err = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  let cfg: Config | null = typeof o.cfg === "function" ? null : o.cfg;
  const read = (): Config | null => {
    if (typeof o.cfg !== "function") return o.cfg;
    try { cfg = o.cfg(); } catch (e) { o.say?.(`compact: ${err(e)}; the last config stays`); }
    return cfg;
  };
  // per host (its id): agent id -> the stamp of the last model call it was sent "/compact" for
  const handled = new Map<string, Record<string, string>>();
  const lookAt = async (c: Config, name: string, key: string, port: CompactPort): Promise<Sent[]> => {
    const [agents, bases] = await Promise.all([
      port.agents("all"),
      port.providerBases?.().catch((e: unknown) => { o.say?.(`compact: ${name}: ${err(e)}; only "claude" counts as Claude there`); return {}; }) ?? {},
    ]);
    const had = handled.get(key) ?? {};
    // an agent gone from the daemon is forgotten
    const mine: Record<string, string> = Object.fromEntries(Object.entries(had).filter(([id]) => agents.some((a) => a.id === id)));
    handled.set(key, mine);
    const p = compaction({ cfg: c });
    const live = await createScope({ capsules: [p] }).ready;
    let due: CompactDue[];
    try { due = live.run(p.plan, { input: { agents, bases, now: now(), handled: mine } }); } finally { await live.close(); }
    const sent: Sent[] = [];
    for (const one of due) {
      const line = `agent ${one.id.slice(0, 7)} on ${name} (context ${Math.round(one.tokens / 1000)}k tokens, idle ${Math.round(one.idleMin)} min)`;
      try {
        // no sender: the raw "/compact", not a chat message; queue: after a turn that started meanwhile, never inside it
        await port.send(one.id, "/compact", { steer: false, from: "" });
        mine[one.id] = one.stamp;
        sent.push({ ...one, host: name });
        o.say?.(`compact: sent to ${line}`);
      } catch (e) { o.say?.(`compact: not sent to ${line}: ${err(e)}`); }
    }
    return sent;
  };
  // each daemon in turn; one that fails says why, and the others go on
  const lookOnce = async (): Promise<Sent[]> => {
    const c = read();
    if (!c?.compact) return [];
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
  return { look, close: () => clearInterval(timer) };
}
