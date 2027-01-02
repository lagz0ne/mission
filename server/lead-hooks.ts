// The lead hooks that Paseo itself runs, for the leads of each provider:
// - when the session of a lead opens, its rules go into its system prompt, where no compaction drops them;
// - when the turn of a lead ends with a WAITING report that has no road, the lead gets one message that says so.
// Paseo has no hook for a compaction, and none that sees the labels of a new agent or a change of labels. So the
// ledger after a compaction and the lead guard are hooks of Claude Code (bin/mission-hook).
import { join } from "node:path";
import type { Config } from "./core/config.ts";
import { type Lead, leadOf, roadNudge, roadSeen } from "./core/hooks.ts";
import { rules } from "./core/rules.ts";
import { projectOf } from "./scope.ts";

/** A lead of a project of the config file: by its labels, and at work in the folder of that project. Null for each other agent. */
export function leadHere(cfg: Config, labels: Record<string, unknown> | null | undefined, cwd: string): Lead | null {
  const L = leadOf(labels);
  return L && projectOf(cfg, cwd) === L.project ? L : null;
}

/** What a lead gets in its system prompt when its session opens. The state of its work is not in it: that changes, and the ledger has it. */
export function leadPrompt(cfg: Config, L: Lead): string {
  const dir = cfg.projects[L.project], key = `${L.project}/${L.mission}`, rep = L.mission === "reporter";
  const text = rules({ p: L.project, s: L.mission, dir, hd: rep ? join(cfg.ledgerDir, "_reporter", L.project) : dir }, cfg);
  return rep
    ? `You are the reporter of the project ${L.project}. The ledgers are the source of truth for the work of its leads, not your memory and not a summary of it: mission board ${L.project}.\nYour rules:\n${text}`
    : `You are the lead of the mission ${key}. The ledger is the source of truth for open work and the road, not your memory and not a summary of it: mission road ${key}, mission ledger ${key}.\nYour mission rules:\n${text}`;
}

/** One row of the timeline of an agent, as Paseo gives it. */
export interface Entry { turnId?: string; item: { type: string; text?: string } }
/** The text an agent ended a turn with: what it wrote after its last tool call. Null when the rows hold nothing of this turn (a newer turn started). */
export function lastText(entries: readonly Entry[], turnId: string): string | null {
  const mine = entries.filter((e) => e.turnId === turnId);
  if (mine.length === 0) return null;
  let text: string[] = [];
  for (const e of mine) { if (e.item.type === "assistant_message") text.push(e.item.text ?? ""); else if (e.item.type === "tool_call") text = []; }
  return text.join("\n");
}

/** The rows of the end of a chat that the road nudge asks first: the closing text of a turn is nearly always in them. */
export const END_ROWS = 20;
/** One read of the end of a chat, as the plugin client of Paseo takes it and gives it. "projected": the rows as a reader
 *  sees them, each message of the agent whole, not in the pieces it came in. */
export type EndRead = (ask: { direction: "tail"; limit: number; wholeTurns: boolean; projection: "projected" }) =>
  Promise<{ agent?: { labels?: Record<string, unknown> } | null; entries: readonly Entry[]; hasOlder?: boolean }>;
/**
 * The text a turn ended with, and the labels that came with it. A turn of a lead can be long, and Paseo reads it from its
 * store in one thread: so the last rows are read first, and the whole turn only when they may not give the same text.
 * They give it when they end with this turn, and reach back to one of its tool calls, to another turn, or to the start
 * of the chat, and each row names its turn: at a prompt or a switch with no turn id Paseo starts the whole turn there.
 */
export async function turnEnd(read: EndRead, turnId: string): Promise<{ labels: Record<string, unknown> | undefined; text: string | null }> {
  let page = await read({ direction: "tail", limit: END_ROWS, wholeTurns: false, projection: "projected" });
  const holds = page.entries.at(-1)?.turnId === turnId && page.entries.every((e) => e.turnId !== undefined)
    && (page.hasOlder === false || page.entries.some((e) => e.turnId !== undefined && (e.turnId !== turnId || e.item.type === "tool_call")));
  if (!holds) page = await read({ direction: "tail", limit: 1, wholeTurns: true, projection: "projected" });
  return { labels: page.agent ? page.agent.labels ?? {} : undefined, text: lastText(page.entries, turnId) };
}

/** The end of a turn, as the hook "agent.turn.after" gets it. */
export interface TurnEnd { agent: { id: string; cwd: string; background: boolean }; turnId: string | null; outcome: { kind: string } }
/** What the road nudge asks of Paseo. */
export interface TurnIo {
  labels(agentId: string): Promise<Record<string, unknown> | undefined>;
  /** The text the lead ended the turn with, and any fresher labels that came with it. */
  turn(agentId: string, turnId: string): Promise<{ labels: Record<string, unknown> | undefined; text: string | null }>;
  send(agentId: string, text: string): Promise<void>;
}

/**
 * The road nudge after a turn. Paseo cannot hold a turn back, as the Stop hook of Claude Code does; so the lead gets
 * the words as its next message. The turn that this message starts is not judged: one nudge, and no loop.
 */
export function roadNudgeHook(cfg: () => Config, warn: (text: string) => void): (end: TurnEnd, io: TurnIo) => Promise<void> {
  const nudged = new Set<string>();
  return async (end, io) => {
    const id = end.agent.id;
    try {
      const again = nudged.delete(id);
      if (end.outcome.kind !== "completed" || end.turnId === null || end.agent.background) return;
      const c = cfg();
      // most agents end here, with no question to Paseo: they work in no project of the config file
      const project = projectOf(c, end.agent.cwd);
      if (project === null) return;
      const lead = leadOf(await io.labels(id));
      if (lead?.project !== project) return;
      const { labels, text } = await io.turn(id, end.turnId);
      const L = labels === undefined ? lead : leadOf(labels);
      if (L?.project !== project || text === null) return;
      // the turn of a nudge shows the road it asked for: kept, so the next quiet turn needs none
      if (again) { roadSeen(c, L, text, id); return; }
      const say = roadNudge(c, L, text, id);
      if (say === null) return;
      nudged.add(id);
      try { await io.send(id, say); } catch (err) { nudged.delete(id); throw err; }
    } catch (err) { warn(`mission: the road nudge did not run for ${id.slice(0, 7)}: ${(err as Error).message}`); }
  };
}
