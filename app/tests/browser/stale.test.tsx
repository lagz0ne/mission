import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { act, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { gone, stale } from "@/shell/stale";

// A tab open across a deploy (b-stale-chunk): a lazy file of the old build is gone. The tab reloads once onto the new
// build, and what waited on the file waits for the reload, not an error; the same build failing again throws, so a file
// that is really broken shows its error instead of a loop.

/** A file the server does not have, a new name each time: as a chunk of an older build after a deploy. */
const missing = () => "/assets/gone-" + crypto.randomUUID() + ".js";

/** A lazy import of a file that is gone, as the app writes one. */
const load = () => import(/* @vite-ignore */ missing()).catch(gone);

/** The stamp of the build this page runs, as the built page names it. */
const builtAs = (stamp: string) => {
  document.querySelector('meta[name="mission-build"]')?.remove();
  const meta = document.createElement("meta");
  meta.name = "mission-build";
  meta.content = stamp;
  document.head.append(meta);
};

/** The session's store, kept across the pages of one tab. */
const session = () => {
  const kept = new Map<string, string>();
  return {
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => void kept.set(name, value),
  };
};

/** One page of the tab: a scope with the stale capsule on `window`, and its reloads counted instead of done. */
const page = async (store = session()) => {
  const seen = { reloads: 0 };
  const kit = stale({
    page: window,
    store,
    tab: { reload: () => void seen.reloads++ },
    workers: null,
  });
  const scope = await createScope({ capsules: [exits({ store: localStorage }), kit] }).ready;
  return { scope, seen, store };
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

test("the check: a reload once for a build, a wait while it reloads, and a spent build after it", async () => {
  builtAs("2026.12.14-1700");
  const first = await page();
  expect(first.scope.run(stale.check, {})).toEqual({ kind: "reload" });
  expect(first.scope.run(stale.check, {})).toEqual({ kind: "reloading" });
  await new Promise((done) => setTimeout(done, 50));
  expect(first.seen.reloads).toBe(1);
  await first.scope.close();

  // the page after the reload, on the same build: spent, no reload
  const second = await page(first.store);
  expect(second.scope.run(stale.check, {})).toEqual({ kind: "spent" });
  await second.scope.close();

  // a newer build reloads once more
  builtAs("2026.12.14-1800");
  const third = await page(first.store);
  expect(third.scope.run(stale.check, {})).toEqual({ kind: "reload" });
  await third.scope.close();
});

test("a lazy file that is gone: the tab reloads once, and the import waits for it; on a spent build it fails", async () => {
  builtAs("2026.12.14-1700");
  const first = await page();
  expect(await waiting(load())).toBe("waiting");
  expect(await waiting(load())).toBe("waiting");
  expect(first.seen.reloads).toBe(1);
  await first.scope.close();

  const second = await page(first.store);
  await expect(load()).rejects.toBeInstanceOf(Error);
  expect(second.seen.reloads).toBe(0);
  await second.scope.close();
});

test("with no stale capsule, a lazy file that is gone fails at once", async () => {
  await expect(load()).rejects.toBeInstanceOf(Error);
});

test("a screen whose file is gone shows its fallback while the tab reloads, not an error", async () => {
  builtAs("2026.12.14-1700");
  const tab = await page();
  const Gone = lazy(() => load().then(() => ({ default: () => <p>drawn</p> })));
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
  expect(tab.seen.reloads).toBe(1);
  await act(async () => root.unmount());
  host.remove();
  await tab.scope.close();
});

test("Vite's preloadError reloads, and is left to throw on into the import, which then waits", async () => {
  builtAs("2026.12.14-1700");
  const tab = await page();
  const event = new Event("vite:preloadError", { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
  await new Promise((done) => setTimeout(done, 50));
  expect(tab.seen.reloads).toBe(1);

  expect(await waiting(load())).toBe("waiting");
  expect(tab.seen.reloads).toBe(1);
  await tab.scope.close();
});
