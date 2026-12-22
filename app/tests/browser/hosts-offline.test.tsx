import { offlineSocket } from "@repo/app/cmds/offline-socket";
import { ws } from "@tinkered/bun/client";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test, vi } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { hostList, loadHosts } from "@/paseo/hosts";

// The hosts on an offline reload: the page's socket fails each call unsent ("link"), and daemon.call throws that fault.
// The list must end as failed, with why, never stay "loading" (the hosts page and the terminals' live list read it).

test("offline: the hosts read as failed, Paseo is out of reach, not loading", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      offlineSocket({ link: { events: new EventTarget() } }),
      ws.client({ url: "ws://localhost/rpc" }),
      bridge.live({ read: ws.client }),
      bridge.api({ remote: ws.client }),
    ],
  }).ready;

  try {
    expect(await tab.run(loadHosts, { input: {} })).toEqual({
      kind: "failed",
      error: "Paseo is out of reach",
    });
    expect(tab.resolve(hostList)).toMatchObject({ state: "failed", error: "Paseo is out of reach" });
  } finally {
    online.mockRestore();
    await tab.close();
  }
});
