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
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";
import { Desk } from "@/shell/keys";
import { Palette } from "@/shell/palette";
import { Rail } from "@/shell/rail";
import { menuKey } from "@/shell/state";

import "@/style.css";

import { noFirst } from "./first-doer";
import { fakeLink, serverSide, tabSide } from "./paseo-side";

// The human, 12-15: "if I'm in the main chat box and I go with shortcut like ctrl - B, I expect it to work". A key with
// ⌘ (Ctrl) types nothing, so it runs from a text field too, as VS Code's, Slack's and Linear's do; a key without it
// (c, ?) is the text's.

const mission: Mission = {
  project: "mission",
  slug: "app",
  legs: [{ leg: "build", state: "now", text: "build text", since: "2026-12-11T10:00:00Z" }],
  state: "now",
  last: "2026-12-11T12:00:00Z",
  focus: { leg: "build", text: "building", more: 0 },
};

// mission/app's lead, so its screen has a chat and the chat a box
const link = fakeLink(
  JSON.parse(
    JSON.stringify([
      {
        agent: {
          id: "lead-1",
          title: "m: mission/app",
          status: "idle",
          provider: "claude",
          workspaceId: "w1",
          cwd: "/repo",
          createdAt: "2026-12-11T10:00:00Z",
          updatedAt: "2026-12-11T12:00:00Z",
          labels: { role: "lead", project: "mission", mission: "app" },
        },
        project: { projectName: "mission" },
      },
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

const api = board.api({
  implement: {
    "board.read": operation({
      label: "test.keysTyping.read",
      input: boardApi["board.read"].input,
      run: () => ({ projects: [], asks: [] }),
    }),
    "mission.read": operation({
      label: "test.keysTyping.detail",
      input: boardApi["mission.read"].input,
      run: () => ({ kind: "missing" }) as const,
    }),
    "question.stands": operation({
      label: "test.screen.stands",
      input: boardApi["question.stands"].input,
      run: () => ({ kind: "stands" }) as const,
    }),
    "ask.answer": operation({
      label: "test.keysTyping.answer",
      input: boardApi["ask.answer"].input,
      run: () => ({ kind: "noted" }) as const,
    }),
    ...noFirst,
    "doer.run": operation({
      label: "test.keystyping.doer",
      input: boardApi["doer.run"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "mission.run": operation({
      label: "test.keysTyping.run",
      input: boardApi["mission.run"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "projects.read": operation({
      label: "test.keysTyping.projects",
      input: boardApi["projects.read"].input,
      run: () => ({ projects: [], parent: "" }),
    }),
    "project.add": operation({
      label: "test.keysTyping.addProject",
      input: boardApi["project.add"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "mission.page": operation({
      label: "test.keysTyping.page",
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

test("in the chat's box, Ctrl+B still shows and folds the missions; c and ? are typed and open nothing", async () => {
  localStorage.removeItem(menuKey);
  await browser.viewport(1440, 900);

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
  server.controller(missions).set(mission);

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
        <Palette />
      </Desk>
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
    ]),
    history: createMemoryHistory({ initialEntries: ["/m/mission/app"] }),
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

  const shows = (selector: string) => {
    const node = element.querySelector(selector);
    return node ? getComputedStyle(node).display !== "none" : false;
  };
  const box = () =>
    element.querySelector<HTMLTextAreaElement>("[data-chat-pane] textarea[aria-label='Message']");
  await expect.poll(() => box() !== null, { timeout: 10_000 }).toBe(true);
  const field = box();
  if (!field) throw new Error("no chat box");

  // the cursor in the chat's box: Ctrl+B opens the missions, and folds them again
  await userEvent.click(field);
  expect(document.activeElement).toBe(field);
  expect(shows("[aria-label='Missions menu']")).toBe(false);
  await userEvent.keyboard("{Control>}b{/Control}");
  await expect.poll(() => shows("[aria-label='Missions menu']")).toBe(true);
  await userEvent.keyboard("{Control>}b{/Control}");
  await expect.poll(() => shows("[aria-label='Missions menu']")).toBe(false);
  expect(field.value).toBe("");

  // Ctrl+Shift+B is not Ctrl+B: the missions stay folded
  await userEvent.keyboard("{Control>}{Shift>}b{/Shift}{/Control}");
  expect(shows("[aria-label='Missions menu']")).toBe(false);

  // Ctrl+, from the box stays: a jump to the settings would leave the draft
  field.focus();
  await userEvent.keyboard("{Control>},{/Control}");
  expect(router.state.location.pathname).toBe("/m/mission/app");

  // a held key's repeats are not presses: the missions stay as they are, and the browser's own Ctrl+B
  // (Firefox's bookmarks) is held off on each one too
  const held = new KeyboardEvent("keydown", {
    key: "b",
    ctrlKey: true,
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => void field.dispatchEvent(held));
  expect(held.defaultPrevented).toBe(true);
  expect(shows("[aria-label='Missions menu']")).toBe(false);

  // off a Mac, mod is Ctrl alone: Ctrl+Meta+B, Meta+B and Meta+C (the Windows key) are none of the keys
  field.blur();
  for (const more of [
    { key: "b", ctrlKey: true, metaKey: true },
    { key: "b", metaKey: true },
    { key: "c", metaKey: true },
  ]) {
    await act(
      async () =>
        void document.body.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...more }),
        ),
    );
  }
  expect(shows("[aria-label='Missions menu']")).toBe(false);
  expect(
    [...document.querySelectorAll("[role='dialog']")].filter((one) => one.checkVisibility()),
  ).toEqual([]);

  // a terminal keeps every key: Ctrl+B in xterm's textarea folds nothing
  const term = document.createElement("div");
  term.className = "xterm";
  const keyboard = document.createElement("textarea");
  term.append(keyboard);
  element.append(term);
  keyboard.focus();
  await userEvent.keyboard("{Control>}b{/Control}");
  expect(shows("[aria-label='Missions menu']")).toBe(false);
  term.remove();

  // c and ? are the text's: typed, and no new mission, no sheet of keys
  field.focus();
  expect(document.activeElement).toBe(field);
  await userEvent.keyboard("c?");
  expect(field.value).toBe("c?");
  expect(document.querySelector("[role='dialog'][aria-label='Keys']")).toBeNull();
  // the agent's settings sit shut in the box's bar, a dialog in a closed <details>: none shows
  expect(
    [...document.querySelectorAll("[role='dialog']")].filter((one) => one.checkVisibility()),
  ).toEqual([]);

  // Ctrl+K from the box opens the palette; from the palette's own field it shuts it
  const search = () =>
    document.querySelector<HTMLInputElement>("input[placeholder='Go to, or do']");
  field.focus();
  await userEvent.keyboard("{Control>}k{/Control}");
  await expect.poll(() => search() !== null).toBe(true);
  search()?.focus();
  expect(document.activeElement).toBe(search());
  await userEvent.keyboard("{Control>}k{/Control}");
  await expect.poll(search).toBeNull();

  // a held Ctrl+K runs once: its repeats are held off, and open nothing
  const again = new KeyboardEvent("keydown", {
    key: "k",
    ctrlKey: true,
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => void document.body.dispatchEvent(again));
  expect(again.defaultPrevented).toBe(true);
  expect(search()).toBeNull();

  // off a Mac, Ctrl+K in a terminal is the shell's kill-line: no palette
  element.append(term);
  keyboard.focus();
  await userEvent.keyboard("{Control>}k{/Control}");
  expect(search()).toBeNull();
  term.remove();

  page.unmount();
  element.remove();
  await tab.close();
  await server.close();
  // the menu this test folded stays kept shut otherwise: the next file's menu would start folded
  localStorage.removeItem(menuKey);
});
