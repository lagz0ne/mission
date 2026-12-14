// A tab open across a deploy (b-stale-chunk): the server now serves a newer build, and a lazy file of the build this tab
// runs is gone (a 404). Vite's advice ("Load Error Handling", `vite:preloadError`): reload onto the new page. Every lazy
// import goes through `fresh`, and Vite's own event through `listenStale`, so both take the same path: the worker takes
// the new page, then the tab reloads on it; what waited on the file waits for the reload instead of drawing an error.
// Once per build the tab runs: the same build failing again is a file that is really broken, and its error shows instead
// of a loop. A newer build that misses a file may reload once more (its stamp is another).

/** What a stale file uses: where the reload is marked (the tab's session), the build it runs, and the reload itself. */
type Reloader = { store: Storage; stamp: () => string; reload: () => void };

/** The mark: the stamp of the last build this tab reloaded from. */
const key = "mission.reloaded";

/** The stamp of the build this page runs (its meta, src/shell/build.ts); "" in dev, where the build did not fill it in. */
const pageStamp = () => {
  const content =
    globalThis.document?.querySelector('meta[name="mission-build"]')?.getAttribute("content") ?? "";
  return content.includes("%") ? "" : content;
};

/** The worker takes the new page (cmds/public/sw.js, "refresh"), then the tab reloads: at its answer, or 2 s at most. */
const reloadPage = () => {
  const worker = globalThis.navigator?.serviceWorker?.controller;
  const reload = () => globalThis.location.reload();
  worker?.postMessage("refresh");
  globalThis.navigator?.serviceWorker?.addEventListener("message", reload, { once: true });
  setTimeout(reload, worker ? 2000 : 0);
};

let hooks: Reloader = { store: globalThis.sessionStorage, stamp: pageStamp, reload: reloadPage };

/** For a test: the store, the stamp and the reload that a stale file uses from now on. */
export const setReloader = (next: Partial<Reloader>) => {
  hooks = { ...hooks, ...next };
};

/** A file of this build is gone: the tab reloads, once for the build it runs. Says whether it reloads. */
export const staleFile = () => {
  const stamp = hooks.stamp();
  if (hooks.store.getItem(key) === stamp) return false;

  hooks.store.setItem(key, stamp);
  hooks.reload();
  return true;
};

/** A promise that never settles: what waited on a gone file waits for the reload (a Suspense shows its fallback). */
const forReload = <T>() => new Promise<T>(() => undefined);

/**
 * A lazy import (`fresh(() => import("./file"))`): its module; or, when the file does not load, the reload once for this
 * build, waited on; a second failure on the same build is thrown. No module (Vite's preload error, prevented by
 * listenStale, which reloads) waits for that reload too.
 */
export const fresh = <T>(load: () => Promise<T | undefined>): Promise<T> =>
  load().then(
    (got) => (got === undefined ? forReload<T>() : got),
    (error: unknown) => (staleFile() ? forReload<T>() : Promise.reject(error)),
  );

/** Vite's `vite:preloadError` on the page: the first on a build is taken (no throw) and reloads; a later one throws. */
export const listenStale = (target: EventTarget) =>
  target.addEventListener("vite:preloadError", (event) => {
    if (staleFile()) event.preventDefault();
  });
