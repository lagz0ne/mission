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
import { afterEach, expect, test, vi } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { ChatsScreen } from "@/chats/chats-screen";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";
import { BackSwipe } from "@/shell/back-swipe";
import { Desk } from "@/shell/keys";
import { PhonePlaces, Rail } from "@/shell/rail";

import "@/style.css";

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
const open = async (path: string, daemonLink = link.link, navigate = false) => {
  const paseoSide = serverSide(daemonLink);
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      ...paseoSide.capsules,
      memory.server({ services: [board.live, ...paseoSide.services] }),
    ],
    presets: paseoSide.presets,
  }).ready;

  const history = createMemoryHistory({ initialEntries: [path] });
  const backend = paseo({ store: localStorage, go: navigate ? history.push : () => undefined });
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
    loader: () => Promise.resolve(),
    pendingMs: 0,
    pendingMinMs: 0,
    pendingComponent: () => null,
    component: () => <ChatsScreen {...one.useParams()} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
      createRoute({ getParentRoute: () => root, path: "/chats", component: () => <ChatsScreen /> }),
      createRoute({ getParentRoute: () => root, path: "/accounts", component: () => null }),
      one,
    ]),
    history,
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
  const { element, router, close } = await open("/accounts");
  try {
    await router.navigate({ to: "/chats" });
    await expect.poll(() => count(element), { timeout: 10_000 }).toBe(3);
    await sweep(rowIn(element, "a1"), 40, 300);
    await expect.poll(() => router.state.location.pathname).toBe("/accounts");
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
  await expect.poll(() => form.querySelectorAll("[name=provider] option").length).toBe(1);
  expect(form.querySelector<HTMLSelectElement>("[name=mode]")!.value).toBe("auto");
  expect(form.querySelector("[name='cwd']")).toBeNull();
  const prompt = form.querySelector("textarea");
  if (!prompt) throw new Error("no prompt");
  await userEvent.fill(prompt, "Is this regex right?");
  await userEvent.click(form.querySelector("button[type='submit']") ?? form);
  await expect
    .poll(() => calls.find((one) => one.startsWith("createAgent")) ?? "")
    .toContain('"cwd":"/scratch/2026-12-16-test"');
  expect(calls.find((one) => one.startsWith("createAgent"))).toContain('"modeId":"auto"');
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

test("a standalone chat copies each message, including a reply without a fork id", async () => {
  await browser.viewport(1280, 800);
  const prompt = "How do I check the docs locally?";
  const reply =
    "Run **the docs check** from the project root.\n\n```sh\nbun run docs:check\n```\n\nThe report lists broken links and missing pages.\n";
  const fake = fakeLink(
    JSON.parse(JSON.stringify([row("a1", "Fix the docs", {}, "mission", "2026-12-15T02:00:00Z")])),
    false,
    {
      timeline: async () =>
        JSON.parse(
          JSON.stringify({
            entries: [
              { type: "user_message", text: prompt, messageId: "u1" },
              { type: "assistant_message", text: reply },
            ].map((item, at) => ({ seqStart: at + 1, timestamp: "2026-12-15T02:00:00Z", item })),
            endCursor: { epoch: "e1", seq: 2 },
            reset: false,
            hasOlder: false,
          }),
        ),
    },
  );

  const { element, close } = await open("/chats/a1", fake.link);
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  try {
    await expect.poll(() => element.querySelector("[data-said]")?.textContent).toBe(prompt);
    const message = element.querySelector<HTMLButtonElement>('[aria-label="Copy message"]');
    const response = element.querySelector<HTMLButtonElement>('[aria-label="Copy reply"]');
    if (!message || !response) throw new Error("missing message actions");

    const bar = response.parentElement;
    if (!bar) throw new Error("missing reply bar");
    await userEvent.hover(element.querySelector("header") ?? element);
    for (const button of [message, response]) {
      expect(button.checkVisibility({ visibilityProperty: true, opacityProperty: true })).toBe(
        true,
      );
    }
    response.focus();
    expect(getComputedStyle(bar).opacity).toBe("1");

    await userEvent.hover(element.querySelector("[data-said]") ?? element);
    await browser.screenshot({ path: "../../.shots/chat-copy/desktop.png" });
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => response.nextElementSibling?.textContent).toBe("Copied");

    await userEvent.hover(element.querySelector("[data-said]") ?? element);
    await userEvent.click(message);
    expect(write.mock.calls).toEqual([[reply], [prompt]]);
  } finally {
    write.mockRestore();
    await close();
  }
});

// The route keeps the Chats menu when switching from one open chat to another. Its pending
// boundary can detach dialog refs while the new agent mounts.
test.each([
  [1400, "Scratch", "mouse"],
  [1400, "Scratch", "keyboard"],
  [1400, "Scratch", "double"],
  [1400, "New chat", "mouse"],
  [390, "Scratch", "mouse"],
] as const)(
  "%i %s starts once and stays closed after navigation by %s",
  async (width, kind, method) => {
    await browser.viewport(width, 860);
    const prompt = "Check this example";
    const created: string[] = [];
    const gate = Promise.withResolvers<void>();
    const timestamp = "2026-12-15T02:00:00Z";

    const fake = fakeLink([], false, {
      call: async (name, args) => {
        if (name === "listAvailableProviders") {
          return {
            providers: [{ provider: "claude", available: true }],
            fetchedAt: "t1",
            requestId: "r1",
          };
        }
        if (name === "createAgent") {
          created.push(JSON.stringify(args));
          await gate.promise;
        }
        return { id: "s9" };
      },
      timeline: async (agent) =>
        JSON.parse(
          JSON.stringify({
            entries: [
              {
                seqStart: 1,
                timestamp,
                item: {
                  type: "user_message",
                  text: agent === "s9" ? prompt : "Earlier chat",
                  messageId: "u1",
                },
              },
            ],
            endCursor: { epoch: "e", seq: 1 },
            reset: false,
            hasOlder: false,
          }),
        ),
    });
    const { element, router, close } = await open(
      width === 390 ? "/chats" : "/chats/old",
      fake.link,
      true,
    );
    const title = kind === "Scratch" ? "New scratch chat" : "New chat";
    const forms = () => document.querySelectorAll<HTMLElement>("[data-create]");
    const rows = () => element.querySelectorAll("[data-chat='s9']").length;
    try {
      const plus = () =>
        element.querySelectorAll<HTMLButtonElement>(menuSel + " [aria-label='" + title + "']");
      await expect.poll(() => plus().length).toBe(1);
      const press = async (button: HTMLButtonElement) => {
        if (method !== "keyboard") return userEvent.click(button);
        button.focus();
        await userEvent.keyboard("{Enter}");
      };
      await press(plus().item(0));

      expect(forms()).toHaveLength(1);
      const popup = forms().item(0);
      const form = popup.querySelectorAll("form").item(0);
      await expect.poll(() => form.querySelector("select")?.value).toBe("claude");

      if (kind === "New chat") {
        await userEvent.fill(
          form.querySelectorAll<HTMLInputElement>("[name=cwd]").item(0),
          "/repo",
        );
      }
      await userEvent.fill(form.querySelectorAll("textarea").item(0), prompt);
      await Promise.all(popup.getAnimations().map((animation) => animation.finished));
      const reopened: string[] = [];
      popup.addEventListener("animationstart", (event) => {
        if (event.target === popup && popup.hasAttribute("data-open")) {
          reopened.push(event.animationName);
        }
      });

      if (method === "double") {
        form.requestSubmit();
        form.requestSubmit();
      } else await press(popup.querySelectorAll<HTMLButtonElement>("button[type=submit]").item(0));

      await expect.poll(() => created.length).toBeGreaterThan(0);
      expect(rows()).toBe(0);
      const publish = (labels: Record<string, string>, project: string) =>
        fake.tell({
          kind: "upsert",
          entry: JSON.parse(JSON.stringify(row("s9", "Example", labels, project, timestamp))),
        });
      if (method === "keyboard") gate.resolve();

      publish({}, "");
      await expect.poll(rows).toBe(1);
      publish(kind === "Scratch" ? { purpose: "scratch" } : {}, "example");
      await expect
        .poll(() => groupsIn(element))
        .toEqual(
          kind === "Scratch"
            ? [["Scratch", ["s9"]]]
            : [
                ["Scratch", []],
                ["example", ["s9"]],
              ],
        );

      gate.resolve();
      await expect.poll(() => router.state.location.pathname).toBe("/chats/s9");
      await expect.poll(() => forms().length).toBe(0);
      await expect.poll(() => element.querySelector("[data-said]")?.textContent).toBe(prompt);

      expect(reopened).toEqual([]);
      expect(element.querySelectorAll("[data-said]")).toHaveLength(1);
      expect(plus()).toHaveLength(1);
      expect(rows()).toBe(1);

      expect(created).toHaveLength(1);

      expect(created[0]).toContain(prompt);
      expect(fake.sent).toHaveLength(0);
    } finally {
      gate.resolve();
      await close();
    }
  },
);

test("Back to Chats while Scratch starts keeps one request and its text through a late refusal", async () => {
  await browser.viewport(1400, 860);
  const gate = Promise.withResolvers<void>();
  const calls: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      if (method === "listAvailableProviders") {
        return {
          providers: [{ provider: "claude", available: true }],
          requestId: "r1",
          fetchedAt: "t1",
        };
      }
      if (method === "createAgent") {
        calls.push(JSON.stringify(args));
        await gate.promise;
        throw new Error("Refused by fake");
      }
      return {};
    },
    timeline: async () => JSON.parse('{"entries":[],"reset":false,"hasOlder":false}'),
  });

  const { element, router, close } = await open("/chats", fake.link, true);
  const popup = () => document.querySelector<HTMLElement>("[data-create=new-scratch]");
  const submit = () => popup()?.querySelector<HTMLButtonElement>("button[type=submit]");

  const show = async () => {
    const plus = element.querySelector<HTMLButtonElement>(
      menuSel + " [aria-label='New scratch chat']",
    );
    if (!plus) throw new Error("Missing Scratch button");

    await userEvent.click(plus);
    await expect.poll(() => popup()?.querySelector("select")?.value).toBe("claude");

    const field = popup()?.querySelector("textarea");
    if (!field) throw new Error("Missing prompt");
    return field;
  };

  try {
    router.history.push("/chats/old");
    await expect.poll(() => router.state.location.pathname).toBe("/chats/old");
    await expect.poll(() => router.state.status).toBe("idle");

    const field = await show();
    await userEvent.fill(field, "Do the first thing");
    field.form?.requestSubmit();
    await expect.poll(() => calls.length).toBe(1);

    router.history.back();
    await expect.poll(() => field.isConnected).toBe(false);

    const again = await show();
    expect(submit()?.disabled).toBe(true);
    expect(again.value).toBe("Do the first thing");

    again.form?.requestSubmit();
    gate.resolve();
    await expect
      .poll(() => popup()?.querySelector("[role=alert]")?.textContent)
      .toContain("Refused by fake");
    expect(again.value).toBe("Do the first thing");
    expect(submit()?.disabled).toBe(false);
    expect(calls).toHaveLength(1);
  } finally {
    gate.resolve();
    await close();
  }
});
