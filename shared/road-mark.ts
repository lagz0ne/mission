// What a road says, as one short mark, and the prints of it that a lead made. The Stop hook asks a lead for its road only
// when a leg changed since the road its chat showed last (server/core/hooks.ts). The header of a road names a minute, and
// a lead changes a leg and prints its road in one: so each print keeps the mark of what it showed. Both cores keep it
// (src/mission/road-print.ts, server/core/road-print.ts), and the hook reads it.
import { createHash } from "node:crypto";

type Line = Readonly<Record<string, unknown>>;
/** A leg as its last lines leave it. first: the leg it was put after ("" for none). waits: the last --waits wins, "" clears
 *  it, a cut ends it. asked, answered: how often it became an ask, and got a word of the human as one. */
export interface LegNow { state: string; waits: string[]; text: string; under: string; first: string; asked: number; answered: number }
/** legs: in the order of their first lines. last: when the newest leg line or word of the human was written, in ms;
 *  Infinity when one of them has no time that reads. */
export interface Road { legs: Record<string, LegNow>; last: number }
export const newRoad = (): Road => ({ legs: Object.create(null), last: -Infinity });

const str = (v: unknown): string => (typeof v === "string" ? v : "");
/** Takes the next line of the ledger into the road. Lines of other kinds change nothing. */
export function takeLine(road: Road, l: Line): void {
  const all = road.legs, said = l.kind === "note" && /^human:/i.test(str(l.text)), leg = str(l.leg);
  if (!said && l.kind !== "leg") return;
  const at = Date.parse(str(l.t));
  road.last = Math.max(road.last, Number.isNaN(at) ? Infinity : at);
  const was = all[leg];
  if (said && was?.state === "ask") was.answered++;
  if (l.kind !== "leg" || leg === "") return;
  const g = was ?? (all[leg] = { state: "", waits: [], text: "", under: "", first: "", asked: 0, answered: 0 }), state = str(l.state);
  if (state === "ask" && g.state !== "ask") g.asked++;
  g.state = state;
  g.text = str(l.text) || g.text;
  g.first ||= str(l.after);
  if (typeof l.under === "string") g.under = l.under;
  if (state === "cut") g.waits = [];
  else if (typeof l.waits === "string") g.waits = l.waits.split(",").map((w) => w.trim()).filter((w) => w !== "");
}
/** What the human reads of the legs on a road: their order, and each one's state, text, the legs it waits on and the leg
 *  it is under, each ask, each answer. */
export const markOf = (road: Road): string => createHash("sha256").update(JSON.stringify(Object.entries(road.legs))).digest("hex");

/** The start of the minute that a road's header names, in ms: the last such minute that is not after now, as the header
 *  has no year. null for a time that no clock shows, or that lies ahead. */
export function minuteOf(shown: string, now: number): number | null {
  const year = new Date(now).getUTCFullYear();
  for (const y of [year, year - 1]) {
    const t = Date.parse(`${y}-${shown.replace(" ", "T")}:00Z`);
    if (t <= now && new Date(t).toISOString().slice(5, 16) === shown.replace(" ", "T")) return t;
  }
  return null;
}

/** One print: the mission, the minute of its header in ms, the mark of what it showed, and when it was made, in ms. */
interface Print { key: string; at: number; mark: string; t: number }
/** How many prints an agent's file keeps. */
const PRINTS = 20;
/** The file of an agent's prints; "" for an id that is no agent id. */
export const printsFile = (home: string, agentId: string): string => (/^[A-Za-z0-9-]{1,80}$/.test(agentId) ? `${home}/.cache/lead-budget/road-printed/${agentId}.json` : "");
function printsOf(text: string | null): Print[] {
  try {
    const x: { prints?: unknown } | null = JSON.parse(text ?? "null");
    return Array.isArray(x?.prints) ? x.prints.filter((p) => typeof p?.key === "string" && typeof p.at === "number" && typeof p.mark === "string" && typeof p.t === "number") : [];
  } catch { return []; }
}
/** An agent's prints of a mission in one minute, each mark once: with two, it is not known which one a chat showed. */
export const printsAt = (text: string | null, key: string, at: number): Print[] => printsOf(text).filter((p) => p.key === key && p.at === at);
/** The text of the file with one print more; one of its minute that said the same goes. null: the print has no
 *  road. head: the first line of the print. lines: the ledger as that print read it. */
export function withPrint(text: string | null, p: { key: string; head: string; now: number; lines: readonly Line[] }): string | null {
  const shown = / · road · (\d\d-\d\d \d\d:\d\d) UTC$/.exec(p.head)?.[1], at = shown === undefined ? null : minuteOf(shown, p.now);
  if (at === null) return null;
  const road = newRoad();
  for (const l of p.lines) takeLine(road, l);
  const mark = markOf(road);
  const others = printsOf(text).filter((x) => x.key !== p.key || x.at !== at || x.mark !== mark);
  return JSON.stringify({ prints: [...others, { key: p.key, at, mark, t: p.now }].slice(-PRINTS) }) + "\n";
}
/** Do these labels of an agent's record say it leads the mission? */
export const leads = (labels: unknown, key: string): boolean => {
  const l = labels !== null && typeof labels === "object" ? (labels as Line) : {};
  return l.role === "lead" && `${str(l.project)}/${str(l.mission)}` === key;
};
