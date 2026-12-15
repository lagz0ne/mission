import { capsule } from "@tinkered/core";

import { agents, copyAgents } from "./chat";
import { daemon } from "./daemon";
import { host } from "./host";
import { approvalsKey, approve, launch, revoke, sync } from "./plugins";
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
    async start({ next, run, load, config }) {
      await next();
      // The agents, live from Mission's server; the board, asks and chats read them.
      await load(copyAgents, { role: "worker", explain: "Keeps the agents as the server says" });
      // The workspaces, held, so a brief draws its workspace with its road at once (src/paseo/spaces.ts).
      await load(holdSpaces, { role: "worker", explain: "Holds the workspaces for the brief" });
      // Approved plugins start beside the first screen, which waits for no socket. No approval, no socket.
      if ((config.store.getItem(approvalsKey) ?? "[]") === "[]") return;
      void run(sync, {}, { role: "worker", explain: "Start the approved plugins" }).catch(
        () => undefined,
      );
    },
  },
});
