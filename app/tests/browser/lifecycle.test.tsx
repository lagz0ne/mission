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
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { boardApi, missions, type Mission } from "@/board/contract";
import { LeadActions, NewMission } from "@/board/life";
import { Progress } from "@/chats/progress";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";

import { fakeLink, serverSide, tabSide } from "./paseo-side";

// A mission's lifecycle from the app: each button runs the command line on the server; here the server's side of
// the call keeps what it was asked and answers as the command would.

const mission = (slug: string): Mission => ({
  project: "mission",
  slug,
  legs: [{ leg: "build", state: "now", text: "build", since: "2026-12-11T10:00:00Z" }],
  state: "now",
  last: "2026-12-11T12:00:00Z",
  focus: { leg: "build", text: "build", more: 0 },
});

/** A lead as the daemon lists it. */
const agent = (id: string, slug: string, status: string) => ({
  agent: {
    id,
    title: `m: mission/${slug}`,
    status,
    provider: "claude",
    workspaceId: "w1",
    cwd: "/repo",
    createdAt: "2026-12-11T10:00:00Z",
    updatedAt: "2026-12-11T12:00:00Z",
    labels: { role: "lead", project: "mission", mission: slug },
    pendingPermissions: [],
  },
  project: { projectName: "mission" },
});

// Where the app went (paseo's go): a retire that went goes Home.
const went: string[] = [];

// mission/app has a lead that waits; mission/busy one that works; mission/alone none. A lead stopped ends its turn.
const stopped: string[] = [];

const leads = fakeLink(
  JSON.parse(JSON.stringify([agent("lead-1", "app", "idle"), agent("lead-2", "busy", "running")])),
  false,
  {
    call: async (method, args) => {
      if (method !== "cancelAgent") throw new Error(`no ${method} in this test`);
      stopped.push(String(args[0]));
      leads.tell({
        kind: "upsert",
        entry: JSON.parse(JSON.stringify(agent("lead-2", "busy", "idle"))),
      });
      return true;
    },
  },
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

const asked: string[] = [];

const api = board.api({
  implement: {
    "board.read": operation({
      label: "test.life.read",
      input: boardApi["board.read"].input,
      run: () => ({ projects: [], asks: [] }),
    }),
    "mission.read": operation({
      label: "test.life.detail",
      input: boardApi["mission.read"].input,
      run: () => ({ kind: "missing" }) as const,
    }),
    "ask.answer": operation({
      label: "test.life.answer",
      input: boardApi["ask.answer"].input,
      run: () => ({ kind: "noted" }) as const,
    }),
    // app has no worktree yet and a page; busy has a worktree made for its next lead; alone's project has none
    "mission.page": operation({
      label: "test.life.page",
      input: boardApi["mission.page"].input,
      run: (_, { input }) => {
        const path = `docs/missions/${input.slug}.md`;
        if (input.slug === "app") {
          return {
            page: "# The app\n\nWhat it is for.",
            path,
            worktree: "none",
            branch: "",
          } as const;
        }
        if (input.slug === "busy") {
          return { page: "", path, worktree: "made", branch: "m-busy" } as const;
        }
        return { page: "", path, worktree: "off", branch: "" } as const;
      },
    }),
    // as the command line answers: a start names the lead, a retire with a running lead says why, a slug taken fails
    "mission.run": operation({
      label: "test.life.run",
      input: boardApi["mission.run"].input,
      run: (_, { input }) => {
        asked.push(`${input.command} ${input.project}/${input.slug} ${JSON.stringify(input.goal)}`);

        if (input.slug === "taken") {
          return { kind: "failed", why: "mission/taken has a lead" } as const;
        }

        if (input.command === "retire" && input.slug === "alone") {
          return { kind: "failed", why: "mission retire stopped after 60 s" } as const;
        }

        if (input.command === "retire" && input.slug === "busy") {
          return { kind: "ran", code: 0, out: "retired mission/busy\n", err: "" } as const;
        }

        if (input.command === "retire") {
          return {
            kind: "ran",
            code: 1,
            out: "",
            err: "mission: lead lead-1 is running\n",
          } as const;
        }
        return { kind: "ran", code: 0, out: "lead-9\n", err: "Using workspace w1\n" } as const;
      },
    }),
  },
});

/** The stand-in server with three missions, and a tab that shows `view` at "/". */
async function mount(view: () => ReactNode) {
  const paseoSide = serverSide(leads.link);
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
  for (const slug of ["app", "busy", "alone"]) write.set(mission(slug));

  const backend = paseo({ store: localStorage, go: (href) => void went.push(href) });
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

  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: view }),
      createRoute({ getParentRoute: () => root, path: "/m/$project/$slug", component: () => null }),
      createRoute({ getParentRoute: () => root, path: "/missions", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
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
  return { server, tab, element, page };
}

/** A button or a link by its words. */
const button = (within: ParentNode, name: string) =>
  [...within.querySelectorAll<HTMLElement>("button, a, summary")].find(
    (one) => one.textContent?.trim() === name,
  );

const click = async (one: HTMLElement | null | undefined) => {
  if (!one) throw new Error("nothing to click");
  await act(async () => one.click());
};

test("a lead starts where none runs, a mission retires after a yes, and a new mission opens its chat", async () => {
  const { server, tab, element, page } = await mount(() => (
    <>
      <LeadActions project="mission" slug="app" />
      <LeadActions project="mission" slug="busy" />
      <LeadActions project="mission" slug="alone" />
      <NewMission />
    </>
  ));

  const lead = (slug: string) =>
    element.querySelector(`[data-lead="mission/${slug}"]`) ?? document.createElement("section");
  await expect.poll(() => button(lead("alone"), "Start a lead")).toBeDefined();

  // No lead: a new one starts, and the app says what the command said.
  expect(lead("alone").textContent).toContain("No lead runs.");
  await click(button(lead("alone"), "Start a lead"));
  await expect
    .poll(() => lead("alone").querySelector("[data-said]")?.textContent)
    .toContain("lead-9");
  expect(asked).toEqual(['start mission/alone ""']);

  // A lead that waits: retire asks first; Keep does nothing, Retire runs it and shows why it did not go.
  await click(button(lead("app"), "Retire"));
  const sure = () => document.querySelector('[data-slot="alert-dialog-content"]') ?? document.body;
  await expect.poll(() => sure().textContent).toContain("Retire mission/app?");
  await click(button(sure(), "Keep"));
  expect(asked).toHaveLength(1);
  await click(button(lead("app"), "Retire"));
  await expect.poll(() => button(sure(), "Retire")).toBeDefined();
  await click(button(sure(), "Retire"));
  const said = () => lead("app").querySelector("[data-said]");
  await expect.poll(() => said()?.textContent).toContain("lead lead-1 is running");
  expect(said()?.className).toContain("text-destructive");
  expect(asked[1]).toBe('retire mission/app ""');
  expect(went).toEqual([]);

  // A lead at work: stop and retire, after a yes; its turn stops first, then the mission retires.
  expect(lead("busy").textContent).toContain("Its lead works now: it stops its turn first.");
  await click(button(lead("busy"), "Stop and retire"));
  await expect.poll(() => sure().textContent).toContain("Stop and retire mission/busy?");
  await click(button(sure(), "Stop and retire"));
  await expect
    .poll(() => lead("busy").querySelector("[data-said]")?.textContent)
    .toContain("retired mission/busy");
  expect(stopped).toEqual(["lead-2"]);
  expect(asked[2]).toBe('retire mission/busy ""');
  // retired: the app goes Home
  expect(went).toEqual(["/"]);

  // No lead: it retires too, beside a start; a command that could not run says why.
  await click(button(lead("alone"), "Retire"));
  await expect.poll(() => sure().textContent).toContain("Retire mission/alone?");
  await click(button(sure(), "Retire"));
  await expect
    .poll(() => lead("alone").querySelector("[data-said]")?.textContent)
    .toContain("mission retire stopped after 60 s");
  expect(asked[3]).toBe('retire mission/alone ""');
  expect(went).toEqual(["/"]);

  // A new mission: its project, slug and goal; one the command refuses says why, then one it makes opens.
  await click(element.querySelector<HTMLElement>('[aria-label="New mission"]'));
  const form = () => document.querySelector<HTMLFormElement>('[data-slot="dialog-content"] form');
  await expect.poll(() => form()).not.toBeNull();
  const fill = async (slug: string) => {
    const box = form();
    if (!box) throw new Error("no form");
    expect(box.querySelector("select")?.value).toBe("mission");
    const slugBox = box.querySelector<HTMLInputElement>('[name="slug"]');
    const goalBox = box.querySelector<HTMLTextAreaElement>('[name="goal"]');
    if (!slugBox || !goalBox) throw new Error("no fields");
    slugBox.value = slug;
    goalBox.value = "  a goal  ";

    await act(async () => box.requestSubmit());
  };
  await fill("taken");
  await expect.poll(() => form()?.textContent).toContain("mission/taken has a lead");
  await fill("fresh");
  await expect
    .poll(() => form()?.querySelector("a")?.getAttribute("href"))
    .toBe("/m/mission/fresh");
  expect(asked.slice(4)).toEqual(['new mission/taken "a goal"', 'new mission/fresh "a goal"']);

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("the panel shows a mission's page when it opens, and makes a worktree where its project has them", async () => {
  const { server, tab, element, page } = await mount(() => (
    <>
      <div data-at="app">
        <Progress project="mission" slug="app" lead="lead-1" />
      </div>
      <div data-at="busy">
        <Progress project="mission" slug="busy" lead="lead-2" />
      </div>
      <div data-at="alone">
        <Progress project="mission" slug="alone" lead="" />
      </div>
    </>
  ));
  const at = (slug: string) =>
    element.querySelector(`[data-at="${slug}"]`) ?? document.createElement("div");
  await expect.poll(() => button(at("app"), "Make a worktree")).toBeDefined();

  // No worktree yet: one is made for the next lead, and the app says what the command said.
  expect(at("app").textContent).toContain("Make one, and the next lead works there");
  await click(button(at("app"), "Make a worktree"));
  await expect.poll(() => at("app").querySelector("[data-said]")?.textContent).toContain("lead-9");
  expect(asked.at(-1)).toBe('worktree mission/app ""');

  // One made already: where the next lead starts, and no button. A project with no worktrees: no row.
  await expect
    .poll(() => at("busy").textContent)
    .toContain("Made, on m-busy: the next lead starts there.");
  expect(button(at("busy"), "Make a worktree")).toBeUndefined();
  expect(at("alone").querySelector("[data-worktree]")).toBeNull();

  // The page is folded and not read until it opens; then it shows as the lead wrote it, or says it is not there.
  expect(element.querySelector("[data-page]")).toBeNull();
  await click(button(at("app"), "Mission page"));
  await expect.poll(() => at("app").querySelector("[data-page] h1")?.textContent).toBe("The app");
  expect(at("app").querySelector("[data-page]")?.textContent).toContain("What it is for.");
  // open stays open, for every mission's panel
  await expect.poll(() => at("alone").textContent).toContain("No docs/missions/alone.md yet.");

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});
