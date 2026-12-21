// Idle compaction (docs/research/compact.md): Paseo runs Claude Code through the SDK, so Claude Code's own idle
// compaction never fires. An idle Claude agent whose context is big gets "/compact" a little before its 1-hour prompt
// cache expires: the compaction reads the context while it is still warm, and the next turn starts from the summary
// instead of writing the whole context to the cache again. The planner reads only the agent snapshots the daemon gives
// (no transcript file), so it works the same for the agents of a linked host. The keeper is server/compact.ts.
import { type Operation, operation } from "@tinkered/core";

import { cfg } from "./deps.ts";
import type { PortAgent } from "./types.ts";

/** An agent to compact: the stamp of the last model call it is due for (its updatedAt), its context and idle minutes. */
export interface CompactDue { id: string; stamp: string; tokens: number; idleMin: number }

/** The role label of the hub's queue workers: short jobs that are not worth a compaction. */
const HUB_WORKER = "hub-queue-worker";

/** Whether a provider runs Claude Code: its id (before "/") is claude, or the daemon's config says it extends claude. */
export const isClaude = operation({
  label: "compact.claude",
  depends: {},
  run: (_d, { input }: Operation.Ctx<{ provider: string; bases: Record<string, string> }>): boolean => {
    const id = input.provider.split("/")[0] ?? "";
    return id === "claude" || input.bases[id] === "claude";
  },
});

/**
 * The agents to send "/compact" to now: idle (no turn running or queued, no permission open), on Claude, not a hub queue
 * worker, last model call (its updatedAt: the turn's end) fromMin..toMin minutes ago, a context of minTokens or more,
 * and that call not handled yet (handled: agent id -> the stamp it was sent for), so one idle gap gets one "/compact".
 * No "compact" in the config: none.
 */
export const planCompacts = operation({
  label: "compact.plan",
  depends: { cfg, isClaude },
  run: (d, { input }: Operation.Ctx<{ agents: PortAgent[]; bases: Record<string, string>; now: number; handled: Record<string, string> }>): CompactDue[] => {
    const c = d.cfg.compact;
    if (!c) return [];
    return input.agents.flatMap((a) => {
      if (a.status !== "idle" || a.busy === true || a.labels.role === HUB_WORKER) return [];
      if (!a.provider || !d.isClaude.run({ input: { provider: a.provider, bases: input.bases } })) return [];
      const stamp = a.updatedAt ?? "", at = Date.parse(stamp), tokens = a.contextTokens ?? 0;
      if (!Number.isFinite(at) || tokens < c.minTokens || input.handled[a.id] === stamp) return [];
      const idleMin = (input.now - at) / 60_000;
      if (idleMin < c.fromMin || idleMin >= c.toMin) return [];
      return [{ id: a.id, stamp, tokens, idleMin }];
    });
  },
});
