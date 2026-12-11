import { data, resource } from "@tinkered/core";

import { bridge } from "./bridge";
import type { Agent } from "./contract";

/**
 * The daemon's agents, newest first: a copy of what Mission's server keeps live. A view reads it with
 * a selector, so a row draws again only when what it picks changes.
 */
export const agents = data<readonly Agent[]>({ label: "paseo.agents", initial: [] });

/** Keeps `agents` as the server's live list, while the tab runs. */
export const copyAgents = resource({
  label: "paseo.agents.copy",
  depends: { live: bridge.live.agents.where({}), agents: agents.controller },
  factory: ({ live, agents }, { defer }) => {
    defer(
      live.watch(() =>
        agents.set([...live.get()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))),
      ),
    );
  },
});
