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
import { boardApi, type Landed, missions, type Mission } from "@/board/contract";
import { KeptHome } from "@/home/home-screen";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";

import { fakeLink, serverSide, tabSide } from "./paseo-side";

// The home: what waits on you as a deck, one card at a time; all clear when nothing does; then what landed on each
// mission, the newest first, by day. Here a stand-in server keeps each answer.

const mission = (slug: string, legs: Mission["legs"], landed: Landed[] = []): Mission => ({
  project: "mission",
  slug,
  legs,
  state: legs.some((one) => one.state === "ask") ? "ask" : "now",
  last: "2026-12-11T12:00:00Z",
  focus: { leg: "x", text: "x", more: 0 },
  landed,
});

const ask = (leg: string, text: string, since: string) => ({
  leg,
  state: "ask" as const,
  text,
  since,
});

// An agent on no mission that waits on a permission.
const permitting = {
  agent: {
    id: "a1",
    title: "Fix the docs",
    status: "idle",
    provider: "claude",
    workspaceId: "w1",
    cwd: "/repo",
    createdAt: "2026-12-11T10:00:00Z",
    updatedAt: "2026-12-11T12:00:00Z",
    labels: {},
    pendingPermissions: [
      {
        id: "p1",
        provider: "claude",
        name: "Bash",
        kind: "tool",
        title: "Run a command",
        detail: { type: "shell", command: "bun run build" },
      },
    ],
  },
  project: { projectName: "mission" },
};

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

const noted: string[] = [];

const api = board.api({
  implement: {
    "board.read": operation({
      label: "test.home.read",
      input: boardApi["board.read"].input,
      run: () => ({ projects: [], asks: [] }),
    }),
    "mission.read": operation({
      label: "test.home.detail",
      input: boardApi["mission.read"].input,
      run: () => ({ kind: "missing" }) as const,
    }),
    // as `mission note` keeps it
    "ask.answer": operation({
      label: "test.home.answer",
      input: boardApi["ask.answer"].input,
      run: (_, { input }) => {
        noted.push(`${input.slug} ${input.leg}: ${input.text}`);
        return { kind: "noted" } as const;
      },
    }),
    "mission.run": operation({
      label: "test.home.run",
      input: boardApi["mission.run"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "mission.page": operation({
      label: "test.home.page",
      input: boardApi["mission.page"].input,
      run: () => ({ page: "", path: "", worktree: "off", branch: "" }) as const,
    }),
  },
});

/** The home on a server with these missions and agents. */
async function open(rows: Mission[], listed: unknown[] = []) {
  const paseoSide = serverSide(fakeLink(JSON.parse(JSON.stringify(listed))).link);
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
  for (const one of rows) write.set(one);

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
      <>
        <KeptHome />
        <Outlet />
      </>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren(
      ["/", "/m/$project/$slug", "/agents/$agent", "/agents", "/missions"].map((path) =>
        createRoute({ getParentRoute: () => root, path, component: () => null }),
      ),
    ),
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

  return {
    element,
    close: async () => {
      page.unmount();
      element.remove();
      await tab.close();
      await server.close();
    },
  };
}

/** A button by its words. */
const button = (within: ParentNode, name: string) =>
  [...within.querySelectorAll<HTMLElement>("button")].find(
    (one) => one.textContent?.trim() === name,
  );

/** Answers the card on top through its box. */
const answerTop = async (element: HTMLElement, text: string) => {
  const form = element.querySelector<HTMLFormElement>("[data-card] form");
  const box = form?.querySelector("textarea");
  if (!form || !box) throw new Error("no answer box");
  box.value = text;

  await act(async () => form.requestSubmit());
};

/** What an entry of the journal shows: where it goes, its line, all its words, and if its check failed. */
const said = (one: Element) => ({
  href: one.querySelector("a")?.getAttribute("href"),
  head: one.querySelector("p")?.textContent,
  all: one.textContent,
  failed: one.querySelector(".text-destructive") !== null,
});

test("what waits on you is a deck: permissions, then the asks waiting longest; later goes to the back", async () => {
  const { element, close } = await open(
    [
      mission("logo", [ask("logo", "Which logo? I pick the round one.", "2026-12-11T09:00:00Z")]),
      mission("name", [ask("name", "Call it Mission?", "2026-12-11T08:00:00Z")]),
      mission("quiet", [{ leg: "x", state: "now", text: "x", since: "2026-12-11T08:00:00Z" }]),
      // retired: its ask waits for its next lead, not on you
      {
        ...mission("parked", [ask("sound", "Which sound?", "2026-12-01T08:00:00Z")]),
        retired: "2026-12-13T00:01:12Z",
      },
    ],
    [permitting],
  );
  const top = () => element.querySelector("[data-card]")?.getAttribute("data-card");
  const heading = () => element.querySelector('[aria-label="To decide"] h2')?.textContent;
  await expect.poll(heading).toBe("3 to decide");

  // a permission first: its agent, to its chat, and what it asks
  expect(top()).toBe("agent a1");
  expect(element.querySelector("[data-card] a")?.getAttribute("href")).toBe("/agents/a1");
  expect(element.querySelector("[data-card]")?.textContent).toContain("Run a command");

  // later: to the back; the ask that waits longest is on top, with its mission and question
  const later = button(element, "Later");
  if (!later) throw new Error("no Later");
  await act(async () => later.click());
  expect(top()).toBe("mission/name name");
  expect(element.querySelector("[data-card] a")?.getAttribute("href")).toBe("/m/mission/name");
  expect(element.querySelector("[data-card]")?.textContent).toContain("Call it Mission?");

  // an answer goes on its leg, and the card leaves the deck at once (its lead moves the leg on later)
  await answerTop(element, "Yes");
  await expect.poll(top).toBe("mission/logo logo");
  expect(noted).toContain("name name: Yes");
  expect(heading()).toBe("2 to decide");

  // the last card: no Later
  await answerTop(element, "The round one");
  await expect.poll(top).toBe("agent a1");
  expect(heading()).toBe("1 to decide");
  expect(button(element, "Later")).toBeUndefined();

  await close();
});

test("a long ask is laid out to skim: the question, the context muted, a row per part, the pick marked", async () => {
  const { element, close } = await open([
    mission("logo", [
      ask(
        "logo",
        "Two drawn. Which logo? A: round. B: square. Pick: A, it reads at 16 px.",
        "2026-12-11T09:00:00Z",
      ),
    ]),
  ]);

  // the question in full weight, what came before it muted
  const card = () => element.querySelector("[data-card] [data-ask-text]") ?? document.body;
  await expect.poll(() => card().querySelector(".font-medium")?.textContent).toBe("Which logo?");
  expect(card().querySelector(".text-muted-foreground")?.textContent).toBe("Two drawn.");

  // a row per labelled part, the pick marked on its option and on its own row
  expect([...card().querySelectorAll("dt")].map((one) => one.textContent)).toEqual([
    "A",
    "B",
    "Pick",
  ]);
  expect([...card().querySelectorAll("dt[data-pick]")].map((one) => one.textContent)).toEqual([
    "A",
    "Pick",
  ]);
  expect(card().querySelector("dd")?.textContent).toBe("round.");

  await close();
});

test("nothing waits: all clear, in one line; answered here, it says so", async () => {
  const quiet = await open([mission("quiet", [])]);
  await expect
    .poll(() => quiet.element.querySelector("[data-clear]")?.textContent)
    .toBe("All clear.Nothing waits on you.");
  expect(quiet.element.querySelector('[aria-label="To decide"]')).toBeNull();
  await quiet.close();

  const one = await open([
    mission("name", [ask("name2", "Call it Mission?", "2026-12-11T08:00:00Z")]),
  ]);
  await expect.poll(() => one.element.querySelector("[data-card]")).not.toBeNull();
  await answerTop(one.element, "Yes");
  await expect
    .poll(() => one.element.querySelector("[data-clear]")?.textContent)
    .toBe("All clear.1 answered here, with their leads.");

  await one.close();
});

test("what landed: every mission's, the newest first, by day; each to its mission, with how it closed", async () => {
  const now = Date.now();
  const at = (ago: number) => new Date(now - ago).toISOString();
  const { element, close } = await open([
    mission(
      "app",
      [],
      [
        {
          at: at(60_000),
          kind: "ship",
          leg: "home",
          title: "The home: a deck over the journal",
          text: "shipped abc1234, live",
          result: "ok",
          proof: "behavior",
        },
        {
          at: at(86_400_000),
          kind: "leg",
          leg: "lifecycle",
          title: "lifecycle",
          text: "start, retire, new mission",
          result: "",
          proof: "",
        },
      ],
    ),
    mission(
      "perf",
      [],
      [
        {
          at: at(120_000),
          kind: "ship",
          leg: "psi",
          title: "",
          text: "psi=1 on both hosts",
          result: "fail",
          proof: "fact",
        },
      ],
    ),
  ]);
  const entries = () => [...element.querySelectorAll("[data-landed]")];
  await expect.poll(() => entries().length).toBe(3);

  // newest first, over missions; the days as headings
  expect(entries().map((one) => one.getAttribute("data-landed"))).toEqual([
    "mission/app",
    "mission/perf",
    "mission/app",
  ]);
  expect(
    [...element.querySelectorAll('[aria-label="Landed"] h3')].map((one) => one.textContent),
  ).toEqual(["Today", "Yesterday"]);
  const [ship, failed, leg] = entries().map(said);

  // a closed stream: what it was for, then how it closed; a tap opens its mission
  expect(ship).toMatchObject({
    href: "/m/mission/app",
    head: "The home: a deck over the journal",
    failed: false,
  });
  expect(ship?.all).toContain("shipped abc1234, live");
  // with no open line, its close says it; a failed check is marked
  expect(failed).toMatchObject({ head: "psi=1 on both hosts", failed: true });
  // a leg done: its text, and the leg
  expect(leg?.head).toBe("start, retire, new mission");
  expect(leg?.all).toContain("lifecycle done");

  await close();
});

test("a retire is in what landed: Retired, and what it parked", async () => {
  const { element, close } = await open([
    mission(
      "parked",
      [],
      [
        {
          at: new Date().toISOString(),
          kind: "retire",
          leg: "",
          title: "Retired",
          text: "3 open streams parked; claims freed: none",
          result: "",
          proof: "",
        },
      ],
    ),
  ]);
  await expect.poll(() => element.querySelector("[data-landed]")).not.toBeNull();
  const entry = element.querySelector("[data-landed]");
  if (!entry) throw new Error("no entry");

  expect(said(entry)).toMatchObject({ href: "/m/mission/parked", head: "Retired", failed: false });
  expect(entry.textContent).toContain("3 open streams parked");

  await close();
});
