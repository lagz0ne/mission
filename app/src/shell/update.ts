import { operation } from "@tinkered/core";

// Update now, from Settings: this device drops what it keeps of the app (the service worker and its cache), so the
// next load comes from the network on the newest build. The screen reloads after.

/** Drops the app's caches and service workers on this device; says how many of each. */
export const forceUpdate = operation({
  label: "shell.update",
  run: async () => {
    const names = await caches.keys();
    await Promise.all(names.map((name) => caches.delete(name)));

    const workers = (await navigator.serviceWorker?.getRegistrations()) ?? [];
    await Promise.all(workers.map((worker) => worker.unregister()));

    return { kind: "cleared", caches: names.length, workers: workers.length } as const;
  },
});
