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
import { routeTree } from "@/routes";
import { shell } from "@/shell";
import { Rail } from "@/shell/rail";
import { lastChatKey, menuKey, recentKey } from "@/shell/state";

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

/** A tab on a server with missions a to g, the menu folded (its data-fold), the Rail beside it, on `path`. */
const open = async (path: string) => {
  const server = await createScope({
    capsules: [board.live({ serve: true }), memory.server({ services: [board.live] })],
  }).ready;
  const write = server.controller(missions);
  for (const slug of ["a", "b", "c", "d", "e", "f", "g"]) write.set(mission(slug));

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

test("the Rail shows the three missions opened last, the latest first, no twice; after a reload it shows those", async () => {
  localStorage.removeItem(recentKey);
  localStorage.removeItem(menuKey);
  await browser.viewport(1440, 900);

  const first = await open("/m/demo/a");
  const keep = (slug: string) =>
    first.tab.run(first.frame.keepRecent, { input: { project: "demo", slug } });
  expect(await keep("a")).toEqual([{ project: "demo", slug: "a" }]);
  await keep("b");
  await keep("c");
  // b again: to the front, not twice
  await keep("d");
  const kept = await keep("b");
  expect(kept.slice(0, 3)).toEqual([
    { project: "demo", slug: "b" },
    { project: "demo", slug: "d" },
    { project: "demo", slug: "c" },
  ]);
  expect(first.tab.resolve(first.frame.recents).get()).toEqual(kept);
  // the tab keeps a few more than the Rail draws, so a retired one leaves no gap; six at most
  for (const slug of ["e", "f", "g"]) await keep(slug);
  expect((await keep("b")).map((one) => one.slug)).toEqual(["b", "g", "f", "e", "d", "c"]);
  await first.close();

  // a reload: the start reads them back, and the Rail draws the three latest, the one on screen marked
  localStorage.setItem(recentKey, JSON.stringify(kept));
  const again = await open("/m/demo/b");
  expect(await again.tab.run(again.frame.keptRecents)).toEqual(kept);
  expect(again.tab.resolve(again.frame.recents).get()).toEqual(kept);
  await expect.poll(() => keys(again.element)).toEqual(["demo/b (here)", "demo/d", "demo/c"]);

  // each other key goes to its mission; the one on screen opens the menu, as before
  const link = again.element.querySelector("[data-recent='demo/d']");
  expect(link?.tagName).toBe("A");
  expect(link?.getAttribute("href")).toBe("/m/demo/d");
  expect(again.element.querySelector("[data-recent='demo/b']")?.tagName).toBe("BUTTON");
  // the keys stand upright, as the mission's key did
  expect(link instanceof HTMLElement ? getComputedStyle(link).writingMode : "").toBe("vertical-rl");

  // a retired mission drops from the Rail when drawn, and the next one kept takes its place; so for one the board
  // no longer has
  await act(async () => again.write.set(mission("c", "2026-12-12T00:00:00Z")));
  await expect.poll(() => keys(again.element)).toEqual(["demo/b (here)", "demo/d", "demo/a"]);
  await act(async () => again.write.delete({ project: "demo", slug: "d" }));
  await expect.poll(() => keys(again.element)).toEqual(["demo/b (here)", "demo/a"]);
  await again.close();

  localStorage.removeItem(recentKey);
  await browser.viewport(414, 896);
});

/** Colours laid one on another as the page paints them: the sRGB channels seen (a canvas reads any CSS colour). */
const paint = (layers: { color: string; alpha: number }[]) => {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;

  const pen = canvas.getContext("2d", { willReadFrequently: true });
  if (!pen) throw new Error("no 2d canvas");

  for (const { color, alpha } of layers) {
    pen.globalAlpha = alpha;
    pen.fillStyle = color;
    pen.fillRect(0, 0, 1, 1);
  }

  const [r = 0, g = 0, b = 0] = pen.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
};

/** WCAG 2's contrast ratio of two sRGB colours. */
const contrast = (one: number[], two: number[]) => {
  const light = (rgb: number[]) => {
    const [r = 0, g = 0, b = 0] = rgb.map((c) => {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [high, low] = [light(one), light(two)].sort((x, y) => y - x);
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
};

/**
 * Each key on the Rail: the contrast of its project part and of its slug with the key's own background (the Rail's
 * card, then the key's own fill), as the page paints them.
 */
const strength = (element: HTMLElement) =>
  [...element.querySelectorAll<HTMLElement>("nav[aria-label='Places'] [data-recent]")]
    .filter((one) => one.checkVisibility())
    .map((one) => {
      const project = one.querySelector("span");
      const rail = one.closest("nav");
      if (!project || !rail) throw new Error(`no project part in ${one.dataset.recent}`);

      const key = getComputedStyle(one);
      const part = getComputedStyle(project);
      const ground = [
        { color: getComputedStyle(rail).backgroundColor, alpha: 1 },
        { color: key.backgroundColor, alpha: 1 },
      ];

      const back = paint(ground);
      return {
        key: one.dataset.recent,
        project: contrast(
          paint([...ground, { color: part.color, alpha: Number(part.opacity) }]),
          back,
        ),
        slug: contrast(paint([...ground, { color: key.color, alpha: 1 }]), back),
      };
    });

test("folded, each of the Rail's three keys draws its project fainter than its slug, still readable, in both looks and on hover", async () => {
  // the human, 12-14: "when the sidebar collapse, and we have 3 entries on the left. Let's make the project name to
  // be in primitive faded"
  localStorage.setItem(
    recentKey,
    JSON.stringify(["b", "d", "c"].map((slug) => ({ project: "demo", slug }))),
  );
  await browser.viewport(1440, 900);
  const { element, close } = await open("/m/demo/b");
  await expect.poll(() => keys(element)).toEqual(["demo/b (here)", "demo/d", "demo/c"]);
  const recent = element.querySelector<HTMLElement>("[data-recent='demo/d']");
  if (!recent) throw new Error("no recent key");

  for (const look of ["light", "dark"] as const) {
    document.documentElement.classList.toggle("dark", look === "dark");

    // at rest, then a recent key hovered (the foreground on the accent)
    await userEvent.unhover(recent);
    const rest = strength(element);
    await userEvent.hover(recent);
    const hovered = strength(element).filter((one) => one.key === "demo/d");

    const seen = [...rest, ...hovered.map((one) => ({ ...one, key: `${one.key} (hover)` }))];
    expect(
      seen.map((one) => `${one.key} ${one.project < one.slug ? "faded" : "not faded"}`),
    ).toEqual(["demo/b faded", "demo/d faded", "demo/c faded", "demo/d (hover) faded"]);
    // the slug as body text (WCAG AA, 4.5:1); the faded project of 12 px text near AA still (4:1)
    for (const one of seen) {
      expect(one.slug).toBeGreaterThanOrEqual(4.5);
      expect(one.project).toBeGreaterThanOrEqual(4);
    }
  }

  await userEvent.unhover(recent);
  document.documentElement.classList.remove("dark");
  await close();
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
  const history = createMemoryHistory({ initialEntries: ["/asks"] });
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
