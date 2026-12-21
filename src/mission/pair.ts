// The doer of a mission (mission/mediator-2 pair): the one agent that builds while the lead talks. Paseo's record of it
// (labels role=doer and the mission's project and mission, not archived, the newest), else the page's "Doer: <id>" line.
// What it gives: its id, its status, its context (as a lead's is read: the last usage in its transcript) and its leg.
// The same as server/core/pair.ts doerOf.
import { type Operation, operation } from "@tinkered/core";

import { contextTokens } from "./agents.ts";
import type { PortAgent } from "./types.ts";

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

/** A mission's doer among the agents Paseo lists (A, not archived) and on its page; null when it has none. */
export const doerOf = operation({
  label: "pair.doerOf",
  depends: { contextTokens },
  run: (d, { input }: Operation.Ctx<{ A: readonly PortAgent[]; m: { p: string; s: string }; page: string }>): Doer | null => {
    const { A, m, page } = input;
    const mine = A.map((a, i) => ({ a, i }))
      .filter(({ a }) => a.labels.role === "doer" && a.labels.project === m.p && a.labels.mission === m.s)
      .sort((x, y) => Date.parse(y.a.createdAt) - Date.parse(x.a.createdAt) || x.i - y.i)[0]?.a;
    const id = mine?.id ?? pageDoer(page);
    if (id === "") return null;
    const a = mine ?? A.find((x) => x.id === id || x.id.startsWith(id));
    if (!a) return { id, status: "unknown", ctx: 0, leg: "", from: "page" };
    return { id: a.id, status: a.status, ctx: d.contextTokens.run({ input: a.id }), leg: a.labels.leg ?? "", from: mine ? "paseo" : "page" };
  },
});
