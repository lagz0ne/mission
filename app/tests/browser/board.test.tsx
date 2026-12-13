import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { BoardScreen } from "@/board/board-screen";
import { missions, type Mission } from "@/board/contract";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";

import { fakeLink, serverSide, tabSide } from "./paseo-side";

const leg = (name: string, state: Mission["legs"][number]["state"]) => ({
  leg: name,
  state,
  text: `${name} text`,
  since: "2026-12-11T10:00:00Z",
});

const mission = (slug: string, state: Mission["state"], last: string, said: string): Mission => ({
  project: "mission",
  slug,
  legs: [leg("plan", "done"), leg("build", state === "ask" ? "ask" : state)],
  state,
  last,
  focus: { leg: "build", text: said, more: 0 },
});

// One lead in Paseo, the lead of mission/app, as the server's link to the daemon lists it.
const lead = fakeLink(
  JSON.parse(
    JSON.stringify([
      {
        agent: {
          id: "lead-1",
          title: "m: mission/app",
          status: "running",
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

test("the Missions list: three bands, a row that follows its mission, and a link to its lead", async () => {
  const paseoSide = serverSide(lead.link);
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      ...paseoSide.capsules,
      memory.server({ services: [board.live, ...paseoSide.services] }),
    ],
    presets: paseoSide.presets,
  }).ready;
  const write = server.controller(missions);
  write.set(mission("quiet-one", "done", "2026-12-10T00:00:00Z", "all done"));
  write.set(mission("app", "now", "2026-12-11T12:00:00Z", "building the board"));
  write.set(mission("asks", "ask", "2026-12-11T09:00:00Z", "which logo?"));
  // quiet for more than 7 days before the newest step: not active
  write.set(mission("long-ago", "done", "2026-11-20T00:00:00Z", "long done"));

  const backend = paseo({ store: localStorage, go: () => undefined });
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      ...tabSide(),
      shell(),
      backend,
    ],
    presets: [preset(backend.daemon, async () => daemon)],
  }).ready;

  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/missions", component: BoardScreen }),
      createRoute({ getParentRoute: () => root, path: "/agents/$agent", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/missions"] }),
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

  const rows = () => [...element.querySelectorAll("[data-mission]")];
  // Asks, then what moves, then what is quiet; a rule of ink where each band starts.
  await expect
    .poll(() => rows().map((row) => row.getAttribute("data-mission")))
    .toEqual(["mission/asks", "mission/app", "mission/quiet-one"]);
  expect(rows().map((row) => row.className.includes("border-t-foreground"))).toEqual([
    false,
    true,
    true,
  ]);

  // A lead that runs: its dot. Each key opens its mission's sheet, with a lead or not.
  const app = element.querySelector("[data-mission='mission/app']");
  await expect.poll(() => app?.querySelector("[aria-label='Lead running']")).not.toBeNull();
  expect(app?.querySelector("a")?.getAttribute("href")).toBe("/missions?m=mission%2Fapp");
  expect(element.querySelector("[data-mission='mission/asks'] a")?.getAttribute("href")).toBe(
    "/missions?m=mission%2Fasks",
  );
  expect(element.querySelector("[data-mission='mission/asks'] [aria-label^='Lead']")).toBeNull();

  // Only the active ones; the older one is a tap away, and a tap hides it again.
  const olderRow = () => element.querySelector<HTMLButtonElement>("[aria-label='Older missions']");
  expect(olderRow()?.textContent).toBe("1 older mission, quiet over 7 days");
  await act(async () => olderRow()?.click());
  await expect
    .poll(() => rows().map((row) => row.getAttribute("data-mission")))
    .toEqual(["mission/asks", "mission/app", "mission/quiet-one", "mission/long-ago"]);
  await act(async () => element.querySelector<HTMLButtonElement>("[aria-label='Active only']")?.click());
  await expect.poll(() => rows().length).toBe(3);

  // The server writes the mission again: its row says the new line.
  await act(async () => write.set(mission("app", "now", "2026-12-11T12:05:00Z", "rows draw once")));
  await expect
    .poll(() => element.querySelector("[data-mission='mission/app']")?.textContent)
    .toContain("rows draw once");

  page.unmount();
  await tab.close();
  await server.close();
});
