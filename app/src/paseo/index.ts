import { capsule } from "@tinkered/core";

import { clientId, daemon, url } from "./daemon";
import { host } from "./host";
import { approvalsKey, approve, launch, revoke, sync } from "./plugins";
import { approved, failures, go, installed, reach, running, store } from "./state";

/**
 * Paseo as Mission's backend: the daemon's socket, and its plugins' client code running in this tab. The cmd gives
 * the socket's address, the tab's id, where approvals are kept, and how to move the tab.
 */
export const paseo = capsule({
  label: "paseo",
  config: {
    url: url.required,
    clientId: clientId.required,
    store: store.required,
    go: go.required,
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
  },
  hooks: {
    async start({ next, run, config }) {
      await next();
      // Approved plugins start beside the first screen, which waits for no socket. No approval, no socket.
      if ((config.store.getItem(approvalsKey) ?? "[]") === "[]") return;
      void run(sync, {}, { role: "worker", explain: "Start the approved plugins" }).catch(
        () => undefined,
      );
    },
  },
});
