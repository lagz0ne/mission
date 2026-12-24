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
import { userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { loadArchived } from "@/paseo/resume";
import { ArchivedScreen, ImportSession } from "@/paseo/resume-screen";

import { fakeLink, joined } from "./paseo-side";

// The archived agents' screen: each row resumes its agent, and its chat opens; a search reads again. Import session
// over the agents' list: a folder's sessions list, newest first, and a tap imports one; a provider not read says so.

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

const archivedPage = {
  entries: [
    {
      agent: { id: "x1", title: "m: mission/road-loop", archivedAt: "2026-12-11T10:24:10Z" },
      project: { projectName: "mission" },
    },
    {
      agent: { id: "x2", title: "m: create/throughput", archivedAt: "2026-12-11T08:53:57Z" },
      project: { projectName: "create" },
    },
  ],
  pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
};

const recentPage = {
  entries: [
    {
      providerId: "claude",
      providerLabel: "Claude",
      providerHandleId: "s1",
      cwd: "/repo",
      title: "Fix the build",
      firstPromptPreview: "Fix the build",
      lastPromptPreview: "ship it",
      lastActivityAt: "2026-12-12T06:32:06Z",
    },
  ],
  providerErrors: [{ provider: "easel", message: "timeout" }],
};

/** What the fake daemon answers each call; a refresh says the agent came back. */
const answers: Record<string, unknown> = {
  fetchAgentHistory: archivedPage,
  fetchRecentProviderSessions: recentPage,
  importAgent: { id: "a7" },
};

const refreshed = { agentId: "x1", requestId: "r1", timelineSize: 3 };

const setUp = async () => {
  const calls: string[] = [];
  const went: string[] = [];
  const down = new Set<string>();

  const fake = fakeLink([], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args[0])}`);

      if (down.has(method)) throw new Error("Paseo is down");

      return answers[method] ?? refreshed;
    },
  });
  const backend = paseo({ store: localStorage, go: (href) => went.push(href) });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  return { calls, went, down, live };
};

const button = (host: HTMLElement, text: string) => {
  const found = [...host.querySelectorAll("button")].find((one) => one.textContent === text);
  if (!found) throw new Error(`no ${text} button`);
  return found;
};

test("archived agents list newest first; Resume brings one back and opens its chat; a search reads again", async () => {
  const { calls, went, down, live } = await setUp();
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/agents/archived",
        component: ArchivedScreen,
      }),
      createRoute({ getParentRoute: () => root, path: "/agents", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/agents/archived"] }),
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

  // before the route's read lands, the screen says so
  await expect.poll(() => host.textContent).toContain("Reading…");
  await live.run(loadArchived, { input: { search: "" } });
  const rows = () => [...host.querySelectorAll("li")].map((one) => one.textContent);
  await expect
    .poll(rows)
    .toEqual(["m: mission/road-loopmission12-11Resume", "m: create/throughputcreate12-11Resume"]);

  await userEvent.click(button(host, "Resume"));
  await expect.poll(() => went).toEqual(["/agents/x1"]);
  expect(calls.at(-1)).toBe('refreshAgent "x1"');
  await expect.poll(rows).toEqual(["m: create/throughputcreate12-11Resume"]);

  // a resume that fails says why on its row
  down.add("refreshAgent");
  await userEvent.click(button(host, "Resume"));
  await expect.poll(() => host.querySelector("li [role=alert]")?.textContent).toBe("Paseo is down");

  const search = host.querySelector('input[name="search"]');
  if (!(search instanceof HTMLInputElement)) throw new Error("no search");
  await userEvent.fill(search, "road");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => calls.at(-1)).toContain('"search":"road"');

  down.add("fetchAgentHistory");
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => host.querySelector("[role=alert]")?.textContent)
    .toBe("Could not read the archived agents: Paseo is down");

  await act(async () => page.unmount());
  host.remove();
  await live.close();
});

test("Import session lists a folder's sessions; a tap imports one and opens its chat", async () => {
  const { calls, went, live } = await setUp();
  const host = document.createElement("div");
  document.body.append(host);
  const page = createRoot(host);
  await act(async () =>
    page.render(
      <ScopeProvider scope={live}>
        <ImportSession />
      </ScopeProvider>,
    ),
  );

  const open = host.querySelector('summary[aria-label="Import session"]');
  if (!(open instanceof HTMLElement)) throw new Error("no Import session");
  await act(async () => open.click());
  const folder = host.querySelector('input[name="cwd"]');
  if (!(folder instanceof HTMLInputElement)) throw new Error("no folder");
  await userEvent.fill(folder, "/repo");
  await userEvent.click(button(host, "Find sessions"));

  await expect
    .poll(() => host.querySelector("li")?.textContent)
    .toBe("Fix the buildclaude · 12-12 06:32 · /repo");
  expect(calls.at(-1)).toBe('fetchRecentProviderSessions {"limit":30,"cwd":"/repo"}');
  expect(host.textContent).toContain("Not read: easel: timeout");

  const row = host.querySelector("li button");
  if (!(row instanceof HTMLElement)) throw new Error("no session");
  await userEvent.click(row);
  await expect.poll(() => went).toEqual(["/agents/a7"]);
  expect(calls.at(-1)).toBe(
    'importAgent {"providerId":"claude","providerHandleId":"s1","cwd":"/repo"}',
  );

  await act(async () => page.unmount());
  host.remove();
  await live.close();
});

test("Paseo down: the archived page says so, and reads by itself, with its search, once Paseo is back", async () => {
  // a read asked while Paseo is down never answers, as the daemon client holds it
  const asked: string[] = [];
  const paseoIs = { down: true };
  const held = Promise.withResolvers<unknown>();
  const fake = fakeLink([], true, {
    call: async (_, args) => {
      asked.push(JSON.stringify(args[0]));
      return paseoIs.down ? held.promise : archivedPage;
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/agents/archived",
        component: ArchivedScreen,
      }),
      createRoute({ getParentRoute: () => root, path: "/agents", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/agents/archived"] }),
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

  try {
    // the route's read
    void live.run(loadArchived, { input: { search: "road" } }).catch(() => undefined);
    await expect.poll(() => asked.length).toBe(1);
    await expect
      .poll(() => host.querySelector("[role=status]")?.textContent)
      .toBe("Paseo is out of reach. The list loads when it is back.");

    paseoIs.down = false;
    fake.tell({ kind: "reach", reach: "on" });
    await expect
      .poll(() => [...host.querySelectorAll("li")].map((one) => one.textContent))
      .toHaveLength(2);
    expect(host.querySelector("[role=status]")).toBeNull();
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain('"search":"road"');
  } finally {
    held.resolve(archivedPage);
    await act(async () => page.unmount());
    host.remove();
    await live.close();
  }
});
