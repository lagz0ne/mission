import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { boardApi, missions, type Mission } from "@/board/contract";
import { MissionChat } from "@/chats/mission-chat";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";
import { Desk } from "@/shell/keys";
import { Rail } from "@/shell/rail";
import { briefKey, menuKey } from "@/shell/state";

import "@/style.css";

import { noFirst } from "./first-doer";
import { fakeLink, serverSide, tabSide } from "./paseo-side";

// The human (12-15): "when the sidebar is opened, selecting the entry on the mission list should not collapse it".
// Opened by hand, the missions menu stays open when a mission is picked, as a sidebar does in VS Code, Slack and
// Linear: it folds only when the person folds it. Two made-up missions, each with a lead, so the menu would fold by
// itself beside either one's chat.

const mission = (slug: string): Mission => ({
  project: "mission",
  slug,
  legs: [
    { leg: "plan", state: "done", text: "plan text", since: "2026-12-11T10:00:00Z" },
    { leg: "build", state: "now", text: "build text", since: "2026-12-11T10:00:00Z" },
  ],
  state: "now",
  last: "2026-12-11T12:00:00Z",
  focus: { leg: "build", text: "building", more: 0 },
});

const row = (id: string, slug: string) => ({
  agent: {
    id,
    title: `m: mission/${slug}`,
    status: "running",
    provider: "claude",
    workspaceId: "w1",
    cwd: "/repo",
    createdAt: "2026-12-11T10:00:00Z",
    updatedAt: "2026-12-11T12:00:00Z",
    labels: { role: "lead", project: "mission", mission: slug },
  },
  project: { projectName: "mission" },
});

const link = fakeLink(JSON.parse(JSON.stringify([row("lead-1", "app"), row("lead-2", "web")])));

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

/** The board's calls, for the progress a chat shows: no page, no worktrees; the others are not asked here. */
const api = board.api({
  implement: {
    "board.read": operation({
      label: "test.menuStays.read",
      input: boardApi["board.read"].input,
      run: () => ({ projects: [], asks: [] }),
    }),
    "mission.read": operation({
      label: "test.menuStays.detail",
      input: boardApi["mission.read"].input,
      run: () => ({ kind: "missing" }) as const,
    }),
    "question.stands": operation({
      label: "test.screen.stands",
      input: boardApi["question.stands"].input,
      run: () => ({ kind: "stands" }) as const,
    }),
    "ask.answer": operation({
      label: "test.menuStays.answer",
      input: boardApi["ask.answer"].input,
      run: () => ({ kind: "noted" }) as const,
    }),
    ...noFirst,
    "doer.run": operation({
      label: "test.menustays.doer",
      input: boardApi["doer.run"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "mission.run": operation({
      label: "test.menuStays.run",
      input: boardApi["mission.run"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "projects.read": operation({
      label: "test.menuStays.projects",
      input: boardApi["projects.read"].input,
      run: () => ({ projects: [], parent: "" }),
    }),
    "project.add": operation({
      label: "test.menuStays.addProject",
      input: boardApi["project.add"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "mission.page": operation({
      label: "test.menuStays.page",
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

/** A tab on a server with missions app and web, each with a lead, on `path`; the Rail beside, as the app's Frame. */
const open = async (path: string) => {
  // the brief open, as the tab keeps it once opened by hand (slice 3: a first visit finds it folded)
  if (localStorage.getItem(briefKey) === null) localStorage.setItem(briefKey, "open");
  const paseoSide = serverSide(link.link);
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      api,
      ...paseoSide.capsules,
      memory.server({ services: [board.live, board.api, ...paseoSide.services] }),
    ],
    presets: paseoSide.presets,
  }).ready;
  const write = server.controller(missions);
  write.set(mission("app"));
  write.set(mission("web"));

  const backend = paseo({ store: localStorage, go: () => undefined });
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      board.api({ remote: memory.client }),
      ...tabSide(),
      shell({ store: localStorage }),
      backend,
    ],
    presets: [preset(backend.daemon, async () => daemon)],
  }).ready;

  const root = createRootRoute({
    component: () => (
      <Desk>
        <div className="group/frame flex h-dvh">
          <Rail />
          <main className="flex min-w-0 flex-1 flex-col">
            <Outlet />
          </main>
        </div>
      </Desk>
    ),
  });
  const chat = createRoute({
    getParentRoute: () => root,
    path: "/m/$project/$slug",
    // shown, as the app's route has it (src/routes.tsx): the recents, and another mission shuts the menu over the chat
    onEnter: ({ params, pathname }) =>
      void tab.run(shell.showMission, { input: { ...params, path: pathname } }),
    onStay: ({ params, pathname }) =>
      void tab.run(shell.showMission, { input: { ...params, path: pathname } }),
    component: () => <MissionChat {...chat.useParams()} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([chat]),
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

  // shut once, by the test or at its end (a failed test leaves no page behind to answer the next one's keys)
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;

    page.unmount();
    element.remove();
    await tab.close();
    await server.close();
  };
  onTestFinished(close);

  return { element, router, close };
};

/** Whether a node shows (not display: none). */
const shows = (node: Element | null | undefined) =>
  node ? getComputedStyle(node).display !== "none" : false;

/** A key pressed on the page (src/shell/keys.tsx). */
const press = (key: string, more: KeyboardEventInit = {}) =>
  act(async () => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more });
    document.body.dispatchEvent(event);
  });

/** The next mission by its key (Alt+Down), or the one before (Alt+Up) at the end of the menu's order. */
const step = async (router: { state: { location: { pathname: string } } }) => {
  const from = router.state.location.pathname;
  await press("ArrowDown", { altKey: true });
  if (router.state.location.pathname === from) await press("ArrowUp", { altKey: true });
  await expect.poll(() => router.state.location.pathname).not.toBe(from);
};

/** What a test reads on a tab's page: the menu, its fold, the Rail's toggle, a mission's line, the panes' widths. */
const parts = (element: HTMLElement) => ({
  menu: () => element.querySelector("[aria-label='Missions menu']"),
  fold: () => element.querySelector("[aria-label='Missions menu']")?.getAttribute("data-fold"),
  chat: () => element.querySelector("[data-chat-pane]"),
  toggle: () =>
    element.querySelector<HTMLElement>("nav[aria-label='Places'] [aria-label='Missions']"),
  line: (slug: string) =>
    element.querySelector<HTMLElement>(
      `[aria-label='Missions menu'] li[data-mission='mission/${slug}'] a`,
    ),
  here: (slug: string) => element.querySelector(`[data-admin='mission/${slug}']`),
  width: (selector: string) => element.querySelector(selector)?.getBoundingClientRect().width ?? 0,
  place: () => {
    const menu = element.querySelector("[aria-label='Missions menu']");
    return menu ? getComputedStyle(menu).position : "";
  },
});

test("opened by hand, the missions menu stays open when a mission is picked and over a reload; folded by hand, a pick keeps it folded", async () => {
  localStorage.removeItem(menuKey);
  await browser.viewport(1440, 900);
  const first = await open("/m/mission/app");
  const one = parts(first.element);

  // a lead's chat and its brief: the menu folds by itself
  await expect.poll(() => shows(one.chat()), { timeout: 10_000 }).toBe(true);
  await expect.poll(() => shows(one.menu())).toBe(false);

  // the Rail's toggle opens it: a column, the chat and its brief still side by side beside it, none squeezed
  await act(async () => one.toggle()?.click());
  await expect.poll(() => shows(one.menu())).toBe(true);
  expect(one.fold()).toBe("open");
  expect(one.width("[aria-label='Missions menu']")).toBe(320);
  expect(one.width("[data-chat-pane]")).toBe(1440 - 48 - 320 - 448);
  expect(one.width("[data-brief-pane]")).toBe(448);

  // a pick of another mission's line: that mission is on screen, the menu still shows
  await act(async () => one.line("web")?.click());
  await expect.poll(() => first.router.state.location.pathname).toBe("/m/mission/web");
  await expect.poll(() => one.here("web")).not.toBeNull();
  expect(shows(one.menu())).toBe(true);
  expect(one.fold()).toBe("open");

  // 1280 wide, still a column: the chat keeps the room, its brief goes under it (the two do not fit beside it)
  await browser.viewport(1280, 900);
  expect(shows(one.menu())).toBe(true);
  expect(one.width("[data-chat-pane]")).toBe(1280 - 48 - 320);
  await browser.viewport(1440, 900);
  await first.close();

  // a reload keeps it open
  const again = await open("/m/mission/web");
  const two = parts(again.element);
  await expect.poll(() => shows(two.chat()), { timeout: 10_000 }).toBe(true);
  expect(shows(two.menu())).toBe(true);
  expect(two.fold()).toBe("open");

  // the toggle folds it; a pick then keeps it folded
  await act(async () => two.toggle()?.click());
  await expect.poll(() => shows(two.menu())).toBe(false);
  expect(two.fold()).toBe("shut");
  await act(async () => two.line("app")?.click());
  await expect.poll(() => again.router.state.location.pathname).toBe("/m/mission/app");
  expect(shows(two.menu())).toBe(false);
  expect(two.fold()).toBe("shut");

  localStorage.removeItem(menuKey);
  await again.close();
  await browser.viewport(414, 896);
});

test("between md and lg, the menu opened by hand lies over the chat and a pick shuts it; open is kept, so it is a column again from lg, and a reload there shows no overlay", async () => {
  localStorage.removeItem(menuKey);
  await browser.viewport(900, 900);
  const first = await open("/m/mission/app");
  const one = parts(first.element);
  await expect.poll(() => shows(one.chat()), { timeout: 10_000 }).toBe(true);
  expect(shows(one.menu())).toBe(false);

  // the toggle: an overlay over the chat; a pick shuts it, as a drawer does, and the tab keeps open
  await act(async () => one.toggle()?.click());
  await expect.poll(() => shows(one.menu())).toBe(true);
  expect(one.place()).toBe("fixed");
  await act(async () => one.line("web")?.click());
  await expect.poll(() => first.router.state.location.pathname).toBe("/m/mission/web");
  await expect.poll(() => shows(one.menu())).toBe(false);
  expect(one.fold()).toBe("open");
  expect(localStorage.getItem(menuKey)).toBe("open");

  // wider again, in the same tab: the column is back
  await browser.viewport(1440, 900);
  await expect.poll(() => shows(one.menu())).toBe(true);
  expect(one.place()).toBe("relative");
  await first.close();

  // a reload at 900 with open kept: no overlay over the chat at the start; the tab still keeps open
  await browser.viewport(900, 900);
  const again = await open("/m/mission/web");
  const two = parts(again.element);
  await expect.poll(() => shows(two.chat()), { timeout: 10_000 }).toBe(true);
  expect(shows(two.menu())).toBe(false);
  expect(two.fold()).toBe("open");
  expect(localStorage.getItem(menuKey)).toBe("open");
  await browser.viewport(1440, 900);
  await expect.poll(() => shows(two.menu())).toBe(true);

  localStorage.removeItem(menuKey);
  await again.close();
  await browser.viewport(414, 896);
});

test("over the chat only below lg, and only until the mission changes: Ctrl+B and the Rail's toggle at 1440 and at 900; a menu opened wide folds when narrowed", async () => {
  localStorage.removeItem(menuKey);
  await browser.viewport(1440, 900);
  const first = await open("/m/mission/app");
  const one = parts(first.element);
  await expect.poll(() => shows(one.chat()), { timeout: 10_000 }).toBe(true);

  // Ctrl+B wide: a column; narrowed to 900, it folds (no overlay over the chat), open kept
  await press("b", { ctrlKey: true });
  await expect.poll(() => shows(one.menu())).toBe(true);
  await browser.viewport(900, 900);
  await expect.poll(() => shows(one.menu())).toBe(false);
  expect(one.fold()).toBe("open");

  // at 900, from open: Ctrl+B shows it over the chat; again, it folds
  await press("b", { ctrlKey: true });
  await expect.poll(() => shows(one.menu())).toBe(true);
  expect([one.fold(), one.place()]).toEqual(["over", "fixed"]);
  await press("b", { ctrlKey: true });
  await expect.poll(() => shows(one.menu())).toBe(false);
  expect(one.fold()).toBe("shut");

  // over, widened to 1440: a column; Ctrl+B from over folds it; from shut it opens; from open it folds
  await press("b", { ctrlKey: true });
  await expect.poll(() => one.fold()).toBe("over");
  await browser.viewport(1440, 900);
  expect([shows(one.menu()), one.place()]).toEqual([true, "relative"]);
  await press("b", { ctrlKey: true });
  await expect.poll(() => one.fold()).toBe("shut");
  await press("b", { ctrlKey: true });
  await expect.poll(() => one.fold()).toBe("open");
  await press("b", { ctrlKey: true });
  await expect.poll(() => one.fold()).toBe("shut");

  // kept open, at 900: the Rail's toggle shows it over the chat; the next mission by its key shuts it, open kept
  await press("b", { ctrlKey: true });
  await browser.viewport(900, 900);
  await expect.poll(() => shows(one.menu())).toBe(false);
  await act(async () => one.toggle()?.click());
  await expect.poll(() => shows(one.menu())).toBe(true);
  expect([one.fold(), one.place()]).toEqual(["over", "fixed"]);
  await step(first.router);
  await expect.poll(() => shows(one.menu())).toBe(false);
  expect(one.fold()).toBe("open");

  // over again, then back in the tab's history: another mission, it shuts
  await press("b", { ctrlKey: true });
  await expect.poll(() => one.fold()).toBe("over");
  await act(async () => first.router.history.back());
  await expect.poll(() => first.router.state.location.pathname).toBe("/m/mission/app");
  await expect.poll(() => shows(one.menu())).toBe(false);
  expect(one.fold()).toBe("open");
  expect(localStorage.getItem(menuKey)).toBe("open");

  localStorage.removeItem(menuKey);
  await first.close();
  await browser.viewport(414, 896);
});
