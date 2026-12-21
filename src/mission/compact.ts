// Idle compaction (docs/research/compact.md): Paseo runs Claude Code through the SDK, so Claude Code's own idle
// compaction never fires. An idle Claude agent whose context is big gets "/compact" a little before its 1-hour prompt
// cache expires: the compaction reads the context while it is still warm, and the next turn starts from the summary
// instead of writing the whole context to the cache again. The planner reads only what the daemon gives (the agent
// snapshots and the tail of a timeline, no transcript file), so it works the same for the agents of a linked host. The
// keeper is server/compact.ts.
//
// Who: Mission's leads only (role=lead with a project and a mission), never the human's own chats (the human, 12-21);
// a lead whose mission is done or parked is skipped (missionOver): it may never come back, and then a compaction is
// pure loss. "compact.everyone": true takes every idle Claude agent, as the box script it replaces did.
// "compact.skipLabels" leaves agents out by a label, the hub's queue workers by default (short jobs).
import { type Operation, operation } from "@tinkered/core";

import { cfg } from "./deps.ts";
import { legs } from "./ledger.ts";
import type { Line, PortAgent, PortTimelineItem } from "./types.ts";

/** An agent to compact: the stamp of the last model call it is due for, its context and idle minutes. */
export interface CompactDue { id: string; stamp: string; tokens: number; idleMin: number }

/** When the model last answered an agent, from its timeline: at (null: no model item in the tail), and whether a
 *  compaction came after it. */
export interface LastCall { at: string | null; compacted: boolean }

/** The timeline items the model writes: its text, its thinking and its tool calls. */
const MODEL_ITEMS = ["assistant_message", "reasoning", "tool_call"];

/** Whether a provider runs Claude Code: its id (before "/") is claude, or the chain of "extends" in the daemon's config
 *  leads to claude (a profile of a profile of claude too); a chain that loops is no Claude. */
export const isClaude = operation({
  label: "compact.claude",
  depends: {},
  run: (_d, { input }: Operation.Ctx<{ provider: string; bases: Record<string, string> }>): boolean => {
    const seen = new Set<string>();
    let id: string | undefined = input.provider.split("/")[0];
    while (id !== undefined && id !== "claude" && !seen.has(id)) { seen.add(id); id = input.bases[id]; }
    return id === "claude";
  },
});

/** The last model call in the tail of a timeline (the oldest item first), and whether a compaction came after it. */
export const lastModelCall = operation({
  label: "compact.last-call",
  depends: {},
  run: (_d, { input }: Operation.Ctx<{ items: PortTimelineItem[] }>): LastCall => {
    const i = input.items.findLastIndex((x) => MODEL_ITEMS.includes(x.type));
    const compacted = input.items.slice(i + 1).some((x) => x.type === "compaction");
    const at = i === -1 ? "" : input.items[i]?.at ?? "";
    return { at: at === "" ? null : at, compacted };
  },
});

/**
 * The agents that may need "/compact", before the clock is read: a lead (any agent with everyone), idle (no turn running
 * or queued, no permission open), on Claude, no label of skipLabels, a context of minTokens or more. No "compact" in the
 * config: none.
 */
export const compactCandidates = operation({
  label: "compact.candidates",
  depends: { cfg, isClaude },
  run: (d, { input }: Operation.Ctx<{ agents: PortAgent[]; bases: Record<string, string> }>): PortAgent[] => {
    const c = d.cfg.compact;
    if (!c) return [];
    // "key=value": that label with that value; "key": that label with any value
    const skip = (labels: Record<string, string>): boolean => c.skipLabels.some((s) => {
      const eq = s.indexOf("=");
      return eq === -1 ? s in labels : labels[s.slice(0, eq)] === s.slice(eq + 1);
    });
    // a lead: role=lead with a project and a mission (everyone: any agent)
    return input.agents.filter((a) => (c.everyone || (a.labels.role === "lead" && !!a.labels.project && !!a.labels.mission)) && a.status === "idle" && a.busy !== true && !skip(a.labels) && (a.contextTokens ?? 0) >= c.minTokens
      && a.provider !== undefined && d.isClaude.run({ input: { provider: a.provider, bases: input.bases } }));
  },
});

/**
 * The agents to send "/compact" to now: the candidates whose last model call was fromMin..toMin minutes ago, with no
 * compaction since, and that call not handled yet (handled: agent id -> the stamp it was sent for), so one idle gap
 * gets one "/compact". calls: the last call of an agent, from its timeline; an agent with none there (no timeline, or no
 * model item in its tail) goes by its updatedAt, which a title, label or mode change moves too (later, never earlier).
 */
export const planCompacts = operation({
  label: "compact.plan",
  depends: { cfg, compactCandidates },
  run: (d, { input }: Operation.Ctx<{ agents: PortAgent[]; bases: Record<string, string>; now: number; handled: Record<string, string>; calls: Record<string, LastCall> }>): CompactDue[] => {
    const c = d.cfg.compact;
    if (!c) return [];
    return d.compactCandidates.run({ input: { agents: input.agents, bases: input.bases } }).flatMap((a) => {
      const call = input.calls[a.id];
      if (call?.compacted) return [];
      const stamp = call?.at ?? a.updatedAt ?? "", at = Date.parse(stamp);
      if (!Number.isFinite(at) || input.handled[a.id] === stamp) return [];
      const idleMin = (input.now - at) / 60_000;
      if (idleMin < c.fromMin || idleMin >= c.toMin) return [];
      return [{ id: a.id, stamp, tokens: a.contextTokens ?? 0, idleMin }];
    });
  },
});

/**
 * Whether a lead's mission is over, from its ledger: done (it has legs, and none is now, next or ask) or parked (its last
 * line is the step a retire writes). why: what to say ("" when not over).
 */
export const missionOver = operation({
  label: "compact.mission-over",
  depends: { legs },
  run: (d, { input }: Operation.Ctx<{ lines: Line[] }>): { over: boolean; why: string } => {
    const last = input.lines.at(-1);
    if (last?.kind === "step" && typeof last.text === "string" && last.text.startsWith("retired:")) return { over: true, why: "its mission is parked" };
    const road = d.legs.run({ input: input.lines });
    if (road.length > 0 && road.every((l) => l.state !== "now" && l.state !== "next" && l.state !== "ask")) return { over: true, why: "its mission is done" };
    return { over: false, why: "" };
  },
});
