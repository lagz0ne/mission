import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { boardApi, missions, type Mission } from "@/board/contract";
import { type MenuOrder, menus, order } from "@/board/order";
import { MissionChat } from "@/chats/mission-chat";
import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";
import { menuKey } from "@/shell/state";
import { terms } from "@/terms/contract";

import "@/style.css";

import { noFirst } from "./first-doer";
import { fakeLink, serverSide } from "./paseo-side";

// A line's held menu (row-menu.tsx) is not start code: its chunk is held here until a test lets it come, as a slow
// network or a loaded box has it come late (mission/bugee, b-menu-flip).
const rowMenu = vi.hoisted(() => Promise.withResolvers<void>());

vi.mock("@/board/row-menu", async (actual) => {
  await rowMenu.promise;
  return actual();
});

// The desktop menu holds still when the link comes back (the sweep, run 28, desktop, online-recover: 0.018). The tab
// was reloaded offline: the worker's shell drew it from the page's first data, the missions in it, but not the menu's
// order, so the menu drew them newest first; back online the kept order came in and the rows moved to it, 130 and 260
// px, and two came in from nothing. Six missions in two projects; the kept order is not the newest first.

/** A mission of `project`, last changed `hours` before noon. */
const mission = (project: string, slug: string, hours: number): Mission => ({
  project,
  slug,
  legs: [{ leg: "build", state: "now", text: "build text", since: "2026-12-11T10:00:00Z" }],
  state: "now",
  last: new Date(Date.parse("2026-12-11T12:00:00Z") - hours * 3_600_000).toISOString(),
  focus: { leg: "build", text: "building", more: 0 },
});

const six = [
  mission("alpha", "a1", 1),
  mission("alpha", "a2", 2),
  mission("alpha", "a3", 3),
  mission("beta", "b1", 4),
  mission("beta", "b2", 5),
  mission("beta", "b3", 6),
];

/** The order the server keeps: beta first, each project's oldest first (newest first reads the other way round). */
const kept: MenuOrder = {
  projects: ["beta", "alpha"],
  missions: { alpha: ["a3", "a2", "a1"], beta: ["b3", "b2", "b1"] },
};

/** The menu's rows as the kept order puts them. */
const keptRows = ["beta/b3", "beta/b2", "beta/b1", "alpha/a3", "alpha/a2", "alpha/a1"];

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

/** The board's calls a mission's screen makes: no page, no worktrees; the others are not asked here. */
const api = board.api({
  implement: {
    "board.read": operation({
      label: "test.menuBack.read",
      input: boardApi["board.read"].input,
      run: () => ({ projects: [], asks: [] }),
    }),
    "mission.read": operation({
      label: "test.menuBack.detail",
      input: boardApi["mission.read"].input,
      run: () => ({ kind: "missing" }) as const,
    }),
    "question.stands": operation({
      label: "test.screen.stands",
      input: boardApi["question.stands"].input,
      run: () => ({ kind: "stands" }) as const,
    }),
    "ask.answer": operation({
      label: "test.menuBack.answer",
      input: boardApi["ask.answer"].input,
      run: () => ({ kind: "noted" }) as const,
    }),
    ...noFirst,
    "doer.run": operation({
      label: "test.menuback.doer",
      input: boardApi["doer.run"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "mission.run": operation({
      label: "test.menuBack.run",
      input: boardApi["mission.run"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "projects.read": operation({
      label: "test.menuBack.projects",
      input: boardApi["projects.read"].input,
      run: () => ({ projects: [], parent: "" }),
    }),
    "project.add": operation({
      label: "test.menuBack.addProject",
      input: boardApi["project.add"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "mission.page": operation({
      label: "test.menuBack.page",
      input: boardApi["mission.page"].input,
      run: (_, { input }) =>
        ({
          page: "",
          path: `docs/missions/${input.slug}.md`,
          worktree: "off",
          branch: "",
        }) as const,
    }),
  },
});

/** A server with the six missions and the kept order, up. */
const serverOf = async () => {
  const side = serverSide(fakeLink([]).link);
  const server = await createScope({
    capsules: [
      exits({ store: localStorage }),
      board.live({ serve: true }),
      api,
      ...side.capsules,
      memory.server({ services: [board.live, board.api, ...side.services] }),
    ],
    presets: side.presets,
  }).ready;

  const write = server.controller(missions);
  for (const one of six) write.set(one);
  server.controller(order).set(kept);

  return server;
};

/**
 * A tab at 1440 x 900, the menu open beside a mission's chat, its link on whichever server is up. `first`: it starts
 * from the page's first data with the server down, as a reload offline does (cmds/browser.tsx); else from the server.
 */
const open = async (first: boolean) => {
  await browser.viewport(1440, 900);
  localStorage.setItem(menuKey, "open");
  const at = { server: await serverOf() };
  if (first) await at.server.close();
  const peer = new Proxy(at.server, {
    get: (_, key) => {
      const value: unknown = Reflect.get(at.server, key);
      return typeof value === "function" ? value.bind(at.server) : value;
    },
  });

  const backend = paseo({ store: localStorage, go: () => undefined });
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer }),
      board.live({
        read: memory.client,
        initial: first ? { missions: [{ read: "where", part: {}, members: six }] } : {},
      }),
      board.api({ remote: memory.client }),
      bridge.live({
        read: memory.client,
        initial: first ? { agents: [{ read: "where", part: {}, members: [] }], reach: "on" } : {},
      }),
      bridge.api({ remote: memory.client }),
      // the order in the first data too, as the app's tab (cmds/browser.tsx)
      menus.live({ read: memory.client, initial: first ? { order: kept } : {} }),
      menus.api({ remote: memory.client }),
      terms.live({ read: memory.client }),
      terms.api({ remote: memory.client }),
      shell({ store: localStorage }),
      backend,
    ],
    presets: [preset(backend.daemon, async () => daemon)],
  }).ready;

  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/m/$project/$slug",
        component: () => <MissionChat project="alpha" slug="a1" />,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/m/alpha/a1"] }),
  });
  const host = document.createElement("div");
  host.className = "flex flex-col";
  host.style.cssText = "position:fixed;inset:0";
  document.body.append(host);
  const page = createRoot(host);
  await act(async () =>
    page.render(
      <ScopeProvider scope={tab}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;

    await act(async () => page.unmount());
    host.remove();
    localStorage.removeItem(menuKey);
    await tab.close();
    await at.server.close();
  };
  onTestFinished(close);

  const status = tab.resolve(board.live.status(board.live.missions.where({})));
  return {
    host,
    close,
    /** The board's part on the tab: `ready`, `fault` while the link is down. */
    state: () => status.get()?.status,
    /** The server goes, as a deploy or a phone asleep. */
    cut: () => at.server.close(),
    /** A server is up again where the old one was: the tab's link reaches it as it tries again. */
    back: async () => {
      at.server = await serverOf();
    },
  };
};

/** The menu's rows, in the order they show. */
const rowsOf = (host: HTMLElement) =>
  [...host.querySelectorAll("[aria-label='Missions menu'] li[data-mission]")].map(
    (one) => one.getAttribute("data-mission") ?? "",
  );

/** A move a person can see: over half a pixel. */
const VISIBLE = 0.5;

/** Where each row and each project's mark is, by its name. */
const placesIn = (host: HTMLElement) =>
  new Map(
    [
      ...host.querySelectorAll(
        "[aria-label='Missions menu'] :is(li[data-mission], [data-chat-dot])",
      ),
    ].map((one, at) => [
      one.getAttribute("data-mission") ?? "mark " + at,
      one.getBoundingClientRect(),
    ]),
  );

/**
 * Watches the menu from now on: each order of its rows a frame showed, each row taken out of it, the layout shift of
 * its nodes, and each row or project's mark a frame showed at another place (Chrome counts no shift under 3 px).
 * `stop` gives what it saw.
 */
const watchMenu = (host: HTMLElement) => {
  const first = placesIn(host);
  const moved = new Set<string>();
  // each row once: a row's line drawn again fades its old one out where it was (menu-groups.tsx, auto-animate)
  const placesOf = () => [...new Set(rowsOf(host))].join(" ");
  const orders: string[] = [placesOf()];
  const gone: string[] = [];
  const shifts: { value: number; nodes: string[] }[] = [];
  const menu = host.querySelector("[aria-label='Missions menu']") ?? host;

  const keep = (entries: PerformanceEntryList) => {
    for (const one of entries) {
      const sources: unknown = Reflect.get(one, "sources");
      const nodes = (Array.isArray(sources) ? sources : [])
        .map((source: unknown) => Reflect.get(Object(source), "node"))
        .filter((node: unknown): node is Element => node instanceof Element && menu.contains(node))
        .map(
          (node) => node.closest("[data-mission]")?.getAttribute("data-mission") ?? node.tagName,
        );
      if (nodes.length > 0) shifts.push({ value: Number(Reflect.get(one, "value")), nodes });
    }
  };
  const shift = new PerformanceObserver((list) => keep(list.getEntries()));
  shift.observe({ type: "layout-shift" });

  const removed = new MutationObserver((changes) => {
    for (const change of changes) {
      for (const node of change.removedNodes) {
        if (!(node instanceof Element)) continue;
        const rows = node.matches("li[data-mission]")
          ? [node]
          : [...node.querySelectorAll("li[data-mission]")];
        gone.push(...rows.map((one) => one.getAttribute("data-mission") ?? ""));
      }
    }
  });
  removed.observe(menu, { childList: true, subtree: true });

  const live = { on: true };
  const look = () => {
    if (!live.on) return;
    const now = placesOf();
    if (orders.at(-1) !== now) orders.push(now);
    for (const [name, at] of placesIn(host)) {
      const was = first.get(name);
      if (was && Math.hypot(at.x - was.x, at.y - was.y) > VISIBLE) moved.add(name);
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);

  return () => {
    live.on = false;
    keep(shift.takeRecords());
    shift.disconnect();
    removed.disconnect();

    const total = shifts.reduce((sum, one) => sum + one.value, 0);
    return { orders, gone, shifts, total, moved: [...moved] };
  };
};

/** The Project chats' marks beside the projects' names, by state: they come after the missions. */
const marksOf = (host: HTMLElement) =>
  [...host.querySelectorAll("[data-chat-dot]")].map((one) => one.getAttribute("data-chat-dot"));

/** Two frames: what a change drew has been laid out and painted. */
const frames = async () => {
  await new Promise((done) => requestAnimationFrame(() => done(undefined)));
  await new Promise((done) => requestAnimationFrame(() => done(undefined)));
};

test("reloaded offline, the desktop menu draws its rows in the kept order, and they hold still as the link comes back", async () => {
  const tab = await open(true);
  await expect.poll(() => rowsOf(tab.host).length, { timeout: 10_000 }).toBe(6);
  await expect.poll(tab.state, { timeout: 10_000 }).toBe("fault");
  await frames();
  const offline = rowsOf(tab.host);
  // the menu has measured its rows (auto-animate, after its 180 ms)
  await new Promise((done) => setTimeout(done, 600));

  const stop = watchMenu(tab.host);
  await tab.back();
  // the held menu's chunk comes in as the link does (under load it came late: a row's old line, fading out, was put
  // back before the first row, so b1 showed above b3)
  rowMenu.resolve();
  await expect.poll(tab.state, { timeout: 15_000 }).toBe("ready");
  // the kept order, on the tab
  await expect.poll(() => rowsOf(tab.host), { timeout: 5_000 }).toEqual(keptRows);
  // each project's mark goes from not known to idle, in its place
  await expect.poll(() => marksOf(tab.host), { timeout: 5_000 }).toEqual(["idle", "idle"]);
  await frames();
  await frames();
  const seen = stop();

  // no row is drawn again, moves or leaves the order, and nothing shifts
  console.info("menu-back offline-reload", JSON.stringify({ offline, ...seen }));
  const { orders, gone, moved, total: shift } = seen;
  expect({ offline, orders, gone, moved, shift }).toEqual({
    offline: keptRows,
    orders: [keptRows.join(" ")],
    gone: [],
    moved: [],
    shift: 0,
  });
  await tab.close();
});

test("the desktop menu keeps its rows, in place, through a link fault and the reconnect", async () => {
  rowMenu.resolve();
  const tab = await open(false);
  await expect.poll(() => rowsOf(tab.host), { timeout: 10_000 }).toEqual(keptRows);
  await expect.poll(tab.state).toBe("ready");
  await expect.poll(() => marksOf(tab.host), { timeout: 5_000 }).toEqual(["idle", "idle"]);
  // the menu has opened: its pane scales in as it comes
  await Promise.all(document.getAnimations().map((one) => one.finished));
  await frames();

  const stop = watchMenu(tab.host);
  await tab.cut();
  await expect.poll(tab.state, { timeout: 10_000 }).toBe("fault");
  await frames();
  expect(rowsOf(tab.host)).toEqual(keptRows);

  await tab.back();
  await expect.poll(tab.state, { timeout: 15_000 }).toBe("ready");
  await expect.poll(() => marksOf(tab.host), { timeout: 5_000 }).toEqual(["idle", "idle"]);
  await frames();
  await frames();
  const seen = stop();

  console.info("menu-back fault", JSON.stringify(seen));
  expect({
    rows: rowsOf(tab.host),
    orders: seen.orders.length,
    gone: seen.gone,
    moved: seen.moved,
    shift: seen.total,
  }).toEqual({
    rows: keptRows,
    orders: 1,
    gone: [],
    moved: [],
    shift: 0,
  });
  await tab.close();
});
