import { resource } from "@tinkered/core";

import { bridge } from "./bridge";
import { agents } from "./chat";

/**
 * The server an agent's chat goes to ("" for this daemon), of the server it was asked for: that one, but for a linked
 * host that is the daemon Mission's server runs beside home (FarHost.beside, known by its server id). Its agents are
 * listed here too, the same ones: they have one chat, by home, whichever way it was opened.
 */
export const chatPlace = resource({
  label: "paseo.chat.place",
  depends: { agents: agents.controller, hosts: bridge.live.farReach },
  factory:
    ({ agents, hosts }) =>
    ({ agent, server }: { agent: string; server?: string }): string => {
      if (!server) return "";

      const beside = Object.values(hosts.get()).some((one) => one.server === server && one.beside);
      return beside && agents.get().some((one) => one.id === agent) ? "" : server;
    },
});
