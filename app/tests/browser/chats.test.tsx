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

import { board } from "@/board";
import { boardApi, missions, type Mission } from "@/board/contract";
import { KeptChats } from "@/chats/chats-screen";
import { MissionChat } from "@/chats/mission-chat";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";
import { keepChat, lastChatKey } from "@/shell/state";

import "@/style.css";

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
    "ask.answer": operation({
      label: "test.chats.answer",
      input: boardApi["ask.answer"].input,
      run: () => ({ kind: "noted" }) as const,
    }),
    "mission.run": operation({
      label: "test.chats.run",
      input: boardApi["mission.run"].input,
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

/** A tab on a server with three missions and two agents, on `path`. */
const open = async (path: string) => {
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
  write.set(
    mission("app", [leg("plan", "done"), leg("build", "now")], "2026-12-11T12:00:00Z", "building"),
  );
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

  // As the app's: Chats is kept in the root, home on "/" and under a mission's chat (src/routes.tsx).
  const root = createRootRoute({
    component: () => (
      <>
        <KeptChats />
        <Outlet />
      </>
    ),
  });
  const chat = createRoute({
    getParentRoute: () => root,
    path: "/m/$project/$slug",
    component: () => <MissionChat {...chat.useParams()} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
      chat,
      createRoute({ getParentRoute: () => root, path: "/agents/$agent", component: () => null }),
      createRoute({ getParentRoute: () => root, path: "/missions", component: () => null }),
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
    close: async () => {
      page.unmount();
      element.remove();
      await tab.close();
      await server.close();
    },
  };
};

test("Chats: what waits on you first, the quiet folded, then the agents on no mission", async () => {
  const { element, close } = await open("/");
  const keys = () =>
    [...element.querySelectorAll("[data-chat]")].map((one) => one.getAttribute("data-chat"));

  await expect.poll(keys).toEqual(["mission/asks", "mission/app", "mission/old"]);
  // The quiet ones folded, shut.
  expect(element.querySelector("details:not([open])")?.textContent).toContain("Quiet · 1");

  // Each mission opens its chat; the one that waits on you says so, the one whose lead runs has its dot.
  const asks = "[data-chat='mission/asks']";
  expect(element.querySelector(`${asks} a`)?.getAttribute("href")).toBe("/m/mission/asks");
  expect(element.querySelector(`${asks} [aria-label='Waits on you']`)).not.toBeNull();
  expect(element.querySelector(asks)?.textContent).toContain("which logo?");
  expect(element.querySelector(`${asks} [role='progressbar']`)?.getAttribute("aria-label")).toBe(
    "1 of 2 legs done",
  );

  await close();
});

test("Chats: a mission whose lead runs has its dot; the agents are the ones on no mission", async () => {
  const { element, close } = await open("/");
  await expect
    .poll(() => element.querySelector("[data-chat='mission/app'] [aria-label='Lead running']"))
    .not.toBeNull();

  // The agents: only the one on no mission, to its chat.
  await expect
    .poll(() =>
      [...element.querySelectorAll("[data-agent-chat]")].map((one) =>
        one.getAttribute("data-agent-chat"),
      ),
    )
    .toEqual(["a1"]);
  expect(element.querySelector("[data-agent-chat='a1'] a")?.getAttribute("href")).toBe(
    "/agents/a1",
  );

  await close();
});

test("a mission with no lead: its progress line, what waits on you with a box, the panel on a tap", async () => {
  const { element, close } = await open("/m/mission/asks");
  const strip = () => element.querySelector<HTMLButtonElement>("[aria-label='Show progress']");

  // The mission's chat and its progress load lazily: a busy test host takes longer than a second for the first.
  await expect.poll(() => strip()?.textContent, { timeout: 10_000 }).toContain("1 of 2");
  expect(strip()?.textContent).toContain("waits on you");
  expect(element.textContent).toContain("No lead runs on this mission.");

  // In place of the chat: the ask in full, and a box that answers it for the next lead. The progress comes with the
  // chat's code, so it is there with the line, not 300 ms after.
  expect(element.querySelector("[data-ask='logo']")?.textContent).toContain(
    "Which logo? I pick the round one.",
  );
  expect(element.querySelector("[data-ask='logo'] textarea")?.getAttribute("placeholder")).toBe(
    "Answer, for its next lead",
  );

  // The line opens the panel at once (two frames); Escape shuts it.
  await act(async () => strip()?.click());
  await new Promise((done) => requestAnimationFrame(done));
  await new Promise((done) => requestAnimationFrame(done));
  expect(document.querySelector("[role='dialog']")?.textContent ?? "").toContain("Waits on you");
  expect(document.querySelector("[role='dialog'] [aria-label='Road']")?.textContent).toContain(
    "logo",
  );
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await expect.poll(() => document.querySelector("[role='dialog']")).toBeNull();

  await close();
});

test("a chat shown is the one the tab opens on next; a path that is no chat is not kept", async () => {
  const { tab, close } = await open("/");
  localStorage.removeItem(lastChatKey);

  expect(await tab.run(keepChat, { input: "/m/mission/app" })).toEqual({
    kind: "kept",
    path: "/m/mission/app",
  });
  expect(localStorage.getItem(lastChatKey)).toBe("/m/mission/app");
  expect(await tab.run(keepChat, { input: "/agents/a1" })).toEqual({
    kind: "kept",
    path: "/agents/a1",
  });
  expect(localStorage.getItem(lastChatKey)).toBe("/agents/a1");

  expect(await tab.run(keepChat, { input: "/settings" })).toEqual({ kind: "other" });
  expect(localStorage.getItem(lastChatKey)).toBe("/agents/a1");

  await close();
});

test("a mission's chat keeps Chats under it: a swipe back shows the same list, not a blank", async () => {
  const { element, router, close } = await open("/m/mission/app");
  const under = element.querySelector("[data-under]");
  const list = element.querySelector('[aria-label="Missions"]');
  const chat = element.querySelector("[data-swipe]");
  if (!(under instanceof HTMLElement) || !list || !(chat instanceof HTMLElement)) {
    throw new Error("no list under the chat");
  }

  expect(getComputedStyle(under).visibility).toBe("hidden");
  expect(list.querySelector('[data-chat="mission/app"]')).not.toBeNull();

  // the chat moves with the finger (src/chats/swipe.ts marks it): the list shows under it
  chat.toggleAttribute("data-moved", true);
  expect(getComputedStyle(under).visibility).toBe("visible");

  // back home it is the same list, now the screen itself
  await act(() => router.navigate({ to: "/" }));
  expect(element.querySelector('[aria-label="Missions"]')).toBe(list);
  expect(element.querySelector("[data-under]")).toBeNull();
  expect(element.querySelector("[data-swipe]")).toBeNull();

  await close();
});
