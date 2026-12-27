import { resource } from "@tinkered/core";

import { bridge } from "./bridge";
import { agents } from "./chat";
import type { ChatPlace } from "./far-homes";
import { hostViews } from "./hosts";

/**
 * Whether the tab last saw an agent on this server ("" for home). Used for outgoing messages.
 * An absent row says nothing about which server owns a draft.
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
