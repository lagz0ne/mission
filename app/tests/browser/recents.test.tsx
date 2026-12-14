import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { missions, type Mission } from "@/board/contract";
import { shell } from "@/shell";
import { Rail } from "@/shell/rail";
import { menuKey, recentKey } from "@/shell/state";

import "@/style.css";

// The Rail keeps the three missions opened last (the human: "on the sidemenu (left), we actually should keep up to 3
// recents"), the one on screen first; the tab keeps them over a reload. Made-up missions of a made-up project.

const mission = (slug: string, retired = ""): Mission => ({
  project: "demo",
  slug,
  legs: [{ leg: "plan", state: "now", text: "plan text", since: "2026-12-11T10:00:00Z" }],
  state: "now",
  last: "2026-12-11T12:00:00Z",
  focus: { leg: "plan", text: "planning", more: 0 },
  retired,
});

/** A tab on a server with missions a to d, the menu folded (its data-fold), the Rail beside it, on `path`. */
const open = async (path: string) => {
  const server = await createScope({
    capsules: [board.live({ serve: true }), memory.server({ services: [board.live] })],
  }).ready;
  const write = server.controller(missions);
  for (const slug of ["a", "b", "c", "d"]) write.set(mission(slug));

  const frame = shell({ store: localStorage });
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      frame,
    ],
  }).ready;

  const root = createRootRoute({
    component: () => (
      <div className="group/frame flex h-dvh">
        <Rail />
        <nav aria-label="Missions menu" data-fold="shut" />
        <Outlet />
      </div>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/m/$project/$slug", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const element = document.createElement("div");
  document.body.append(element);
  const page = createRoot(element);
  await act(async () => {
    page.render(
      <ScopeProvider scope={tab}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    );
  });

  return {
    tab,
    frame,
    element,
    write,
    close: async () => {
      page.unmount();
      element.remove();
      await tab.close();
      await server.close();
    },
  };
};

/** The keys the Rail shows, in order, each with its mark when it is the one on screen. */
const keys = (element: HTMLElement) =>
  [...element.querySelectorAll<HTMLElement>("nav[aria-label='Places'] [data-recent]")]
    .filter((one) => one.checkVisibility())
    .map(
      (one) =>
        `${one.dataset.recent}${one.getAttribute("aria-current") === "page" ? " (here)" : ""}`,
    );

test("the Rail keeps the three missions opened last, the latest first, no twice; after a reload it shows those", async () => {
  localStorage.removeItem(recentKey);
  localStorage.removeItem(menuKey);
  await browser.viewport(1440, 900);

  const first = await open("/m/demo/a");
  const keep = (slug: string) =>
    first.tab.run(first.frame.keepRecent, { input: { project: "demo", slug } });
  expect(await keep("a")).toEqual([{ project: "demo", slug: "a" }]);
  await keep("b");
  await keep("c");
  expect(await keep("d")).toEqual([
    { project: "demo", slug: "d" },
    { project: "demo", slug: "c" },
    { project: "demo", slug: "b" },
  ]);
  // b again: to the front, not twice, and a stays out
  const kept = await keep("b");
  expect(kept).toEqual([
    { project: "demo", slug: "b" },
    { project: "demo", slug: "d" },
    { project: "demo", slug: "c" },
  ]);
  expect(first.tab.resolve(first.frame.recents).get()).toEqual(kept);
  await first.close();

  // a reload: the start reads them back, and the Rail draws exactly those, the one on screen marked
  const again = await open("/m/demo/b");
  expect(again.tab.resolve(again.frame.recents).get()).toEqual(kept);
  expect(await again.tab.run(again.frame.keptRecents)).toEqual(kept);
  await expect.poll(() => keys(again.element)).toEqual(["demo/b (here)", "demo/d", "demo/c"]);

  // each other key goes to its mission; the one on screen opens the menu, as before
  const link = again.element.querySelector("[data-recent='demo/d']");
  expect(link?.tagName).toBe("A");
  expect(link?.getAttribute("href")).toBe("/m/demo/d");
  expect(again.element.querySelector("[data-recent='demo/b']")?.tagName).toBe("BUTTON");
  // the keys stand upright, as the mission's key did
  expect(link instanceof HTMLElement ? getComputedStyle(link).writingMode : "").toBe("vertical-rl");

  // a retired mission drops from the Rail when drawn; so does one the board no longer has
  await act(async () => again.write.set(mission("c", "2026-12-12T00:00:00Z")));
  await expect.poll(() => keys(again.element)).toEqual(["demo/b (here)", "demo/d"]);
  await act(async () => again.write.delete({ project: "demo", slug: "d" }));
  await expect.poll(() => keys(again.element)).toEqual(["demo/b (here)"]);
  await again.close();

  localStorage.removeItem(recentKey);
  await browser.viewport(414, 896);
});

test("kept recents the tab cannot read start empty", async () => {
  localStorage.setItem(recentKey, "not a list");
  const { tab, frame, close } = await open("/m/demo/a");
  expect(await tab.run(frame.keptRecents)).toEqual([]);
  await close();
  localStorage.removeItem(recentKey);
});
