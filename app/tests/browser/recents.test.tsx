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
import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { missions, type Mission } from "@/board/contract";
import { bridge } from "@/paseo/bridge";
import { routeTree } from "@/routes";
import { shell } from "@/shell";
import { Rail } from "@/shell/rail";
import { lastChatKey, menuKey, recentKey } from "@/shell/state";

import "@/style.css";

// The tab keeps the missions opened last, the one on screen first, over a reload: the brief holds their page reads and a
// switch reads the last one (shell/state.ts). The Rail no longer draws them (the human, 12-21). Made-up missions of a
// made-up project.

const mission = (slug: string, retired = ""): Mission => ({
  project: "demo",
  slug,
  legs: [{ leg: "plan", state: "now", text: "plan text", since: "2026-12-11T10:00:00Z" }],
  state: "now",
  last: "2026-12-11T12:00:00Z",
  focus: { leg: "plan", text: "planning", more: 0 },
  retired,
});

/** A tab on a server with missions a to g, the menu folded (its data-fold), the Rail beside it, on `path`. */
const open = async (path: string) => {
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      bridge.live({ serve: true }),
      memory.server({ services: [board.live, bridge.live] }),
    ],
  }).ready;
  const write = server.controller(missions);
  for (const slug of ["a", "b", "c", "d", "e", "f", "g"]) write.set(mission(slug));

  const frame = shell({ store: localStorage });
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      bridge.live({ read: memory.client }),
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

test("the tab keeps the missions opened last, the latest first, no twice, six at most; after a reload it reads them back; the Rail draws none", async () => {
  localStorage.removeItem(recentKey);
  localStorage.removeItem(menuKey);
  await browser.viewport(1440, 900);

  const first = await open("/m/demo/a");
  expect(first.element.querySelector("a[href='/harnesses']")).not.toBeNull();
  const keep = (slug: string) =>
    first.tab.run(first.frame.keepRecent, { input: { project: "demo", slug } });
  expect(await keep("a")).toEqual([{ project: "demo", slug: "a" }]);
  await keep("b");
  await keep("c");
  // b again: to the front, not twice
  await keep("d");
  const kept = await keep("b");
  expect(kept).toEqual(["b", "d", "c", "a"].map((slug) => ({ project: "demo", slug })));
  expect(first.tab.resolve(first.frame.recents).get()).toEqual(kept);
  for (const slug of ["e", "f", "g"]) await keep(slug);
  expect((await keep("b")).map((one) => one.slug)).toEqual(["b", "g", "f", "e", "d", "c"]);
  // the Rail draws no mission keys (the human, 12-21: they are gone)
  expect(first.element.querySelector("[data-rail-mission], [data-recent]")).toBeNull();
  await first.close();

  // a reload: the start reads them back
  localStorage.setItem(recentKey, JSON.stringify(kept));
  const again = await open("/m/demo/b");
  expect(await again.tab.run(again.frame.keptRecents)).toEqual(kept);
  expect(again.tab.resolve(again.frame.recents).get()).toEqual(kept);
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

test("a mission opened after its link was pointed at counts: the app's routes keep it, and the chat the tab opens on", async () => {
  localStorage.removeItem(recentKey);
  localStorage.removeItem(lastChatKey);
  const frame = shell({ store: localStorage });
  const starting = createScope({ capsules: [exits({ store: localStorage }), frame] });
  const tab = await starting.ready;
  const history = createMemoryHistory({ initialEntries: ["/m/demo/a"] });
  const router = createRouter({ routeTree, history, context: { scope: starting } });
  // the scope closes even when an expect fails, so a failure cannot hold the file open
  onTestFinished(async () => {
    await tab.close();
  });
  await router.load();
  await expect
    .poll(() => tab.resolve(frame.recents).get())
    .toEqual([{ project: "demo", slug: "a" }]);

  // a link pointed at (the app preloads on intent), then clicked: the preloaded match shows, and still counts
  await router.preloadRoute({ to: "/m/$project/$slug", params: { project: "demo", slug: "b" } });
  expect(tab.resolve(frame.recents).get()).toEqual([{ project: "demo", slug: "a" }]);
  history.push("/m/demo/b");
  await router.load();
  await expect
    .poll(() => tab.resolve(frame.recents).get())
    .toEqual([
      { project: "demo", slug: "b" },
      { project: "demo", slug: "a" },
    ]);
  expect(localStorage.getItem(lastChatKey)).toBe("/m/demo/b");

  // an agent's chat the same way: the tab opens on it next, and it is no recent mission
  await router.preloadRoute({ to: "/agents/$agent", params: { agent: "a1" } });
  history.push("/agents/a1");
  await router.load();
  await expect.poll(() => localStorage.getItem(lastChatKey)).toBe("/agents/a1");
  expect(tab.resolve(frame.recents).get()).toEqual([
    { project: "demo", slug: "b" },
    { project: "demo", slug: "a" },
  ]);

  localStorage.removeItem(recentKey);
  localStorage.removeItem(lastChatKey);
});

test("a mission shown again (a click on it, a hash) keeps its brief open; another mission opens on its chat", async () => {
  localStorage.removeItem(recentKey);
  const frame = shell({ store: localStorage });
  const starting = createScope({ capsules: [exits({ store: localStorage }), frame] });
  const tab = await starting.ready;
  const history = createMemoryHistory({ initialEntries: ["/m/demo/a"] });
  const router = createRouter({ routeTree, history, context: { scope: starting } });
  onTestFinished(async () => {
    await tab.close();
  });
  await router.load();
  await expect
    .poll(() => tab.resolve(frame.recents).get())
    .toEqual([{ project: "demo", slug: "a" }]);

  // on its brief (a swipe, or the row menu's "The brief" on the mission shown), then the same mission again
  tab.run(frame.setChat, { input: false });
  history.push("/m/demo/a#legs");
  await router.load();
  expect(tab.resolve(frame.chat).get()).toBe(false);

  // another mission: its chat first, and it goes to the front
  history.push("/m/demo/b");
  await router.load();
  await expect.poll(() => tab.resolve(frame.chat).get()).toBe(true);
  expect(tab.resolve(frame.recents).get()).toEqual([
    { project: "demo", slug: "b" },
    { project: "demo", slug: "a" },
  ]);

  localStorage.removeItem(recentKey);
});

test("showMission answers the recents: a new mission to the front and its chat first; the one shown, unchanged", async () => {
  localStorage.removeItem(recentKey);
  const { tab, frame, close } = await open("/m/demo/a");
  const show = (slug: string) =>
    tab.run(frame.showMission, { input: { project: "demo", slug, path: `/m/demo/${slug}` } });

  expect(await show("a")).toEqual([{ project: "demo", slug: "a" }]);
  tab.run(frame.setChat, { input: false });
  // the same one again: the brief stays, the recents are as they were
  expect(await show("a")).toEqual([{ project: "demo", slug: "a" }]);
  expect(tab.resolve(frame.chat).get()).toBe(false);
  expect(localStorage.getItem(lastChatKey)).toBe("/m/demo/a");

  expect(await show("c")).toEqual([
    { project: "demo", slug: "c" },
    { project: "demo", slug: "a" },
  ]);
  expect(tab.resolve(frame.chat).get()).toBe(true);

  await close();
  localStorage.removeItem(recentKey);
});

test("a mission entered or shown again after the tab's scope closed leaves no unhandled rejection", async () => {
  // the batch check, 12-15: a router commit that landed after a test closed its scope ran onEnter on it, and the
  // refusal (Disposed) went unhandled
  localStorage.removeItem(recentKey);
  const refused: string[] = [];
  const note = (event: PromiseRejectionEvent) => {
    event.preventDefault();
    refused.push(String(event.reason));
  };
  window.addEventListener("unhandledrejection", note);
  onTestFinished(() => window.removeEventListener("unhandledrejection", note));

  const frame = shell({ store: localStorage });
  const starting = createScope({ capsules: [exits({ store: localStorage }), frame] });
  const tab = await starting.ready;
  const history = createMemoryHistory({ initialEntries: ["/settings"] });
  const router = createRouter({ routeTree, history, context: { scope: starting } });
  await router.load();
  await tab.close();

  // entered (onEnter), then the same route with another mission (onStay)
  history.push("/m/demo/a");
  await router.load();
  history.push("/m/demo/b");
  await router.load();
  await new Promise((done) => setTimeout(done, 50));
  expect(refused).toEqual([]);
  expect(router.state.location.pathname).toBe("/m/demo/b");

  localStorage.removeItem(recentKey);
});
