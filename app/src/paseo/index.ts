import { capsule } from "@tinkered/core";

import { linkRounds } from "@/shell/connection";
import { pongRounds } from "@/shell/wake";

import { agents, copyAgents } from "./chat";
import { daemon } from "./daemon";
import { farHomes } from "./far-homes";
import { host } from "./host";
import { protectSends } from "./outbox";
import { approvalsKey, approve, launch, revoke, startingPlugins, sync } from "./plugins";
import { holdSpaces } from "./spaces";
import { approved, failures, go, installed, reach, running, seed, store } from "./state";

/**
 * Paseo as Mission's backend, through Mission's server: its agents' chats, and its plugins' client code running in
 * this tab. The cmd gives where approvals are kept, and how to move the tab.
 */
export const paseo = capsule({
  label: "paseo",
  config: {
    store: store.required,
    go: go.required,
    // A chat's newest items that came in the page's HTML.
    seed,
  },
  exports: {
    daemon,
    host,
    installed,
    reach,
    approved,
    failures,
    running,
    sync,
    launch,
    approve,
    revoke,
    agents,
  },
  hooks: {
    async start({ next, run, load, config, closing }) {
      await next();
      await load(protectSends, {role:"worker",explain:"Keep unresolved messages on a reload"});

      // The agents, live from Mission's server; the board, asks and chats read them.
      await load(copyAgents, { role: "worker", explain: "Keeps the agents as the server says" });
      // The leads and doers on linked hosts: their chats go through their host (src/paseo/far-homes.ts).
      await load(farHomes, { role: "worker", explain: "Routes each far lead's and doer's chat to its host" });

      // The workspaces, held, so a brief draws its workspace with its road at once (src/paseo/spaces.ts).
      await load(holdSpaces, { role: "worker", explain: "Holds the workspaces for the brief" });

      // A new browser starts Generative UI alongside the first screen. An explicit empty list opts out.
      if (config.store.getItem(approvalsKey) === "[]") return;
      const why = { role: "worker", explain: "Start the approved plugins" } as const;
      const starting = load(startingPlugins, why);
      const status = load(reach, why);
      // The link can return before the old catalog request fails. Remember that return once,
      // and let a successful sync (including one from Settings) cancel the retry.
      let returned = false;
      const start = () => {
        returned = false;
        starting.set(true);
        void run(sync, {}, why)
          .finally(() => {
            if (closing.aborted) return;
            starting.set(false);
            if (returned) retry();
          })
          .catch(() => undefined);
      };
      const retry = () => {
        if (starting.get()) returned = true;
        else if (status.get() === "out" && config.store.getItem(approvalsKey) !== "[]") start();
      };
      for (const round of [linkRounds, pongRounds]) {
        const stop = load(round, why).watch(retry);
        closing.addEventListener("abort", stop, { once: true });
      }
      start();
    },
  },
});
