import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { ChatsScreen } from "@/chats/chats-screen";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { QueueScreen } from "@/paseo/queue-screen";
import { queueSource, queueTerminal } from "@/paseo/queue.server";
import { shell } from "@/shell";
import { BackSwipe } from "@/shell/back-swipe";
import { Desk } from "@/shell/keys";
import { PhonePlaces, Rail } from "@/shell/rail";

import "@/style.css";

import { hubReplay } from "./hub-replay";
import { fakeLink, serverSide, tabSide } from "./paseo-side";

const row = (
  id: string,
  title: string,
  labels: Record<string, string>,
  project: string,
  createdAt: string,
) => ({
  agent: {
    id,
    title,
    status: "idle",
    provider: "claude",
    workspaceId: "w1",
    cwd: "/repo",
    createdAt,
    updatedAt: createdAt,
    labels,
  },
  project: { projectName: project },
});

// In Paseo: a mission's lead, its sub-agent, and three chats on no mission in two projects, one for research.
const link = fakeLink(
  JSON.parse(
    JSON.stringify([
      row(
        "lead-1",
        "m: mission/app",
        { role: "lead", project: "mission", mission: "app" },
        "mission",
        "2026-12-15T01:00:00Z",
      ),
      row(
        "sub-1",
        "A writer",
        { role: "writer", "paseo.parent-agent-id": "lead-1" },
        "mission",
        "2026-12-15T01:30:00Z",
      ),
      row("a1", "Fix the docs", {}, "mission", "2026-12-15T02:00:00Z"),
      row("a2", "Why is it slow", { purpose: "research" }, "mission", "2026-12-15T03:00:00Z"),
      row("c1", "Try the cards", {}, "create", "2026-12-15T01:00:00Z"),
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

/** A tab on `path`, the Rail beside the screen as the app's Frame has it, the chats' two routes. */
const open = async (
  path: string,
  daemonLink = link.link,
  queue?: () => Promise<string>,
  screen = QueueScreen,
  terminal?: (
    script: string,
    args: string[],
    text: string,
  ) => Promise<{ code: number; out: string }>,
  detail?: (script: string, args: string[]) => Promise<{ code: number; out: string }>,
) => {
  const paseoSide = serverSide(daemonLink);
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      ...paseoSide.capsules,
      memory.server({ services: [board.live, ...paseoSide.services] }),
    ],
    presets: [
      ...paseoSide.presets,
      ...(queue ? [preset(queueSource, async () => queue)] : []),
      preset(queueTerminal, async () => async (script: string, args: string[], text: string) => {
        const run = args.length === 2 ? detail : terminal;
        if (!run) return { code: 1, out: "" };
        return run(script, args, text);
      }),
    ],
  }).ready;

  const backend = paseo({ store: localStorage, go: () => undefined });
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      ...tabSide(),
      shell({ store: localStorage }),
      backend,
    ],
    presets: [preset(backend.daemon, async () => daemon)],
  }).ready;

  const root = createRootRoute({
    component: () => (
      <Desk>
        <div data-frame className="group/frame flex h-dvh flex-col">
          <div className="flex min-h-0 flex-1">
            <Rail />
            <main className="flex min-w-0 flex-1 flex-col">
              <BackSwipe>
                <Outlet />
              </BackSwipe>
            </main>
          </div>
          <PhonePlaces />
        </div>
      </Desk>
    ),
  });
  const one = createRoute({
    getParentRoute: () => root,
    path: "/chats/$agent",
    component: () => <ChatsScreen {...one.useParams()} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
      createRoute({ getParentRoute: () => root, path: "/chats", component: () => <ChatsScreen /> }),
      createRoute({ getParentRoute: () => root, path: "/queue", component: screen }),
      one,
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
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
    router,
    close: async () => {
      page.unmount();
      element.remove();
      await tab.close();
      await server.close();
    },
  };
};

// a test that fails before its end leaves no wide window to the next
afterEach(() => browser.viewport(414, 896));

const menuSel = "nav[aria-label='Chats menu']";

/** The chats' menu rows, how many. */
const count = (element: Element) => element.querySelectorAll(`${menuSel} [data-chat]`).length;

/** One chat's row in the menu. */
const rowIn = (element: Element, id: string) => {
  const row = element.querySelector<HTMLAnchorElement>(`${menuSel} [data-chat='${id}']`);
  if (!row) throw new Error(`no row ${id}`);
  return row;
};

/** The menu's groups: each its head and its chats' ids, in order. */
const groupsIn = (element: Element) =>
  [...element.querySelectorAll(`${menuSel} section`)].map((section) => [
    section.querySelector("h3")?.textContent,
    [...section.querySelectorAll("[data-chat]")].map((chat) => chat.getAttribute("data-chat")),
  ]);

const finger = (target: Element, x: number, y: number) =>
  new Touch({ identifier: 1, target, clientX: x, clientY: y });

/** A finger from x0 to x1 at one height, in four steps 40 ms apart (a calm move, not a flick), then up. */
const sweep = async (target: Element, x0: number, x1: number) => {
  target.dispatchEvent(
    new TouchEvent("touchstart", { bubbles: true, touches: [finger(target, x0, 400)] }),
  );
  for (const step of [0.25, 0.5, 0.75, 1]) {
    await new Promise((done) => setTimeout(done, 40));
    const at = finger(target, x0 + (x1 - x0) * step, 400);
    target.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [at] }));
  }
  target.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [] }));
};

/** The bar's text over the chat on screen. */
const barOf = (element: Element) => element.querySelector("main header")?.textContent ?? "";

test("the Rail's Chats opens the chats on no mission by project: no lead, no sub-agent, a purpose as a tag", async () => {
  await browser.viewport(1440, 900);
  const { element, router, close } = await open("/");

  const item = element.querySelector<HTMLAnchorElement>(
    "nav[aria-label='Places'] a[aria-label='Chats']",
  );
  if (!item) throw new Error("no Chats on the Rail");
  await userEvent.click(item);
  await expect.poll(() => router.state.location.pathname).toBe("/chats");
  expect(item.getAttribute("data-status")).toBe("active");

  // by project, by name; in each the newest made first
  await expect.poll(() => count(element), { timeout: 10_000 }).toBe(3);
  // Scratch first, even with none in it
  expect(groupsIn(element)).toEqual([
    ["Scratch", []],
    ["create", ["c1"]],
    ["mission", ["a2", "a1"]],
  ]);
  expect(rowIn(element, "a2").textContent).toContain("research");
  expect(rowIn(element, "a1").querySelector("[data-agent-state]")?.textContent).toBe(
    "Fix the docs",
  );

  await close();
});

test("wide (from where the Rail shows), a tap on a chat draws it beside the menu, its crumb to the chats, its row marked", async () => {
  // just past the phone's width: the Rail shows, so the menu stays beside the chat
  await browser.viewport(700, 800);
  const { element, router, close } = await open("/chats");

  await expect.poll(() => count(element), { timeout: 10_000 }).toBe(3);
  await userEvent.click(rowIn(element, "a1"));
  await expect.poll(() => router.state.location.pathname).toBe("/chats/a1");
  await expect.poll(() => barOf(element), { timeout: 10_000 }).toContain("Fix the docs");
  const crumbs = [...element.querySelectorAll("main header a[href='/chats']")].map(
    (one) => one.textContent,
  );
  expect(crumbs).toContain("Chats");
  expect(rowIn(element, "a1").getAttribute("data-status")).toBe("active");
  expect(getComputedStyle(element.querySelector(menuSel) ?? document.body).display).not.toBe(
    "none",
  );

  await browser.viewport(1280, 800);
  const handle = element.querySelector<HTMLElement>("[data-panes] [role=separator]")!;
  const width = () => element.querySelector(menuSel)?.getBoundingClientRect().width;
  const initial = width()!;
  handle.focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.poll(width).toBe(initial + 16);
  const toggle = element.querySelector("nav[aria-label=Places] a[aria-label=Chats]")!;
  await userEvent.click(toggle);
  await expect.poll(width).toBe(0);
  await userEvent.click(toggle);
  await expect.poll(width).toBe(initial + 16);
  expect(router.state.location.pathname).toBe("/chats/a1");

  await close();
});

test("on a phone the chats' menu is the page, and a chat a page over it with its way back to the chats", async () => {
  await browser.viewport(414, 896);
  const { element, router, close } = await open("/chats");
  const menu = () => element.querySelector(menuSel);

  await expect.poll(() => count(element), { timeout: 10_000 }).toBe(3);
  expect(menu()?.getBoundingClientRect().width).toBeGreaterThan(400);

  await userEvent.click(rowIn(element, "a2"));
  await expect.poll(() => router.state.location.pathname).toBe("/chats/a2");
  await expect.poll(() => barOf(element), { timeout: 10_000 }).toContain("Why is it slow");
  expect(getComputedStyle(menu() ?? document.body).visibility).toBe("hidden");
  expect(element.querySelector("main [aria-label=Back]")).toBeNull();
  const dock = element.querySelector("[data-phone-dock] [aria-label=Chats]")!;
  await userEvent.click(dock);
  await expect.poll(() => element.querySelector("[data-panes] > [data-menu]")).toBeTruthy();
  const create = menu()!.querySelector('[aria-label="New chat"]')!;
  expect(create.getBoundingClientRect().bottom).toBeCloseTo(dock.getBoundingClientRect().top, -1);
  await userEvent.click(dock);
  expect(router.state.location.pathname).toBe("/chats/a2");

  await close();
});

test("a right swipe on the chats list itself returns to the page before it", async () => {
  await browser.viewport(414, 896);
  const { element, router, close } = await open("/queue", link.link, async () => "[]");
  try {
    await router.navigate({ to: "/chats" });
    await expect.poll(() => count(element), { timeout: 10_000 }).toBe(3);
    await sweep(rowIn(element, "a1"), 40, 300);
    await expect.poll(() => router.state.location.pathname).toBe("/queue");
  } finally {
    await close();
  }
});

test("on a phone a chat swipes as a mission's: right shows the menu under it, the chat at the edge; left, a tap, a row bring it back", async () => {
  await browser.viewport(414, 896);
  const { element, router, close } = await open("/chats/a2");
  const menu = () => element.querySelector(menuSel) ?? document.body;
  const strip = () => element.querySelector("[data-swipe]") ?? document.body;
  const shift = () => Math.round(strip().getBoundingClientRect().left);

  await expect.poll(() => barOf(element), { timeout: 10_000 }).toContain("Why is it slow");
  expect(getComputedStyle(menu()).visibility).toBe("hidden");

  // a swipe right: the chat rests at the right edge (56 px of it in sight), the menu under it
  const text = element.querySelector("main header h1") ?? strip();
  await sweep(text, 40, 300);
  await expect.poll(() => strip().hasAttribute("data-menu")).toBe(true);
  await expect.poll(shift).toBe(414 - 56);
  await expect.poll(() => getComputedStyle(menu()).visibility).toBe("visible");

  const back = element.querySelector("[data-phone-dock] [aria-label=Chats]");
  if (!back) throw new Error("no way back to the chat");
  await userEvent.click(back);
  await expect.poll(shift).toBe(0);
  expect(router.state.location.pathname).toBe("/chats/a2");

  // a swipe left on the menu takes the chat back
  await sweep(text, 40, 300);
  await expect.poll(shift).toBe(414 - 56);
  await sweep(rowIn(element, "a1"), 300, 40);
  await expect.poll(() => strip().hasAttribute("data-menu")).toBe(false);
  await expect.poll(shift).toBe(0);
  await expect.poll(() => getComputedStyle(menu()).visibility).toBe("hidden");

  // open again; a tap on the chat at the edge brings it back and goes nowhere
  await sweep(text, 40, 300);
  await expect.poll(shift).toBe(414 - 56);
  strip().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await expect.poll(shift).toBe(0);
  expect(router.state.location.pathname).toBe("/chats/a2");

  // open again; a tap on another chat's row goes to it, the chat sliding back over the menu
  await sweep(text, 40, 300);
  await expect.poll(shift).toBe(414 - 56);
  await userEvent.click(rowIn(element, "a1"));
  await expect.poll(() => router.state.location.pathname).toBe("/chats/a1");
  await expect.poll(shift).toBe(0);
  await expect.poll(() => barOf(element), { timeout: 10_000 }).toContain("Fix the docs");

  await close();
});

test("Scratch: always the first group, in its own look; a scratch chat sits there, and its + starts one in a new folder", async () => {
  await browser.viewport(1440, 900);
  const calls: string[] = [];
  let down = false;
  const listed = {
    providers: [{ provider: "claude", available: true }],
    fetchedAt: "t1",
    requestId: "r1",
  };
  const scratchy = fakeLink(
    JSON.parse(
      JSON.stringify([
        row("a1", "Fix the docs", {}, "mission", "2026-12-15T02:00:00Z"),
        row("s1", "Try a regex", { purpose: "scratch" }, "mission", "2026-12-15T03:00:00Z"),
      ]),
    ),
    false,
    {
      call: async (method, args) => {
        calls.push(`${method} ${JSON.stringify(args)}`);
        if (down && method === "createAgent") throw new Error("Paseo is down");
        return method === "listAvailableProviders" ? listed : { id: "s9" };
      },
    },
  );
  const { element, close } = await open("/chats", scratchy.link);

  await expect.poll(() => count(element), { timeout: 10_000 }).toBe(2);
  expect(groupsIn(element)).toEqual([
    ["Scratch", ["s1"]],
    ["mission", ["a1"]],
  ]);
  // its own look: a grey, dashed head where a project's is the primary colour; no "scratch" tag on its rows
  const heads = [...element.querySelectorAll(`${menuSel} section`)].map(
    (section) =>
      getComputedStyle(section.querySelector("h3")?.parentElement ?? section).borderBottomStyle,
  );
  expect(heads[0]).toBe("dashed");
  expect(rowIn(element, "s1").querySelector("[data-agent-state]")!.textContent).toBe("Try a regex");

  // the +: a provider and what to do, no folder; the server makes the folder, the chat starts there as scratch
  const plus = element.querySelector<HTMLElement>(
    `${menuSel} button[aria-label='New scratch chat']`,
  );
  if (!plus) throw new Error("no + on the Scratch head");
  await userEvent.click(plus);
  const form = document.querySelector<HTMLElement>("[data-create=new-scratch]");
  if (!form) throw new Error("no form");
  await expect.poll(() => form.querySelectorAll("option").length).toBe(1);
  expect(form.querySelector("[name='cwd']")).toBeNull();
  const prompt = form.querySelector("textarea");
  if (!prompt) throw new Error("no prompt");
  await userEvent.fill(prompt, "Is this regex right?");
  await userEvent.click(form.querySelector("button[type='submit']") ?? form);
  await expect
    .poll(() => calls.find((one) => one.startsWith("createAgent")) ?? "")
    .toContain('"cwd":"/scratch/2026-12-16-test"');
  expect(calls.find((one) => one.startsWith("createAgent"))).toContain(
    '"labels":{"purpose":"scratch"}',
  );

  await expect.poll(() => document.querySelector("[data-create=new-scratch]")).toBeNull();
  await userEvent.click(plus);
  const again = document.querySelector<HTMLElement>("[data-create=new-scratch]");
  const next = again?.querySelector("textarea");
  if (!again || !next) throw new Error("no scratch form");
  await userEvent.fill(next, "Try again");
  down = true;
  await userEvent.click(again.querySelectorAll("button[type='submit']").item(0));
  await expect
    .poll(() => again.querySelector("[role='alert']")?.textContent ?? "")
    .toContain("Paseo is down");

  await close();
});

hubReplay((read, screen) => open("/chats", link.link, read, screen));

/** The open request's page: its words, its code, whether its text stays inside its width. */
function pageText(element: HTMLElement) {
  return element.querySelector<HTMLElement>("[data-request-page]")?.innerText ?? "";
}

function pageId(element: HTMLElement) {
  return element.querySelector("[data-request-page]")?.getAttribute("data-request-page") ?? "";
}

function pageFits(element: HTMLElement) {
  const article = element.querySelector("[data-request-page] article");
  return Boolean(article) && (article?.scrollWidth ?? 0) <= (article?.clientWidth ?? 0);
}

/** The text of the first match inside the open page. */
function inPage(element: HTMLElement, selector: string) {
  return element.querySelector("[data-request-page] " + selector)?.textContent ?? "";
}

/** The way back from a request's page to the menu (a phone's; wide, the menu stays beside it). */
function back(element: HTMLElement) {
  const link = element.querySelector<HTMLElement>("[aria-label='Back to the queue']");
  if (!link) throw new Error("Missing the way back");
  return link;
}

function requestSummary(element: Element, id: string) {
  const summary = element.querySelector<HTMLElement>(`[data-request="${id}"] a`);
  if (!summary) throw new Error("Missing request link for " + id);
  return summary;
}

test("Queue reads a request's page only when it opens, and keeps long lines inside the phone", async () => {
  await browser.viewport(320, 640);
  const detailRequests: string[] = [];
  const readBody = async (_script: string, [id, version]: string[]) => {
    if (!id || !version) throw new Error("Missing request identity");

    detailRequests.push(id);
    if (detailRequests.length === 1) return { code: 1, out: "" };

    const description =
      "Run `check` safely for hq-two.\n\n```ts\nconst value = '" +
      "x".repeat(160) +
      "'\n```\n\n![hidden](https://invalid.example/track)";
    return { code: 0, out: JSON.stringify({ id, version, description }) };
  };

  const row = {
    title: "Build",
    from: "tools",
    priority: 2,
    created_at: new Date().toISOString(),
    status: "open",
    version: "v1",
  };
  const read = async () =>
    JSON.stringify([
      { ...row, id: "hq-one" },
      { ...row, id: "hq-two" },
    ]);
  const { element, close } = await open(
    "/queue",
    link.link,
    read,
    QueueScreen,
    undefined,
    readBody,
  );
  try {
    await expect.poll(() => element.innerText).toContain("Build");
    expect(detailRequests).toEqual([]);

    const summary = requestSummary(element, "hq-one");
    await userEvent.click(summary);
    const retry = () =>
      element.querySelector<HTMLButtonElement>("[data-request-page=hq-one] p button");
    await expect.poll(() => retry()?.textContent).toBe("Retry");
    await act(async () => retry()?.click());

    await expect
      .poll(() => element.querySelector("pre code")?.textContent)
      .toContain("const value");
    expect(detailRequests).toEqual(["hq-one", "hq-one"]);

    expect(element.querySelector("[data-request-page] img")).toBeNull();
    expect(element.querySelector("[data-request-page=hq-one] p a")?.getAttribute("href")).toBe(
      "/queue?request=hq-two",
    );
    const article = element.querySelector("[data-request-page=hq-one] article");
    expect(article?.scrollWidth).toBeLessThanOrEqual(article?.clientWidth ?? 0);

    // another request with the same version string reads its own page
    await act(async () => requestSummary(element, "hq-two").click());
    await expect.poll(() => detailRequests.at(-1)).toBe("hq-two");
    await userEvent.click(back(element));
    await expect.poll(() => element.querySelector("pre")).toBeNull();
  } finally {
    await close();
  }
});

const agedQueue = async () => {
  const created_at = new Date(Date.now() - 72 * 3600000).toISOString();
  const row = { title: "Test build", from: "tools", priority: 2, created_at, status: "open" };
  return JSON.stringify([
    { ...row, id: "hq-old" },
    { ...row, id: "hq-older" },
    { ...row, id: "hq-fresh", updated_at: new Date().toISOString() },
  ]);
};

test("Queue hides requests inactive for three days and lets you reveal them", async () => {
  const { element, close } = await open("/queue", link.link, agedQueue);
  try {
    const rows = () => element.querySelectorAll("[data-request]").length;
    await expect.poll(rows).toBe(1);
    expect(requestSummary(element, "hq-fresh").innerText).toContain("hq-fresh");

    const button = () =>
      [...element.querySelectorAll("button")].find((b) => b.textContent?.includes("older"));
    await act(async () => button()?.click());
    await expect.poll(rows).toBe(3);
    await act(async () => button()?.click());
    await expect.poll(rows).toBe(1);
  } finally {
    await close();
  }
});

test("Queue opens a linked request code even after three days and keeps the other old rows hidden", async () => {
  await browser.viewport(320, 640);
  const { element, close } = await open("/queue?request=hq-old", link.link, agedQueue);
  try {
    const opened = () =>
      element.querySelector("[data-request-page]")?.getAttribute("data-request-page");
    await expect.poll(opened).toBe("hq-old");
    expect(element.querySelector("[data-request=hq-old]")).not.toBeNull();
    expect(element.querySelector("[data-request=hq-older]")).toBeNull();

    const anchor = requestSummary(element, "hq-fresh");
    expect(anchor.getAttribute("href")).toBe("/queue?request=hq-fresh");
    await act(async () => anchor.click());
    await expect.poll(opened).toBe("hq-fresh");
    await userEvent.click(back(element));
    await expect.poll(opened).toBeUndefined();
  } finally {
    await close();
  }
});

test("Queue shows requests done in the last 3 days under Done, with no actions; a link to one opens it", async () => {
  const now = new Date().toISOString();
  const done = async () =>
    JSON.stringify([
      { id: "hq-run", title: "Build", from: "tools", priority: 2, created_at: now, status: "open" },
      {
        id: "hq-axe",
        title: "Farm question",
        from: "throughput",
        priority: 2,
        created_at: now,
        updated_at: now,
        status: "closed",
      },
    ]);
  const { element, close } = await open("/queue?request=hq-axe", link.link, done);
  try {
    const section = () => element.querySelector("section[aria-label=Done]");
    await expect.poll(() => section()?.querySelector("[data-request=hq-axe]")).toBeTruthy();
    expect(element.querySelector("section[aria-label=Waiting] [data-request=hq-run]")).toBeTruthy();

    await expect
      .poll(() => element.querySelector("[data-request-page]")?.getAttribute("data-request-page"))
      .toBe("hq-axe");
    expect(
      element.querySelector<HTMLDetailsElement>("section[aria-label=Done] > details")?.open,
    ).toBe(true);
    const actions = [...element.querySelectorAll("[data-request-page] button")].map(
      (b) => b.textContent,
    );
    expect(actions.join(" ")).not.toMatch(/Add note|Unblock/);
    expect(element.innerText).not.toContain("is no longer in the queue");
  } finally {
    await close();
  }
});

test("Queue folds Done by default: its rows wait behind its title until it is opened", async () => {
  const now = new Date().toISOString();
  const done = async () =>
    JSON.stringify([
      { id: "hq-run", title: "Build", from: "tools", priority: 2, created_at: now, status: "open" },
      {
        id: "hq-axe",
        title: "Farm question",
        from: "throughput",
        priority: 2,
        created_at: now,
        updated_at: now,
        status: "closed",
      },
    ]);
  const { element, close } = await open("/queue", link.link, done);
  try {
    const fold = () =>
      element.querySelector<HTMLDetailsElement>("section[aria-label=Done] > details");
    await expect.poll(() => fold()?.textContent).toContain("Done1");
    expect(fold()?.open).toBe(false);
    expect(element.querySelector("section[aria-label=Waiting] [data-request=hq-run]")).toBeTruthy();

    await userEvent.click(fold()?.querySelector("summary") ?? element);
    expect(fold()?.open).toBe(true);
  } finally {
    await close();
  }
});

test("Queue explains when a linked request code has left the queue", async () => {
  const { element, close } = await open("/queue?request=hq-gone", link.link, agedQueue);
  try {
    await expect.poll(() => element.innerText).toContain("hq-gone is no longer in the queue");
    expect(element.querySelector("details[open]")).toBeNull();
  } finally {
    await close();
  }
});

test("Queue opens from the rail, orders work, and keeps the last good list on a failed refresh", async () => {
  await browser.viewport(1280, 800);
  const row = (id: string, status: string, priority: number) => ({
    id,
    title: "Build " + id,
    status,
    priority,
    from: "tools",
    created_at: new Date().toISOString(),
  });
  const answers = [
    JSON.stringify([
      row("hq-a", "open", 3),
      row("hq-b", "in_progress", 2),
      row("hq-c", "open", 1),
      row("hq-d", "blocked", 2),
    ]),
    "invalid",
    "[]",
  ];
  const { element, close } = await open("/chats", link.link, async () => answers.shift() ?? "[]");
  try {
    await act(async () => element.querySelector<HTMLElement>("a[href='/queue']")?.click());
    const rows = () =>
      [...element.querySelectorAll("[data-request]")].map((one) =>
        one.getAttribute("data-request"),
      );
    // blocked first, as an ask heads a road; then running; then waiting by priority
    await expect.poll(rows).toEqual(["hq-d", "hq-b", "hq-c", "hq-a"]);
    const pageOf = () => element.querySelector("[data-request-page]")?.textContent ?? "";
    expect(pageOf()).toBe("");
    await userEvent.click(requestSummary(element, "hq-b"));
    await expect.poll(pageOf).toContain("from tools");

    const refresh = () =>
      element.querySelector<HTMLButtonElement>("[aria-label='Refresh queue']")?.click();
    await act(async () => refresh());
    await expect.poll(() => element.querySelector("[role='alert']")?.textContent).toContain("last");
    expect(rows()).toHaveLength(4);
    expect(pageOf()).toContain("from tools");

    await act(async () => refresh());
    await expect.poll(rows).toEqual([]);
    expect(element.textContent).toContain("The queue is empty");
    expect(element.querySelector("[role='alert']")).toBeNull();
  } finally {
    await close();
  }
});

test("long chat and project names keep both New buttons inside a narrow phone", async () => {
  await browser.viewport(320, 640);
  const link = fakeLink(
    JSON.parse(
      JSON.stringify([
        row(
          "long",
          "title".repeat(30),
          { purpose: "research".repeat(5) },
          "project".repeat(10),
          "2026-12-15T01:00:00Z",
        ),
      ]),
    ),
    false,
  );
  const { element, close } = await open("/chats", link.link);
  try {
    await expect.poll(() => count(element)).toBe(1);
    for (const name of ["New chat", "New scratch chat"]) {
      const button = element.querySelector('[aria-label="' + name + '"]');
      if (!button) throw new Error("Missing " + name);

      const rect = button.getBoundingClientRect();
      expect(rect.right).toBeLessThanOrEqual(320);
      expect(rect.width).toBeGreaterThanOrEqual(40);
      expect(document.elementFromPoint(rect.x + 18, rect.y + 18)?.closest("button")).toBe(button);
    }
  } finally {
    await close();
  }
});

test("Queue rows open a request's page: a blocked one shows what it waits on, wrapped on a narrow phone", async () => {
  await browser.viewport(320, 640);
  const base = {
    from: "tools",
    priority: 2,
    created_at: new Date().toISOString(),
    version: "v1",
  };
  const blocked = {
    ...base,
    id: "hq-backup",
    status: "blocked",
    title: "Verify the backup before switching to the new workspace and restoring files",
    reason: "Check the backup " + "a".repeat(120),
  };

  const read = async () =>
    JSON.stringify([
      { ...base, id: "hq-build", status: "in_progress", title: "Build the app" },
      { ...base, id: "hq-docs", status: "open", title: "Publish release notes" },
      blocked,
    ]);
  const { element, close } = await open("/queue", link.link, read);

  try {
    await expect.poll(() => element.innerText).toContain("Verify the backup");
    expect(element.innerText).not.toMatch(/Add note|Unblock/);
    if (import.meta.env.VITE_SHOT) {
      await browser.screenshot({ path: "../../.shots/queue-menu.png" });
    }

    await userEvent.click(requestSummary(element, blocked.id));
    await expect.poll(() => pageText(element)).toContain(blocked.reason);
    expect(pageText(element)).toContain("Unblock");
    expect(pageText(element)).toContain("Waits on you");
    expect(pageFits(element)).toBe(true);

    await userEvent.click(back(element));
    await userEvent.click(requestSummary(element, "hq-build"));
    await expect.poll(() => pageId(element)).toBe("hq-build");
    expect(pageText(element)).not.toContain("Unblock");
    expect(pageText(element)).toContain("Add note");
  } finally {
    await close();
  }
});

test("Queue actions add notes and require explicit confirmation to resume a blocked request", async () => {
  await browser.viewport(390, 844);
  const row = {
    title: "Restore the test workspace",
    from: "tools",
    priority: 2,
    created_at: new Date().toISOString(),
    id: "hq-one",
    status: "blocked",
    version: "v1",
    reason: "Check the backup",
  };

  const writes: string[][] = [];
  const read = async () => JSON.stringify([row, { ...row, id: "hq-two", status: "open" }]);
  const { element, close } = await open(
    "/queue",
    link.link,
    read,
    QueueScreen,
    async (_, args, text) => {
      writes.push([...args, text]);
      if (writes.length === 1) return { code: 1, out: "" };
      row.version = "v" + writes.length;
      if (args[2] === "unblock") row.status = "in_progress";
      return { code: 0, out: "" };
    },
  );

  const request = () => element.querySelector("[data-request-page=hq-one]");
  const rowText = () => element.querySelector<HTMLElement>("[data-request=hq-one]")?.innerText;
  const button = (name: string) =>
    [...(request()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === name);
  const click = async (name: string) => {
    await expect.poll(() => button(name)?.disabled).toBe(false);
    await act(async () => button(name)?.click());
  };

  try {
    await expect.poll(rowText).toContain("Check the backup");
    await userEvent.click(requestSummary(element, row.id));
    expect(element.querySelector("[data-request=hq-two]")?.textContent).not.toContain("Unblock");

    const field = () => {
      const one = request()?.querySelector("textarea");
      if (!one) throw new Error("missing note field");
      return one;
    };
    await click("Add note");
    await userEvent.fill(field(), "   ");
    await click("Save note");
    await expect.poll(() => request()?.textContent).toContain("Enter a note");
    expect(writes).toHaveLength(0);

    // the page closes and opens again: the row says a note is open, and the draft waits
    await userEvent.fill(field(), "Verified backup");
    await userEvent.click(back(element));
    await expect.poll(rowText).toContain("Editing note");
    await userEvent.click(requestSummary(element, row.id));
    await expect.poll(() => field().value).toBe("Verified backup");
    await expect.poll(() => request()?.textContent).not.toContain("Enter a note");
    if (import.meta.env.VITE_SHOT) {
      await browser.screenshot({ path: "../../.shots/queue-note.png" });
    }

    await click("Save note");
    await expect.poll(() => request()?.textContent).toContain("did not confirm");
    await userEvent.click(back(element));
    await expect.poll(rowText).toContain("did not confirm");
    await userEvent.click(requestSummary(element, row.id));
    await expect.poll(() => field().value).toBe("Verified backup");

    await click("Save note");
    await expect.poll(() => element.textContent).toContain("Note added to hq-one");

    await click("Unblock");
    await click("Cancel");
    expect(writes).toHaveLength(2);

    await click("Unblock");
    const confirm = button("Confirm unblock");
    if (!confirm) throw new Error("missing confirmation");
    if (import.meta.env.VITE_SHOT) {
      await browser.screenshot({ path: "../../.shots/queue-unblock.png" });
    }

    await act(async () => {
      confirm.click();
      confirm.click();
    });

    await expect
      .poll(() => element.querySelector("[aria-label=Running]")?.textContent)
      .toContain("hq-one");
    expect(button("Unblock")).toBeUndefined();
    expect(writes).toEqual([
      ["hq-one", "v1", "note", "Verified backup"],
      ["hq-one", "v1", "note", "Verified backup"],
      ["hq-one", "v2", "unblock", ""],
    ]);
  } finally {
    await close();
  }
});

test("Queue actions reject a changed request and disable stale rows", async () => {
  let available = true;
  const row = {
    title: "Waiting for approval",
    from: "tools",
    priority: 1,
    created_at: new Date().toISOString(),
    id: "hq-one",
    status: "blocked",
    version: "v1",
  };

  const { element, close } = await open(
    "/queue",
    link.link,
    async () => (available ? JSON.stringify([row]) : "bad"),
    QueueScreen,
    async () => {
      row.version = "v2";
      return { code: 42, out: "" };
    },
  );

  const button = (name: string) =>
    [...element.querySelectorAll("button")].find((b) => b.textContent === name);
  try {
    await userEvent.click(requestSummary(element, row.id));
    await expect.poll(() => button("Unblock")?.disabled).toBe(false);
    await act(async () => button("Unblock")?.click());
    await act(async () => button("Confirm unblock")?.click());
    await expect.poll(() => element.textContent).toContain("This request changed");
    await expect.poll(() => button("Unblock")?.disabled).toBe(false);

    available = false;
    await act(async () =>
      element.querySelector<HTMLButtonElement>("[aria-label='Refresh queue']")?.click(),
    );
    await expect.poll(() => element.textContent).toContain("last known");
    expect(button("Unblock")?.disabled).toBe(true);
    expect(button("Add note")?.disabled).toBe(true);
  } finally {
    await close();
  }
});

const blockedRequest = {
  id: "hq-lock",
  title: "Restore workspace",
  status: "blocked",
  priority: 1,
  from: "tools",
  created_at: new Date().toISOString(),
  version: "v1",
  reason: "Open [the console](https://example.org/start) with <otp> and review hq-related.",
};

test("Queue links work in the block instruction and an arriving description leaves Unblock in place", async () => {
  await browser.viewport(320, 640);
  const pending = Promise.withResolvers<{ code: number; out: string }>();
  const read = async () =>
    JSON.stringify([blockedRequest, { ...blockedRequest, id: "hq-related", reason: "Other" }]);
  const { element, close, router } = await open(
    "/queue?request=hq-lock",
    link.link,
    read,
    QueueScreen,
    undefined,
    async () => pending.promise,
  );

  try {
    const area = () => element.querySelector("[data-request-page=hq-lock]");
    const unblock = () =>
      [...(area()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Unblock");
    await expect.poll(() => unblock()?.disabled).toBe(false);
    const top = unblock()?.getBoundingClientRect().top;
    expect(area()?.textContent).toContain("with <otp>");
    expect
      .soft(area()?.querySelector("a[href='https://example.org/start']")?.textContent)
      .toBe("the console");

    const description = "Background information. ".repeat(150);
    pending.resolve({
      code: 0,
      out: JSON.stringify({ id: blockedRequest.id, version: "v1", description }),
    });
    await expect.poll(() => element.innerText).toContain("Background information.");
    expect.soft(unblock()?.getBoundingClientRect().top).toBe(top);

    const target = area()?.querySelector<HTMLAnchorElement>('a[href="/queue?request=hq-related"]');
    if (!target) throw Error("Missing related Queue link");
    await userEvent.click(target);
    await expect.poll(() => router.state.location.href).toBe("/queue?request=hq-related");
    await expect.poll(() => element.querySelector("[data-request-page=hq-related]")).not.toBeNull();
  } finally {
    pending.resolve({ code: 1, out: "" });
    await close();
  }
});

for (const version of ["v1", "v2"]) {
  test("Queue link lets the reader prepare Unblock while checking version " + version, async () => {
    await browser.viewport(320, 640);
    const fresh = Promise.withResolvers<string>();
    const first = JSON.stringify([blockedRequest]);

    let reads = 0;
    const sent: string[][] = [];
    const { element, close } = await open(
      "/queue?request=hq-lock",
      link.link,
      async () => (++reads === 1 ? first : fresh.promise),
      QueueScreen,
      async (_, args) => {
        sent.push(args);
        return { code: 0, out: "" };
      },
    );
    const action = (label: string) =>
      [...element.querySelectorAll("button")].find((b) => b.textContent === label);
    try {
      await expect.poll(() => action("Unblock")?.disabled).toBe(false);
      await act(async () =>
        element.querySelector<HTMLButtonElement>('[aria-label="Refresh queue"]')?.click(),
      );
      await expect.poll(() => reads).toBe(2);

      const button = action("Unblock");
      if (!button) throw Error("Missing Unblock");
      expect(button.disabled).toBe(false);
      await userEvent.click(button);
      expect(action("Confirm unblock")?.disabled).toBe(true);
      expect(sent).toEqual([]);

      fresh.resolve(JSON.stringify([{ ...blockedRequest, version }]));
      if (version !== "v1") {
        await expect.poll(() => element.textContent).toContain("This request changed");
        expect(action("Confirm unblock")).toBeUndefined();
        expect(sent).toEqual([]);
        return;
      }

      await expect.poll(() => action("Confirm unblock")?.disabled).toBe(false);
      const confirm = action("Confirm unblock");
      if (!confirm) throw Error("Missing confirmation");
      await userEvent.click(confirm);
      await expect.poll(() => sent).toEqual([["hq-lock", "v1", "unblock"]]);
    } finally {
      fresh.resolve(first);
      await close();
    }
  });
}

for (const version of ["v1", "v2"]) {
  test("Queue detail retry checks current version " + version + " without writing", async () => {
    const reads: string[] = [];
    const writes: string[][] = [];
    const fresh = Promise.withResolvers<string>();
    const rows = (v: string) =>
      JSON.stringify([
        { ...blockedRequest, version: v },
        { ...blockedRequest, id: "hq-other" },
      ]);
    const { element, close } = await open(
      "/queue?request=hq-lock",
      link.link,
      async () => (reads.push("list") === 1 ? rows("v1") : fresh.promise),
      QueueScreen,
      async (_, args) => {
        writes.push(args);
        return { code: 0, out: "" };
      },
      async (_, [id, seen]) => {
        reads.push(id + ":" + seen);
        if (reads.length === 2) return { code: 1, out: "" };

        return { code: 0, out: JSON.stringify({ id, version: seen, description: "Body " + seen }) };
      },
    );

    const action = (label: string) =>
      [...element.querySelectorAll("[data-request-page=hq-lock] button")].find(
        (b): b is HTMLButtonElement => b instanceof HTMLButtonElement && b.textContent === label,
      );

    try {
      await expect.poll(() => action("Retry")?.disabled).toBe(false);
      expect(reads).toEqual(["list", "hq-lock:v1"]);
      await act(async () => action(version === "v1" ? "Add note" : "Unblock")?.click());
      const draft = element.querySelector("textarea");
      if (draft) await userEvent.fill(draft, "Keep this draft");

      await act(async () => action("Retry")?.click());
      await expect.poll(() => reads).toEqual(["list", "hq-lock:v1", "list"]);
      expect(action("Retry")?.disabled).toBe(true);
      expect(action(version === "v1" ? "Save note" : "Confirm unblock")?.disabled).toBe(true);

      fresh.resolve(rows(version));
      await expect.poll(() => element.innerText).toContain("Body " + version);
      expect(reads).toEqual(["list", "hq-lock:v1", "list", "hq-lock:" + version]);
      expect(element.querySelectorAll("[data-request-page]")).toHaveLength(1);
      expect(writes).toEqual([]);

      if (version === "v1") {
        expect(element.querySelector("textarea")?.value).toBe("Keep this draft");
      } else {
        expect(action("Confirm unblock")).toBeUndefined();
        expect(element.innerText).toContain("This request changed");
      }
    } finally {
      fresh.resolve(rows("v1"));
      await close();
    }
  });
}

test("Queue detail retry leaves stale details alone when refreshing fails", async () => {
  let lists = 0;
  const calls: string[] = [];
  const { element, close } = await open(
    "/queue?request=hq-lock",
    link.link,
    async () => (++lists === 1 ? JSON.stringify([blockedRequest]) : "bad"),
    QueueScreen,
    async () => {
      calls.push("write");
      return { code: 0, out: "" };
    },
    async () => {
      calls.push("detail");
      return { code: 1, out: "" };
    },
  );

  const retry = () =>
    element.querySelector<HTMLButtonElement>("[data-request-page=hq-lock] p button");
  try {
    await expect.poll(() => retry()?.disabled).toBe(false);
    await act(async () => retry()?.click());
    await expect.poll(() => element.innerText).toContain("last known");

    expect(retry()?.disabled).toBe(false);
    expect(calls).toEqual(["detail"]);
    expect(lists).toBe(2);
  } finally {
    await close();
  }
});

test("Queue keeps a changed request's note draft until Cancel or a successful save", async () => {
  let version = "v1";
  const writes: string[][] = [];
  const read = async () =>
    JSON.stringify([
      { ...blockedRequest, version },
      { ...blockedRequest, id: "hq-spare" },
    ]);
  const { element, close } = await open(
    "/queue?request=hq-lock",
    link.link,
    read,
    QueueScreen,
    async (_, args, text) => {
      writes.push([...args, text]);
      return { code: 0, out: "" };
    },
  );
  const click = async (label: string, id = "hq-lock") => {
    const action = () =>
      [
        ...element.querySelectorAll<HTMLButtonElement>("[data-request-page=" + id + "] button"),
      ].find((b) => b.textContent === label);
    await expect.poll(() => action()?.disabled).toBe(false);
    await act(async () => action()?.click());
  };
  const draft = () => {
    const field = element.querySelector("textarea");
    if (!field) throw new Error("Missing note editor");
    return field;
  };

  try {
    await click("Add note");
    await userEvent.fill(draft(), "Review this first");
    version = "v2";
    await act(async () =>
      element.querySelector<HTMLButtonElement>('[aria-label="Refresh queue"]')?.click(),
    );
    await expect.poll(() => element.innerText).toContain("This request changed");
    expect(element.querySelector("textarea")).toBeNull();

    await act(async () => requestSummary(element, "hq-spare").click());
    await click("Add note", "hq-spare");
    expect(draft().value).toBe("");
    await click("Cancel", "hq-spare");

    await act(async () => requestSummary(element, "hq-lock").click());
    await click("Unblock");
    await click("Cancel");
    await click("Add note");
    expect(draft().value).toBe("Review this first");
    expect(writes).toEqual([]);

    await click("Cancel");
    await click("Add note");
    expect(draft().value).toBe("");
    await userEvent.fill(draft(), "Reviewed");
    await click("Save note");

    await expect.poll(() => element.innerText).toContain("Note added to hq-lock");
    await click("Add note");
    expect(draft().value).toBe("");
    expect(writes).toEqual([["hq-lock", "v2", "note", "Reviewed"]]);
  } finally {
    await close();
  }
});

test("Queue page shows who is on a request, opens the agent that blocked it, and renders its thread", async () => {
  await browser.viewport(1280, 800);

  const now = new Date();
  const at = (minutes: number) => new Date(now.getTime() - minutes * 60000).toISOString();

  const rows = async () =>
    JSON.stringify([
      {
        ...blockedRequest,
        id: "hq-lock",
        reason: "Approve the **key** rotation",
        created_at: at(240),
      },
      {
        id: "hq-run",
        title: "Roll out the media worker 0.31.0",
        status: "in_progress",
        priority: 2,
        from: "create",
        created_at: at(30),
        version: "r1",
      },
      {
        id: "hq-wait",
        title: "Rotate the backup token",
        status: "open",
        priority: 3,
        from: "mission-app",
        created_at: at(5),
        version: "w1",
      },
      {
        id: "hq-done",
        title: "Pin the GC job",
        status: "closed",
        priority: 2,
        from: "create",
        created_at: at(600),
        updated_at: at(60),
        version: "d1",
      },
    ]);

  const page = {
    description:
      "## What\n\nRotate the key on **policy**, then run `smoke`.\n\n- step one\n- step two",
    comments: [
      { author: "m-throughput", text: "Status only: the farm waits on this.", at: at(200) },
      { author: "hub", text: "BLOCKED on the human: Approve the **key** rotation", at: at(120) },
      // a note that reads like the Hub's block is still only a note
      { author: "m-x", text: "BLOCKED on the human: not from the Hub", at: at(110) },
    ],
    attachments: [{ name: "report.md", size: 4096, at: at(100) }],
    labels: ["from:tools", "kind:access", "needs-human", "req"],
    filedBy: "create/policy",
    blockedBy: "8c058e3c-f840-4fa3-9134-d2b1cd469592",
    startedAt: at(230),
    leaseUntil: "",
    closedAt: "",
    closeReason: "",
  };

  const { element, close } = await open(
    "/queue?request=hq-lock",
    link.link,
    rows,
    QueueScreen,
    undefined,
    async (_, [id, version]) => ({
      code: 0,
      out: JSON.stringify({ id, version, ...page }),
    }),
  );
  try {
    const notes = () => element.querySelectorAll("[data-request-page=hq-lock] [data-request-note]");
    await expect.poll(() => notes().length).toBe(3);

    const people = inPage(element, "[data-request-people]");
    for (const word of ["create/policy", "m-throughput", "You", "access"]) {
      expect(people).toContain(word);
    }

    // the queue's host is not in this test's config: the agent shows, with no link to a host
    expect(inPage(element, "[data-runner]")).toBe("agent 8c058e3");
    expect(inPage(element, "strong")).toBe("policy");
    expect(inPage(element, "li code, p code")).toBe("smoke");
    expect(pageText(element)).toContain("report.md");
    expect(pageText(element).match(/blocked on you/g)).toHaveLength(1);

    if (import.meta.env.VITE_SHOT) {
      await browser.screenshot({ path: "../../.shots/queue-desktop.png" });
      await browser.viewport(390, 844);
      await expect.poll(() => pageFits(element)).toBe(true);
      await browser.screenshot({ path: "../../.shots/queue-phone-page.png" });

      await userEvent.click(back(element));
      await browser.screenshot({ path: "../../.shots/queue-phone-menu.png" });
    }
  } finally {
    await close();
  }
});

test("on a phone, a swipe right on a request page opens the queue menu and goes nowhere else", async () => {
  await browser.viewport(390, 844);
  const read = async () =>
    JSON.stringify([blockedRequest, { ...blockedRequest, id: "hq-other", reason: "Other" }]);
  const { element, close, router } = await open("/queue", link.link, read, QueueScreen);

  try {
    await expect.poll(() => element.querySelector("[data-request=hq-lock] a")).not.toBeNull();
    await userEvent.click(requestSummary(element, "hq-lock"));
    await expect.poll(() => element.querySelector("[data-request-page=hq-lock]")).not.toBeNull();
    const strip = element.querySelector("[data-request-page=hq-lock]")?.closest("[data-swipe]");
    if (!strip) throw new Error("Missing the request's strip");

    await sweep(strip, 30, 330);
    // the page slides aside and the menu shows: the screen around it stays where it is
    await expect.poll(() => strip.hasAttribute("data-menu")).toBe(true);
    expect(router.state.location.href).toBe("/queue?request=hq-lock");
    const screen = element.querySelector<HTMLElement>("[data-back-swipe]");
    expect(screen?.style.transform ?? "").toBe("");
    expect(screen?.hasAttribute("data-moved")).toBe(false);

    // a tap on another request in the menu opens its page
    await userEvent.click(requestSummary(element, "hq-other"));
    await expect.poll(() => router.state.location.href).toBe("/queue?request=hq-other");
    await expect.poll(() => element.querySelector("[data-request-page=hq-other]")).not.toBeNull();
  } finally {
    await close();
  }
});
