import { act, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { fresh, listenStale, setReloader } from "@/shell/stale";

// A tab open across a deploy (b-stale-chunk): a lazy file of the old build is gone. The tab reloads once onto the new
// build, and what waited on the file waits for the reload, not an error; the same build failing again throws, so a file
// that is really broken shows its error instead of a loop.

/** A file the server does not have, a new name each time: as a chunk of an older build after a deploy. */
const gone = () => "/assets/gone-" + crypto.randomUUID() + ".js";

/** A store of its own for each test, a build stamp, and the reloads counted instead of done. */
const tab = (stamp: string) => {
  const kept = new Map<string, string>();
  const store: Storage = {
    get length() {
      return kept.size;
    },
    clear: () => kept.clear(),
    getItem: (name) => kept.get(name) ?? null,
    key: (at) => [...kept.keys()][at] ?? null,
    removeItem: (name) => void kept.delete(name),
    setItem: (name, value) => void kept.set(name, value),
  };
  const seen = { reloads: 0, stamp };
  setReloader({ store, stamp: () => seen.stamp, reload: () => void seen.reloads++ });
  return seen;
};

/** Whether a promise is still waiting after a while. */
const waiting = (promise: Promise<unknown>) =>
  Promise.race([
    promise.then(
      () => "settled",
      () => "settled",
    ),
    new Promise((done) => setTimeout(() => done("waiting"), 300)),
  ]);

test("a lazy file that is gone: the tab reloads once, and the import waits for it instead of failing", async () => {
  const seen = tab("2026.12.14-1700");

  const first = fresh(() => import(/* @vite-ignore */ gone()));
  expect(await waiting(first)).toBe("waiting");
  expect(seen.reloads).toBe(1);

  // the same build, another file gone: no second reload; the error shows
  await expect(fresh(() => import(/* @vite-ignore */ gone()))).rejects.toBeTruthy();
  expect(seen.reloads).toBe(1);

  // after the reload, a newer build that misses a file reloads once more, then stops
  seen.stamp = "2026.12.14-1800";
  expect(await waiting(fresh(() => import(/* @vite-ignore */ gone())))).toBe("waiting");
  await expect(fresh(() => import(/* @vite-ignore */ gone()))).rejects.toBeTruthy();
  expect(seen.reloads).toBe(2);
});

test("a screen whose file is gone shows its fallback while the tab reloads, not an error", async () => {
  const seen = tab("2026.12.14-1700");
  const Gone = lazy(() =>
    fresh(() => import(/* @vite-ignore */ gone())).then(() => ({ default: () => <p>drawn</p> })),
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  await act(async () =>
    root.render(
      <Suspense fallback={<p data-fallback>loading</p>}>
        <Gone />
      </Suspense>,
    ),
  );
  await new Promise((done) => setTimeout(done, 300));

  expect(host.querySelector("[data-fallback]")).not.toBeNull();
  expect(seen.reloads).toBe(1);
  await act(async () => root.unmount());
  host.remove();
});

test("Vite's preloadError: the first on a build is taken (prevented) and reloads; a second is left to throw", async () => {
  const seen = tab("2026.12.14-1700");
  const target = new EventTarget();
  listenStale(target);
  const fire = () => {
    const event = new Event("vite:preloadError", { cancelable: true });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };

  expect(fire()).toBe(true);
  expect(seen.reloads).toBe(1);
  expect(fire()).toBe(false);
  expect(seen.reloads).toBe(1);

  // what Vite gives a prevented import, no module: the import waits for the reload
  expect(await waiting(fresh(() => Promise.resolve(undefined)))).toBe("waiting");
});
