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
import { makeTestClock, memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { pictureOf } from "@/inspect/tab";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";
import { build, builds, ownBuild } from "@/shell/build";
import { connection } from "@/shell/connection";
import { Frame } from "@/shell/frame";

import "@/style.css";

import { drawNow, fakeLink, serverSide, tabSide } from "./paseo-side";

// The connection bar does not move the page (the sweep, 12-14: it pushed the panes down 49 px as it showed, and again
// as its text changed). It lies over the screen, under the screen's bar, and keeps one height whatever it says.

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
  label: "test.shift",
  exports: { ask: operation({ label: "test.shift.ask", run: async () => "ok" as const }) },
});

/** Two frames: what a change drew is on the page. */
const frames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** The layout shift the page sees, but for what a tap moved. */
function shifts() {
  const seen = { total: 0 };
  const watch = new PerformanceObserver((list) => {
    for (const one of list.getEntries()) {
      if (!Reflect.get(one, "hadRecentInput")) seen.total += Number(Reflect.get(one, "value"));
    }
  });
  watch.observe({ type: "layout-shift" });
  return { seen, stop: () => watch.disconnect() };
}

/** The frame on a page of this size, a screen in it (its bar, and panes under it), on a tab with the connection bar. */
async function mount(width: number, height: number, update: boolean) {
  await browser.viewport(width, height);
  // a newer build on the server than this page's: the update line shows over the screen too
  for (const left of document.head.querySelectorAll('meta[name="mission-build"]')) left.remove();
  const own = document.createElement("meta");
  own.name = "mission-build";
  own.content = update ? "2026.12.13-0900" : "";
  document.head.append(own);
  const clock = makeTestClock({ now: new Date(2026, 11, 14, 10, 42).getTime() });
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
  if (update) server.controller(build).set("2026.12.14-1000");
  const backend = paseo({ store: localStorage, go: () => undefined });
  const tab = await createScope({
    clock,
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

  // the page's own build, read first, as version.test.tsx does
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
    component: () => (
      <>
        <header className="flex h-11 shrink-0 border-b max-sm:h-10">
          <button type="button">Open the missions</button>
        </header>
        <div data-panes className="flex min-h-0 flex-1">
          <p>The chat, read on the screen.</p>
        </div>
      </>
    ),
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

  /** Moves the tab's clock on, lets the timers it fired run, and lets the page draw. */
  const pass = async (ms: number) => {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 30));
      clock.advance(ms);
      await new Promise((done) => setTimeout(done, 30));
    });
    await frames();
  };
  const close = async () => {
    await act(async () => page.unmount());
    element.remove();
    own.remove();
    await tab.close();
  };
  return { element, server, tab, pass, close };
}

/** Where an element's box is; none: an empty box far off. */
const boxOf = (one: Element | null) => one?.getBoundingClientRect() ?? new DOMRect(-1, -1, 0, 0);

/** Whether a point on the page reaches what is under the bar: the bar takes clicks only on itself. */
function through(x: number, y: number) {
  const hit = document.elementFromPoint(x, y);
  return hit !== null && hit.closest("[data-connection]") === null;
}

/** Where the bar sits: under the screen's bar, and the screen beside it still takes clicks. */
function sits(element: HTMLElement) {
  const bar = boxOf(element.querySelector("[data-connection]"));
  const panes = boxOf(element.querySelector("[data-panes]"));
  const under = bar.top >= boxOf(element.querySelector("header")).bottom;
  return { under, side: through(panes.left + 12, bar.top + bar.height / 2) };
}

/**
 * Opens the bar's long words (its line is a button that opens them under it), looks while they are open, and shuts
 * them: whether they opened, and what they said.
 */
async function longWords(bar: HTMLElement, look: () => void) {
  const line = bar.querySelector<HTMLButtonElement>("button[aria-expanded]");
  if (!line) throw new Error("no long words");

  await act(async () => line.click());
  await frames();
  const open = line.getAttribute("aria-expanded") === "true";
  const said = bar.querySelector("[data-connection-text]")?.textContent ?? "";
  look();

  await act(async () => line.click());
  await frames();
  return { open, said };
}

test.each([
  ["phone", 390, 844, false],
  ["desktop", 1280, 800, false],
  ["phone, with the update line", 390, 844, true],
  ["desktop, with the update line", 1280, 800, true],
])(
  "on a %s the bar shows and changes its words with no layout shift; one line, one height, under the screen's bar, its long words a tap away",
  async (_view, width, height, update) => {
    const { element, server, pass, close } = await mount(width, height, update);
    const panes = () => element.querySelector("[data-panes]");
    const bar = () => element.querySelector<HTMLElement>("[data-connection]");
    await expect.poll(panes).not.toBeNull();
    await expect
      .poll(() => element.querySelector("[data-update]") !== null, { timeout: 10_000 })
      .toBe(update);
    await frames();
    const top = boxOf(panes()).top;
    const shift = shifts();
    const heights: number[] = [];
    const tops: number[] = [];
    const look = () => {
      heights.push(Math.round(boxOf(bar()).height));
      tops.push(boxOf(panes()).top);
    };

    // offline: the bar shows, over the screen, under its bar (and under the update line); beside it, the screen
    // takes its clicks
    window.dispatchEvent(new Event("offline"));
    await pass(2_000);
    await expect.poll(() => bar()?.dataset.connection).toBe("offline");
    const { under, side } = sits(element);
    look();

    // the server goes too: its words change to reconnecting, longer
    await server.close();
    window.dispatchEvent(new Event("online"));
    await pass(0);
    await pass(2_000);
    await expect.poll(() => bar()?.dataset.connection).toBe("reconnecting");
    look();

    // its long words open under its line, over the screen: the screen does not move
    const { open, said } = await longWords(bar() ?? document.body, () =>
      tops.push(boxOf(panes()).top),
    );

    // off line again: shorter words
    window.dispatchEvent(new Event("offline"));
    await pass(2_000);
    await expect.poll(() => bar()?.dataset.connection).toBe("offline");
    look();
    shift.stop();

    console.info("bar-shift", JSON.stringify({ total: shift.seen.total, heights, top, tops }));
    expect({
      shift: shift.seen.total < 0.001,
      still: tops.every((at) => at === top),
      height: new Set(heights).size === 1,
      line: heights.every((one) => one <= 40),
      under,
      side,
      open,
      said: said.includes("Next server check at"),
    }).toEqual({
      shift: true,
      still: true,
      height: true,
      line: true,
      under: true,
      side: true,
      open: true,
      said: true,
    });

    window.dispatchEvent(new Event("online"));
    await close();
  },
);

/** The page as a hidden tab has it, or shown again; the browser says so with an event. */
const showPage = (state: "hidden" | "visible") => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
};

// The human may let a lead take pictures of the tab (APP_LEAD_PICTURES): then each one says so in the tab.
test.each([
  ["phone", 390, 844],
  ["desktop", 1280, 800],
])(
  "on a %s a note says that a lead took a picture; it is over the page, moves nothing, goes by itself, and is in no picture",
  async (_view, width, height) => {
    // a machine with no network must not add the bar's own "Offline" to what this test hears and measures
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const { element, tab, pass, close } = await mount(width, height, false);
    const panes = () => element.querySelector("[data-panes]");
    const note = () => element.querySelector<HTMLElement>("[data-lead-note]");
    const heard = () =>
      [...element.querySelectorAll("[role='status']")].map((one) => one.textContent).join("");
    const picture = () => act(async () => tab.run(pictureOf, { input: { filter: "" } }));
    await expect.poll(panes).not.toBeNull();
    await frames();
    const before = boxOf(panes());
    const shift = shifts();
    expect(note()).toBeNull();

    await picture();
    await frames();
    const said = "A lead took a picture of this tab";
    expect([note()?.textContent, heard()]).toEqual([said, said]);
    const box = boxOf(note());
    expect(box.height).toBe(32);
    expect(box.top).toBeGreaterThanOrEqual(boxOf(element.querySelector("header")).bottom);
    // a tap goes through it to the page
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    expect(panes()?.contains(hit)).toBe(true);

    // the next picture, taken while it shows, does not have it, and keeps it up for its whole time again
    await pass(4_000);
    await picture();
    const copied = JSON.stringify(drawNow.lines);
    expect(copied).toContain("The chat, read on the screen.");
    expect(copied).not.toContain("took a picture");
    expect(copied).not.toContain("data-lead-note");
    await pass(4_000);
    expect(note()?.textContent).toBe(said);
    await pass(2_100);
    expect([note(), heard()]).toEqual([null, ""]);

    // a hidden tab keeps its note until it was seen
    showPage("hidden");
    await picture();
    await pass(60_000);
    expect(note()?.textContent).toBe(said);
    showPage("visible");
    await pass(5_000);
    expect(note()?.textContent).toBe(said);
    await pass(1_100);
    expect(note()).toBeNull();

    // no picture was taken: no note
    await act(async () => tab.run(pictureOf, { input: { filter: "#nothing-here" } }));
    await frames();
    expect(note()).toBeNull();
    shift.stop();
    expect(shift.seen.total).toBe(0);
    expect(boxOf(panes())).toEqual(before);
    Reflect.deleteProperty(document, "visibilityState");
    await close();
    online.mockRestore();
  },
);
