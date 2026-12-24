import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider, useData } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";
import { build, buildServer, builds, ownBuild, stampBuild } from "@/shell/build";
import { connection } from "@/shell/connection";
import { Frame } from "@/shell/frame";
import { stale } from "@/shell/stale";
import { leaving } from "@/shell/stale";
import { forceUpdate, selfPage, selfUpdate, selfUpdateWithin, sendsHeld } from "@/shell/update";
import { UpdateBanner } from "@/shell/update-banner";

import "@/style.css";

import { fakeLink, serverSide, tabSide } from "./paseo-side";

// The version (the human, 12-13: "version onto splash page and a banner on version gap so i can update"): the page
// names its build, the server serves the build it has, and a tab on another one offers the update.

/** What the tab reads of the served build, for the test to wait on. */
function Seen() {
  const served = useData(builds.live.build);
  return <i data-seen={served} />;
}

/** A page as the build writes it: its meta names the stamp. */
const pageOf = (stamp: string) => `<head><meta name="mission-build" content="${stamp}" /></head>`;

test("the server reads its page's stamp; one the build did not fill in (dev) is none", async () => {
  const built = await createScope({
    capsules: [exits({ store: localStorage }), buildServer({ page: pageOf("2026.12.13-1520") })],
  }).ready;
  expect(built.controller(build).get()).toBe("2026.12.13-1520");
  expect(await built.run(stampBuild, {})).toBe("2026.12.13-1520");
  await built.close();

  const dev = await createScope({
    capsules: [exits({ store: localStorage }), buildServer({ page: pageOf("%MISSION_BUILD%") })],
  }).ready;
  expect(await dev.run(stampBuild, {})).toBe("");
  await dev.close();
});

test("a newer build on the server: a line over the screen offers the update; the same build says nothing", async () => {
  const meta = document.createElement("meta");
  meta.name = "mission-build";
  meta.content = "2026.12.13-1500";
  document.head.append(meta);

  const server = await createScope({
    capsules: [
      builds.live({ serve: true }),
      buildServer({ page: pageOf("2026.12.13-1500") }),
      memory.server({ services: [builds.live] }),
    ],
  }).ready;
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      builds.live({ read: memory.client }),
    ],
  }).ready;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={tab}>
        <Seen />
        <UpdateBanner />
      </ScopeProvider>,
    ),
  );

  // the tab's own build is its page's; the same build on the server: the tab reads it, and says nothing
  expect(await tab.resolve(ownBuild)).toBe("2026.12.13-1500");
  await expect.poll(() => host.querySelector("[data-seen]")?.getAttribute("data-seen")).toBe("2026.12.13-1500");
  expect(host.querySelector("[data-update]")).toBeNull();

  // a deploy: the server serves a newer one; the line says so, with its stamp and Update
  await act(async () => server.controller(build).set("2026.12.13-1600"));
  await expect
    .poll(() => host.querySelector("[data-update]")?.textContent)
    .toBe("A new version is ready 2026.12.13-1600Update");
  const line = host.querySelector("[data-update]");
  expect(line?.getAttribute("role")).toBe("status");
  expect([...(line?.querySelectorAll("button") ?? [])].map((one) => one.textContent)).toEqual([
    "Update",
  ]);

  await act(async () => root.unmount());
  host.remove();
  meta.remove();
  await tab.close();
  await server.close();
});

/** The session's store, kept across the pages of one tab; `refuse`: it refuses each read and write (blocked), or each write (full). */
const session = (refuse: "none" | "read" | "write" = "none") => {
  const kept = new Map<string, string>();
  return {
    kept,
    getItem: (name: string) => {
      if (refuse === "read") throw new Error("the store is blocked");
      return kept.get(name) ?? null;
    },
    setItem: (name: string, value: string) => {
      if (refuse !== "none") throw new Error("the store is full");
      kept.set(name, value);
    },
  };
};

/** A service worker in charge that answers "refresh" with `answer`, or never (null); none: no worker. */
const workerOf = (answer: string | null) => {
  const target = new EventTarget();
  const seen = { asked: 0 };
  const controller = {
    postMessage: (message: string) => {
      seen.asked += message === "refresh" ? 1 : 0;
      if (answer) setTimeout(() => target.dispatchEvent(new MessageEvent("message", { data: answer })), 20);
    },
  };
  const workers = answer === "none" ? null : { controller, addEventListener: target.addEventListener.bind(target) };
  return { seen, workers };
};

/**
 * One page of the tab on build `own`, `at` ms after its start, the server on `served`, its service worker `worker`:
 * the banner drawn; the worker's asks, the device's drop and the page's reload counted instead of done.
 */
async function freshPage(
  own: string,
  served: string,
  at: number,
  store: ReturnType<typeof session>,
  worker = workerOf("refreshed"),
  held = false,
) {
  for (const left of document.head.querySelectorAll('meta[name="mission-build"]')) left.remove();
  const meta = document.createElement("meta");
  meta.name = "mission-build";
  meta.content = own;
  document.head.append(meta);

  const seen = { reloads: 0, drops: 0, asked: () => worker.seen.asked };
  const server = await createScope({
    capsules: [
      builds.live({ serve: true }),
      buildServer({ page: pageOf(served) }),
      memory.server({ services: [builds.live] }),
    ],
  }).ready;
  const tab = await createScope({
    tags: [
      selfPage({
        performance: { now: () => at },
        sessionStorage: store,
        location: { reload: () => void seen.reloads++ },
      }),
    ],
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      builds.live({ read: memory.client }),
      // the tab's worker, as the app installs it (cmds/browser.tsx): the self update asks it for the new page
      stale({
        page: new EventTarget(),
        store: session(),
        tab: { reload: () => undefined },
        online: { onLine: true },
        workers: worker.workers,
      }),
    ],
    presets: [
      preset(forceUpdate, async () => {
        seen.drops++;
        return { kind: "cleared", caches: 0, workers: 0 } as const;
      }),
    ],
  }).ready;
  // a message the human sent waits or is on its way (paseo/outbox.ts)
  if (held) tab.controller(sendsHeld).set(true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={tab}>
        <UpdateBanner />
      </ScopeProvider>,
    ),
  );
  const line = () => host.querySelector("[data-update]");
  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
    meta.remove();
    await tab.close();
    await server.close();
  };
  return { tab, seen, line, close };
}

test("a newer build in the page's first seconds updates by itself, once per stamp, keeping the worker; past the limit the banner waits for the click", async () => {
  const store = session();
  const stamp = "2026.12.17-1000";
  const choice = (page: Awaited<ReturnType<typeof freshPage>>) => page.tab.resolve(selfUpdate({ served: stamp })).get();

  // a fresh page, early: the worker takes the new page (it is kept, with its push subscription), then the page
  // reloads, with no click; the line says so
  const early = await freshPage("2026.12.17-0900", stamp, selfUpdateWithin - 2_000, store);
  await expect.poll(() => early.line()?.textContent).toBe("Updating to 2026.12.17-1000…");
  expect(early.line()?.getAttribute("role")).toBe("status");
  expect(early.line()?.querySelector("button")).toBeNull();
  await expect.poll(() => early.seen.reloads).toBe(1);
  expect([early.seen.asked(), early.seen.drops]).toEqual([1, 0]);
  expect(choice(early)).toEqual({ kind: "go", stamp });
  await early.close();

  // the page came back still old: no second try for the same stamp, the banner and its click
  const again = await freshPage("2026.12.17-0900", stamp, selfUpdateWithin - 2_000, store);
  await expect.poll(() => again.line()?.textContent).toBe("A new version is ready 2026.12.17-1000Update");
  expect(choice(again)).toEqual({ kind: "tried", stamp });
  expect([again.seen.reloads, again.seen.asked(), again.seen.drops]).toEqual([0, 0, 0]);
  await again.close();

  // no worker in charge (a first load): a plain reload
  const bare = await freshPage("2026.12.17-0900", stamp, 0, session(), workerOf("none"));
  await expect.poll(() => bare.seen.reloads).toBe(1);
  expect(choice(bare)).toEqual({ kind: "go", stamp });
  await bare.close();

  // a worker that never answers: the page reloads all the same, once, after the refresh's 2 s
  const hung = await freshPage("2026.12.17-0900", stamp, 0, session(), workerOf(null));
  await expect.poll(() => hung.line()?.textContent).toBe("Updating to 2026.12.17-1000…");
  expect(hung.seen.reloads).toBe(0);
  await expect.poll(() => hung.seen.reloads, { timeout: 5_000 }).toBe(1);
  await new Promise((done) => setTimeout(done, 100));
  expect([hung.seen.reloads, hung.seen.asked(), hung.seen.drops]).toEqual([1, 1, 0]);
  await hung.close();

  // past the limit: the person may be typing, the banner waits for the click
  const late = await freshPage("2026.12.17-0900", stamp, selfUpdateWithin + 2_000, session());
  await expect.poll(() => late.line()?.textContent).toBe("A new version is ready 2026.12.17-1000Update");
  expect(choice(late)).toEqual({ kind: "late", stamp });
  expect([late.seen.reloads, late.seen.asked()]).toEqual([0, 0]);
  await late.close();

  // a store that refuses the stamp, or any read: no reload, as none could be counted (no loop)
  for (const refuse of ["write", "read"] as const) {
    const unkept = await freshPage("2026.12.17-0900", stamp, 0, session(refuse));
    await expect.poll(() => unkept.line()?.textContent).toBe("A new version is ready 2026.12.17-1000Update");
    expect(choice(unkept)).toEqual({ kind: "unkept", stamp });
    expect([unkept.seen.reloads, unkept.seen.asked()]).toEqual([0, 0]);
    await unkept.close();
  }

  // dev: no stamps, nothing; a dev page on a built server: nothing too
  const dev = await freshPage("", "%MISSION_BUILD%", 0, session());
  expect(dev.tab.resolve(selfUpdate({ served: "" })).get()).toEqual({ kind: "same" });
  expect(dev.line()).toBeNull();
  await dev.close();

  const devOnBuilt = await freshPage("", stamp, 0, session());
  await expect.poll(() => devOnBuilt.tab.resolve(builds.live.build).get()).toBe(stamp);
  expect(choice(devOnBuilt)).toEqual({ kind: "same" });
  expect(devOnBuilt.line()).toBeNull();
  expect([devOnBuilt.seen.reloads, devOnBuilt.seen.asked()]).toEqual([0, 0]);
  await devOnBuilt.close();
});

test("a self update waits while a message the human sent is waiting or on its way, then reloads as the app's own", async () => {
  const page = await freshPage("2026.12.17-0900", "2026.12.17-1000", 0, session(), workerOf("refreshed"), true);
  await expect.poll(() => page.seen.asked()).toBe(1);
  await new Promise((done) => setTimeout(done, 500));
  expect(page.seen.reloads).toBe(0);
  expect(page.tab.controller(leaving).get()).toBe(false);

  // the message went: the reload goes, said as the app's, so the page does not ask the human to stay
  page.tab.controller(sendsHeld).set(false);
  await expect.poll(() => page.seen.reloads).toBe(1);
  expect(page.tab.controller(leaving).get()).toBe(true);
  page.tab.controller(sendsHeld).set(true);
  page.tab.controller(sendsHeld).set(false);
  expect(page.seen.reloads).toBe(1);
  await page.close();
});

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

const probes = capsule({
  label: "test.docked",
  exports: { ask: operation({ label: "test.docked.ask", run: async () => "ok" as const }) },
});

/** Where an element's box is; none: an empty box far off. */
const boxOf = (one: Element | null | undefined) => one?.getBoundingClientRect() ?? new DOMRect(-1, -1, 0, 0);

/**
 * Where the update line lies in the frame: not in main, a child of the frame as wide as it, above the row of the Rail
 * and the screen, under the top strip; the Rail (none on a phone) under it.
 */
function lies(element: HTMLElement, rail: boolean) {
  const line = element.querySelector("[data-update]");
  const row = element.querySelector("main")?.parentElement;
  const frame = row?.parentElement;

  expect(line?.closest("main")).toBeNull();
  expect(line?.parentElement).toBe(frame);
  expect(Math.round(boxOf(line).width)).toBe(Math.round(boxOf(frame).width));

  expect(Math.round(boxOf(row).top)).toBe(Math.round(boxOf(line).bottom));
  expect(boxOf(line).top).toBeGreaterThanOrEqual(boxOf(element.querySelector("[data-top-strip]")).bottom);
  expect(boxOf(element.querySelector("nav")).top >= boxOf(line).bottom).toBe(rail);
}

/** The frame on a page of this size, a newer build on the server: where the update line lies in it. */
async function docked(width: number, height: number) {
  {
    await browser.viewport(width, height);
    for (const left of document.head.querySelectorAll('meta[name="mission-build"]')) left.remove();
    const own = document.createElement("meta");
    own.name = "mission-build";
    own.content = "2026.12.17-0900";
    document.head.append(own);
    const paseoSide = serverSide(fakeLink([], false).link);
    const server = await createScope({
      capsules: [
        board.live({ serve: true }),
        builds.live({ serve: true }),
        ...paseoSide.capsules,
        memory.server({ services: [board.live, builds.live, ...paseoSide.services] }),
      ],
      presets: paseoSide.presets,
    }).ready;
    server.controller(build).set("2026.12.17-1000");
    const backend = paseo({ store: localStorage, go: () => undefined });
    const tab = await createScope({
      capsules: [
        exits({ store: localStorage }),
        memory.client({ peer: server }),
        board.live({ read: memory.client }),
        board.api({ remote: memory.client }),
        builds.live({ read: memory.client }),
        ...tabSide(),
        shell({ store: localStorage }),
        backend,
        probes(),
        connection({ probe: probes.ask }),
      ],
      presets: [preset(backend.daemon, async () => daemon)],
    }).ready;
    await tab.resolve(ownBuild);

    const root = createRootRoute({
      component: () => (
        <Frame>
          <Outlet />
        </Frame>
      ),
    });
    const screen = createRoute({
      getParentRoute: () => root,
      path: "/",
      component: () => <header className="flex h-11 shrink-0 border-b">The screen's bar</header>,
    });
    const router = createRouter({
      routeTree: root.addChildren([screen]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const element = document.createElement("div");
    element.style.cssText = "position:fixed;inset:0";
    document.body.append(element);
    const page = createRoot(element);
    await act(async () =>
      page.render(
        <ScopeProvider scope={tab}>
          <RouterProvider router={router} />
        </ScopeProvider>,
      ),
    );

    // a test page is no fresh built page: the line waits for the click, on top of the whole app
    await expect
      .poll(() => element.querySelector("[data-update]")?.textContent, { timeout: 10_000 })
      .toBe("A new version is ready 2026.12.17-1000Update");
    lies(element, width > 640);

    await act(async () => page.unmount());
    element.remove();
    own.remove();
    await tab.close();
    await server.close();
  }
}

test("the update line is docked on top of the whole app, on desktop and phone: over the Rail and the screen, not inside main", async () => {
  await docked(1280, 800);
  await docked(390, 844);
});
