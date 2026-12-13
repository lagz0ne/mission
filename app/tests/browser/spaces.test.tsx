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
import type { Daemon } from "@/paseo/daemon";
import { MissionSpace, WorkspacesScreen } from "@/paseo/spaces-screen";

import { fakeLink, joined } from "./paseo-side";

// The Workspaces screen: Paseo's workspaces by project, each with its state, branch, lines, pull request and labels;
// a lead's opens its mission. The label menu gives and takes a label, and makes a new one in a colour.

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

/** A workspace as the daemon lists it: the fields a row reads, and `more`. */
const space = (id: string, project: string, more: object = {}) =>
  JSON.parse(
    JSON.stringify({
      id,
      projectId: project,
      projectDisplayName: project,
      projectRootPath: `/${project}`,
      workspaceDirectory: `/${project}/${id}`,
      projectKind: "git",
      workspaceKind: "worktree",
      name: id,
      status: "idle",
      createdAt: "2026-12-13T08:00:00Z",
      ...more,
    }),
  );

test("workspaces list by project with their facts and labels; the label menu gives, takes and makes a label", async () => {
  const calls: string[] = [];
  let down = false;
  const fake = fakeLink(
    [],
    false,
    {
      call: async (method, args) => {
        if (down) throw new Error("Paseo is down");
        calls.push(`${method} ${JSON.stringify(args[0])}`);
        return {};
      },
    },
    [
      space("w1", "mission", {
        title: "m: mission/app",
        status: "running",
        gitRuntime: { currentBranch: "feat", isDirty: true },
        diffStat: { additions: 210, deletions: 4 },
        githubRuntime: {
          pullRequest: { number: 7, title: "Spaces", url: "https://example.com/7", state: "open" },
        },
        labels: ["ui"],
        metadata: { mission: { key: "mission/app" } },
        updatedAt: "2026-12-13T09:00:00Z",
      }),
      space("w2", "create", { branch: "main" }),
    ],
  );
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/workspaces", component: WorkspacesScreen }),
      createRoute({ getParentRoute: () => root, path: "/m/$project/$slug", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/workspaces"] }),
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
  fake.tellSpaces({ kind: "label", label: { name: "ui", color: "sky" } });

  // by project, the newest change first; a lead's workspace names its mission and shows all a row has
  await expect
    .poll(() => [...host.querySelectorAll("section")].map((one) => one.getAttribute("aria-label")))
    .toEqual(["mission", "create"]);
  const lead = host.querySelector("[data-space=w1]");
  await expect.poll(() => lead?.textContent).toBe("m: mission/app#7feat+210 −4ui");
  expect(lead?.querySelector("a")?.getAttribute("href")).toBe("/m/mission/app");
  expect(lead?.querySelector("[aria-label=running]")?.className).toContain("bg-leg-now");
  await expect
    .poll(() => lead?.querySelector("[data-label=ui] span")?.className)
    .toContain("bg-sky-500");
  expect(host.querySelector("[data-space=w2]")?.textContent).toBe("w2main");
  // on a phone the bar's first thing is the way back to the missions
  expect(host.querySelector("header a[aria-label='Back to the missions'][href='/']")).not.toBeNull();

  // its menu: a tap on a label it has takes it off
  const menu = host.querySelector<HTMLButtonElement>("[aria-label='Labels of m: mission/app']");
  await act(async () => menu?.click());
  await expect.poll(() => document.body.querySelector("[aria-pressed=true]")).not.toBeNull();
  await act(async () =>
    document.body.querySelector<HTMLButtonElement>("[aria-pressed=true]")?.click(),
  );
  await expect
    .poll(() => calls)
    .toEqual([
      'setWorkspaceLabel {"workspaceId":"w1","label":{"name":"ui","color":"sky"},"assigned":false}',
    ]);

  // a new name in a colour makes the label and gives it
  const name = document.body.querySelector<HTMLInputElement>("[aria-label='New label']");
  if (!name) throw new Error("no New label field");
  name.value = "  review ";
  document.body.querySelector<HTMLInputElement>("[aria-label=teal]")?.click();
  await act(async () => name.form?.requestSubmit());
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1]).toBe(
    'setWorkspaceLabel {"workspaceId":"w1","label":{"name":"review","color":"teal"},"assigned":true}',
  );

  // Paseo down: the menu says why
  down = true;
  name.value = "later";
  await act(async () => name.form?.requestSubmit());
  await expect.poll(() => document.body.textContent).toContain("Not labelled: Paseo is down");

  await act(async () => page.unmount());
  host.remove();
  await live.close();
});

test("a mission's brief shows the workspace its lead works in: branch, lines, pull request, labels, the label menu", async () => {
  const fake = fakeLink([], false, { call: async () => ({}) }, [
    space("w1", "mission", {
      title: "m: mission/app",
      status: "running",
      gitRuntime: { currentBranch: "feat", isDirty: true },
      diffStat: { additions: 12, deletions: 3 },
      githubRuntime: {
        pullRequest: { number: 9, title: "Brief", url: "https://example.com/9", state: "open" },
      },
      labels: ["ui"],
      metadata: { mission: { key: "mission/app" } },
      updatedAt: "2026-12-13T09:00:00Z",
    }),
  ]);
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const page = createRoot(host);
  await act(async () =>
    page.render(
      <ScopeProvider scope={live}>
        <MissionSpace project="mission" slug="app" />
        <MissionSpace project="mission" slug="other" />
      </ScopeProvider>,
    ),
  );

  // the lead's workspace, in one line to skim; a mission whose lead works in none shows nothing
  const shown = () => host.querySelector("[data-mission-space='mission/app']");
  await expect.poll(() => shown()?.textContent).toBe("Workspace#9feat+12 −3ui");
  expect(host.querySelectorAll("[data-mission-space]").length).toBe(1);
  expect(shown()?.querySelector("[aria-label='Labels of m: mission/app']")).not.toBeNull();

  await act(async () => page.unmount());
  host.remove();
  await live.close();
});
