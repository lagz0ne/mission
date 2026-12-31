// Which stop of an agent an end is counted from. Its error says only words: Paseo gives no time with it, writes no second row for
// the same words in a row, and moves an agent's last change on for a title too. One place for the watch of a leg
// (server/review-watch.ts), the memory of the accounts (server/account-memory.ts) and the word to go on (server/doer-heal.ts).
import { createHash } from "node:crypto";

import { goTime } from "mission-core/accounts.ts";
import type { PortTimelineItem } from "mission-core/types.ts";

/** How long the time of a stop is looked for, when the timeline does not read or show it. A look comes each minute, and a daemon that starts again or a lost connection is back by then. */
const LOOK_MS = 5 * 60_000;
/** Between an error and its row, and a turn and its last lines, are seconds. */
const NEAR_MS = 60_000;

/** The time of the newest row that the daemon wrote for the error an agent stands in, from its last message on; 0: there is none. A row with other words is of another stop, however new it is. */
export function rowOf(items: PortTimelineItem[], error: string, asked = 0): number {
  const words = error.trim();
  return Math.max(0, ...items.filter((i) => i.error && i.said !== undefined && (i.said === words || i.said.startsWith(words + "\n\n"))).map((i) => Date.parse(i.at)).filter((t) => t >= asked));
}

/** The last stop of an agent on an end that is counted from it (OpenCode Go). of: the last message to it and its error, as a hash, "" when it worked since; at: its time, as first known; end: what it stated then,
 *  up to one unit late. That end stays, whatever a later look reads. open: a newer stop whose time does not show yet, and since when it is looked for. */
export type GoStop = { of: string; at: number; end: number; unit: number; open?: [of: string, since: number] };

/** Whether what a file holds is one. */
export function isGoStop(raw: unknown): raw is GoStop {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return false;
  const { of, at, end, unit, open } = raw as Record<string, unknown>;
  return typeof of === "string" && [at, end, unit].every(Number.isFinite) && (open === undefined || (Array.isArray(open) && typeof open[0] === "string" && Number.isFinite(open[1])));
}

/** Whether a stop that stated an end with this much open means the same end: the times that the two texts leave open meet. */
export const sameEnd = (end: number, unit: number, other: GoStop): boolean => end - unit <= other.end + NEAR_MS && other.end - other.unit <= end + NEAR_MS;

/**
 * The stop that an agent on OpenCode Go stands in, by one look. had: the one that was known; items: the end of its timeline, null when it did not read.
 * The known one stays until a newer row with its words, or a turn after it. A row that is not known yet is its row only when no turn came after it, and
 * when it is no older than what the text leaves open: "4d 14h" said again after 3 hours is another end. With no such row the stop is open: it is looked
 * for, and after LOOK_MS the agent's last change counts, which is never before the stop.
 */
export function stopOf<S extends GoStop>(had: S | undefined, a: { asked?: number; error: string; changed?: number }, items: PortTimelineItem[] | null, now: number): S | GoStop {
  const { ms, unit } = goTime(a.error)!, of = createHash("sha256").update(JSON.stringify([a.asked ?? 0, a.error])).digest("hex").slice(0, 16);
  const row = rowOf(items ?? [], a.error, a.asked), changed = a.changed ?? now;
  const turn = Math.max(0, ...(items ?? []).filter((i) => !i.error && ["user_message", "assistant_message", "reasoning", "tool_call"].includes(i.type)).map((i) => Date.parse(i.at)).filter(Number.isFinite));
  const after = (at: number) => row > at + NEAR_MS || turn > at + NEAR_MS;
  if (had?.end && had.of === of && !after(had.at)) return had;
  const shows = row > 0 && !after(row) && changed - row <= unit + NEAR_MS, first = had?.open?.[0] === of ? had.open[1] : now;
  if (!shows && now - first < LOOK_MS) return { ...(had ?? { of: "", at: 0, end: 0, unit: 0 }), open: [of, first] };
  const at = shows ? row : Math.max(changed, turn), end = at + ms + unit;
  const { open: _, ...known } = had ?? { end: 0 };
  // the same end when those times meet, but for the seconds between an answer and its row: it is told once
  return had?.end && sameEnd(end, unit, had) ? { ...(known as S), of, at } : { of, at, end, unit };
}
