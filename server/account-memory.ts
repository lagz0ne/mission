// What the keepers of the lead MCP know together of a daemon's accounts and agents: the rotation (server/rotation.ts) and
// the Codex watch (server/codex-watch.ts) look at the same agents each minute, each on its own. One memory for both, so
// that neither moves an agent the other just moved.
import type { PaseoPort, PortAgent } from "mission-core/types.ts";

/** A move asked for is not asked again while the agent is still on the account it was asked to leave (the switch waits for
 *  the turn's end; a second ask sends its prompt twice), for this long at most: Paseo may have dropped it. */
export const ASKED_MS = 6 * 3_600_000;

export interface AccountMemory {
  /** Sends a move, once: right before it the agent is read again. Gives "" when it was sent, or why it was not: the agent
   *  is gone, is on another provider than planned, or a move of it is under way, queued or asked before. An agent or a
   *  queue that does not read fails, and nothing is sent. idle: only an agent with no turn running. */
  move(host: string, port: Pick<PaseoPort, "agents" | "switching">, planned: Pick<PortAgent, "id" | "provider">, send: () => Promise<void>, idle?: boolean): Promise<string>;
}

export function accountMemory(now: () => number = Date.now): AccountMemory {
  const asked = new Map<string, { from: string | undefined; at: number }>();
  const moving = new Set<string>();
  return {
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
