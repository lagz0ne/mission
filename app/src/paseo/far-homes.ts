import { resource } from "@tinkered/core";

import { bridge } from "./bridge";
import { homes } from "./homes";

/**
 * Each lead on a linked host (far.ts) in `homes`, so its chat reads, follows and sends through that host wherever it
 * shows: on its mission's page as a lead here does (the human, 12-17: "i should not care where it is, i just want to
 * always talk to the chat lead"). An agent once far stays in `homes`: its id is its own.
 */
export const farHomes = resource({
  label: "paseo.chat.farHomes",
  depends: { live: bridge.live.farLeads.where({}), homes: homes.controller },
  factory: ({ live, homes }, { defer }) => {
    const copy = () => {
      const now = homes.get();
      const far = [...live.get()].filter((one) => now[one.agent.id] !== one.server);
      if (far.length === 0) return;

      homes.set({ ...now, ...Object.fromEntries(far.map((one) => [one.agent.id, one.server])) });
    };
    copy();
    defer(live.watch(copy));
  },
});
