import { resource } from "@tinkered/core";

import type { Agent } from "./contract";

// Which agent is a mission's doer (the pair, mission/mediator-2; the human, 12-21 14:40: "make this model first class,
// the ui will be more of the dual, both important"). In leadOf's shape (lead-of.ts): the CLI's finder is
// server/core/pair.ts doerOf, the newest agent labelled role=doer with the mission's project and slug.

/**
 * A mission's doer: one (the newest, closed or not, as the CLI picks it: a newer doer took over from an older one, which a
 * message must not reach); none; unknown (the home daemon is not read yet, or out of reach: no doer is not known). More
 * than one is not an error, as more than one lead is.
 */
export type DoerPick = { kind: "one"; doer: Agent } | { kind: "none" } | { kind: "unknown" };

export type DoerOfInput = {
  project: string;
  slug: string;
  agents: readonly Agent[];
  reach: "unknown" | "on" | "out";
};

/** The one picker of a mission's doer: `useResource(doerOf).of({ project, slug, agents, reach })`. */
export const doerOf = resource({
  label: "paseo.doerOf",
  factory: () => ({
    of: ({ project, slug, agents, reach }: DoerOfInput): DoerPick => {
      const all = agents
        .filter(
          (agent) =>
            agent.labels.role === "doer" &&
            agent.labels.project === project &&
            agent.labels.mission === slug,
        )
        // the newest first, by its start
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      const [doer] = all;
      if (doer) return { kind: "one", doer };

      return reach === "on" ? { kind: "none" } : { kind: "unknown" };
    },
    /** the one doer's agent; none or unknown: undefined */
    agentOf: (pick: DoerPick) => (pick.kind === "one" ? pick.doer : undefined),
    /** the same pick for a screen: kind, and the doer by id, change time and status (useData's isEqual) */
    same: (a: DoerPick, b: DoerPick) => {
      const [x, y] = [a, b].map((pick) =>
        pick.kind === "one"
          ? `one ${pick.doer.id} ${pick.doer.updatedAt} ${pick.doer.status}`
          : pick.kind,
      );
      return x === y;
    },
    /** How a mission's row says its doer: its status; none: ""; not known: "" too (a row says no doer it is not sure of). */
    said: (pick: DoerPick) => (pick.kind === "one" ? pick.doer.status : ""),
  }),
});
