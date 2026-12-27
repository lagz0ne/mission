// The doer of a mission (mission/mediator-2 pair): the one agent that builds while the lead talks. Paseo's record of it
// (labels role=doer and the mission's project and mission, not archived, the newest), else the page's "Doer: <id>" line.
// What it gives: its id, its status, its context (as a lead's: Paseo's number, else the last usage in its transcript) and its leg.
// The same as server/core/pair.ts doerOf.
import { type Operation, operation } from "@tinkered/core";

import { placedDoer, reviewersIn } from "../../shared/crew.ts";
import { pageIds } from "../../shared/doer-slots.ts";
import { contextTokens } from "./agents.ts";
import { agentRecords } from "./ctx.ts";
import type { PortAgent } from "./types.ts";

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
export const pageDoer = operation({
  label: "pair.pageDoer",
  run: (_, { input: page }: Operation.Ctx<string>): string => /^Doer:\s*`?([0-9A-Za-z][0-9A-Za-z-]{6,79})/m.exec(page)?.[1] ?? "",
});

/** The DOER cell of status and board: "<id7> <status>", or "-" for none. */
export const doerCell = operation({
  label: "pair.doerCell",
  run: (_, { input: d }: Operation.Ctx<Doer | null>): string => (d ? `${d.id.slice(0, 7)} ${d.status}` : "-"),
});
/** The doer's half of a CTX cell: its k, "-" for none or one only the page names that Paseo here does not list. */
export const doerK = operation({
  label: "pair.doerK",
  run: (_, { input: d }: Operation.Ctx<Doer | null>): number | null => (d === null || d.status === "unknown" || d.ctx === null ? null : Math.trunc(d.ctx / 1000)),
});

/** The one agent an id from a page names: the same id, or the only one it starts; none for two (not sure which). */
export const only = operation({
  label: "pair.only",
  run: (_, { input: { A, id } }: Operation.Ctx<{ A: readonly PortAgent[]; id: string }>): PortAgent | undefined => {
    const hits = A.filter((x) => x.id === id || x.id.startsWith(id));
    return hits.length === 1 ? hits[0] : undefined;
  },
});

/** The doers a retire archives, and the reviewer: each agent labelled role=doer of the mission, and the one the page names when Paseo here
 *  has it and it is of this mission: its labels name it, or it names no mission and its parent is one of the mission's
 *  leads (ours: a lead now, or a record of this mission, so a retire run again after a half one still finds it). */
export const doersToRetire = operation({
  label: "pair.doersToRetire",
  depends: { pageDoer, only },
  run: (d, { input }: Operation.Ctx<{ A: readonly PortAgent[]; m: { p: string; s: string }; page: string; leads: readonly string[]; ours?: (parent: string) => boolean }>): PortAgent[] => {
    const { A, m, page, leads, ours } = input;
    const out = [...A.filter((x) => x.labels.role === "doer" && x.labels.project === m.p && x.labels.mission === m.s), ...reviewersIn(A, `${m.p}/${m.s}`)];
    const id = d.pageDoer.run({ input: page }), named = id === "" ? undefined : d.only.run({ input: { A, id } });
    const l = named?.labels ?? {}, parent = l["paseo.parent-agent-id"] ?? "";
    const labelled = l.project === m.p && l.mission === m.s, unlabelled = !l.project && !l.mission;
    const mine = labelled || (unlabelled && parent !== "" && (leads.includes(parent) || ours?.(parent) === true));
    if (named && mine && !leads.includes(named.id) && !out.some((x) => x.id === named.id)) out.push(named);
    return out;
  },
});

/** A mission's doer among the agents Paseo lists (A, not archived) and on its page; null when it has none. One with a place goes
 *  before one that has only the labels. seen: the contexts Paseo gave (shared/agent-context.ts). */
export const doerOf = operation({
  label: "pair.doerOf",
  depends: { contextTokens, agentRecords, pageDoer, only },
  run: (d, { input }: Operation.Ctx<{ A: readonly PortAgent[]; m: { p: string; s: string }; page: string; seen?: ReadonlyMap<string, number> }>): Doer | null => {
    const { A, m, page } = input;
    const named = pageIds(page), has = (a: PortAgent): boolean => placedDoer(a, `${m.p}/${m.s}`, named);
    const mine = A.map((a, i) => ({ a, i }))
      .filter(({ a }) => a.labels.role === "doer" && a.labels.project === m.p && a.labels.mission === m.s)
      .sort((x, y) => Number(has(y.a)) - Number(has(x.a)) || Date.parse(y.a.createdAt) - Date.parse(x.a.createdAt) || x.i - y.i)[0]?.a;
    const id = mine?.id ?? d.pageDoer.run({ input: page });
    if (id === "") return null;
    const a = mine ?? d.only.run({ input: { A, id } });
    if (!a) return { id, status: "unknown", ctx: 0, leg: "", from: "page" };
    const said = input.seen?.get(a.id), here = said === undefined && d.agentRecords.run({ input: { id: a.id, exact: true } }).length > 0;
    return { id: a.id, status: a.status, ctx: said ?? (here ? d.contextTokens.run({ input: a.id }) : null), leg: a.labels.leg ?? "", from: mine ? "paseo" : "page" };
  },
});
