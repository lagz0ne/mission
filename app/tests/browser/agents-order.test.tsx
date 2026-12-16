import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { holdAgents } from "@/paseo/agents-order";
import { agents } from "@/paseo/chat";
import { AgentsScreen } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

// The agents' screen keeps the order it opened on: an agent at work does not jump to the top under the finger. A new
// agent goes on top, tinted a moment; one that leaves fades out, then goes (the human, 12-16: "highlight only"); the
// next open sorts again.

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

/** An agent as the daemon lists it, last updated at `hour`. */
const entry = (id: string, title: string, hour: number) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id,
        title,
        status: "idle",
        provider: "claude",
        workspaceId: "w1",
        cwd: "/repo",
        createdAt: "2026-12-15T08:00:00Z",
        updatedAt: `2026-12-15T${String(hour).padStart(2, "0")}:00:00Z`,
        requiresAttention: false,
        labels: {},
        pendingPermissions: [],
      },
      project: { projectName: "mission" },
    }),
  );

test("the agents keep the order the screen opened on; a new one goes on top; the next open sorts again", async () => {
  const fake = fakeLink(
    [entry("a1", "one", 12), entry("a2", "two", 11), entry("a3", "three", 10)],
    false,
    {},
  );
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  // as in the app, where the page's first data has the agents before the screen opens
  await expect.poll(() => live.resolve(agents).length).toBe(3);
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      // as src/routes.tsx: entering the screen holds the list's order
      createRoute({
        getParentRoute: () => root,
        path: "/agents",
        onEnter: () => void live.run(holdAgents),
        component: AgentsScreen,
      }),
      createRoute({ getParentRoute: () => root, path: "/agents/$agent", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/agents"] }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const page = createRoot(host);
  await act(async () =>
    page.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  const rows = () => [...host.querySelectorAll("li")].map((one) => one.textContent);
  const listed = () => live.resolve(agents).map((one) => one.title);

  await expect.poll(rows).toEqual(["onemission", "twomission", "threemission"]);

  // the last one works: the live list has it first, the screen keeps it in its place
  await act(async () => fake.tell({ kind: "upsert", entry: entry("a3", "three at work", 13) }));
  await expect.poll(() => rows()[2]).toBe("three at workmission");
  expect(listed()[0]).toBe("three at work");
  expect(rows()).toEqual(["onemission", "twomission", "three at workmission"]);

  // a new agent goes on top
  await act(async () => fake.tell({ kind: "upsert", entry: entry("a4", "four", 14) }));
  await expect
    .poll(rows)
    .toEqual(["fourmission", "onemission", "twomission", "three at workmission"]);
  // the new one is tinted a moment; the rows the screen opened with are not
  const marked = () => [...host.querySelectorAll("li")].map((one) => one.hasAttribute("data-new"));
  expect(marked()).toEqual([true, false, false, false]);
  expect(getComputedStyle(host.querySelector("li[data-new]") ?? host).animationName).toBe("agent-new");

  // one leaves: its row stays a moment as it fades out, then goes; the rest keep their order
  await act(async () => fake.tell({ kind: "remove", id: "a2" }));
  expect(host.querySelectorAll("li").length).toBe(4);
  await expect.poll(rows, { timeout: 3000 }).toEqual(["fourmission", "onemission", "three at workmission"]);

  // away and back: the screen sorts as the live list does
  await act(async () => router.navigate({ to: "/agents/$agent", params: { agent: "a1" } }));
  await act(async () => router.navigate({ to: "/agents" }));
  await expect.poll(rows).toEqual(listed().map((title) => `${title}mission`));

  await act(async () => page.unmount());
  host.remove();
  await live.close();
});
