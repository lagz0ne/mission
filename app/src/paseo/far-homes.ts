import { operation, type Operation, resource } from "@tinkered/core";

import { bridge } from "./bridge";
import { homes } from "./homes";
import { dropSubagent, subagents } from "./subagents";

/** A cached helper belongs to the old server, even when the next server uses the same agent id. */
export const routeChats = operation({
  label: "paseo.chat.routeChats",
  depends: { homes: homes.controller, helpers: subagents.controller, drop: dropSubagent },
  run: ({ homes, helpers, drop }, { input }: Operation.Ctx<Record<string, string>>) => {
    const now = homes.get();
    for (const [agent, server] of Object.entries(input)) {
      if (now[agent] === server) continue;
      for (const { id } of [...helpers.where({ agent }).get()]) {
        drop.run({ input: { agent, id } });
      }
    }
    homes.set({ ...now, ...input });
  },
});

/**
 * Each lead and doer on a linked host (far.ts) in `homes`, so its chat reads, follows and sends through that host wherever it
 * shows: on its mission's page as a lead here does (the human, 12-17: "i should not care where it is, i just want to
 * always talk to the chat lead"). An agent once far stays in `homes`: its id is its own.
 */
export const farHomes = resource({
  label: "paseo.chat.farHomes",
  depends: {
    live: bridge.live.farLeads.where({}),
    doers: bridge.live.farDoers.where({}),
    homes: homes.controller,
    routeChats,
  },
  factory: ({ live, doers, homes, routeChats }, { defer }) => {
    const copy = () => {
      const now = homes.get();
      const far = [...live.get(), ...doers.get()].filter((one) => now[one.agent.id] !== one.server);
      if (far.length === 0) return;

      routeChats.run({ input: Object.fromEntries(far.map((one) => [one.agent.id, one.server])) });
    };
    copy();
    defer(live.watch(copy));
    defer(doers.watch(copy));
  },
});
