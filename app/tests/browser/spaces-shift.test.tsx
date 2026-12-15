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
import { page as browser } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { workspaces } from "@/paseo/contract";
import type { Daemon } from "@/paseo/daemon";
import { WorkspacesScreen } from "@/paseo/spaces-screen";

import "@/style.css";

import { fakeLink, joined, serverSide, tabSide } from "./paseo-side";

// The Workspaces list draws in place (the sweep, run 24, desktop: 0.332). A row is drawn only near the view
// (content-visibility), and a row not drawn yet holds its place at a guessed height: a guess 20 px taller than the row
// moved every section down the page as the rows drew, 400 px for 20 rows. So every row is one height, the guess's,
// whatever its facts (a long branch, labels, none at all), on a desktop and on a phone; and a row far down keeps that
// height once it scrolls into view and draws.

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

/** A row's facts, by its place in its project: a branch and lines; a long branch and five labels; labels; none at all. */
const factsOf = (at: number) =>
  [
    { branch: at === 0 ? "main" : `leg-${at}`, diffStat: { additions: at, deletions: 1 } },
    {
      branch: `feature/${at}-a-branch-name-long-enough-to-run-past-the-room-a-phone-row-has-for-it`,
      labels: ["ui", "review", "backend", "urgent", "later"],
    },
    { branch: `leg-${at}`, labels: ["ui", "review", "backend", "urgent", "later"] },
    {},
    { branch: `leg-${at}`, gitRuntime: { currentBranch: `leg-${at}`, isDirty: true } },
    { branch: `leg-${at}`, diffStat: { additions: 1200, deletions: 340 }, labels: ["ui"] },
  ][at % 6];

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
      createdAt: "2026-12-13T08:00:00Z",
      updatedAt: `2026-12-13T09:${String(59 - at).padStart(2, "0")}:00Z`,
      ...factsOf(at),
    }),
  ),
);

/** Two frames: what a change drew is on the page. */
const frames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** A row's height but the line under it (each row has one but a section's last). */
const heightOf = (one: Element) =>
  Math.round(
    one.getBoundingClientRect().height - Number.parseFloat(getComputedStyle(one).borderBottomWidth),
  );

/**
 * The branches on one line, as drawn: a long one beside five labels keeps six characters (`kept`), all of it in its
 * tip, and the facts' tip names every label; a short one (main) is as wide as its name, its diff stat after it at the
 * facts' gap (gap-x-2.5), counted from the end of its name, not of its box.
 */
function branchesOf(host: HTMLElement) {
  const probe = document.createElement("span");
  probe.className = "absolute font-mono text-xs";
  probe.textContent = "000000";
  host.append(probe);
  const six = probe.getBoundingClientRect().width;
  probe.remove();

  const branch = host.querySelector("[data-space=w1] p span.font-mono") ?? host;
  const short = host.querySelector("[data-space=w0] p span.font-mono") ?? host;
  const text = document.createRange();
  text.selectNodeContents(short);
  const stat = short.nextElementSibling ?? host;
  return {
    six,
    kept: branch.getBoundingClientRect().width >= six - 0.5,
    gap: Math.round(stat.getBoundingClientRect().left - text.getBoundingClientRect().right),
    tips: {
      branch: branch.getAttribute("title"),
      labels: branch.parentElement?.getAttribute("title"),
    },
  };
}

test.each([
  ["desktop", 1440, 900],
  ["phone", 414, 896],
])(
  "on a %s the workspaces list draws in place: no layout shift as its rows draw; every row the height a row not drawn yet holds, before and after it scrolls into view",
  async (view, width, height) => {
    await browser.viewport(width, height);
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
        createRoute({
          getParentRoute: () => root,
          path: "/workspaces",
          component: WorkspacesScreen,
        }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/workspaces"] }),
    });
    const host = document.createElement("div");
    host.className = "flex flex-col";
    host.style.cssText = "position:fixed;inset:0";
    document.body.append(host);

    // what moved, from before the list's first frame
    const seen: { value: number; nodes: string[] }[] = [];
    const keep = (entries: PerformanceEntryList) => {
      for (const one of entries) {
        const sources: unknown = Reflect.get(one, "sources");
        const nodes = Array.isArray(sources)
          ? sources.map((source: unknown) => {
              const node: unknown = Reflect.get(Object(source), "node");
              return node instanceof Element
                ? (node.getAttribute("aria-label") ?? node.tagName)
                : "";
            })
          : [];
        seen.push({ value: Number(Reflect.get(one, "value")), nodes });
      }
    };
    const watch = new PerformanceObserver((list) => keep(list.getEntries()));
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
    keep(watch.takeRecords());
    watch.disconnect();
    const total = seen.reduce((sum, one) => sum + one.value, 0);

    // the last row is far below the view, not drawn: the height a row holds until it draws
    const rows = [...host.querySelectorAll("li[data-space]")];
    const last = rows.at(-1) ?? host;
    const held = heightOf(last);
    const off = () =>
      rows
        .map((one) => [one.getAttribute("data-space") ?? "", heightOf(one)] as const)
        .filter(([, one]) => one !== held);
    const before = off();

    // scrolled into view, the last draws; it and every row are still that height
    last.scrollIntoView();
    await frames();
    await frames();
    const drawn = heightOf(last);
    const after = off();

    const { six, kept, gap, tips } = branchesOf(host);

    console.info(
      "spaces-shift",
      view,
      JSON.stringify({ total, seen, held, drawn, before, after, six, kept, gap, tips }),
    );
    expect({
      shift: total < 0.001,
      held,
      drawn,
      before,
      after,
      kept,
      atGap: Math.abs(gap - 10) <= 1,
      tips,
    }).toEqual({
      shift: true,
      // a name line and a line of facts, and the row's padding
      held: 56,
      drawn: 56,
      before: [],
      after: [],
      kept: true,
      // the facts' gap, 10 px, give or take a pixel: the text's edge rounds either way under load (padded was 24)
      atGap: true,
      tips: {
        branch: "feature/1-a-branch-name-long-enough-to-run-past-the-room-a-phone-row-has-for-it",
        labels: "Labels: ui, review, backend, urgent, later",
      },
    });

    await act(async () => page.unmount());
    host.remove();
    await live.close();
  },
);

/** A server whose daemon lists these workspaces, once it has read them; `served` false: one that serves no Paseo. */
async function serverOf(listed: typeof spaces, served: boolean) {
  const fake = fakeLink([], false, {}, listed);
  const side = serverSide(fake.link);
  const server = await createScope({
    capsules: served
      ? [
          exits({ store: localStorage }),
          ...side.capsules,
          memory.server({ services: side.services }),
        ]
      : [exits({ store: localStorage }), memory.server({ services: [] })],
    presets: served ? side.presets : [],
  }).ready;
  // the server has read the daemon's list, as a live server long has
  if (served) {
    await expect.poll(() => [...server.controller(workspaces).get()].length).toBe(listed.length);
  }
  return server;
}

/**
 * The Workspaces screen and a screen away from it, on a tab joined to a server whose daemon lists these workspaces;
 * `served` false: a server that serves no Paseo, so the tab's read of them is refused. `reopen` puts a new server,
 * whose daemon lists `next`, where the old one was (a deploy): the tab's link reaches it as it tries again.
 */
async function away(listed: typeof spaces, served = true) {
  const at = { server: await serverOf(listed, served) };
  const server = at.server;
  // the tab's peer: whichever server is up now
  const peer = new Proxy(server, {
    get: (_, key) => {
      const value: unknown = Reflect.get(at.server, key);
      return typeof value === "function" ? value.bind(at.server) : value;
    },
  });

  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await createScope({
    capsules: [exits({ store: localStorage }), memory.client({ peer }), ...tabSide(), backend],
    presets: [preset(backend.daemon, async () => daemon)],
  }).ready;
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/workspaces", component: WorkspacesScreen }),
      createRoute({ getParentRoute: () => root, path: "/away", component: () => <p>Away</p> }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/workspaces"] }),
  });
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
    await at.server.close();
  };
  const reopen = async (next: typeof spaces) => {
    at.server = await serverOf(next, true);
  };
  return { host, router, texts, server, reopen, close };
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

test("the workspaces list keeps its rows when the link to the server goes; a read refused with none says so", async () => {
  const { host, server, reopen, close } = await away(spaces);
  const shown = () => host.querySelectorAll("li[data-space]").length;
  // each frame from the cut on: no frame may draw the list with no rows
  const blank = { frames: 0, on: false };
  const look = () => {
    if (!blank.on) return;
    if (shown() === 0) blank.frames += 1;
    requestAnimationFrame(look);
  };
  const state = () => host.querySelector("[data-spaces]")?.getAttribute("data-spaces");
  await expect.poll(shown).toBe(36);
  expect(state()).toBe("ready");

  // the server goes (a deploy, a phone asleep): the list it drew stays
  await server.close();
  await expect.poll(state, { timeout: 10_000 }).toBe("fault");
  await frames();
  expect(shown()).toBe(36);
  expect(host.textContent).not.toContain("did not load");

  // it comes back with a row changed: the new list shows, and the old one stayed till then
  blank.on = true;
  requestAnimationFrame(look);
  const renamed = spaces.map((one: object, index: number) =>
    index === 0 ? { ...one, title: "m: project-0/renamed" } : one,
  );
  await reopen(renamed);
  await expect
    .poll(
      () => [state(), host.querySelector("[data-space=w0]")?.textContent?.includes("renamed")],
      {
        timeout: 15_000,
      },
    )
    .toEqual(["ready", true]);
  blank.on = false;
  expect({ rows: shown(), blank: blank.frames }).toEqual({ rows: 36, blank: 0 });
  await close();

  // a server that refuses the read, with nothing drawn: the list says why
  const refused = await away(spaces, false);
  await expect
    .poll(() => refused.host.querySelector("[data-spaces]")?.getAttribute("data-spaces"), {
      timeout: 10_000,
    })
    .toBe("fault");
  expect(refused.host.textContent).toContain("The workspaces did not load.");
  expect(refused.host.textContent).not.toContain("No workspaces yet.");
  await refused.close();
});
