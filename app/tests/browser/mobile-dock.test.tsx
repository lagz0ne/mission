import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { capsule, operation } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { routeTree } from "@/routes";
import { shell } from "@/shell";
import { builds } from "@/shell/build";
import { connection } from "@/shell/connection";
import { Frame } from "@/shell/frame";

import "@/style.css";
import { leg, mission, openMission } from "./mission-screen";
import { fakeLink, joining } from "./paseo-side";

const probes = capsule({
  label: "test.dock",
  exports: { ask: operation({ label: "test.dock.ask", run: async () => "ok" as const }) },
});

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("unexpected subscription");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

const paths = [
  "/",
  "/chats",
  "/asks",
  "/terminals",
  "/accounts",
  "/harnesses",
  "/settings",
] as const;

async function frameScope() {
  const backend = paseo({ store: localStorage, go: () => undefined });
  return joining(fakeLink([], false).link, {
    first: () => exits({ store: localStorage }),
    capsules: [
      board.live({ serve: true }),
      board.api({ remote: memory.client }),
      builds.live({ serve: true }),
      shell({ store: localStorage }),
      backend,
      probes(),
      connection({ probe: probes.ask }),
    ],
    presets: [preset(backend.daemon, async () => daemon)],
  });
}

async function open() {
  await page.viewport(320, 680);
  const { live } = await frameScope();
  const root = createRootRoute({
    component: () => (
      <Frame>
        <Outlet />
      </Frame>
    ),
  });
  const routes = paths.map((path) =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: () => (
        <>
          <div className="flex-1">{path}</div>
          <form data-composer>
            <textarea aria-label="Message" />
          </form>
        </>
      ),
    }),
  );
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ["/chats"] }),
  });

  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0";
  document.body.append(host);
  const view = createRoot(host);

  await act(async () =>
    view.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );

  return {
    host,
    router,
    close: async () => {
      await act(async () => view.unmount());
      host.remove();
      await live.close();
      await page.viewport(1024, 768);
    },
  };
}

function footer(host: HTMLElement) {
  const dock = host.querySelector<HTMLElement>("footer[aria-label='Places']");
  if (!dock) throw new Error("Missing phone dock");
  return dock;
}

function checkScroll(pane: HTMLElement | null, distance: number) {
  if (!pane) throw new Error("missing scroll pane");
  const style = getComputedStyle(pane);
  expect(style.overflowY).toBe("auto");
  expect(style.overscrollBehaviorY).toBe("none");
  expect(style.overscrollBehaviorX).toBe("auto");
  expect(pane.scrollHeight).toBe(pane.clientHeight);

  // Give each real pane another screen of content. Chat scrolls up from the bottom.
  const extra = document.createElement("div");
  extra.style.minHeight = "150vh";
  pane.append(extra);
  pane.scrollTop = distance;
  expect(pane.scrollTop).toBe(distance);
}

test("short mission lists and chats resist vertical bounce and long ones still scroll", async () => {
  await page.viewport(390, 820);
  const { element, close } = await openMission("/m/mission/app", {
    missions: [mission("app", [leg("build", "now")])],
    leads: { app: "idle" },
    timelines: { "lead-app": [] },
    fill: true,
  });
  try {
    const chat = () => element.querySelector<HTMLElement>("[data-scroller]");
    await expect.poll(chat).not.toBeNull();
    expect(getComputedStyle(document.documentElement).overscrollBehaviorY).toBe("none");
    checkScroll(element.querySelector("[data-panes] nav > .overflow-y-auto"), 80);
    checkScroll(chat(), -80);
  } finally {
    await close();
    await page.viewport(1024, 768);
  }
});

test("one phone dock survives screen changes, shows the current place and fits seven icon-only tap targets at 320px", async () => {
  const { host, router, close } = await open();
  try {
    const dock = footer(host);
    const links = [...dock.querySelectorAll("a")];
    expect(links.map((a) => a.pathname)).toEqual(paths);
    expect(links.map((a) => a.getAttribute("aria-label"))).toEqual([
      "Missions",
      "Chats",
      "Asks",
      "Terminals",
      "Accounts",
      "Harnesses",
      "Settings",
    ]);
    expect(dock.innerText.trim()).toBe("");
    const icons = [...dock.querySelectorAll('svg[aria-hidden="true"]')];
    expect(new Set(icons.map((icon) => icon.innerHTML)).size).toBe(7);

    for (const icon of icons) {
      expect(icon.getBoundingClientRect().width).toBe(20);
      expect(getComputedStyle(icon).strokeWidth).toBe("1.5px");
    }

    for (const a of links) {
      expect(a.clientWidth).toBeGreaterThanOrEqual(44);
      expect(a.clientHeight).toBeGreaterThanOrEqual(44);
      expect(a.scrollWidth).toBeLessThanOrEqual(a.clientWidth);

      await act(async () => a.click());
      await expect.poll(() => router.state.location.pathname).toBe(a.pathname);
      expect(footer(host)).toBe(dock);
      expect([...dock.querySelectorAll("[aria-current='page']")]).toEqual([a]);

      const marked = links.filter(
        (link) => getComputedStyle(link, "::after").backgroundColor !== "rgba(0, 0, 0, 0)",
      );
      expect(marked).toEqual([a]);
    }

    expect(dock.getBoundingClientRect().bottom).toBe(680);
    await page.viewport(1024, 768);
    expect(dock.clientHeight).toBe(0);
  } finally {
    await close();
  }
});

test("the composer stays put until the keyboard covers the dock and then tracks its edge in both directions", async () => {
  const { host, close } = await open();
  try {
    const dock = footer(host);
    const box = host.querySelector("form");
    if (!box) throw new Error("no composer");

    const edge = () => box.getBoundingClientRect().bottom;
    const before = dock.getBoundingClientRect().top;
    expect(edge()).toBe(before);

    const field = box.querySelector("textarea");
    field?.focus();
    expect(edge()).toBe(before);

    // --app-h is the visual viewport, set by cmds/browser.tsx even when the layout viewport stays large.
    for (const height of [660, 640, 590, 370, 540, 620, 650, 680]) {
      host.style.setProperty("--app-h", height + "px");
      await expect.poll(edge).toBe(Math.min(before, height));
      expect(dock.clientHeight).toBe(Math.max(0, height - before));
    }

    field?.blur();
    await page.viewport(1024, 768);
    expect(dock.clientHeight).toBe(0);
  } finally {
    await close();
  }
});

test("the desktop rail and the phone dock draw the same icon for each place", async () => {
  const { host, close } = await open();
  try {
    const labels = ["Missions", "Chats", "Asks", "Terminals", "Accounts", "Harnesses", "Settings"];
    const drawn = (scope: Element, label: string) =>
      scope.querySelector("[aria-label='" + label + "'] svg")?.innerHTML ?? "";
    const phone = labels.map((label) => drawn(footer(host), label));
    expect(phone.every((icon) => icon !== "")).toBe(true);

    await page.viewport(1280, 800);
    const rail = host.querySelector("nav[aria-label='Places']");
    if (!rail) throw new Error("Missing desktop rail");
    await expect.poll(() => getComputedStyle(rail).display).not.toBe("none");
    expect(labels.map((label) => drawn(rail, label))).toEqual(phone);
  } finally {
    await close();
  }
});

// Both cold routes share one lazy module. Keep it in flight while two fresh routers mount the real frame.
const screen = vi.hoisted(() => ({
  requested: Promise.withResolvers<void>(),
  release: Promise.withResolvers<void>(),
}));

vi.mock("@/chats/chats-screen", async () => {
  screen.requested.resolve();
  await screen.release.promise;
  return { ChatsScreen: ({ agent }: { agent?: string }) => <div data-loaded={agent ?? "list"} /> };
});

test("cold chat links show navigation before the chat module arrives", async () => {
  const { live, starting } = await frameScope();
  const routers = ["/chats", "/chats/agent-one"].map((path) =>
    createRouter({
      routeTree,
      context: { scope: starting },
      history: createMemoryHistory({ initialEntries: [path] }),
    }),
  );

  const host = document.createElement("div");
  document.body.append(host);
  const view = createRoot(host);

  try {
    await act(async () =>
      view.render(
        <ScopeProvider scope={live}>
          {routers.map((router, i) => (
            <RouterProvider key={i} router={router} />
          ))}
        </ScopeProvider>,
      ),
    );

    await screen.requested.promise;
    await expect.poll(() => host.querySelectorAll("[data-frame]").length).toBe(2);

    for (const width of [390, 1400]) {
      await page.viewport(width, 820);
      const nav = width === 390 ? "[data-phone-dock]" : "nav[aria-label=Places]";
      const links = host.querySelectorAll<HTMLElement>(nav + ' a[href="/chats"]');
      expect(links).toHaveLength(2);
      for (const link of links) expect(link.getBoundingClientRect().width).toBeGreaterThan(0);
    }

    expect(host.querySelector("[data-loaded]")).toBeNull();

    screen.release.resolve();
    await expect.poll(() => host.querySelectorAll("[data-loaded]").length).toBe(2);
    expect(host.querySelector("[data-loaded=agent-one]")).toBeTruthy();
    expect(host.querySelector("[data-loaded=list]")).toBeTruthy();
  } finally {
    screen.release.resolve();
    await act(async () => view.unmount());
    host.remove();
    await live.close();
    await page.viewport(1024, 768);
  }
});
