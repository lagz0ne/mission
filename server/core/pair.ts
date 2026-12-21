// The doer of a mission (mission/mediator-2 pair): the one agent that builds while the lead talks. Paseo's record of it
// (labels role=doer and the mission's project and mission, not archived, the newest), else the page's "Doer: <id>" line.
// What it gives: its id, its status, its context (as a lead's is read: the last usage in its transcript) and its leg.
// The same as src/mission/pair.ts doerOf.
import { readFileSync } from "node:fs";
import { posix } from "node:path";

import { contextTokens } from "./budget.ts";
import type { Config } from "./config.ts";
import type { PortAgent } from "./port.ts";

export interface Doer {
  id: string;
  /** Paseo's status of it; "unknown" when only the page names it and Paseo here does not list it (a doer on a far host) */
  status: string;
  /** the tokens in its context at its last model call; 0 when it cannot be read */
  ctx: number;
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

/** The DOER cell of status and board: "<id7> <status>", or "-" for none. */
export const doerCell = (d: Doer | null): string => (d ? `${d.id.slice(0, 7)} ${d.status}` : "-");
/** The doer's half of a CTX cell: its k, "-" for none or one only the page names that Paseo here does not list. */
export const doerK = (d: Doer | null): number | null => (d === null || d.status === "unknown" ? null : Math.trunc(d.ctx / 1000));

/** A mission's doer among the agents Paseo lists (A, not archived) and on its page; null when it has none. */
export function doerOf(cfg: Config, A: readonly PortAgent[], m: { p: string; s: string }, page: string): Doer | null {
  const mine = A.map((a, i) => ({ a, i }))
    .filter(({ a }) => a.labels.role === "doer" && a.labels.project === m.p && a.labels.mission === m.s)
    .sort((x, y) => Date.parse(y.a.createdAt) - Date.parse(x.a.createdAt) || x.i - y.i)[0]?.a;
  const id = mine?.id ?? pageDoer(page);
  if (id === "") return null;
  const a = mine ?? A.find((x) => x.id === id || x.id.startsWith(id));
  if (!a) return { id, status: "unknown", ctx: 0, leg: "", from: "page" };
  return { id: a.id, status: a.status, ctx: contextTokens(cfg, a.id), leg: a.labels.leg ?? "", from: mine ? "paseo" : "page" };
}
