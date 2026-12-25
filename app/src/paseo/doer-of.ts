import { operation, type Operation, resource } from "@tinkered/core";

import type { Agent } from "./contract";
import type { FarLead } from "./far";

// Which agent is a mission's doer (the pair, mission/mediator-2; the human, 12-21 14:40: "make this model first class,
// the ui will be more of the dual, both important"). In leadOf's shape (lead-of.ts): the CLI's finder is
// server/core/pair.ts doerOf, the newest agent labelled role=doer with the mission's project and slug.

/**
 * A mission's doer: one (the newest, closed or not, as the CLI picks it: a newer doer took over from an older one, which a
 * message must not reach); none; unknown (the home daemon is not read yet, or out of reach: no doer is not known). More
 * than one is not an error, as more than one lead is.
 */
export type DoerPick =
  | { kind: "one"; doer: Agent; server: string; stale: boolean }
  | { kind: "none" }
  | { kind: "unknown" };

export type DoerCard = { agent: Agent; server: string; stale: boolean; slot: number };

export type DoerOfInput = {
  project: string;
  slug: string;
  agents: readonly Agent[];
  /** the doers on linked hosts (farDoers): server "" is here; stale: its host is out of reach, its row the last seen */
  far?: Iterable<FarLead>;
  reach: "unknown" | "on" | "out";
};

/** Deduplicate the current roster once by agent id, whether a chat is open or not. */
const doerRows = operation({
  label: "paseo.doerRows",
  run: (_, { input: { project, slug, agents, far = [] } }: Operation.Ctx<DoerOfInput>) => {
    const ours = (agent: Agent) =>
      agent.labels.role === "doer" &&
      agent.labels.project === project &&
      agent.labels.mission === slug;
    const local = agents.filter(ours).map((agent) => ({ agent, server: "", stale: false }));
    const all = [...local, ...[...far].filter((one) => ours(one.agent))];
    // An agent listed locally and through a link is still one chat: the open row, else the newest; the local one first.
    // A closed local row can be the copy a move left (far-homes.ts).
    const shown = (id: string) => {
      const rows = all.filter((one) => one.agent.id === id);
      const newest = rows.toSorted((a, b) => b.agent.updatedAt.localeCompare(a.agent.updatedAt));
      return rows.find((one) => one.agent.status !== "closed") ?? newest[0];
    };
    return all.filter((one) => one === shown(one.agent.id));
  },
});

/** The chat roster and the single default for administration share the same agent identities. */
export const doerOf = resource({
  label: "paseo.doerOf",
  depends: { rows: doerRows },
  factory: ({ rows }) => ({
    /** The CLI numbers current assignments oldest first, including closed agents. */
    list: (input: DoerOfInput): DoerCard[] =>
      rows
        .run({ input })
        .sort(
          ({ agent: a }, { agent: b }) =>
            (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0) ||
            (a.id < b.id ? -1 : 1),
        )
        .map((one, index) => ({ ...one, slot: index + 1 })),
    sameList: (a: DoerCard[], b: DoerCard[]) =>
      a.length === b.length &&
      a.every((one, index) => {
        const other = b[index];
        return (
          one.agent === other?.agent && one.server === other.server && one.stale === other.stale
        );
      }),
    /** The separate default for administration and the mission list is the newest reachable agent. */
    of: (input: DoerOfInput): DoerPick => {
      const { reach } = input;
      const all = rows
        .run({ input })
        .sort(
          (a, b) =>
            Number(a.stale) - Number(b.stale) ||
            Date.parse(b.agent.createdAt) - Date.parse(a.agent.createdAt),
        );
      const [first] = all;
      if (first) {
        return { kind: "one", doer: first.agent, server: first.server, stale: first.stale };
      }

      return reach === "on" ? { kind: "none" } : { kind: "unknown" };
    },
    /** the one doer's agent; none or unknown: undefined */
    agentOf: (pick: DoerPick) => (pick.kind === "one" ? pick.doer : undefined),
    /** the same pick for a screen: kind, and the doer by id, change time and status (useData's isEqual) */
    same: (a: DoerPick, b: DoerPick) => {
      const [x, y] = [a, b].map((pick) =>
        pick.kind === "one"
          ? `one ${pick.doer.id} ${pick.doer.updatedAt} ${pick.doer.status} ${pick.server} ${pick.stale}`
          : pick.kind,
      );
      return x === y;
    },
    /** How a mission's row says its doer: its status; none: ""; not known, or its host out of reach: "" too (a row says no
     *  doer it is not sure of). */
    said: (pick: DoerPick) => (pick.kind === "one" && !pick.stale ? pick.doer.status : ""),
  }),
});
