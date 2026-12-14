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
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { boardApi, missions } from "@/board/contract";
import { NewMission } from "@/board/life";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";

import { fakeLink, serverSide, tabSide } from "./paseo-side";

// Bug b-create (the human, 12-14): "the menu to create will be very stubborn till I fed up and close that myself. And
// actually, without the dialog, I can't even navigate to the newly created mission." A mission made goes: the dialog
// shuts and the app opens its chat; the dialog opens again blank.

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

const asked: string[] = [];

const api = board.api({
  implement: {
    "board.read": operation({
      label: "test.create.read",
      input: boardApi["board.read"].input,
      run: () => ({ projects: [], asks: [] }),
    }),
    "mission.read": operation({
      label: "test.create.detail",
      input: boardApi["mission.read"].input,
      run: () => ({ kind: "missing" }) as const,
    }),
    "ask.answer": operation({
      label: "test.create.answer",
      input: boardApi["ask.answer"].input,
      run: () => ({ kind: "noted" }) as const,
    }),
    "mission.page": operation({
      label: "test.create.page",
      input: boardApi["mission.page"].input,
      run: () => ({ page: "", path: "", worktree: "off", branch: "" }) as const,
    }),
    "projects.read": operation({
      label: "test.create.projects",
      input: boardApi["projects.read"].input,
      run: () => ({ projects: [{ name: "mission", dir: "/dev/mission" }], parent: "/dev" }),
    }),
    "project.add": operation({
      label: "test.create.addProject",
      input: boardApi["project.add"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    // as `mission new` answers: the lead's id, and where it started
    "mission.run": operation({
      label: "test.create.run",
      input: boardApi["mission.run"].input,
      run: (_, { input }) => {
        asked.push(`${input.command} ${input.project}/${input.slug} ${JSON.stringify(input.goal)}`);
        return { kind: "ran", code: 0, out: "lead-9\n", err: "Using workspace w1\n" } as const;
      },
    }),
  },
});

/** The stand-in server with one mission, and a tab with the New mission button at "/". */
async function mount() {
  const paseoSide = serverSide(fakeLink([], false).link);
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      api,
      ...paseoSide.capsules,
      memory.server({ services: [board.live, board.api, ...paseoSide.services] }),
    ],
    presets: paseoSide.presets,
  }).ready;
  server.controller(missions).set({
    project: "mission",
    slug: "app",
    legs: [],
    state: "next",
    last: "2026-12-11T12:00:00Z",
    focus: { leg: "", text: "", more: 0 },
  });

  const history = createMemoryHistory({ initialEntries: ["/"] });
  const backend = paseo({ store: localStorage, go: (href) => history.push(href) });
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      ...tabSide(),
      board.api({ remote: memory.client }),
      shell(),
      backend,
    ],
    presets: [preset(backend.daemon, async () => daemon)],
  }).ready;

  const root = createRootRoute({ component: NewMission });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
      createRoute({ getParentRoute: () => root, path: "/m/$project/$slug", component: () => null }),
    ]),
    history,
  });
  const element = document.createElement("div");
  document.body.append(element);
  const page = createRoot(element);
  await act(async () =>
    page.render(
      <ScopeProvider scope={tab}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  return { server, tab, router, element, page };
}

/** Fills the mission's form and sends it. */
async function fill(box: HTMLFormElement | null, slug: string, goal: string) {
  const slugBox = box?.querySelector<HTMLInputElement>('[name="slug"]');
  const goalBox = box?.querySelector<HTMLTextAreaElement>('[name="goal"]');
  if (!box || !slugBox || !goalBox) throw new Error("no fields");

  slugBox.value = slug;
  goalBox.value = goal;

  await act(async () => box.requestSubmit());
}

test("a mission made: the dialog shuts, the app opens its chat, and the dialog opens again blank", async () => {
  const { server, tab, router, element, page } = await mount();

  const open = async () => {
    const trigger = element.querySelector<HTMLElement>('[aria-label="New mission"]');
    if (!trigger) throw new Error("no New mission button");
    await act(async () => trigger.click());
  };
  // the mission's form (the New project form sits above it once it loads)
  const form = () =>
    document.querySelector<HTMLFormElement>('[data-slot="dialog-content"] form:has([name="slug"])');

  await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();
  await open();
  await expect.poll(() => form()?.querySelector("select")?.value).toBe("mission");
  await fill(form(), "fresh", "a goal");

  // made: the dialog goes and the app is on the new mission's chat
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/fresh");
  await expect.poll(() => document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  expect(asked).toEqual(['new mission/fresh "a goal"']);

  // again: a blank form, with Start and no word from the last one
  await open();
  await expect.poll(() => form()?.querySelector<HTMLInputElement>('[name="slug"]')?.value).toBe("");
  expect(form()?.querySelector("[data-said]")).toBeNull();
  expect(
    [...(form()?.querySelectorAll("button") ?? [])].map((one) => one.textContent?.trim()),
  ).toContain("Start");

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});
