// The doer of a mission (mission/mediator-2 pair): the one agent that builds while the lead talks. Paseo's record of it
// (labels role=doer and the mission's project and mission, not archived, the newest), else the page's "Doer: <id>" line.
// What it gives: its id, its status, its context (as a lead's: Paseo's number, else the last usage in its transcript) and its leg.
// The same as src/mission/pair.ts doerOf.
import { readFileSync } from "node:fs";
import { posix } from "node:path";

import { type Listed, placedDoer, reviewersIn } from "../../shared/crew.ts";
import { pageIds } from "../../shared/doer-slots.ts";
import { contextTokens } from "./budget.ts";
import { agentRecord } from "./ctx.ts";
import type { Config } from "./config.ts";
import type { PortAgent } from "./port.ts";

export interface Doer {
  id: string;
  /** Paseo's status of it; "unknown" when only the page names it and Paseo here does not list it (a doer on a far host) */
  status: string;
  /** the tokens in its context at its last model call; 0 when it cannot be read; null when Paseo gives no number and its
   *  record is not on this machine (a doer on a far host: its transcript is there) */
  ctx: number | null;
  /** the leg label Paseo has on it ("" for none) */
  leg: string;
  /** where it was found */
  from: "paseo" | "page";
}

/** The page's "Doer: <id> (<date>)" line, at the start of a line: the id ("" for none). */
export const pageDoer = (page: string): string => /^Doer:\s*`?([0-9A-Za-z][0-9A-Za-z-]{6,79})/m.exec(page)?.[1] ?? "";

/** The text a Doer: line is read from: the handoff file, and the page it names (Mission page: `path`, in the checkout). */
export function pageText(m: { hd: string; s: string }): string {
  if (m.hd === "") return "";
  const read = (p: string): string => { try { return readFileSync(`${m.hd}/${p}`, "utf8"); } catch { return ""; } };
  const ho = read(`docs/handoff/${m.s}.md`), raw = /Mission page: `([^`\n]*)`/.exec(ho)?.[1] ?? "", norm = posix.normalize(raw);
  const inside = raw !== "" && !raw.startsWith("/") && norm !== ".." && !norm.startsWith("../");
  return inside ? `${ho}\n${read(raw)}` : ho;
}

export { doerCapSays } from "../../shared/doer-slots.ts";

/** The DOER cell of status and board: "<id7> <status>", or "-" for none. */
export const doerCell = (d: Doer | null): string => (d ? `${d.id.slice(0, 7)} ${d.status}` : "-");
/** The doer's half of a CTX cell: its k, "-" for none or one only the page names that Paseo here does not list. */
export const doerK = (d: Doer | null): number | null => (d === null || d.status === "unknown" || d.ctx === null ? null : Math.trunc(d.ctx / 1000));

/** The one agent an id from a page names: the same id, or the only one it starts; none for two (not sure which). */
export const only = <T extends { id: string }>(A: readonly T[], id: string): T | undefined => {
  const hits = A.filter((x) => x.id === id || x.id.startsWith(id));
  return hits.length === 1 ? hits[0] : undefined;
};

/** The doers a retire archives, and the reviewer: each agent labelled role=doer of the mission, and the one the page names when Paseo here
 *  has it and it is of this mission: its labels name it, or it names no mission and its parent is one of the mission's
 *  leads (ours: a lead now, or a record of this mission, so a retire run again after a half one still finds it). */
export function doersToRetire<T extends Listed & { labels: Record<string, string> }>(A: readonly T[], m: { p: string; s: string }, page: string, leads: readonly string[], ours: (parent: string) => boolean = () => false): T[] {
  const out = [...A.filter((x) => x.labels.role === "doer" && x.labels.project === m.p && x.labels.mission === m.s), ...reviewersIn(A, `${m.p}/${m.s}`)];
  const id = pageDoer(page), named = id === "" ? undefined : only(A, id);
  const l = named?.labels ?? {}, parent = l["paseo.parent-agent-id"] ?? "";
  const labelled = l.project === m.p && l.mission === m.s, unlabelled = !l.project && !l.mission;
  const mine = labelled || (unlabelled && parent !== "" && (leads.includes(parent) || ours(parent)));
  if (named && mine && !leads.includes(named.id) && !out.some((x) => x.id === named.id)) out.push(named);
  return out;
}

/** A mission's doer among the agents Paseo lists (A, not archived) and on its page; null when it has none. One with a place goes
 *  before one that has only the labels. seen: the contexts Paseo gave (shared/agent-context.ts). */
export function doerOf(cfg: Config, A: readonly PortAgent[], m: { p: string; s: string }, page: string, seen?: ReadonlyMap<string, number>): Doer | null {
  const named = pageIds(page), has = (a: PortAgent): boolean => placedDoer(a, `${m.p}/${m.s}`, named);
  const mine = A.map((a, i) => ({ a, i }))
    .filter(({ a }) => a.labels.role === "doer" && a.labels.project === m.p && a.labels.mission === m.s)
    .sort((x, y) => Number(has(y.a)) - Number(has(x.a)) || Date.parse(y.a.createdAt) - Date.parse(x.a.createdAt) || x.i - y.i)[0]?.a;
  const id = mine?.id ?? pageDoer(page);
  if (id === "") return null;
  const a = mine ?? only(A, id);
  if (!a) return { id, status: "unknown", ctx: 0, leg: "", from: "page" };
  return { id: a.id, status: a.status, ctx: seen?.get(a.id) ?? (agentRecord(cfg, a.id) === null ? null : contextTokens(cfg, a.id)), leg: a.labels.leg ?? "", from: mine ? "paseo" : "page" };
}
