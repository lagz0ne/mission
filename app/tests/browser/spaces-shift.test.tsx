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
import { page as browser } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { WorkspacesScreen } from "@/paseo/spaces-screen";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

// The Workspaces list draws in place (the sweep, run 24, desktop: 0.332). A row is drawn only near the view
// (content-visibility), and a row not drawn yet holds its place at a guessed height: a guess 20 px taller than the row
// moved every section down the page as the rows drew, 400 px for 20 rows. Rows far down, drawn as they scroll into
// view, must not change height either.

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

/** Six projects of six workspaces, as the daemon lists them: the newest first, by project. */
const spaces = Array.from({ length: 36 }, (_, at) =>
  JSON.parse(
    JSON.stringify({
      id: `w${at}`,
      projectId: `p${Math.floor(at / 6)}`,
      projectDisplayName: `project-${Math.floor(at / 6)}`,
      projectRootPath: `/p${Math.floor(at / 6)}`,
      workspaceDirectory: `/p${Math.floor(at / 6)}/w${at}`,
      projectKind: "git",
      workspaceKind: "worktree",
      name: `w${at}`,
      title: `m: project-${Math.floor(at / 6)}/leg-${at}`,
      status: "idle",
      branch: `leg-${at}`,
      diffStat: { additions: at, deletions: 1 },
      createdAt: "2026-12-13T08:00:00Z",
      updatedAt: `2026-12-13T09:${String(59 - at).padStart(2, "0")}:00Z`,
    }),
  ),
);

/** Two frames: what a change drew is on the page. */
const frames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

test("the workspaces list draws in place: no layout shift as its rows draw, and a row far down keeps its height once drawn", async () => {
  await browser.viewport(1440, 900);
  const fake = fakeLink([], false, {}, spaces);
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
  host.className = "flex flex-col";
  host.style.cssText = "position:fixed;inset:0";
  document.body.append(host);

  // what moved, from before the list's first frame
  const seen: { value: number; nodes: string[] }[] = [];
  const watch = new PerformanceObserver((list) => {
    for (const one of list.getEntries()) {
      const sources: unknown = Reflect.get(one, "sources");
      const nodes = Array.isArray(sources)
        ? sources.map((source: unknown) => {
            const node: unknown = Reflect.get(Object(source), "node");
            return node instanceof Element ? (node.getAttribute("aria-label") ?? node.tagName) : "";
          })
        : [];
      seen.push({ value: Number(Reflect.get(one, "value")), nodes });
    }
  });
  watch.observe({ type: "layout-shift" });

  const page = createRoot(host);
  await act(async () =>
    page.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  await expect.poll(() => host.querySelectorAll("li[data-space]").length).toBe(36);
  await frames();
  await frames();
  const total = seen.reduce((sum, one) => sum + one.value, 0);

  // a row in view, drawn, and the last, far below the view: one height
  const rows = [...host.querySelectorAll("li[data-space]")];
  // (each a section's last: the others have a line under them)
  const height = (one: Element | undefined) =>
    Math.round(one?.getBoundingClientRect().height ?? -1);
  const drawn = height(rows[5]);
  const below = height(rows.at(-1));
  watch.disconnect();

  console.info("spaces-shift", JSON.stringify({ total, seen, drawn, below }));
  expect({ shift: total < 0.001, below }).toEqual({ shift: true, below: drawn });

  await act(async () => page.unmount());
  host.remove();
  await live.close();
});

/** The Workspaces screen and a screen away from it, on a tab whose daemon lists these workspaces. */
async function away(listed: typeof spaces) {
  const fake = fakeLink([], false, {}, listed);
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
  // the server has read the daemon's list (the fake tells it a tick after its watch), as a live server long has
  await new Promise((done) => setTimeout(done, 30));
  const host = document.createElement("div");
  host.className = "flex flex-col";
  host.style.cssText = "position:fixed;inset:0";
  document.body.append(host);

  // each text the page ever put in, however briefly it stayed
  const texts: string[] = [];
  const watch = new MutationObserver((changes) => {
    for (const change of changes) {
      for (const node of change.addedNodes) texts.push(node.textContent ?? "");
    }
  });
  watch.observe(host, { childList: true, subtree: true, characterData: true });

  const page = createRoot(host);
  await act(async () =>
    page.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  const close = async () => {
    watch.disconnect();
    await act(async () => page.unmount());
    host.remove();
    await live.close();
  };
  return { host, router, texts, close };
}

test('the workspaces list says "No workspaces yet." only once its answer is in and empty: never as it opens, nor after Back', async () => {
  const { host, router, texts, close } = await away(spaces);
  const shown = () => host.querySelectorAll("li[data-space]").length;
  await expect.poll(shown).toBe(36);

  // away, and Back: the list again, from its answer
  await act(async () => router.history.push("/away"));
  await expect.poll(() => host.textContent).toBe("Away");
  await act(async () => router.history.back());
  await expect.poll(shown).toBe(36);
  await frames();

  // and once more, by a link's way in
  await act(async () => router.history.push("/away"));
  await expect.poll(() => host.textContent).toBe("Away");
  await act(async () => router.history.push("/workspaces"));
  await expect.poll(shown).toBe(36);
  await frames();

  const empty = texts.filter((one) => one.includes("No workspaces yet."));
  console.info("spaces-empty", JSON.stringify({ added: texts.length, empty: empty.length }));
  expect(empty).toEqual([]);
  await close();

  // a daemon with none: the list says so, once its answer is in
  const none = await away([]);
  await expect.poll(() => none.host.textContent).toContain("No workspaces yet.");
  expect(none.host.querySelectorAll("li[data-space]").length).toBe(0);
  await none.close();
});
