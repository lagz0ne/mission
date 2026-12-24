import { data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { ownBuild } from "./build";
import { leaving, refresh } from "./stale";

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

// A fresh load on an older build updates by itself (the human, 12-17: "if the app is reloaded and on splash screen we
// detected there's a newer version (limit the time so the loading doesn't seem to be too long), then we'll want to do
// auto update instead of awaiting for the click"). Only in the first seconds of the page: later the person may be
// typing, so the banner waits for the click. Once per stamp, kept in sessionStorage: a page that comes back still old
// shows the banner, not a loop.

/** How long after the page's start a newer build still updates by itself: 3 s, from navigation start. */
export const selfUpdateWithin = 3_000;

/** The page the update reads and reloads: its time since start, its session store, its reload. */
type Page = {
  readonly performance: Pick<Performance, "now">;
  readonly sessionStorage: Pick<Storage, "getItem" | "setItem">;
  readonly location: Pick<Location, "reload">;
};

/** The page: the window in a built app; none in dev and in tests (a test binds its own), so nothing reloads there. */
export const selfPage = tag<Page | null>({
  label: "shell.update.page",
  default: import.meta.env.PROD ? globalThis : null,
});

/** A message the human sent is waiting or on its way (paseo/outbox.ts): a reload of the app's own waits for it. */
export const sendsHeld = data({ label: "shell.update.sendsHeld", initial: false });

/** The stamp the server serves, as the key of the update's choice. */
const served = tag<string>({ label: "shell.update.served" });

/** Where the tab keeps the stamp it updated to by itself, across the reload. */
const key = "mission.updated";

/**
 * A newer build on the server: update by itself now, or show the banner. Same: no newer build, or dev (no stamps).
 * Go: early in a fresh page, a stamp not tried yet; the stamp is kept first. Late: past the limit, or no page. Tried:
 * this tab updated to it once and is still old. Unkept: the store refused the stamp, so no reload could be counted.
 */
export const chooseUpdate = operation({
  label: "shell.update.choose",
  input: z.string(),
  depends: { page: selfPage, own: ownBuild },
  run: ({ page, own }, { input }) => {
    if (!input || !own || input === own) return { kind: "same" } as const;
    if (!page || page.performance.now() > selfUpdateWithin) return { kind: "late", stamp: input } as const;
    // a store that refuses the read or the write (blocked, or full): no reload, as none could be counted
    try {
      if (page.sessionStorage.getItem(key) === input) return { kind: "tried", stamp: input } as const;
      page.sessionStorage.setItem(key, input);
    } catch {
      return { kind: "unkept", stamp: input } as const;
    }
    return { kind: "go", stamp: input } as const;
  },
});

/**
 * The choice for one served stamp, made once as it arrives (update-banner.tsx reads it). On go, the service worker
 * takes the new page (stale.ts, refresh: an answer in 2 s at most), then the page reloads, with no click. It keeps the
 * worker, so the push subscription on it lives on (forceUpdate, which drops the worker, is only for a click). No
 * worker in charge (a first load, dev): a plain reload. A worker that fails or does not answer: a reload all the same,
 * as the stamp is kept. A message the human sent that is waiting or on its way holds the reload until it went
 * (sendsHeld); the reload says it is the app's (leaving), so the page does not ask the human to stay.
 */
export const selfUpdate = resource({
  label: "shell.update.self",
  config: { served: served.required },
  depends: {
    page: selfPage,
    choose: chooseUpdate,
    refresh,
    held: sendsHeld.controller,
    leaving: leaving.controller,
  },
  factory: ({ page, choose, refresh, held, leaving }, { config, defer }) => {
    const chosen = choose.run({ input: config.served });
    if (chosen.kind !== "go" || !page) return chosen;

    let stop: (() => void) | undefined;
    defer(() => stop?.());
    const go = () => {
      if (held.get()) return;
      stop?.();
      leaving.set(true);
      page.location.reload();
    };
    void refresh.settle().then(() => {
      stop = held.watch(go);
      go();
    });
    return chosen;
  },
});
