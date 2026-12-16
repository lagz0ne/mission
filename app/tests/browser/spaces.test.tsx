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
  expect(
    host.querySelector("header a[aria-label='Back to the missions'][href='/']"),
  ).not.toBeNull();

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

test("the workspaces list holds its order while it is open: a change or a new workspace moves no section and no row; a new project comes last, one with none left goes; the next visit sorts again", async () => {
  const fake = fakeLink([], false, {}, [
    space("a1", "alpha", { updatedAt: "2026-12-13T09:10:00Z" }),
    space("a2", "alpha", { updatedAt: "2026-12-13T09:05:00Z" }),
    space("b1", "beta", { updatedAt: "2026-12-13T09:20:00Z" }),
  ]);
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
      createRoute({ getParentRoute: () => root, path: "/away", component: () => <p>Away</p> }),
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
  // each section with its rows, in the order drawn, and where each row sits
  const drawn = () =>
    [...host.querySelectorAll("section")].map(
      (one) =>
        `${one.getAttribute("aria-label")}: ${[...one.querySelectorAll("li[data-space]")]
          .map((row) => row.getAttribute("data-space"))
          .join(" ")}`,
    );
  const tops = () =>
    [...host.querySelectorAll("li[data-space]")].map(
      (row) => `${row.getAttribute("data-space")} ${Math.round(row.getBoundingClientRect().top)}`,
    );

  // as it opens: the newest project first, the newest row first
  await expect.poll(drawn).toEqual(["beta: b1", "alpha: a1 a2"]);
  const before = tops();

  // a row of alpha changes, newer than beta: no section moves, no row moves
  const moved: number[] = [];
  const watch = new PerformanceObserver((list) =>
    list.getEntries().forEach((one) => moved.push(Number(Reflect.get(one, "value")))),
  );
  watch.observe({ type: "layout-shift" });
  await act(async () =>
    fake.tellSpaces({
      kind: "space",
      entry: space("a2", "alpha", { status: "running", updatedAt: "2026-12-13T09:30:00Z" }),
    }),
  );
  await expect
    .poll(() => host.querySelector("[data-space=a2] [aria-label=running]"))
    .not.toBeNull();
  await new Promise<void>((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => done())),
  );
  watch.disconnect();
  expect({ drawn: drawn(), tops: tops(), moved }).toEqual({
    drawn: ["beta: b1", "alpha: a1 a2"],
    tops: before,
    moved: [],
  });

  // a new workspace in alpha comes last in alpha; a new project comes last
  await act(async () =>
    fake.tellSpaces({
      kind: "space",
      entry: space("a3", "alpha", { updatedAt: "2026-12-13T09:40:00Z" }),
    }),
  );
  await act(async () =>
    fake.tellSpaces({
      kind: "space",
      entry: space("c1", "gamma", { updatedAt: "2026-12-13T09:35:00Z" }),
    }),
  );
  await expect.poll(drawn).toEqual(["beta: b1", "alpha: a1 a2 a3", "gamma: c1"]);

  // away and back: sorted again, the newest first
  await act(async () => router.history.push("/away"));
  await expect.poll(() => host.textContent).toBe("Away");
  await act(async () => router.history.back());
  await expect.poll(drawn).toEqual(["alpha: a3 a2 a1", "gamma: c1", "beta: b1"]);

  // a project whose workspaces all go: its section goes
  await act(async () => fake.tellSpaces({ kind: "space-gone", id: "c1" }));
  await expect.poll(drawn).toEqual(["alpha: a3 a2 a1", "beta: b1"]);

  await act(async () => page.unmount());
  host.remove();
  await live.close();
});

test("the workspaces list holds its projects' order when a project's first row goes, and through an empty answer while open", async () => {
  const fake = fakeLink([], false, {}, [
    space("a1", "alpha", { updatedAt: "2026-12-13T09:30:00Z" }),
    space("b1", "beta", { updatedAt: "2026-12-13T09:20:00Z" }),
    space("a2", "alpha", { updatedAt: "2026-12-13T09:05:00Z" }),
  ]);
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
  const drawn = () =>
    [...host.querySelectorAll("section")].map(
      (one) =>
        `${one.getAttribute("aria-label")}: ${[...one.querySelectorAll("li[data-space]")]
          .map((row) => row.getAttribute("data-space"))
          .join(" ")}`,
    );
  await expect.poll(drawn).toEqual(["alpha: a1 a2", "beta: b1"]);

  // alpha's first row goes (archived): alpha keeps its place above beta
  await act(async () => fake.tellSpaces({ kind: "space-gone", id: "a1" }));
  await expect.poll(drawn).toEqual(["alpha: a2", "beta: b1"]);

  // an empty answer, then the rows again with beta newer: the order held before stays
  await act(async () => fake.tellSpaces({ kind: "spaces", entries: [] }));
  await expect.poll(() => host.textContent).toContain("No workspaces yet.");
  await act(async () =>
    fake.tellSpaces({
      kind: "spaces",
      entries: [
        space("b1", "beta", { updatedAt: "2026-12-13T09:50:00Z" }),
        space("a2", "alpha", { updatedAt: "2026-12-13T09:05:00Z" }),
      ],
    }),
  );
  await expect.poll(drawn).toEqual(["alpha: a2", "beta: b1"]);

  await act(async () => page.unmount());
  host.remove();
  await live.close();
});

/** Paseo's diff of a workspace: a changed file with each kind of line, a picture, and one too large to show. */
const diff = {
  files: [
    {
      path: "src/a.ts",
      isNew: false,
      isDeleted: false,
      additions: 1,
      deletions: 1,
      hunks: [
        {
          lines: [
            { type: "header", content: "@@ -1,2 +1,2 @@" },
            { type: "context", content: "keep" },
            { type: "remove", content: "old" },
            { type: "add", content: "new" },
          ],
        },
      ],
    },
    {
      path: "logo.png",
      isNew: true,
      isDeleted: false,
      additions: 0,
      deletions: 0,
      hunks: [],
      status: "binary",
    },
  ],
  error: null,
};

test("a mission's brief shows the workspace its lead works in: branch, lines, pull request, labels, the label menu", async () => {
  // what Paseo was asked, and what it answers next: a value, or a throw
  const asked: string[] = [];
  let answer: unknown = diff;
  const fake = fakeLink(
    [],
    false,
    {
      call: async (method, args) => {
        asked.push(`${method} ${JSON.stringify(args)}`);
        if (answer instanceof Error) throw answer;

        return answer;
      },
    },
    [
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
    ],
  );
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  // in a router, as in the brief: its terminals are a link
  const root = createRootRoute({
    component: () => (
      <>
        <MissionSpace project="mission" slug="app" />
        <MissionSpace project="mission" slug="other" />
      </>
    ),
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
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

  // the lead's workspace, in one line to skim; a mission whose lead works in none shows nothing
  const shown = () => host.querySelector("[data-mission-space='mission/app']");
  await expect.poll(() => shown()?.textContent).toBe("BranchfeatChanges+12 −3PR#9LabelsuiChangesCommits");
  expect(host.querySelectorAll("[data-mission-space]").length).toBe(1);
  expect(shown()?.querySelector("[aria-label='Labels of m: mission/app']")).not.toBeNull();
  expect(
    shown()?.querySelector("[aria-label='Terminals of m: mission/app']")?.getAttribute("href"),
  ).toBe("/workspaces/w1/terminals");
  expect(asked).toEqual([]);

  // Changes, opened: Paseo reads what is not committed; each file with its lines
  const at = (selector: string) => shown()?.querySelector<HTMLElement>(selector) ?? document.body;
  const tap = (selector: string) => act(async () => at(selector).click());
  const files = () =>
    [...(shown()?.querySelectorAll("[data-file]") ?? [])].map((one) => one.textContent);
  await tap("summary");
  await expect.poll(files).toEqual(["src/a.ts+1−1", "logo.pngnew+0−0"]);
  expect(asked).toEqual(['getCheckoutDiff ["/mission/w1",{"mode":"uncommitted"}]']);

  // a tap on a file shows its diff as git prints it, another hides it; a picture has no lines
  const lines = () =>
    [...(shown()?.querySelectorAll("[data-line]") ?? [])].map((one) => one.textContent);
  await tap("[data-file='src/a.ts'] button");
  expect(lines()).toEqual(["@@ -1,2 +1,2 @@", " keep", "-old", "+new"]);
  await tap("[data-file='src/a.ts'] button");
  expect(lines()).toEqual([]);
  await tap("[data-file='logo.png'] button");
  expect(at("[data-file='logo.png']").textContent).toContain("Not text");

  // the branch against its base: Paseo says why it cannot; Paseo down: the list says so
  answer = { files: [], error: { message: "no base branch" } };
  await tap("[aria-label='Which changes'] button:last-child");
  await expect.poll(() => at("[role=alert]").textContent).toBe("Not read: no base branch");
  expect(asked[1]).toBe('getCheckoutDiff ["/mission/w1",{"mode":"base"}]');
  answer = new Error("Paseo is down");
  await tap("[aria-label='Which changes'] button:first-child");
  await expect.poll(() => at("[role=alert]").textContent).toContain("Paseo is down");

  // folded again: no lines drawn, nothing read; opened while Paseo is down, or says no, the list says why
  await tap("summary");
  await expect.poll(files).toEqual([]);
  expect(asked).toHaveLength(3);
  expect(shown()?.querySelector("[role=alert]")).toBeNull();
  await tap("summary");
  await expect.poll(() => at("[role=alert]").textContent).toContain("Paseo is down");
  await tap("summary");
  answer = { files: [], error: { message: "not a git folder" } };
  await tap("summary");
  await expect.poll(() => at("[role=alert]").textContent).toBe("Not read: not a git folder");
  expect(asked).toHaveLength(5);

  await act(async () => page.unmount());
  host.remove();
  await live.close();
});
