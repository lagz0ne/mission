import { capsule, data, operation, tag } from "@tinkered/core";

import { ownBuild } from "./build";

// A tab open across a deploy (b-stale-chunk): a lazy file of the old build is gone (a 404). The service worker takes the
// new page, then the tab reloads on it (Vite's advice for `vite:preloadError`), once per build, so a file that is really
// broken shows its error instead of a loop. Each lazy import ends in `.catch(gone)`: what waits on the file waits for the
// reload, not an error. The page's events reach the operation through this capsule's start hook (the capsule skill's "A
// foreign callback lives in a capsule").

/** The page that fires Vite's `vite:preloadError` and the lazy imports' asks: `window`, or a test's target. */
const page = tag<EventTarget>({ label: "shell.stale.page" });

/** Where the tab keeps the build it reloaded for, across the reload: `sessionStorage`. */
const store = tag<Pick<Storage, "getItem" | "setItem">>({ label: "shell.stale.store" });

/** What reloads the tab: `location`. */
const tab = tag<Pick<Location, "reload">>({ label: "shell.stale.tab" });

/** The tab's service workers, which fetch the new page first; none in a test or with no worker. */
const workers = tag<Pick<ServiceWorkerContainer, "controller" | "addEventListener"> | null>({
  label: "shell.stale.workers",
});

/** This page has started its reload: one more missing file waits for it too. */
const reloading = data({ label: "shell.stale.reloading", initial: false });

const key = "mission.reloaded";

/** A file of this build did not load: reload once for the build, wait if the reload has started, else give up. */
const check = operation({
  label: "shell.stale.check",
  depends: { store, tab, workers, stamp: ownBuild, reloading: reloading.controller },
  run: ({ store, tab, workers, stamp, reloading }) => {
    if (reloading.get()) return { kind: "reloading" } as const;
    if (store.getItem(key) === stamp) return { kind: "spent" } as const;

    store.setItem(key, stamp);
    reloading.set(true);
    const worker = workers?.controller;
    worker?.postMessage("refresh");
    workers?.addEventListener("message", () => tab.reload(), { once: true });
    setTimeout(() => tab.reload(), worker ? 2000 : 0);
    return { kind: "reload" } as const;
  },
});

/**
 * The end of each lazy import, `import("./file").catch(gone)`: when the file does not load, the page asks the stale
 * capsule. While the tab reloads, the import waits (a Suspense fallback shows, not an error); else it fails with its
 * error. With no capsule to ask, it fails at once.
 */
export const gone = (error: unknown) =>
  new Promise<never>((_, fail) => {
    const answer = new AbortController();
    answer.signal.addEventListener("abort", () => fail(error), { once: true });
    if (
      globalThis.dispatchEvent(
        new CustomEvent("mission:stale", { cancelable: true, detail: answer }),
      )
    ) {
      answer.abort();
    }
  });

/** The tab's reload on a missing file: `stale({ page: window, store: sessionStorage, tab: location, workers })`. */
export const stale = capsule({
  label: "stale",
  config: {
    page: page.required,
    store: store.required,
    tab: tab.required,
    workers: workers.required,
  },
  exports: { check, reloading },
  hooks: {
    async start({ next, run, config, closing }) {
      const why = { role: "handler", explain: "A file of this build did not load" } as const;
      // Vite's preload failed: the import throws on (into `gone`), and the tab reloads.
      config.page.addEventListener(
        "vite:preloadError",
        () => void run(check, {}, why).catch(() => undefined),
        { signal: closing },
      );
      // A lazy import asks: it waits unless the build is spent.
      config.page.addEventListener(
        "mission:stale",
        (event) => {
          if (!(event instanceof CustomEvent) || !(event.detail instanceof AbortController)) return;
          const answer = event.detail;
          event.preventDefault();
          void run(check, {}, why).then(
            (said) => {
              if (said.kind === "spent") answer.abort();
            },
            () => answer.abort(),
          );
        },
        { signal: closing },
      );
      return next();
    },
  },
});
