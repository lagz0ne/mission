// The doer of a mission (mission/mediator-2 pair): the one agent that builds while the lead talks. Paseo's record of it
// (labels role=doer and the mission's project and mission, not archived, the newest), else the page's "Doer: <id>" line.
// What it gives: its id, its status, its context (as a lead's: Paseo's number, else the last usage in its transcript) and its leg.
// The same as src/mission/pair.ts doerOf.
import { readFileSync } from "node:fs";
import { posix } from "node:path";

import { bornLead, type Listed, placedDoer, type Places, retireCrew, type RetireFacts } from "../../shared/crew.ts";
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
  return readPage(m, readFileSync, posix);
}
/** Also carried by the linked Stop hook. */
export function readPage(m: { hd: string; s: string }, readFileSync: typeof import("node:fs").readFileSync, posix: typeof import("node:path").posix): string {
  if (m.hd === "") return "";
  const read = (p: string): string => { try { return readFileSync(`${m.hd}/${p}`, "utf8"); } catch { return ""; } };
  const ho = read(`docs/handoff/${m.s}.md`), raw = /Mission page: `([^`\n]*)`/.exec(ho)?.[1] ?? "", norm = posix.normalize(raw);
  const inside = raw !== "" && !raw.startsWith("/") && norm !== ".." && !norm.startsWith("../");
  return inside ? `${ho}\n${read(raw)}` : ho;
}

/** Both Stop hooks use the same live records, including doers with no labels. */
export function handReader(placed: typeof placedDoer, lead: typeof bornLead) {
  type RecordOfHand = Pick<Listed, "id" | "metadata" | "labels">;
  function conflict(r: RecordOfHand, key: string): boolean {
    const tag = r.metadata?.mission;
    const l = r.labels ?? {}, [project, slug] = key.split("/");
    if (lead(r) || l.role === "lead" || l.role === "retired" || (l.project && l.project !== project) || (l.mission && l.mission !== slug)) return true;
    if (!tag || typeof tag !== "object") return false;
    return ("key" in tag && tag.key !== key) || ("project" in tag && tag.project !== project) || ("slug" in tag && tag.slug !== slug);
  }
  function pageHand(r: RecordOfHand, p: string, s: string, ids: readonly string[], labels = false): boolean {
    const l = r.labels ?? {};
    if (conflict(r, p + "/" + s)) return false;
    const tag = r.metadata?.mission;
    if (tag && typeof tag === "object" && "role" in tag && tag.role !== "doer") return false;
    if (labels && l.role === "doer" && l.project === p && l.mission === s) return true;
    return typeof r.id === "string" && placed(r, p + "/" + s, ids);
  }
  function runningHand(r: RecordOfHand & { lastStatus?: string; archivedAt?: string }, p: string, s: string, ids: readonly string[]): boolean {
    if (r.archivedAt || (r.lastStatus !== "running" && r.lastStatus !== "initializing")) return false;
    const l = r.labels ?? {};
    const key = p + "/" + s, tag = r.metadata?.mission;
    if ((l.role === "reviewer" || l.role === "worker") && l.project === p && l.mission === s) return !conflict(r, key);
    if (tag && typeof tag === "object" && "key" in tag && tag.key === key && "role" in tag && (tag.role === "reviewer" || tag.role === "worker")) return !conflict(r, key);
    return pageHand(r, p, s, ids, true);
  }
  return { runningHand, pageHand };
}
export const { runningHand, pageHand } = handReader(placedDoer, bornLead);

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

/** Archive exact doer places and keep the page fallback for older missions. */
export function doersToRetire<T extends Listed & { labels: Record<string, string>; status: string }>(A: readonly T[], m: { p: string; s: string }, page: string, leads: readonly string[], ours: (parent: string) => boolean, places: Places | "gone" | "bad", facts: RetireFacts) {
  const id = pageDoer(page), named = id === "" ? undefined : only(A, id);
  return retireCrew(A, m, named, page, places, leads, ours, facts);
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
