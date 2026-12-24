// What the keepers of the lead MCP know together of a daemon's accounts and agents: the rotation (server/rotation.ts) and
// the Codex watch (server/codex-watch.ts) look at the same agents each minute, each on its own. One memory for both, so
// that neither moves an agent the other just moved, and neither sends one to an account the other saw run out.
import type { Limit } from "mission-core/accounts.ts";
import type { PaseoPort, PortAgent } from "mission-core/types.ts";

/** A move asked for is not asked again while the agent is still on the account it was asked to leave (the switch waits for
 *  the turn's end; a second ask sends its prompt twice), for this long at most: Paseo may have dropped it. */
export const ASKED_MS = 6 * 3_600_000;

export interface AccountMemory {
  /** Keeps the limits just found of these accounts of a host until their reset; gives those that still hold, also the
   *  ones found at an earlier look or by the other keeper (the agent moved away and its error went). fresh: an account
   *  not known to be out until now. */
  limits(host: string, found: Limit[], ids: string[], fresh?: (l: Limit) => void): Limit[];
  /** Sends a move, once: right before it the agent is read again. Gives "" when it was sent, or why it was not: the agent
   *  is gone, is on another provider than planned, or a move of it is under way, queued or asked before. An agent or a
   *  queue that does not read fails, and nothing is sent. idle: only an agent with no turn running. */
  move(host: string, port: Pick<PaseoPort, "agents" | "switching">, planned: Pick<PortAgent, "id" | "provider">, send: () => Promise<void>, idle?: boolean): Promise<string>;
}

export function accountMemory(now: () => number = Date.now): AccountMemory {
  const outs = new Map<string, Map<string, number>>();
  const asked = new Map<string, { from: string | undefined; at: number }>();
  const moving = new Set<string>();
  return {
    limits: (host, found, ids, fresh) => {
      const have = outs.get(host) ?? new Map<string, number>();
      outs.set(host, have);
      for (const l of found) {
        if (!ids.includes(l.id) || l.until <= now() || l.until <= (have.get(l.id) ?? 0)) continue;
        if (!have.has(l.id)) fresh?.(l);
        have.set(l.id, l.until);
      }
      for (const [id, until] of have) if (until <= now()) have.delete(id);
      return [...have].filter(([id]) => ids.includes(id)).map(([id, until]) => ({ id, until }));
    },
    move: async (host, port, planned, send, idle = false) => {
      const key = host + "\n" + planned.id;
      const was = asked.get(key);
      if (was && was.from === planned.provider && now() - was.at < ASKED_MS) return "its move is asked already";
      // held until the call itself ends, also when the caller stopped waiting for it
      if (moving.has(key)) return "its move is under way";
      moving.add(key);
      try {
        // the queue first: a switch that leaves it after this read shows in the agent's provider
        if (await port.switching?.(planned.id)) return "a switch waits in its queue";
        const a = (await port.agents("all")).find((x) => x.id === planned.id);
        if (!a) return "it is gone";
        if (a.provider !== planned.provider) return `it is on ${a.provider ?? "no provider"} now`;
        if (idle && (a.status === "running" || a.status === "initializing")) return "a turn runs again";
        await send();
        asked.set(key, { from: planned.provider, at: now() });
        return "";
      } finally { moving.delete(key); }
    },
  };
}
