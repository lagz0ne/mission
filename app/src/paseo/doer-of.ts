import { resource } from "@tinkered/core";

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

export type DoerOfInput = {
  project: string;
  slug: string;
  agents: readonly Agent[];
  /** the doers on linked hosts (farDoers): server "" is here; stale: its host is out of reach, its row the last seen */
  far?: Iterable<FarLead>;
  reach: "unknown" | "on" | "out";
  /** live doers only, as the command line's liveDoers (src/mission/doer-cmds.ts): a closed one is left out */
  live?: boolean;
};

/** The one picker of a mission's doer: `useResource(doerOf).of({ project, slug, agents, reach })`. */
export const doerOf = resource({
  label: "paseo.doerOf",
  factory: () => ({
    of: ({ project, slug, agents, far = [], reach, live = false }: DoerOfInput): DoerPick => {
      const ours = (agent: Agent) =>
        agent.labels.role === "doer" &&
        agent.labels.project === project &&
        agent.labels.mission === slug &&
        !(live && agent.status === "closed");
      const rows = [
        ...agents.filter(ours).map((agent) => ({ agent, server: "", stale: false })),
        ...[...far].filter((one) => ours(one.agent)),
      ];
      // one agent counts once: a linked host that is the daemon beside home lists the same agents here and far; the here
      // row, the first, stays (as leadOf)
      const all = rows
        .filter((one, at) => rows.findIndex((each) => each.agent.id === one.agent.id) === at)
        // one whose host is in reach first (a stale far row never wins over a live one), then the newest, by its start
        .sort((a, b) => Number(a.stale) - Number(b.stale) || Date.parse(b.agent.createdAt) - Date.parse(a.agent.createdAt));
      const [first] = all;
      if (first) return { kind: "one", doer: first.agent, server: first.server, stale: first.stale };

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
