import { capsule, data, operation, tag } from "@tinkered/core";

import { ownBuild } from "./build";

// Only a missing page that the router actually shows may reload the tab (stale-error.tsx).
// Vite also fires vite:preloadError on hover, focus and background imports.

/** Where the tab keeps the build it reloaded for, across the reload: `sessionStorage`. */
const store = tag<Pick<Storage, "getItem" | "setItem">>({ label: "shell.stale.store" });

/** What reloads the tab: `location`. */
const tab = tag<Pick<Location, "reload">>({ label: "shell.stale.tab" });

/** Whether the browser is on line: `navigator`. Off line, a file fails to load because the network is gone, not the file. */
const online = tag<Pick<Navigator, "onLine">>({ label: "shell.stale.online" });

/** The tab's service workers, which fetch the new page before the reload (cmds/public/sw.js); none with no worker. */
type Workers = {
  readonly controller: { postMessage(message: string): void } | null;
  addEventListener: EventTarget["addEventListener"];
};

/** None by default: a scope with no stale capsule (a test, the server) has no worker in charge. */
const workers = tag<Workers | null>({ label: "shell.stale.workers", default: null });

/** This page has started its reload: the error page says the new version loads. */
export const reloading = data({ label: "shell.stale.reloading", initial: false });

/**
 * The app reloads the page itself, now (a missing file here, a new build in update.ts): the page does not ask the human
 * to stay (paseo/outbox.ts). In no capsule, so any scope reads it.
 */
export const leaving = data({ label: "shell.stale.leaving", initial: false });

const key = "mission.reloaded";

/** The worker's answers to "refresh": it kept the new page as the shell, or it did not. */
const answers = ["refreshed", "refresh-failed"];

/**
 * Asks the worker for the new page: kept, not kept (no answer in 2 s is not kept), or none with no worker in charge.
 * The self update (update.ts) asks it too: it keeps the worker, and the push subscription on it.
 */
export const refresh = operation({
  label: "shell.stale.refresh",
  depends: { workers },
  run: async ({ workers }) => {
    const worker = workers?.controller;
    if (!workers || !worker) return { kind: "none" } as const;

    const done = new AbortController();
    const kept = new Promise<boolean>((answer) => {
      const timer = setTimeout(() => answer(false), 2000);
      workers.addEventListener(
        "message",
        (event) => {
          if (!(event instanceof MessageEvent) || !answers.includes(event.data)) return;
          clearTimeout(timer);
          answer(event.data === "refreshed");
        },
        { signal: done.signal },
      );
    });
    worker.postMessage("refresh");
    const said = await kept.finally(() => done.abort());
    return said ? ({ kind: "kept" } as const) : ({ kind: "not-kept" } as const);
  },
});

/**
 * A file of this build did not load. Reload once for the build, after the worker kept the new page; wait if the reload
 * has started; else leave the error: off line, on a build already reloaded for, or when the worker did not keep the page
 * (then the stamp stays unwritten, so the next missing file tries again).
 */
export const check = operation({
  label: "shell.stale.check",
  depends: {
    store,
    tab,
    online,
    refresh,
    stamp: ownBuild,
    reloading: reloading.controller,
    leaving: leaving.controller,
  },
  run: async ({ store, tab, online, refresh, stamp, reloading, leaving }) => {
    if (reloading.get()) return { kind: "reloading" } as const;
    if (!online.onLine) return { kind: "offline" } as const;
    if (store.getItem(key) === stamp) return { kind: "spent" } as const;

    reloading.set(true);
    const refreshed = await refresh.run();
    if (refreshed.kind === "not-kept") {
      reloading.set(false);
      return { kind: "not-kept" } as const;
    }

    // a store that refuses the write (full, or blocked): no reload, as none could be counted
    try {
      store.setItem(key, stamp);
    } catch {
      reloading.set(false);
      return { kind: "unstored" } as const;
    }

    leaving.set(true);
    tab.reload();
    return { kind: "reload" } as const;
  },
});

export const stale = capsule({
  label: "stale",
  config: {
    store: store.required,
    tab: tab.required,
    online: online.required,
    workers: workers.required,
  },
  exports: { check, refresh, reloading },
});
