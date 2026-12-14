import { data, resource } from "@tinkered/core";

import { bridge } from "./bridge";
import type { Agent } from "./contract";

/**
 * The daemon's agents, newest first: a copy of what Mission's server keeps live. A view reads it with
 * a selector, so a row draws again only when what it picks changes.
 */
export const agents = data<readonly Agent[]>({ label: "paseo.agents", initial: [] });

/**
 * Keeps `agents` as the server's live list, while the tab runs: first the list the page started with (its HTML, or
 * the last one told), so a cold start or a tab out of reach draws a mission's lead at once; then each change.
 */
export const copyAgents = resource({
  label: "paseo.agents.copy",
  depends: { live: bridge.live.agents.where({}), agents: agents.controller },
  factory: ({ live, agents }, { defer }) => {
    const copy = () =>
      agents.set([...live.get()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)));
    copy();
    defer(live.watch(copy));
  },
});
