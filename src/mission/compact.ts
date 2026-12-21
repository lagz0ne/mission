// Idle compaction (docs/research/compact.md): Paseo runs Claude Code through the SDK, so Claude Code's own idle
// compaction never fires, and Codex has none. An idle Claude or Codex agent whose context is big gets "/compact" a
// little before its prompt cache expires (Claude's 1 hour, Codex's about 30 minutes; a window for each in the config): the compaction reads the context while it is still warm, and the next turn starts from the summary
// instead of writing the whole context to the cache again. The planner reads only what the daemon gives (the agent
// snapshots and the tail of a timeline, no transcript file), so it works the same for the agents of a linked host. The
// keeper is server/compact.ts.
//
// Who: Mission's leads only (role=lead with a project and a mission), never the human's own chats (the human, 12-21);
// a lead whose mission is done or parked is skipped (missionOver): it may never come back, and then a compaction is
// pure loss. "compact.everyone": true takes every idle agent, as the box script and plugin it replaces did.
// Codex takes "/compact" out of band (thread/compact/start) and may run it beside a turn, so "queue" does not hold it:
// the idle check is the guard, for both: status idle, no turn running or queued, no permission open, not waiting on
// other agents, no background work (busy), and no message in its queue nor a held queue (the keeper asks before it sends).
// "compact.skipLabels" leaves agents out by a label, the hub's queue workers by default (short jobs).
import { type Operation, operation } from "@tinkered/core";

import { cfg } from "./deps.ts";
import { legs } from "./ledger.ts";
import type { CompactFamily, Line, PortAgent, PortTimelineItem } from "./types.ts";

/** An agent to compact: the stamp of the last model call it is due for, its context and idle minutes. */
export interface CompactDue { id: string; family: CompactFamily; stamp: string; tokens: number; idleMin: number }

/** An agent the keeper sent "/compact" to (or left, its mission over): the stamp of the call it was due for, when (ms),
 *  and the least context seen since (the keeper lowers it at each look: a compaction drops it, a new turn raises it). */
export interface Handled { stamp: string; sentAt: number; low: number }

/** A user message this long after the send is a new one, not the "/compact" itself. */
const USER_SLACK_MS = 60_000;

/** When the model last answered an agent, from its timeline: at (null: no model item in the tail), and whether a
 *  compaction came after it. */
export interface LastCall { at: string | null; compacted: boolean }

/** The timeline items the model writes: its text, its thinking and its tool calls. */
const MODEL_ITEMS = ["assistant_message", "reasoning", "tool_call"];

/** The harness a provider runs: claude or codex when its id (before "/") is one, or the chain of "extends" in the
 *  daemon's config leads to one (a profile of a profile too); null for any other, and for a chain that loops. */
export const compactFamily = operation({
  label: "compact.family",
  depends: {},
  run: (_d, { input }: Operation.Ctx<{ provider: string; bases: Record<string, string> }>): CompactFamily | null => {
    const seen = new Set<string>();
    let id: string | undefined = input.provider.split("/")[0];
    while (id !== undefined && id !== "claude" && id !== "codex" && !seen.has(id)) { seen.add(id); id = input.bases[id]; }
    return id === "claude" || id === "codex" ? id : null;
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

/** The context size of an agent in tokens: Paseo's contextWindowUsedTokens; for Codex, its input tokens when it gives
 *  no context size (as the box plugin read it). Claude's input tokens are a sum over the turn without cache reads, and
 *  Paseo leaves the context size out on purpose there: unknown (null), so never due. */
export const contextTokens = operation({
  label: "compact.context",
  depends: { compactFamily },
  run: (d, { input }: Operation.Ctx<{ agent: PortAgent; bases: Record<string, string> }>): number | null => {
    if (input.agent.contextTokens !== undefined) return input.agent.contextTokens;
    const family = d.compactFamily.run({ input: { provider: input.agent.provider ?? "", bases: input.bases } });
    return family === "codex" ? input.agent.inputTokens ?? null : null;
  },
});

/**
 * The agents that may need "/compact", before the clock is read: a lead (any agent with everyone), idle (no turn running
 * or queued, no permission open), on a harness the config has a window for, no label of skipLabels, a context of that
 * window's minTokens or more. No "compact" in the config: none.
 */
export const compactCandidates = operation({
  label: "compact.candidates",
  depends: { cfg, compactFamily, contextTokens },
  run: (d, { input }: Operation.Ctx<{ agents: PortAgent[]; bases: Record<string, string> }>): PortAgent[] => {
    const c = d.cfg.compact;
    if (!c) return [];
    // "key=value": that label with that value; "key": that label with any value
    const skip = (labels: Record<string, string>): boolean => c.skipLabels.some((s) => {
      const eq = s.indexOf("=");
      return eq === -1 ? s in labels : labels[s.slice(0, eq)] === s.slice(eq + 1);
    });
    // a lead: role=lead with a project and a mission (everyone: any agent)
    return input.agents.filter((a) => {
      if (!(c.everyone || (a.labels.role === "lead" && !!a.labels.project && !!a.labels.mission)) || a.status !== "idle" || a.busy === true || skip(a.labels)) return false;
      const family = a.provider === undefined ? null : d.compactFamily.run({ input: { provider: a.provider, bases: input.bases } });
      const w = family ? c[family] : undefined;
      const tokens = d.contextTokens.run({ input: { agent: a, bases: input.bases } });
      return w !== undefined && tokens !== null && tokens >= w.minTokens;
    });
  },
});

/**
 * The agents to send "/compact" to now: the candidates whose last model call was fromMin..toMin minutes ago (the window
 * of its harness), with no
 * compaction since, and no "/compact" sent since its last real call (handled), so one idle gap gets one "/compact".
 * calls: the last call of an agent, from its timeline; an agent with none there (no timeline, or no model item in its
 * tail) goes by its updatedAt, which a title, label or mode change moves too (later, never earlier). A handled agent is
 * due again only after a new call: one in its timeline after the send; with no timeline, a change after the send with
 * its context grown from the least seen since, or a user message after the send (the compaction itself moves updatedAt,
 * and may leave the context above minTokens).
 */
export const planCompacts = operation({
  label: "compact.plan",
  depends: { cfg, compactCandidates, compactFamily, contextTokens },
  run: (d, { input }: Operation.Ctx<{ agents: PortAgent[]; bases: Record<string, string>; now: number; handled: Record<string, Handled>; calls: Record<string, LastCall> }>): CompactDue[] => {
    const c = d.cfg.compact;
    if (!c) return [];
    return d.compactCandidates.run({ input: { agents: input.agents, bases: input.bases } }).flatMap((a) => {
      const call = input.calls[a.id], tokens = d.contextTokens.run({ input: { agent: a, bases: input.bases } }) ?? 0;
      if (call?.compacted) return [];
      const stamp = call?.at ?? a.updatedAt ?? "", at = Date.parse(stamp), h = input.handled[a.id];
      if (!Number.isFinite(at)) return [];
      if (h) {
        const fresh = call?.at != null ? call.at !== h.stamp && at > h.sentAt
          : Date.parse(a.updatedAt ?? "") > h.sentAt && (tokens > h.low || Date.parse(a.lastUserMessageAt ?? "") > h.sentAt + USER_SLACK_MS);
        if (!fresh) return [];
      }
      const family = d.compactFamily.run({ input: { provider: a.provider ?? "", bases: input.bases } }), w = family ? c[family] : undefined;
      const idleMin = (input.now - at) / 60_000;
      if (!family || !w || idleMin < w.fromMin || idleMin >= w.toMin) return [];
      return [{ id: a.id, family, stamp, tokens, idleMin }];
    });
  },
});

/**
 * Whether a lead's mission is over, from its ledger: done (it has legs, and none is now, next or ask) or parked (its
 * last "retired:" step has no later line but those of the same retire: the worktree and branch steps it writes at the
 * same time; a start again writes later lines). why: what to say ("" when not over).
 */
export const missionOver = operation({
  label: "compact.mission-over",
  depends: { legs },
  run: (d, { input }: Operation.Ctx<{ lines: Line[] }>): { over: boolean; why: string } => {
    const r = input.lines.findLastIndex((l) => l.kind === "step" && typeof l.text === "string" && l.text.startsWith("retired:"));
    const at = input.lines[r]?.t;
    if (r !== -1 && input.lines.slice(r + 1).every((l) => l.t === at)) return { over: true, why: "its mission is parked" };
    const road = d.legs.run({ input: input.lines });
    if (road.length > 0 && road.every((l) => l.state !== "now" && l.state !== "next" && l.state !== "ask")) return { over: true, why: "its mission is done" };
    return { over: false, why: "" };
  },
});
