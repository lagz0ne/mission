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
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";
import { builds } from "@/shell/build";
import { connection } from "@/shell/connection";
import { Frame } from "@/shell/frame";

import "@/style.css";
import { leg, mission, openMission } from "./mission-screen";
import { fakeLink, joined } from "./paseo-side";

const probes = capsule({
  label: "test.menuCurrent",
  exports: { ask: operation({ label: "test.menuCurrent.ask", run: async () => "ok" as const }) },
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

// b-menu-current (the human, 12-22): "when we are in the mission view, the current sidebar menu is not selected. Make sure
// it works that way and also make sure others to match." On a mission's page the rail's Missions shows selected, and so
// does the open mission's row in the menu; every other place of the rail shows selected the same way on its pages.

const pages = [
  "/", "/m/$project/$slug", "/asks", "/chats", "/agents", "/agents/$agent", "/queue", "/terminals", "/accounts", "/accounts/$login", "/harnesses", "/harnesses/$id", "/settings",
  "/settings/plugins/$plugin/$screen", "/hosts/$server", "/hosts/$server/a/$agent", "/workspaces/$space/file", "/workspaces/$space/terminals",
] as const;

async function open(path: string) {
  await page.viewport(1280, 800);

  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fakeLink([], false).link, {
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

  const root = createRootRoute({ component: () => <Frame><Outlet /></Frame> });
  const routes = pages.map((one) => createRoute({ getParentRoute: () => root, path: one, component: () => <div className="flex-1">{one}</div> }));
  const router = createRouter({ routeTree: root.addChildren(routes), history: createMemoryHistory({ initialEntries: [path] }) });

  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0";
  document.body.append(host);

  const view = createRoot(host);
  await act(async () => view.render(<ScopeProvider scope={live}><RouterProvider router={router} /></ScopeProvider>));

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

/** the theme's accent, as the page draws it */
function accent() {
  const probe = document.createElement("div");
  probe.className = "bg-accent";
  document.body.append(probe);

  const color = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return color;
}

const places = ["Missions", "Chats", "Queue", "Terminals", "Accounts", "Harnesses", "Settings"];

test("the rail shows the place of the page selected, one at a time, in the theme's accent: a mission's page is Missions", async () => {
  const { host, router, close } = await open("/m/mission/app");
  try {
    const rail = host.querySelector<HTMLElement>("nav[aria-label='Places']");
    if (!rail) throw new Error("no rail");

    const items = places.map((name) => {
      const one = rail.querySelector<HTMLElement>(`[aria-label='${name}']`);
      if (!one) throw new Error("no " + name + " in the rail");
      return one;
    });

    // the phone dock, in the same frame: the same place, its own look
    const dock = places.map((name) => {
      const one = host.querySelector<HTMLElement>(`footer[data-phone-dock] [aria-label='${name}']`);
      if (!one) throw new Error("no " + name + " in the dock");
      return one;
    });
    const docked = () => dock.filter((one) => one.getAttribute("aria-current") === "page").map((one) => one.getAttribute("aria-label"));
    const shown = () => items.filter((one) => one.getAttribute("aria-current") === "page").map((one) => one.getAttribute("aria-label"));
    const filled = () => items.filter((one) => getComputedStyle(one).backgroundColor === accent()).map((one) => one.getAttribute("aria-label"));

    for (const [path, place] of [
      // the human, 12-22 06:1x: "If I'm on the mission view (wherever I'm), I'll want the mission icon to be selected":
      // a mission's page with a panel open (its brief, a file, the doer's chat) is the same route, so the same place
      ["/m/mission/app", "Missions"], ["/m/mission/web#brief", "Missions"], ["/m/create/gym?file=README.md", "Missions"], ["/", "Missions"], ["/asks", "Missions"], ["/queue", "Queue"], ["/chats", "Chats"], ["/agents", "Chats"],
      ["/terminals", "Terminals"], ["/accounts", "Accounts"], ["/accounts/k1", "Accounts"], ["/harnesses", "Harnesses"], ["/harnesses/claude", "Harnesses"], ["/settings", "Settings"], ["/hosts/s1", "Settings"],
      // under a place: its place; an agent's chat on a host is Chats; a workspace's terminals are Terminals, a file
      // opened full from a mission's chat is Missions
      ["/agents/a1", "Chats"], ["/settings/plugins/p/s", "Settings"], ["/hosts/s1/a/a1", "Chats"],
      ["/workspaces/w1/terminals", "Terminals"], ["/workspaces/w1/file", "Missions"],
    ] as const) {
      await act(async () => router.history.push(path));
      await expect.poll(() => router.state.location.pathname).toBe(path.split(/[?#]/)[0]);
      await expect.poll(shown, { timeout: 3000 }).toEqual([place]);
      expect(filled(), path).toEqual([place]);
      expect(docked(), path).toEqual([place]);
    }
  } finally {
    await close();
  }
});

test("on a mission's page the open mission's row in the menu shows selected in the theme's accent, the others do not", async () => {
  await page.viewport(1280, 800);
  const { element, close } = await openMission("/m/mission/app", {
    missions: [mission("app", [leg("build", "now")]), mission("web", [leg("build", "now")])],
    leads: { app: "idle", web: "idle" },
    timelines: { "lead-app": [], "lead-web": [] },
    fill: true,
  });
  try {
    const row = (slug: string) => element.querySelector<HTMLElement>(`li[data-mission='mission/${slug}']`);
    await expect.poll(() => row("app")?.querySelector("a[aria-current='page']") ?? null).not.toBeNull();
    expect(getComputedStyle(row("app") ?? document.body).backgroundColor).toBe(accent());
    expect(getComputedStyle(row("web") ?? document.body).backgroundColor).not.toBe(accent());
  } finally {
    await close();
    await page.viewport(1024, 768);
  }
});
