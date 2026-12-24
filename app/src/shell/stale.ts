import { capsule, data, operation, tag } from "@tinkered/core";

import { ownBuild } from "./build";

// A tab open across a deploy (b-stale-chunk): a lazy file of the old build is gone (a 404). The service worker takes the
// new page, then the tab reloads on it (Vite's advice for `vite:preloadError`), once per build, so a file that is really
// broken shows its error instead of a loop. The event reaches the operation through this capsule's start hook (the
// capsule skill's "A foreign callback lives in a capsule").
//
// No import needs a wrapper: the build wraps every dynamic import in Vite's preload helper, which fires
// `vite:preloadError` when the file does not load (seen in the built page: each `import()` goes through it, with deps or
// `[]`). So the lazy screens, the route loaders and the lazy modules of resource factories (paseo/host.ts,
// paseo/paseo-api.ts, paseo/terminals.ts, shell/fonts.ts, whose shape tinker/module fixes) all come here. The event is
// not prevented: the import fails on, and the error page (stale-error.tsx) says the new version loads while the tab
// reloads, and shows the error once it does not.
//
// TanStack's lazyRouteComponent (routes.tsx MissionChat, ChatScreen, HostChat; paseo/state.ts ChatPanels;
// paseo/chat-screen.tsx SubagentPanel) also reloads by itself when its import fails: once per error message, which
// names the file, kept in sessionStorage. Accepted: it is bounded (one reload per missing file, then the error shows),
// and those screens keep it for `.preload()`, which their loaders call so the chat draws at once; React.lazy has none.

/** The page that fires Vite's `vite:preloadError`: `window`, or a test's target. */
const page = tag<EventTarget>({ label: "shell.stale.page" });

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

/**
 * The tab's reload on a missing file:
 * `stale({ page: window, store: sessionStorage, tab: location, online: navigator, workers })`.
 */
export const stale = capsule({
  label: "stale",
  config: {
    page: page.required,
    store: store.required,
    tab: tab.required,
    online: online.required,
    workers: workers.required,
  },
  exports: { check, refresh, reloading },
  hooks: {
    async start({ next, run, config, closing }) {
      const why = { role: "handler", explain: "A file of this build did not load" } as const;
      config.page.addEventListener(
        "vite:preloadError",
        () => void run(check, {}, why).catch(() => undefined),
        { signal: closing },
      );
      return next();
    },
  },
});
