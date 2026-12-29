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
import { expect, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { boardApi, missions, type Mission } from "@/board/contract";
import { MissionChat } from "@/chats/mission-chat";
import { Start } from "@/chats/start";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";
import { Desk } from "@/shell/keys";
import { PhonePlaces, Rail } from "@/shell/rail";
import {
  briefKey,
  keepChat,
  lastChatKey,
  menuKey,
  panesKey,
  setActiveDays,
  setMenu,
} from "@/shell/state";

import "@/style.css";

import { noFirst } from "./first-doer";
import { fakeLink, serverSide, tabSide } from "./paseo-side";

const leg = (name: string, state: Mission["legs"][number]["state"], text = `${name} text`) => ({
  leg: name,
  state,
  text,
  since: "2026-12-11T10:00:00Z",
});

const mission = (slug: string, legs: Mission["legs"], last: string, said: string): Mission => ({
  project: "mission",
  slug,
  legs,
  state: legs.find((one) => one.state === "ask")
    ? "ask"
    : legs.find((one) => one.state === "now")
      ? "now"
      : "done",
  last,
  focus: { leg: legs.at(-1)?.leg ?? "", text: said, more: 0 },
});

const row = (id: string, title: string, labels: Record<string, string>) => ({
  agent: {
    id,
    title,
    status: "running",
    provider: "claude",
    workspaceId: "w1",
    cwd: "/repo",
    createdAt: "2026-12-11T10:00:00Z",
    updatedAt: "2026-12-11T12:00:00Z",
    labels,
  },
  project: { projectName: "mission" },
});

// Two agents in Paseo: the lead of mission/app, and one on no mission.
const link = fakeLink(
  JSON.parse(
    JSON.stringify([
      row("lead-1", "m: mission/app", { role: "lead", project: "mission", mission: "app" }),
      row("a1", "Fix the docs", {}),
    ]),
  ),
);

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
      label: "test.chats.read",
      input: boardApi["board.read"].input,
      run: () => ({ projects: [], asks: [] }),
    }),
    "mission.read": operation({
      label: "test.chats.detail",
      input: boardApi["mission.read"].input,
      run: () => ({ kind: "missing" }) as const,
    }),
    "question.stands": operation({
      label: "test.screen.stands",
      input: boardApi["question.stands"].input,
      run: () => ({ kind: "stands" }) as const,
    }),
    "ask.answer": operation({
      label: "test.chats.answer",
      input: boardApi["ask.answer"].input,
      run: () => ({ kind: "noted" }) as const,
    }),
    ...noFirst,
    "doer.run": operation({
      label: "test.chats.doer",
      input: boardApi["doer.run"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "mission.run": operation({
      label: "test.chats.run",
      input: boardApi["mission.run"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "projects.read": operation({
      label: "test.chats.projects",
      input: boardApi["projects.read"].input,
      run: () => ({ projects: [], parent: "" }),
    }),
    "project.add": operation({
      label: "test.chats.addProject",
      input: boardApi["project.add"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "mission.page": operation({
      label: "test.chats.page",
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

/** A tab on a server with three missions and two agents, on `path`; `framed`, the Rail beside, as the app's Frame. */
/** first: the brief as a first visit finds it, folded (slice 3); else open, as the tab keeps it once opened by hand. */
const open = async (path: string, framed = false, first = false) => {
  if (!first && localStorage.getItem(briefKey) === null) localStorage.setItem(briefKey, "open");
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
  write.set(
    mission("old", [leg("plan", "done"), leg("ship", "done")], "2026-12-10T00:00:00Z", "shipped"),
  );
  write.set({
    ...mission(
      "app",
      [leg("plan", "done"), leg("build", "now")],
      "2026-12-11T12:00:00Z",
      "building",
    ),
    landed: [
      {
        at: "2026-12-11T11:00:00Z",
        kind: "ship",
        leg: "plan",
        title: "Deck live",
        text: "901317a live",
        result: "ok",
        proof: "",
      },
    ],
  });
  write.set(
    mission(
      "asks",
      [leg("plan", "done"), leg("logo", "ask", "Which logo? I pick the round one.")],
      "2026-12-11T09:00:00Z",
      "which logo?",
    ),
  );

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
    component: framed
      ? () => (
          <Desk>
            <div data-frame className="group/frame flex h-dvh flex-col">
              <div className="flex min-h-0 flex-1">
                <Rail />
                <main className="flex min-w-0 flex-1 flex-col">
                  <Outlet />
                </main>
              </div>
              <PhonePlaces />
            </div>
          </Desk>
        )
      : undefined,
  });
  const chat = createRoute({
    getParentRoute: () => root,
    path: "/m/$project/$slug",
    component: () => <MissionChat {...chat.useParams()} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: framed ? Start : () => null,
      }),
      chat,
      createRoute({ getParentRoute: () => root, path: "/agents/$agent", component: () => null }),
      createRoute({ getParentRoute: () => root, path: "/agents", component: () => null }),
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
    element,
    router,
    write,
    close: async () => {
      page.unmount();
      element.remove();
      await tab.close();
      await server.close();
    },
  };
};

test("a mission with no lead: what to do with it first, line by line; what waits on you with a box; the road in a line", async () => {
  const { element, close } = await open("/m/mission/asks");
  const brief = () => element.querySelector("[data-brief]");

  // The mission's screen loads lazily: a busy test host takes longer than a second for the first.
  await expect.poll(() => brief()?.textContent, { timeout: 10_000 }).toContain("Which logo?");
  // no lead: what to do with it sits in the brief's dock, under what scrolls: no lead, and one menu (start one; retire)
  const admin = element.querySelector("[data-admin='mission/asks']");
  if (!admin) throw new Error("no admin dock");
  expect(element.querySelector("[data-brief] [data-admin]")).toBeNull();
  expect(admin.querySelector("[data-admin-lead]")?.textContent).toContain("No lead");
  expect([...admin.querySelectorAll("button")].map((one) => one.textContent)).toEqual(["Actions"]);

  // what waits on you first: the ask laid out to skim, and a box that answers it for the next lead
  expect(element.querySelector("[data-ask='logo'] [data-ask-text]")?.textContent).toContain(
    "Which logo?",
  );
  // its leg is marked by the ask's icon, a red ring with a question
  expect(element.querySelector("[data-ask='logo'] [data-leg-icon='ask'] svg")).not.toBeNull();
  expect(element.querySelector("[data-ask='logo'] textarea")?.getAttribute("placeholder")).toBe(
    "Answer, for its next lead",
  );

  // no chat, and nothing of one in the brief: no box to the lead
  expect(element.querySelector("[data-chat-pane]")).toBeNull();
  expect(element.querySelector("[data-brief] textarea[aria-label='Tell the lead']")).toBeNull();

  await close();
});

test("the phone brief: its header holds what to do with the mission, then its content, and progress at its foot", async () => {
  const { element, close } = await open("/m/mission/asks");
  const pane = () => element.querySelector("[data-brief-pane]");

  await expect
    .poll(() => pane()?.querySelector("[data-head]")?.textContent, { timeout: 10_000 })
    .toContain("1 of 2");

  // three parts: the header (pair-phone: what to do with the mission, as the top bar has it wide), what scrolls, the
  // head with progress, shown at the foot; none of them in what scrolls, and no foot of commands left
  const parts = [...(pane()?.children ?? [])];
  const named = (one: Element) =>
    [
      ["data-head", "head"],
      ["data-brief", "brief"],
      ["data-brief-top", "top"],
    ].find(([attribute]) => one.hasAttribute(attribute ?? ""))?.[1] ?? one.tagName.toLowerCase();
  expect(parts.map(named)).toEqual(["top", "head", "brief"]);
  const [top, head, middle] = parts;
  if (!top || !head || !middle) throw new Error("no brief parts");
  expect(middle.querySelector("[data-head], [data-admin]")).toBeNull();
  // what to do with the mission lies over the header row, at its right end
  const admin = (
    element.querySelector("[data-admin='mission/asks']") ?? document.body
  ).getBoundingClientRect();
  const row = top.getBoundingClientRect();
  expect(admin.top).toBeGreaterThanOrEqual(row.top);
  expect(admin.bottom).toBeLessThanOrEqual(row.bottom);

  // docked: only the middle scrolls, the header above it and the progress below it, held at their size
  expect(getComputedStyle(middle).overflowY).toBe("auto");
  expect([getComputedStyle(top).flexShrink, getComputedStyle(head).flexShrink]).toEqual(["0", "0"]);
  expect(top.getBoundingClientRect().top).toBe(pane()?.getBoundingClientRect().top);
  expect(middle.getBoundingClientRect().top).toBe(top.getBoundingClientRect().bottom);
  expect(head.getBoundingClientRect().top).toBe(middle.getBoundingClientRect().bottom);

  await close();
});

test("a mission with a lead opens on its chat; its brief beside it: its line, and its road one line a leg", async () => {
  const { element, close } = await open("/m/mission/app");
  const head = () => element.querySelector("[data-head]")?.textContent;

  await expect.poll(head, { timeout: 10_000 }).toContain("1 of 2");
  // the chat has its own pane, with no line over it; the brief has nothing of it (no lead's line, no box); its foot stops the lead
  expect(element.querySelector("[data-chat-pane]")?.textContent).not.toContain(
    "Chat with the lead",
  );
  expect(element.querySelector("[data-swipe] [aria-label='Back to the missions']")).toBeNull();
  expect(head()).not.toContain("lead-1");
  expect(element.querySelector("[data-brief] textarea")).toBeNull();
  expect(element.querySelector("[data-admin='mission/app'] [data-admin-lead]")).not.toBeNull();

  // nothing blocks: no Blockers; the road in its groups, In progress (the leg that moves now, marked), then Finished
  expect(element.querySelector("[aria-label='Blockers']")).toBeNull();
  const road = element.querySelector("[data-brief] section[aria-label='Road']");
  expect([...(road?.querySelectorAll("h3") ?? [])].map((one) => one.textContent)).toEqual([
    "In progress1",
    "Finished1",
  ]);
  expect(road?.querySelector("[data-group='finished'] [data-leg=plan]")).not.toBeNull();
  const now = road?.querySelector("[data-group='progress'] [data-leg=build]");
  expect(now?.getAttribute("data-state")).toBe("now");
  expect(now?.textContent).toMatch(/^build.*now$/);

  // on a phone it shows the chat first, over its brief; its Brief button slides the chat aside (it rests at the edge)
  // and shows the brief; a tap on the chat at the edge brings it back over it
  const shows = () => [
    element.querySelector("[data-chat-pane]")?.hasAttribute("data-aside") === false,
    element.querySelector("[data-brief-pane]")?.checkVisibility({ visibilityProperty: true }),
  ];
  // (the brief hides after its 200 ms, once the chat covers it)
  await expect.poll(shows).toEqual([true, false]);
  await act(async () =>
    element.querySelector<HTMLElement>("[aria-label='Open the brief']")?.click(),
  );
  await expect.poll(shows).toEqual([false, true]);
  await act(async () => element.querySelector<HTMLElement>("[data-chat-pane]")?.click());
  await expect.poll(shows).toEqual([true, false]);

  await close();
});

test("a mission's brief is no way to the next mission: a swipe left shows the brief, another stays on it", async () => {
  const { element, router, close } = await open("/m/mission/app");
  const rows = () =>
    element.querySelectorAll("[aria-label='Missions menu'] li[data-mission]").length;

  // three missions in the menu, app in the middle: a mission comes after it, yet no swipe goes there, and no dots say so
  await expect.poll(rows, { timeout: 10_000 }).toBe(3);
  expect(element.querySelector("[aria-label='Missions']")).toBeNull();

  // a finger to the left: app has a lead, so its brief beside the chat; again, on the brief, the screen stays
  const strip = element.querySelector("[data-swipe]");
  const screen = strip?.querySelector("[data-chat-pane]");
  if (!(strip instanceof HTMLElement) || !(screen instanceof HTMLElement)) {
    throw new Error("no screen");
  }
  const left = async () => {
    const at = (x: number) =>
      new Touch({ identifier: 1, target: screen, clientX: x, clientY: 300 });
    screen.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [at(370)] }));

    for (const x of [300, 230, 160, 100]) {
      await new Promise((done) => setTimeout(done, 40));
      screen.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [at(x)] }));
    }

    // the other way nothing comes: the screen gives only a quarter of the move
    const moved = strip.style.transform;
    screen.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [] }));
    return moved;
  };
  expect(await left()).toBe("");
  await expect.poll(() => element.querySelector("[data-brief-pane]")?.checkVisibility()).toBe(true);
  await new Promise((done) => setTimeout(done, 400));
  expect(await left()).toBe("translate3d(-67.5px, 0px, 0px)");
  expect(strip.style.transform).toBe("");
  await new Promise((done) => setTimeout(done, 400));
  expect(router.state.location.pathname).toBe("/m/mission/app");

  await close();
});

test("a swipe back from a mission's chat opens the missions menu under it, live; a tap on the chat comes back", async () => {
  const { element, router, close } = await open("/m/mission/app");
  await expect.poll(() => element.querySelector("[data-chat-pane]")?.checkVisibility()).toBe(true);
  const strip = element.querySelector("[data-swipe]");
  const menu = element.querySelector("[aria-label='Missions menu'][data-under]");
  if (!(strip instanceof HTMLElement) || !menu) throw new Error("no menu");

  // the menu is drawn under the chat all along, each line the mission's whole line, to its screen
  const rows = () =>
    [...menu.querySelectorAll("li[data-mission]")].map((one) => one.getAttribute("data-mission"));
  await expect.poll(rows).toEqual(["mission/app", "mission/asks", "mission/old"]);
  const old = menu.querySelector("[data-mission='mission/old'] a");
  const screen = strip.querySelector("[data-chat-pane]");
  if (!(old instanceof HTMLAnchorElement) || !(screen instanceof HTMLElement)) {
    throw new Error("no line or title");
  }
  expect(old.getAttribute("href")).toBe("/m/mission/old");
  expect(old.className).toContain("after:inset-0");

  // a finger to the right from the chat: the chat stops at the right edge over the menu, the mission stays open
  const swipeTo = async (from: number, to: number) => {
    const at = (x: number) =>
      new Touch({ identifier: 1, target: screen, clientX: x, clientY: 300 });
    screen.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [at(from)] }));
    for (const step of [1, 2, 3, 4]) {
      await new Promise((done) => setTimeout(done, 40));
      const x = from + ((to - from) * step) / 4;
      screen.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [at(x)] }));
    }
    screen.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [] }));
  };
  await swipeTo(10, 280);
  expect(strip.hasAttribute("data-menu")).toBe(true);
  expect(strip.style.transform).toBe(`translate3d(${strip.clientWidth - 56}px, 0px, 0px)`);
  await expect.poll(() => strip.hasAttribute("data-moved")).toBe(true);
  expect(router.state.location.pathname).toBe("/m/mission/app");

  // a tap on the chat at the edge brings it back, and does nothing else
  screen.click();
  expect(strip.hasAttribute("data-menu")).toBe(false);
  expect(strip.style.transform).toBe("");
  expect(router.state.location.pathname).toBe("/m/mission/app");

  // again, and a tap on another mission's line goes there, the chat sliding back over the menu
  await new Promise((done) => setTimeout(done, 250));
  await swipeTo(10, 280);
  expect(strip.hasAttribute("data-menu")).toBe(true);
  old.click();
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/old");
  await expect.poll(() => element.querySelector("[data-swipe][data-menu]")).toBeNull();

  await close();
});

test("on a phone, the Missions dock icon over the brief: the menu shows, the chat aside does not lie over it, and a tap on a mission goes there", async () => {
  // the sweep's phone path (runs 21-23, brief-commits): a mission's brief open, then the Missions dock icon and another mission
  const { element, router, close } = await open("/m/mission/app", true);
  const strip = element.querySelector("[data-swipe]");
  if (!(strip instanceof HTMLElement)) throw new Error("no chat");
  await expect
    .poll(() => strip.querySelector("[aria-label='Open the brief']"), { timeout: 10_000 })
    .not.toBeNull();

  // the brief: the chat slides aside, to rest at the left edge
  await act(async () => strip.querySelector<HTMLElement>("[aria-label='Open the brief']")?.click());
  const pane = strip.querySelector("[data-chat-pane]");
  if (!(pane instanceof HTMLElement)) throw new Error("no chat pane");
  await expect.poll(() => getComputedStyle(pane).translate).not.toBe("none");

  // the Missions dock icon: the menu shows beside the strip at the right edge, and nothing of the chat lies over its lines
  await act(async () =>
    element.querySelector<HTMLElement>("[data-phone-dock] [aria-label='Missions']")?.click(),
  );
  expect(strip.hasAttribute("data-menu")).toBe(true);
  // the strip at rest at the right edge, the chat in it (the hit below says the menu's line is on top)
  await expect
    .poll(() => Math.round(strip.getBoundingClientRect().left))
    .toBe(strip.clientWidth - 56);
  await expect
    .poll(() => Math.round(pane.getBoundingClientRect().left))
    .toBe(strip.clientWidth - 56);
  const link = element.querySelector<HTMLElement>(
    "[aria-label='Missions menu'] li[data-mission='mission/old'] a",
  );
  if (!link) throw new Error("no line for mission/old");
  const box = link.getBoundingClientRect();
  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  // the line's own, not the chat's: what a finger there hits
  expect(hit?.closest("[data-chat-pane]") ?? null).toBeNull();
  expect(hit?.closest("li[data-mission='mission/old']") ?? null).not.toBeNull();
  expect(pane.getBoundingClientRect().left).toBeGreaterThanOrEqual(
    strip.getBoundingClientRect().left,
  );

  // a tap on the line goes there, the chat sliding back over the menu (a real click: the sweep's timed out here)
  await userEvent.click(link, { timeout: 3000 });
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/old");
  await expect.poll(() => element.querySelector("[data-swipe][data-menu]")).toBeNull();

  await close();
});

test("the missions menu marks the open mission, and the mark follows a tap on another", async () => {
  const { element, router, close } = await open("/m/mission/app");
  const marked = () =>
    [
      ...element.querySelectorAll(
        "[aria-label='Missions menu'] li[data-mission]:has(a[aria-current='page'])",
      ),
    ].map((one) => one.getAttribute("data-mission"));

  await expect.poll(marked, { timeout: 10_000 }).toEqual(["mission/app"]);
  await act(() =>
    router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug: "old" } }),
  );
  await expect.poll(marked).toEqual(["mission/old"]);

  await close();
});

test("the main chat shows the mission name once on a small phone and on desktop", async () => {
  const { element, close } = await open("/m/mission/app", true);
  const names = () =>
    [...element.querySelectorAll("[data-swipe] h1")]
      .filter((title) => title.checkVisibility())
      .map((title) => title.textContent);

  try {
    await browser.viewport(320, 680);
    await expect.poll(names).toEqual(["mission/app"]);
    const title = element.querySelector("[data-chat-pane] h1");
    if (!title) throw new Error("no mission name in the chat");
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
    if (import.meta.env.VITE_SHOT) {
      await browser.screenshot({ path: "../../.shots/chat-name.png" });
    }

    await browser.viewport(1280, 800);
    await expect.poll(names).toEqual(["mission/app"]);
  } finally {
    await close();
    await browser.viewport(414, 896);
  }
});

test("the six destinations and the brief shortcut fit on a small phone", async () => {
  const { element: menu, close } = await open("/m/mission/app", true);
  try {
    await browser.viewport(320, 680);
    const brief = () =>
      menu.querySelector<HTMLButtonElement>("[data-chat-pane] button[aria-label='Open the brief']");
    await expect.poll(() => brief()?.clientWidth).toBeGreaterThanOrEqual(38);

    const tools = brief()?.parentElement;
    if (!tools) throw new Error("no composer tools");
    expect(tools.scrollWidth).toBeLessThanOrEqual(tools.clientWidth);
    expect(brief()?.type).toBe("button");

    const places = menu.querySelector("footer[aria-label=Places]");
    if (!places) throw new Error("no places");
    expect(places.scrollWidth).toBeLessThanOrEqual(places.clientWidth);
    for (const item of places.querySelectorAll("a")) {
      expect(item.clientHeight).toBeGreaterThanOrEqual(44);
      expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth);
    }
  } finally {
    await close();
    await browser.viewport(414, 896);
  }
});

test("Missions in the dock opens the menu over the remembered chat and toggles it without navigating", async () => {
  await browser.viewport(390, 844);
  localStorage.setItem(lastChatKey, "/m/mission/asks");
  const { element, router, close } = await open("/agents/a1", true);
  try {
    const missions = element.querySelector<HTMLAnchorElement>("footer[aria-label=Places] a");
    if (!missions) throw new Error("no missions link");
    await act(async () => missions.click());
    await expect.poll(() => router.state.location.pathname).toBe("/m/mission/asks");

    const opened = () => element.querySelector("[data-swipe][data-menu]");
    await expect.poll(() => Boolean(opened())).toBe(true);
    const menu = element.querySelector("[aria-label='Missions menu']");
    expect(menu?.getBoundingClientRect().bottom).toBe(
      missions.closest("footer")?.getBoundingClientRect().top,
    );
    expect(missions.getAttribute("aria-current")).toBe("page");

    const entries = router.history.length;
    await act(async () => missions.click());
    expect(opened()).toBeNull();

    await act(async () => missions.click());
    expect(opened()).not.toBeNull();
    expect(router.history.length).toBe(entries);
  } finally {
    localStorage.removeItem(lastChatKey);
    await close();
  }
});

function checkPhoneChat(strip: Element) {
  expect(strip.querySelector("header")?.checkVisibility()).toBe(false);
  expect(strip.querySelector("[data-chat-pane]")?.getBoundingClientRect().top).toBe(
    strip.getBoundingClientRect().top,
  );
  expect(strip.querySelector("[aria-label='Open the brief']")?.checkVisibility()).toBe(true);
}

function checkPhoneMenu(menu: Element) {
  expect(menu.querySelector("h2")?.checkVisibility()).toBe(false);
  expect(menu.querySelector("[aria-label='Back to the mission']")?.checkVisibility()).toBe(false);
  expect(menu.querySelector("[aria-label='New mission']")?.checkVisibility()).toBe(true);
  expect(menu.querySelector(".overflow-y-auto")?.getBoundingClientRect().top).toBe(
    menu.getBoundingClientRect().top,
  );
}

test("the missions menu: a new mission at its foot, the dock outside; the Missions dock icon opens it", async () => {
  const { element, close } = await open("/m/mission/app", true);
  const menu = element.querySelector("[aria-label='Missions menu']");
  if (!menu) throw new Error("no menu");

  await expect.poll(() => menu.querySelector("button[aria-label='New mission']")).not.toBeNull();
  expect(menu.querySelector("footer[aria-label='Places']")).toBeNull();
  const foot = [
    ...element.querySelectorAll<HTMLAnchorElement>("footer[aria-label='Places'] a"),
  ].map((one) => one.pathname);
  expect(foot).toEqual([
    "/",
    "/chats",
    "/terminals",
    "/accounts",
    "/harnesses",
    "/settings",
  ]);

  // no Home: the Missions dock icon opens the menu, the chat kept at the right edge; a tap on the chat shuts it
  const strip = element.querySelector("[data-swipe]");
  if (!(strip instanceof HTMLElement)) throw new Error("no chat");
  checkPhoneChat(strip);
  await act(async () =>
    element.querySelector<HTMLElement>("[data-phone-dock] [aria-label='Missions']")?.click(),
  );
  expect(strip.hasAttribute("data-menu")).toBe(true);
  expect(strip.style.transform).toBe(`translate3d(${strip.clientWidth - 56}px, 0px, 0px)`);
  expect(menu.checkVisibility({ visibilityProperty: true })).toBe(true);
  checkPhoneMenu(menu);
  strip.querySelector<HTMLElement>("[data-chat-pane]")?.click();
  expect(strip.hasAttribute("data-menu")).toBe(false);

  // a line holds its own menu (Base UI's, which keeps a touch on the line to itself): loaded, held once, let go
  const line = menu.querySelector("li[data-mission='mission/old'] a");
  line?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 40, clientY: 200 }));
  const held = () => document.querySelector("[role='menu'][aria-label='mission/old']");
  await expect.poll(held).not.toBeNull();
  await act(
    async () =>
      void document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
  );
  await expect.poll(held).toBeNull();

  // open again: a finger to the left on the menu, on a mission's line, takes the chat back with it
  await new Promise((done) => setTimeout(done, 250));
  await act(async () =>
    element.querySelector<HTMLElement>("[data-phone-dock] [aria-label='Missions']")?.click(),
  );
  const on = line?.querySelector("a") ?? menu;
  const at = (x: number) => new Touch({ identifier: 1, target: on, clientX: x, clientY: 300 });
  on.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [at(300)] }));
  for (const x of [260, 200, 140, 80]) {
    await new Promise((done) => setTimeout(done, 40));
    on.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [at(x)] }));
  }
  expect(strip.style.transform).toBe(`translate3d(${strip.clientWidth - 56 - 220}px, 0px, 0px)`);
  on.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [] }));
  expect(strip.hasAttribute("data-menu")).toBe(false);
  expect(strip.style.transform).toBe("");

  await close();
});

test("the menu shows the active missions; the older ones fold out at its end, under their row, and fold back", async () => {
  const { tab, element, close } = await open("/m/mission/app");
  const menu = element.querySelector("[aria-label='Missions menu']");
  if (!menu) throw new Error("no menu");
  const lines = () =>
    [...menu.querySelectorAll("li[data-mission], li:has(> button[aria-expanded])")].map(
      (one) => one.getAttribute("data-mission") ?? one.textContent,
    );

  await expect
    .poll(lines, { timeout: 10_000 })
    .toEqual(["mission/app", "mission/asks", "mission/old"]);

  // active for a day: old (a day and a half before the newest step) folds into the row at the end
  expect(tab.run(setActiveDays, { input: 1 })).toBe(1);
  await expect.poll(lines).toEqual(["mission/app", "mission/asks", "1 older missionquiet 1d+"]);
  const fold = () => menu.querySelector<HTMLButtonElement>("li > button");
  expect(fold()?.getAttribute("aria-expanded")).toBe("false");

  await act(async () => fold()?.click());
  await expect
    .poll(lines)
    .toEqual(["mission/app", "mission/asks", "1 older missionquiet 1d+", "mission/old"]);
  expect(fold()?.getAttribute("aria-expanded")).toBe("true");

  await act(async () => fold()?.click());
  await expect.poll(lines).toEqual(["mission/app", "mission/asks", "1 older missionquiet 1d+"]);

  // the tab keeps the days: back to 7, so the next test's tab starts as the others
  expect(tab.run(setActiveDays, { input: 7 })).toBe(7);
  await close();
});

test("find in the lead's chat, out of sight: ⌘F opens its bar (again, it takes the cursor back); held, a line's menu has it", async () => {
  const { element, router, close } = await open("/m/mission/app");
  await expect
    .poll(() => element.querySelector("[data-chat-pane] [data-scroller]"), { timeout: 10_000 })
    .not.toBeNull();
  const bar = () => element.querySelector("[data-chat-pane] [data-find]");
  expect(bar()).toBeNull();

  // ⌘F (Ctrl+F elsewhere) opens the chat's find bar instead of the browser's
  const key = new KeyboardEvent("keydown", {
    key: "f",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => void window.dispatchEvent(key));
  expect(key.defaultPrevented).toBe(true);
  await expect.poll(bar).not.toBeNull();
  // again: the bar stays, its field takes the cursor
  const field = () => element.querySelector<HTMLInputElement>("[data-chat-pane] [data-find] input");
  field()?.blur();
  await act(
    async () =>
      void window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }),
      ),
  );
  expect(bar()).not.toBeNull();
  expect(document.activeElement).toBe(field());

  // on a phone: the held line of a mission with a lead has Find in chat; it opens that chat with its bar
  await act(() =>
    router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug: "old" } }),
  );
  const line = () =>
    element.querySelector("[aria-label='Missions menu'] li[data-mission='mission/app'] a");
  await expect.poll(line).not.toBeNull();
  line()?.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, clientX: 40, clientY: 200 }),
  );
  const item = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "[role='menu'][aria-label='mission/app'] [role='menuitem']",
      ),
    ].find((one) => one.textContent === "Find in chat");
  await expect.poll(item).toBeDefined();
  await act(async () => item()?.click());
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/app");
  await expect.poll(bar).not.toBeNull();

  await close();
});

test("a mission's line, held, opens its own menu: the chat, the brief, its key, its lead's admin", async () => {
  const { element, close } = await open("/m/mission/app");
  const line = () =>
    element.querySelector("[aria-label='Missions menu'] li[data-mission='mission/old'] a");
  await expect.poll(line, { timeout: 10_000 }).not.toBeNull();

  // a long press on a phone, a right click on a computer: Base UI's ContextMenu opens on either
  line()?.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, clientX: 40, clientY: 200 }),
  );
  const items = () =>
    [...document.querySelectorAll("[role='menu'][aria-label='mission/old'] [role='menuitem']")].map(
      (one) => one.textContent,
    );
  await expect
    .poll(items)
    .toEqual([
      "The chat",
      "The brief",
      "Copy mission/old",
      "Move up",
      "Move down",
      "Start a lead",
      "Retire",
    ]);

  // the last of its group: Move down is off; Move up takes it over the one above it, and it stays there
  const menuItem = (name: string) =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "[role='menu'][aria-label='mission/old'] [role='menuitem']",
      ),
    ].find((one) => one.textContent === name);
  expect(menuItem("Move down")?.hasAttribute("data-disabled")).toBe(true);
  await act(async () => menuItem("Move up")?.click());
  const rows = () =>
    [...element.querySelectorAll("[aria-label='Missions menu'] li[data-mission]")].map((one) =>
      one.getAttribute("data-mission"),
    );
  await expect.poll(rows).toEqual(["mission/app", "mission/old", "mission/asks"]);

  await close();
});

test("on a phone the brief lies under the chat: a swipe left slides the chat aside over it, a swipe right or a tap brings it back", async () => {
  const { element, router, close } = await open("/m/mission/app");
  await expect.poll(() => element.querySelector("[data-chat-pane]")?.checkVisibility()).toBe(true);
  const strip = element.querySelector("[data-swipe]");
  const pane = element.querySelector("[data-chat-pane]");
  const target = pane?.querySelector("[data-scroller]");
  if (
    !(strip instanceof HTMLElement) ||
    !(pane instanceof HTMLElement) ||
    !(target instanceof HTMLElement)
  ) {
    throw new Error("no chat");
  }

  const swipeTo = async (from: number, to: number, lift: boolean) => {
    const at = (x: number) => new Touch({ identifier: 1, target, clientX: x, clientY: 300 });
    target.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [at(from)] }));
    for (const step of [1, 2, 3, 4]) {
      await new Promise((done) => setTimeout(done, 40));
      const x = from + ((to - from) * step) / 4;
      target.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [at(x)] }));
    }
    if (lift) target.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [] }));
  };

  // the finger to the left: only the chat moves with it, the brief shows under it, the screen stays
  await swipeTo(370, 100, false);
  expect(pane.style.transform).toBe("translate3d(-270px, 0px, 0px)");
  expect(strip.hasAttribute("data-sliding")).toBe(true);
  expect(strip.style.transform).toBe("");
  target.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [] }));

  // it lifts past the line: the chat rests aside, by its class, and the mission stays
  await expect.poll(() => pane.hasAttribute("data-aside")).toBe(true);
  expect(pane.style.transform).toBe("");
  expect(
    element.querySelector("[data-brief-pane]")?.checkVisibility({ visibilityProperty: true }),
  ).toBe(true);
  expect(router.state.location.pathname).toBe("/m/mission/app");

  // a tap on the chat at its edge brings it back
  target.click();
  await expect.poll(() => pane.hasAttribute("data-aside")).toBe(false);

  // aside again, and a swipe right brings it back too
  await new Promise((done) => setTimeout(done, 250));
  await swipeTo(370, 100, true);
  await expect.poll(() => pane.hasAttribute("data-aside")).toBe(true);
  await new Promise((done) => setTimeout(done, 250));
  await swipeTo(60, 330, true);
  await expect.poll(() => pane.hasAttribute("data-aside")).toBe(false);

  await close();
});

test("a chat shown is the one the tab opens on next; a path that is no chat is not kept", async () => {
  const { tab, close } = await open("/");
  localStorage.removeItem(lastChatKey);

  expect(tab.run(keepChat, { input: "/m/mission/app" })).toEqual({
    kind: "kept",
    path: "/m/mission/app",
  });
  expect(localStorage.getItem(lastChatKey)).toBe("/m/mission/app");
  expect(tab.run(keepChat, { input: "/agents/a1" })).toEqual({
    kind: "kept",
    path: "/agents/a1",
  });
  expect(localStorage.getItem(lastChatKey)).toBe("/agents/a1");

  expect(tab.run(keepChat, { input: "/settings" })).toEqual({ kind: "other" });
  expect(localStorage.getItem(lastChatKey)).toBe("/agents/a1");

  await close();
});

test("wide, the Rail folds the missions: a lead's chat and brief side by side fold them by themselves, no mission's key on the Rail; its toggle opens and shuts them, shut is kept", async () => {
  localStorage.removeItem(menuKey);
  await browser.viewport(1440, 900);
  const { element, router, close } = await open("/m/mission/app", true);
  const shows = (node: Element | null | undefined) =>
    node ? getComputedStyle(node).display !== "none" : false;
  const menu = () => element.querySelector("[aria-label='Missions menu']");
  const toggle = () =>
    element.querySelector<HTMLElement>("nav[aria-label='Places'] [aria-label='Missions']");

  // the lead's chat and its brief share the width: the missions fold; the Rail draws no mission's key (the human, 12-21)
  await expect.poll(() => shows(element.querySelector("[data-chat-pane]"))).toBe(true);
  await expect.poll(() => shows(menu())).toBe(false);
  expect(element.querySelector("[data-rail-mission], [data-recent]")).toBeNull();

  // the chat uses the width it has: its lines and its composer 48rem wide, not a phone's 30rem in the middle
  const wide = (selector: string) =>
    element.querySelector(selector)?.getBoundingClientRect().width ?? 0;
  expect(wide("[data-chat-column]")).toBe(768);
  expect(wide("[data-composer-column]")).toBe(768);

  // the Rail: the mark, the missions' toggle, the primary places, the settings; no plugin places, no theme
  expect(
    [...element.querySelectorAll("nav[aria-label='Places'] [aria-label]")]
      .filter((one) => shows(one))
      .map((one) => one.getAttribute("aria-label")),
  ).toEqual([
    "Mission",
    "Missions",
    "Chats",
    "Terminals",
    "Accounts",
    "Harnesses",
    "Settings",
  ]);

  // the toggle opens them; again, it shuts them, and the tab keeps that
  await act(async () => toggle()?.click());
  await expect.poll(() => shows(menu())).toBe(true);
  await act(async () => toggle()?.click());
  await expect.poll(() => shows(menu())).toBe(false);
  expect(localStorage.getItem(menuKey)).toBe("shut");

  // shut, a mission with no lead keeps them shut; the toggle opens them
  await act(async () =>
    router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug: "asks" } }),
  );
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/asks");
  expect(shows(menu())).toBe(false);
  await act(async () => toggle()?.click());
  expect(shows(menu())).toBe(true);

  // opened by hand, a tap on a mission keeps them open, beside the lead's chat too (tests/browser/menu-stays.test.tsx)
  await act(async () =>
    menu()?.querySelector<HTMLElement>("li[data-mission='mission/app'] a")?.click(),
  );
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/app");
  expect(shows(menu())).toBe(true);
  expect(localStorage.getItem(menuKey)).toBe("open");

  localStorage.removeItem(menuKey);
  await close();
  await browser.viewport(414, 896);
});

test("wide, no pane is squeezed: the chat keeps 30rem, its brief goes under it when both do not fit, and the menu folds or lies over them", async () => {
  localStorage.removeItem(menuKey);
  await browser.viewport(1100, 800);
  const { tab, element, router, close } = await open("/m/mission/app", true);
  const shows = (node: Element | null | undefined) =>
    node ? getComputedStyle(node).display !== "none" : false;
  const menu = () => element.querySelector("[aria-label='Missions menu']");
  const toggle = () =>
    element.querySelector<HTMLElement>("nav[aria-label='Places'] [aria-label='Missions']");
  const width = (selector: string) =>
    element.querySelector(selector)?.getBoundingClientRect().width ?? 0;
  const seen = (selector: string) => {
    const node = element.querySelector(selector);
    return node ? getComputedStyle(node).visibility !== "hidden" : false;
  };

  // a lead, 1100 wide: the menu folds by itself, so the chat (30rem at least) and its brief fit side by side
  await expect.poll(() => shows(element.querySelector("[data-chat-pane]"))).toBe(true);
  await expect.poll(() => shows(menu())).toBe(false);
  expect(width("[data-chat-pane]")).toBe(1100 - 48 - 448);
  expect(width("[data-brief-pane]")).toBe(448);
  expect(seen("[data-brief-pane]")).toBe(true);

  // the menu opened by hand: the two no longer fit beside it, so the brief lies under the chat, the chat keeps the room
  await act(async () => toggle()?.click());
  expect(shows(menu())).toBe(true);
  expect(width("[data-chat-pane]")).toBe(1100 - 48 - 320);
  // (it hides after the chat's 200 ms slide: visibility waits its transition)
  await expect.poll(() => seen("[data-brief-pane]")).toBe(false);
  expect(element.querySelector("[aria-label='The brief']")?.checkVisibility()).toBe(true);

  // 800 wide, no lead: the menu folds by itself; opened by hand, it lies over the brief instead of squeezing it
  await browser.viewport(800, 800);
  await act(async () =>
    router.navigate({ to: "/m/$project/$slug", params: { project: "mission", slug: "asks" } }),
  );
  await act(async () => void tab.run(setMenu, { input: "auto" }));
  await expect.poll(() => shows(menu())).toBe(false);
  await act(async () => toggle()?.click());
  expect(shows(menu())).toBe(true);
  const over = menu();
  expect(over ? getComputedStyle(over).position : "").toBe("fixed");
  expect(width("[data-brief-pane]")).toBe(800 - 48);

  localStorage.removeItem(menuKey);
  await close();
  await browser.viewport(414, 896);
});

test("the brief in three groups: Blockers, In progress (now first, then not yet started), Finished (the last three, the rest folded); each icon tinted", async () => {
  const { element, write, close } = await open("/m/mission/wide");
  write.set(
    mission(
      "wide",
      [
        leg("a", "done"),
        leg("b", "done"),
        leg("c", "done"),
        leg("d", "done"),
        leg("e", "done"),
        leg("f", "ask", "Which way? I pick the left one."),
        leg("h", "next"),
        leg("g", "now"),
        leg("i", "next"),
      ],
      "2026-12-11T13:00:00Z",
      "going",
    ),
  );
  // a part of the brief, or all those a selector names
  const find = (selector: string) => element.querySelector(`[data-brief] ${selector}`);
  const all = (selector: string) => [...element.querySelectorAll(`[data-brief] ${selector}`)];
  await expect
    .poll(() => find("[data-ask='f']")?.textContent, { timeout: 10_000 })
    .toContain("Which way?");

  // blockers first: the ask with its box; then the road's groups, each with its count
  expect(find("section[aria-label='Blockers'] h2")?.textContent).toBe("Blockers");
  expect(find("section[aria-label='Blockers'] [data-ask='f'] textarea")).not.toBeNull();
  const group = (name: string) =>
    all(`[data-group='${name}'] [data-leg]`).map((one) => [
      one.getAttribute("data-leg"),
      one.getAttribute("data-state"),
    ]);
  expect(all("section[aria-label='Road'] h3").map((one) => one.textContent)).toEqual([
    "In progress3",
    "Finished5",
  ]);
  expect(group("progress")).toEqual([
    ["g", "now"],
    ["h", "next"],
    ["i", "next"],
  ]);
  expect(group("finished").map(([name]) => name)).toEqual(["a", "b", "c", "d", "e"]);
  expect(find("[data-group='finished'] [data-folded]")?.textContent).toBe("… 2 earlier");
  expect(find("[data-group='finished'] details [data-leg='a']")).not.toBeNull();
  expect(find("[data-group='finished'] details [data-leg='c']")).toBeNull();
  expect(find("section[aria-label='Road'] [data-leg='f']")).toBeNull();

  // each icon tinted faintly in its own hue, so the states part at a glance
  const fills = ["done", "now", "ask"].map(
    (state) =>
      getComputedStyle(find(`[data-leg-icon='${state}']`) ?? document.body).backgroundColor,
  );
  expect(fills.every((one) => one !== "rgba(0, 0, 0, 0)")).toBe(true);
  expect(new Set(fills).size).toBe(3);

  await close();
});

test("the brief draws legs under a leg on a branch under it: their parent's tally, what a leg waits on; a leg whose parent is in another group names it", async () => {
  const { element, write, close } = await open("/m/mission/wide");
  write.set(
    mission(
      "wide",
      [
        { ...leg("p0", "done"), under: "p" },
        leg("p", "now"),
        { ...leg("p1", "now"), under: "p" },
        { ...leg("p2", "next"), under: "p", waits: ["p1", "q"] },
        leg("q", "next"),
      ],
      "2026-12-11T13:00:00Z",
      "going",
    ),
  );
  const find = (selector: string) => element.querySelector(`[data-brief] ${selector}`);
  const rows = (group: string) =>
    [...element.querySelectorAll(`[data-brief] [data-group='${group}'] [data-leg]`)].map((one) => [
      one.getAttribute("data-leg"),
      one.hasAttribute("data-branch"),
    ]);
  await expect
    .poll(() => find("[data-leg='p']")?.textContent, { timeout: 10_000 })
    .toContain("p text");

  // the legs under p follow it on a branch; the trunk goes on after them
  expect(rows("progress")).toEqual([
    ["p", false],
    ["p1", true],
    ["p2", true],
    ["q", false],
  ]);
  expect(find("[data-leg='p'] [data-tally]")?.textContent).toBe("1 of 3");
  expect(find("[data-leg='p2'] [data-waits]")?.textContent).toBe("⊘ p1, q");
  expect(find("[data-leg='q'] [data-tally]")).toBeNull();

  // done, p0 is with the finished legs, far from p: it names its parent
  expect(rows("finished")).toEqual([["p0", false]]);
  expect(find("[data-leg='p0'] [data-under]")?.textContent).toBe("↳ p");

  await close();
});

test("wide, a lead's brief starts folded to the right (slice 3): a strip at the edge, its progress upright, faintly in the primary; a tap opens it, Fold folds it", async () => {
  localStorage.removeItem(briefKey);
  await browser.viewport(1440, 900);
  const { element, close } = await open("/m/mission/app", true, true);
  const pane = () => element.querySelector("[data-brief-pane]");
  const strip = () => element.querySelector<HTMLElement>("[data-brief-strip]");
  const width = (node: Element | null | undefined) => node?.getBoundingClientRect().width ?? 0;
  const shows = (node: Element | null | undefined) =>
    node ? getComputedStyle(node).display !== "none" : false;

  // a first visit: folded, a strip at the right edge, the chat takes the rest; its progress reads upright
  await expect.poll(() => width(pane())).toBe(40);
  expect(shows(strip())).toBe(true);
  expect(shows(element.querySelector("[data-head]"))).toBe(false);
  expect(width(element.querySelector("[data-chat-pane]"))).toBe(1440 - 48 - 40);
  expect(strip()?.getAttribute("aria-label")).toBe("Open the brief");
  expect(strip()?.querySelector("[data-strip-done]")?.textContent).toBe("1 of 2");
  expect(
    getComputedStyle(strip()?.querySelector("[data-strip-done]") ?? document.body).writingMode,
  ).toBe("vertical-rl");
  expect(getComputedStyle(strip() ?? document.body).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  // nothing kept yet: the human has not opened or folded it
  expect(localStorage.getItem(briefKey)).toBeNull();

  // a tap on the strip opens it, and the tab keeps it open
  await act(async () => strip()?.click());
  expect(width(pane())).toBe(448);
  expect(strip()).toBeNull();
  expect(localStorage.getItem(briefKey)).toBe("open");

  // Fold folds it again, and the tab keeps it folded
  await act(async () =>
    element.querySelector<HTMLElement>("[data-head] [aria-label='Fold the brief']")?.click(),
  );
  expect(width(pane())).toBe(40);
  expect(shows(strip())).toBe(true);
  expect(localStorage.getItem(briefKey)).toBe("folded");

  localStorage.removeItem(briefKey);
  await close();
  await browser.viewport(414, 896);
});

test("wide, a handle on a pane's edge resizes it: arrows step it, a double click sets it back, each pane keeps its least width and the chat its 30rem; a phone has none", async () => {
  localStorage.removeItem(briefKey);
  localStorage.removeItem(panesKey);
  await browser.viewport(1440, 900);
  const { element, close } = await open("/m/mission/app", true);
  const width = (selector: string) =>
    element.querySelector(selector)?.getBoundingClientRect().width ?? 0;
  const handle = (pane: string) =>
    element.querySelector(`[data-splitter='${pane}']`) ?? document.body;
  const key = (pane: string, name: string, shiftKey = false) =>
    act(
      async () =>
        void handle(pane).dispatchEvent(
          new KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true }),
        ),
    );
  const twice = (pane: string) =>
    act(async () => void handle(pane).dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  await expect.poll(() => width("[data-brief-pane]")).toBe(448);

  // the brief grows to the left: an arrow steps 16px, with Shift 64px; the tab keeps it
  expect(handle("brief").getAttribute("role")).toBe("separator");
  await key("brief", "ArrowLeft");
  expect(width("[data-brief-pane]")).toBe(464);
  await key("brief", "ArrowLeft", true);
  expect(width("[data-brief-pane]")).toBe(528);
  expect(localStorage.getItem(panesKey)).toBe("320 528");

  // never below its least, and never so wide that the chat has less than its 30rem
  await twice("brief");
  expect(width("[data-brief-pane]")).toBe(448);
  await key("brief", "ArrowRight");
  expect(width("[data-brief-pane]")).toBe(448);
  for (let at = 0; at < 20; at += 1) await key("brief", "ArrowLeft", true);
  expect(width("[data-chat-pane]")).toBe(480);
  await close();

  // a mission with no lead: the menu shows wide, and its edge moves it to the right, 16 to 24rem
  const menu = await open("/m/mission/wide", true);
  const side = () =>
    menu.element.querySelector("[aria-label='Missions menu']")?.getBoundingClientRect().width ?? 0;
  const step = (name: string) =>
    act(
      async () =>
        void menu.element
          .querySelector("[data-splitter='menu']")
          ?.dispatchEvent(
            new KeyboardEvent("keydown", { key: name, shiftKey: true, bubbles: true }),
          ),
    );
  await expect.poll(side).toBe(320);
  await step("ArrowRight");
  expect(side()).toBe(384);
  await step("ArrowRight");
  expect(side()).toBe(384);
  for (let at = 0; at < 3; at += 1) await step("ArrowLeft");
  expect(side()).toBe(256);

  // a phone: no handles
  await browser.viewport(414, 896);
  const shows = getComputedStyle(
    menu.element.querySelector("[data-splitter='menu']") ?? document.body,
  ).display;
  expect(shows).toBe("none");

  localStorage.removeItem(panesKey);
  await menu.close();
});

test("wide, the keys: Ctrl+B the missions, Ctrl+. the brief, Alt+Down and Up the next mission, ? every key; while typing, only Ctrl+B and Ctrl+.; a tooltip names an icon and its key", async () => {
  localStorage.removeItem(menuKey);
  localStorage.removeItem(briefKey);
  await browser.viewport(1440, 900);
  const { element, router, close } = await open("/m/mission/app", true);
  const press = async (key: string, more: KeyboardEventInit = {}, on: Element = document.body) =>
    act(
      async () =>
        void on.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }),
        ),
    );
  const shows = (selector: string) => {
    const node = element.querySelector(selector);
    return node ? getComputedStyle(node).display !== "none" : false;
  };
  await expect.poll(() => shows("[data-chat-pane]")).toBe(true);

  // Ctrl+B: the missions open, and fold again
  expect(shows("[aria-label='Missions menu']")).toBe(false);
  await press("b", { ctrlKey: true });
  await expect.poll(() => shows("[aria-label='Missions menu']")).toBe(true);
  await press("b", { ctrlKey: true });
  await expect.poll(() => shows("[aria-label='Missions menu']")).toBe(false);

  // Ctrl+.: the brief folds to its strip, and opens again
  await press(".", { ctrlKey: true });
  await expect.poll(() => shows("[data-brief-strip]")).toBe(true);
  await press(".", { ctrlKey: true });
  await expect.poll(() => element.querySelector("[data-brief-strip]")).toBeNull();

  // typing, Ctrl+B still runs: the missions open, and fold again; a key without Ctrl is the text's
  const box = element.querySelector("textarea");
  if (!box) throw new Error("no box");
  await press("b", { ctrlKey: true }, box);
  await expect.poll(() => shows("[aria-label='Missions menu']")).toBe(true);
  await press("b", { ctrlKey: true }, box);
  await expect.poll(() => shows("[aria-label='Missions menu']")).toBe(false);
  await press("?", { shiftKey: true }, box);
  expect(document.querySelector("[role='dialog'][aria-label='Keys']")).toBeNull();

  // Alt+Down and Alt+Up: the next mission in the menu's order (its groups, each mission at its place), and back; at
  // the top, Up stays. Held, they go on: a repeat walks too
  await press("ArrowDown", { altKey: true });
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/asks");
  await press("ArrowUp", { altKey: true, repeat: true });
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/app");
  await press("ArrowUp", { altKey: true });
  expect(router.state.location.pathname).toBe("/m/mission/app");

  // ?: every key, each with its name; Escape shuts it
  await press("?", { shiftKey: true });
  const sheet = () => document.querySelector("[role='dialog'][aria-label='Keys']");
  await expect
    .poll(() => sheet()?.textContent ?? "", { timeout: 5000 })
    .toContain("Show or fold the missionsCtrlB");
  expect(sheet()?.textContent).toContain("Fold or open the briefCtrl.");
  await act(
    async () =>
      void sheet()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  await expect.poll(sheet).toBeNull();

  // a tooltip on an icon: its name and its key
  const toggle = element.querySelector("nav[aria-label='Places'] [aria-label='Missions']");
  if (!toggle) throw new Error("no toggle");
  await userEvent.hover(toggle);
  await expect
    .poll(() => document.querySelector("[data-slot='tooltip-content']")?.textContent, {
      timeout: 3000,
    })
    .toBe("Show or fold the missionsCtrlB");

  // the next one at once, and none left behind when the mouse leaves
  const settings = element.querySelector("nav[aria-label='Places'] [aria-label='Settings']");
  if (!settings) throw new Error("no settings");
  await userEvent.hover(settings);
  await expect
    .poll(() => document.querySelector("[data-slot='tooltip-content']")?.textContent, {
      timeout: 3000,
    })
    .toBe("SettingsCtrl,");
  await userEvent.unhover(settings);
  await expect
    .poll(() => document.querySelector("[data-slot='tooltip-content']"), { timeout: 3000 })
    .toBeNull();

  localStorage.removeItem(menuKey);
  localStorage.removeItem(briefKey);
  await close();
  await browser.viewport(414, 896);
});

// The parts of a brief's road, for the long run's test: a group's legs drawn out of its folds, its fold, a leg's line.
const roadOf = (element: Element) => {
  const all = (selector: string) => [...element.querySelectorAll(`[data-brief] ${selector}`)];
  const name = (one: Element) => one.getAttribute("data-leg");
  const at = (leg: string) => element.querySelector(`[data-brief] [data-leg='${leg}']`);
  return {
    counts: () => all("section[aria-label='Road'] h3").map((one) => one.textContent),
    shown: (group: string, fold = "details[data-fold]") =>
      all(`[data-group='${group}'] [data-leg]`)
        .filter((one) => !one.parentElement?.closest(fold))
        .map(name),
    fold: (group: string) => {
      const fold = element.querySelector(`[data-brief] [data-group='${group}'] details[data-fold]`);
      const summary = fold?.querySelector("summary");
      return {
        text: summary?.textContent,
        open: fold?.hasAttribute("open"),
        legs: [...(fold?.querySelectorAll("[data-leg]") ?? [])].map(name),
        tap: () => userEvent.click(summary ?? document.body),
      };
    },
    seen: (leg: string) => at(leg)?.querySelector("summary")?.checkVisibility() ?? false,
    line: (leg: string) => at(leg)?.textContent,
    // the legs drawn on a branch, under their parent
    branched: (legs: string[]) => legs.filter((leg) => at(leg)?.hasAttribute("data-branch")),
  };
};

test("a long run's road: what moves now and the next three; the other next legs and all the done ones folded, a tap opens them; until done, as before", async () => {
  const { element, write, close } = await open("/m/mission/wide");
  const done = ["d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8", "d9", "d10"].map((name) =>
    leg(name, "done"),
  );
  const legs = [
    ...done,
    leg("n1", "now"),
    leg("x1", "next"),
    leg("n2", "now"),
    ...["x2", "x3", "x4", "x5"].map((name) => leg(name, "next")),
  ];
  const long = (road: Mission["legs"]) => ({
    ...mission("wide", road, "2026-12-11T13:00:00Z", "going"),
    long: true,
  });
  write.set(long(legs));
  const road = roadOf(element);
  await expect.poll(() => road.line("n1"), { timeout: 10_000 }).toContain("n1 text");

  // the counts say all of it
  expect(road.counts()).toEqual(["In progress7", "Finished10"]);
  // in progress: the 2 now, then the first 3 next; the other 2 in a closed fold
  expect(road.shown("progress")).toEqual(["n1", "n2", "x1", "x2", "x3"]);
  expect(road.fold("progress")).toMatchObject({
    text: "… 2 more next",
    open: false,
    legs: ["x4", "x5"],
  });
  // finished: folded whole, closed, no done leg drawn
  expect(road.fold("finished")).toMatchObject({ text: "… 10 done", open: false });
  expect(road.shown("finished")).toEqual([]);
  expect([road.seen("x4"), road.seen("d10")]).toEqual([false, false]);

  // a tap opens each fold
  await road.fold("progress").tap();
  await road.fold("finished").tap();
  expect([road.fold("progress").open, road.fold("finished").open]).toEqual([true, true]);
  expect([road.seen("x4"), road.seen("d1")]).toEqual([true, true]);

  // legs under a leg: p (next) with its 2 next legs counts once; q (next) with a now leg under it moves now
  const deep = [
    ...done,
    leg("n1", "now"),
    leg("x1", "next"),
    leg("p", "next"),
    { ...leg("p1", "next"), under: "p" },
    { ...leg("p2", "next"), under: "p" },
    leg("n2", "now"),
    leg("q", "next"),
    { ...leg("c", "now"), under: "q" },
    ...["x2", "x3", "x4", "x5"].map((name) => leg(name, "next")),
  ];
  write.set(long(deep));
  await expect.poll(() => road.line("p1")).toContain("p1 text");
  expect(road.counts()).toEqual(["In progress12", "Finished10"]);
  expect(road.shown("progress")).toEqual(["n1", "n2", "x1", "p", "p1", "p2", "q", "c", "x2"]);
  expect(road.branched(["p1", "p2", "c"])).toEqual(["p1", "p2", "c"]);
  // the folds opened stay open through the update
  expect(road.fold("progress")).toMatchObject({
    text: "… 3 more next",
    open: true,
    legs: ["x3", "x4", "x5"],
  });
  expect(road.fold("finished").open).toBe(true);

  // until done, the same legs and a done leg under d8: every next leg, the last three done, the earlier ones folded
  const kept = [...deep.slice(0, 8), { ...leg("e1", "done"), under: "d8" }, ...deep.slice(8)];
  write.set(mission("wide", kept, "2026-12-11T13:00:00Z", "going"));
  await expect.poll(() => road.fold("progress").text).toBeUndefined();
  expect(road.shown("progress")).toEqual([
    "n1",
    "n2",
    "x1",
    "p",
    "p1",
    "p2",
    "q",
    "c",
    "x2",
    "x3",
    "x4",
    "x5",
  ]);
  expect(road.fold("finished").text).toBe("… 8 earlier");
  // e1 drawn, its parent folded: still on a branch, as before
  expect(road.shown("finished", "details")).toEqual(["e1", "d9", "d10"]);
  expect(road.branched(["e1"])).toEqual(["e1"]);

  await close();
});
