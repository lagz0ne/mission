import { resource } from "@tinkered/core";

import { bridge } from "./bridge";
import { agents } from "./chat";
import type { ChatPlace } from "./far-homes";
import { hostViews } from "./hosts";

/**
 * Whether a server ("" for this daemon) lists an agent, as the tab last heard. It tells another server's agent of one
 * id, which keeps its own draft and messages, from an agent that moved, whose draft and messages go with it.
 */
export const chatListed = resource({
  label: "paseo.chat.listed",
  depends: {
    agents: agents.controller,
    leads: bridge.live.farLeads.where({}),
    doers: bridge.live.farDoers.where({}),
    views: hostViews.controller,
  },
  factory:
    ({ agents, leads, doers, views }) =>
    ({ agent, server }: ChatPlace) => {
      if (!server) return agents.get().some((one) => one.id === agent);

      const rows = [...leads.get(), ...doers.get()].filter((one) => one.server === server);
      const theirs = [...rows.map((one) => one.agent), ...(views.get()[server]?.agents ?? [])];
      return theirs.some((one) => one.id === agent);
    },
});
