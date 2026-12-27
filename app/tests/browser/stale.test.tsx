import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { LoadingPlace } from "@/shell/loading";
import { check, reloading, stale } from "@/shell/stale";
import { AppError } from "@/shell/stale-error";

import "@/style.css";

// A tab open across a deploy (b-stale-chunk): a lazy file of the old build is gone. The worker takes the new page, the
// tab reloads once onto it, and the error page says the new version loads meanwhile. The same build failing again,
// a worker that did not keep the page, or a tab off line leaves the error, so a file that is really broken shows it
// instead of a loop.

/** The session's store, kept across the pages of one tab. */
const session = () => {
  const kept = new Map<string, string>();
  return {
    kept,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => void kept.set(name, value),
  };
};

/** A service worker in charge that answers "refresh" as told (after another message, which is not its answer). */
const worker = (answer: string | null) => {
  const target = new EventTarget();
  const seen = { asked: 0 };
  const controller = {
    postMessage: (message: string) => {
      seen.asked += message === "refresh" ? 1 : 0;
      setTimeout(() => {
        target.dispatchEvent(new MessageEvent("message", { data: "signed-in" }));
        if (answer) target.dispatchEvent(new MessageEvent("message", { data: answer }));
      }, 20);
    },
  };
  return { seen, workers: { controller, addEventListener: target.addEventListener.bind(target) } };
};

type Page = {
  store?: ReturnType<typeof session>;
  workers?: ReturnType<typeof worker>["workers"] | null;
  onLine?: boolean;
};

/** One page of the tab, on build `stamp`: a scope with the stale capsule, its reloads counted instead of done. */
const page = async (
  stamp: string,
  { store = session(), workers = null, onLine = true }: Page = {},
) => {
  document.querySelector('meta[name="mission-build"]')?.remove();
  const meta = document.createElement("meta");
  meta.name = "mission-build";
  meta.content = stamp;
  document.head.append(meta);

  const seen = { reloads: 0 };
  const target = new EventTarget();
  const kit = stale({
    page: target,
    store,
    tab: { reload: () => void seen.reloads++ },
    online: { onLine },
    workers,
  });
  const scope = await createScope({ capsules: [exits({ store: localStorage }), kit] }).ready;
  return { scope, seen, store, target };
};

test("no worker: a reload once for a build, a wait while it reloads, a spent build after it; off line no reload", async () => {
  const first = await page("2026.12.14-1700");
  expect(await first.scope.run(check, {})).toEqual({ kind: "reload" });
  expect(await first.scope.run(check, {})).toEqual({ kind: "reloading" });
  expect(first.seen.reloads).toBe(1);
  await first.scope.close();

  // the page after the reload, on the same build: spent, no reload
  const second = await page("2026.12.14-1700", { store: first.store });
  expect(await second.scope.run(check, {})).toEqual({ kind: "spent" });
  expect(second.seen.reloads).toBe(0);
  await second.scope.close();

  // off line: the network is gone, not the file; the build is not spent
  const away = await page("2026.12.14-1800", { store: first.store, onLine: false });
  expect(await away.scope.run(check, {})).toEqual({ kind: "offline" });
  expect(away.seen.reloads).toBe(0);
  expect(first.store.kept.get("mission.reloaded")).toBe("2026.12.14-1700");
  await away.scope.close();
});

test("the worker kept the new page: the tab reloads on its answer, not on another message", async () => {
  const kit = worker("refreshed");
  const tab = await page("2026.12.14-1700", { workers: kit.workers });

  expect(await tab.scope.run(check, {})).toEqual({ kind: "reload" });
  expect(kit.seen.asked).toBe(1);
  expect(tab.seen.reloads).toBe(1);
  expect(tab.store.kept.get("mission.reloaded")).toBe("2026.12.14-1700");
  await tab.scope.close();
});

test("the worker did not keep the page, or did not answer: no reload, the build not spent, the error shows", async () => {
  const failed = worker("refresh-failed");
  const tab = await page("2026.12.14-1700", { workers: failed.workers });
  expect(await tab.scope.run(check, {})).toEqual({ kind: "not-kept" });
  expect(tab.seen.reloads).toBe(0);
  expect(tab.scope.controller(reloading).get()).toBe(false);
  expect(tab.store.kept.has("mission.reloaded")).toBe(false);
  await tab.scope.close();

  const silent = worker(null);
  const next = await page("2026.12.14-1700", { store: tab.store, workers: silent.workers });
  const started = performance.now();
  expect(await next.scope.run(check, {})).toEqual({ kind: "not-kept" });
  expect(performance.now() - started).toBeGreaterThanOrEqual(1900);
  expect(next.seen.reloads).toBe(0);
  expect(next.store.kept.has("mission.reloaded")).toBe(false);
  await next.scope.close();
});

test("a store that refuses the write: no reload, and the error page shows the error", async () => {
  const store = {
    ...session(),
    setItem: () => {
      throw new DOMException("full", "QuotaExceededError");
    },
  };
  const tab = await page("2026.12.14-1700", { store });

  expect(await tab.scope.run(check, {})).toEqual({ kind: "unstored" });
  expect(tab.seen.reloads).toBe(0);
  expect(tab.scope.controller(reloading).get()).toBe(false);
  await tab.scope.close();
});

test("Vite's preloadError reloads the tab, and is left to throw on into the import", async () => {
  const tab = await page("2026.12.14-1700");
  const event = new Event("vite:preloadError", { cancelable: true });
  tab.target.dispatchEvent(event);

  expect(event.defaultPrevented).toBe(false);
  await expect.poll(() => tab.seen.reloads).toBe(1);
  await tab.scope.close();
});

test("the error page: while the tab reloads it says the new version loads; else the error", async () => {
  const silent = worker(null);
  const tab = await page("2026.12.14-1700", { workers: silent.workers });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  // A moving pane would anchor fixed content above the dock a second time.
  host.style.transform = "translateX(12px)";
  const note = () => document.querySelector("[data-updating]");
  const shown = () => note()?.textContent ?? null;

  await act(async () =>
    root.render(
      <ScopeProvider scope={tab.scope}>
        <AppError error={new Error("gone")} reset={() => undefined} />
      </ScopeProvider>,
    ),
  );
  expect(shown()).toBeNull();

  const asked = tab.scope.run(check, {});
  await expect.poll(shown).toBe("Loading the new version…");
  expect(host.querySelector("[data-loading] [aria-hidden=true]")).toBeTruthy();
  expect(document.querySelectorAll("[role=status]")).toHaveLength(1);
  const box = host.querySelector("[data-loading-box]");
  expect(box).toBeTruthy();
  const center = (el: Element | null) => {
    const rect = el?.getBoundingClientRect();
    return rect && [rect.x + rect.width / 2, rect.y + rect.height / 2].map(Math.round);
  };
  expect(center(note())).toEqual(center(box));
  expect(await asked).toEqual({ kind: "not-kept" });
  await expect.poll(shown).toBeNull();

  await act(async () => root.unmount());
  host.remove();
  await tab.scope.close();
});

test("on Accounts the update line stays at the foot of the viewport during a transition", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  host.style.transform = "translateX(12px)";
  const root = createRoot(host);
  await act(async () => root.render(<LoadingPlace name="Accounts" updating />));
  const note = () => document.querySelector("[data-updating]");

  const splash = document.createElement("span");
  splash.setAttribute("data-loading-note", "");
  splash.textContent = "Mission · test";
  document.body.append(splash);

  const position = (el: Element | null) => {
    const rect = el?.getBoundingClientRect();
    return rect && [Math.round(rect.x + rect.width / 2), rect.y];
  };
  const first = position(splash);
  splash.remove();
  expect(position(note())).toEqual(first);

  await act(async () => root.unmount());
  host.remove();
});

test("a missing page file offers Reload when the automatic reload is spent", async () => {
  const store = session();
  store.setItem("mission.reloaded", "2026.12.14-1700");
  const tab = await page("2026.12.14-1700", { store });
  expect(await tab.scope.run(check, {})).toEqual({ kind: "spent" });

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <ScopeProvider scope={tab.scope}>
          <AppError
            error={new TypeError("Failed to fetch dynamically imported module: example.js")}
            reset={() => undefined}
          />
        </ScopeProvider>,
      ),
    );
    expect(host.querySelector("button")?.textContent).toBe("Reload");
    expect(host.textContent).not.toContain("example.js");
    expect(tab.seen.reloads).toBe(0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await tab.scope.close();
  }
});
