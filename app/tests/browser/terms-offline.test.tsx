import { offlineSocket } from "@repo/app/cmds/offline-socket";
import { ws } from "@tinkered/bun/client";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test, vi } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { liveTerms, loadAll, termsKit } from "@/terms/terms";

// The terminals on an offline reload (mission/bugee b-offline-link): the page's socket fails each call unsent ("link"),
// and the terminal list reads at once when a mission's strip or the list shows. The read must end as a failed state,
// never as an uncaught "daemon.call: link" page error.

async function offlineTab() {
  return createScope({
    capsules: [
      exits({ store: localStorage }),
      offlineSocket({ link: { events: new EventTarget() } }),
      ws.client({ url: "ws://localhost/rpc" }),
      bridge.live({ read: ws.client }),
      bridge.api({ remote: ws.client }),
    ],
  }).ready;
}

test("offline: the terminal list reads as failed, with why, and the strip and the list leave no unhandled rejection", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

  // what the page would see as an uncaught page error
  const loose: unknown[] = [];
  const keep = (event: PromiseRejectionEvent) => {
    loose.push(event.reason);
    event.preventDefault();
  };
  window.addEventListener("unhandledrejection", keep);

  const tab = await offlineTab();
  const box = document.createElement("div");
  document.body.append(box);

  try {
    expect(await tab.run(loadAll, { input: {} })).toEqual({
      kind: "failed",
      error: "Paseo is out of reach",
    });
    expect(tab.resolve(liveTerms)).toMatchObject({ read: false, error: "Paseo is out of reach" });

    // a mission's strip (once) and the list (live: the hosts, then the terminals), as the page mounts them
    const kit = await tab.resolve(termsKit);
    kit.once(box);
    const stop = kit.live(box);
    await new Promise((done) => setTimeout(done, 100));
    stop?.();
    expect(loose).toEqual([]);
  } finally {
    window.removeEventListener("unhandledrejection", keep);
    box.remove();
    online.mockRestore();
    await tab.close();
  }
});
