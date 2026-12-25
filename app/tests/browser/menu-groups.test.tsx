import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope, operation, type Random } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider, useData } from "@tinkered/react";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { cdp, page as browser, userEvent } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { missions, type Mission } from "@/board/contract";
import { MissionRow } from "@/board/mission-row";
import { newDraft } from "@/board/new-draft";
import { groupsOf, menuOrder, menus, order } from "@/board/order";
import { markRun, runMarks } from "@/chats/chat-mark";
import { MenuGroups } from "@/chats/menu-groups";
import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import { agents as liveAgents, daemonReach, workspaces, type Agent } from "@/paseo/contract";
import type { Daemon } from "@/paseo/daemon";
import { farDoers, farLeads } from "@/paseo/far";
import { shell } from "@/shell";

import "@/style.css";

import { fakeLink, serverSide, tabSide } from "./paseo-side";

const mission = (project: string, slug: string): Mission => ({
  project,
  slug,
  legs: [],
  state: "now",
  last: "2026-12-14T06:00:00Z",
  focus: { leg: "", text: "", more: 0 },
});

/** The menu's groups as the tab reads them, each row the mission's slug; and a stand-in for the New mission button. */
/** A row as the menu's (an li with data-mission and its mission's state); alpha/b is the open one, as the router marks it. */
function Row({ project, slug }: { project: string; slug: string }) {
  const state = useData(board.live.missions.of({ project, slug }))?.state;
  return (
    <li data-mission={`${project}/${slug}`} data-state={state} className="border-b">
      <a href={`/m/${project}/${slug}`} aria-current={slug === "b" ? "page" : undefined}>
        {slug}
      </a>
    </li>
  );
}

/** A row as the stand-in draws it. */
const standIn = (project: string, slug: string) => <Row project={project} slug={slug} />;

/** A row as the app's menu draws it (mission-chat.tsx): the real line, under its project's name. */
const real = (project: string, slug: string) => (
  <MissionRow project={project} slug={slug} grouped />
);

function Shown({ row }: { row: (project: string, slug: string) => ReactNode }) {
  const groups = useData(groupsOf({}));
  const picked = useData(newDraft, (d) => d.project);
  return (
    <>
      <button
        type="button"
        aria-label="New mission"
        data-for={picked}
        onClick={(event) => event.currentTarget.setAttribute("data-opened", "yes")}
      />
      <MenuGroups
        open={() => {
          throw new Error("unexpected chat launch");
        }}
        groups={groups.active}
        all={groups.all}
        row={row}
      />
    </>
  );
}

/** Each daemon call the tab makes: drawing the menu makes none. */
const invoked: string[] = [];

/** No daemon behind the real rows: they read no agents. */
const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async (plugin, method) => {
    invoked.push(`${plugin} ${method}`);
    return undefined;
  },
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

/**
 * Paseo's side, for the real rows (MissionRow reads each mission's lead): the server's bridge on a link with no agents,
 * and the tab's half with its backend; the stand-in needs only the menu's order.
 */
const sides = (row: typeof standIn) => {
  if (row === standIn) {
    const backend = paseo({ store: localStorage, go: () => undefined });
    return {
      // Paseo's live cells with nothing in them (no daemon): the Project chat's dot reads them
      server: [
        menus.live({ serve: true }),
        menus.api({ implement: { "order.set": set } }),
        bridge.live({ serve: true }),
      ],
      services: [menus.live, menus.api, bridge.live],
      serverPresets: [],
      tab: [
        menus.live({ read: memory.client }),
        menus.api({ remote: memory.client }),
        bridge.live({ read: memory.client }),
        backend,
      ],
      tabPresets: [preset(backend.daemon, async () => daemon)],
    };
  }
  const paseoSide = serverSide(fakeLink([]).link);
  const backend = paseo({ store: localStorage, go: () => undefined });
  return {
    server: paseoSide.capsules,
    services: paseoSide.services,
    serverPresets: paseoSide.presets,
    tab: [...tabSide(), backend],
    tabPresets: [preset(backend.daemon, async () => daemon)],
  };
};

/** The server keeps the order in its live cell, as order.server.ts does without a file. */
const set = operation({
  label: "test.menu.order",
  input: menuOrder,
  depends: { kept: order.controller },
  run: ({ kept }, { input }) => {
    invoked.push("order.set");
    kept.set(input);
    return input;
  },
});

/** A server with alpha's two missions and gamma's one, its order in memory, and the menu drawn in a tab. */
const open = async (more: Mission[] = [], row = standIn, random?: Random.Handle) => {
  const side = sides(row);
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      ...side.server,
      memory.server({ services: [board.live, ...side.services] }),
    ],
    presets: side.serverPresets,
  }).ready;
  const write = server.controller(missions);
  for (const one of [
    mission("alpha", "b"),
    mission("alpha", "a"),
    mission("gamma", "z"),
    ...more,
  ]) {
    write.set(one);
  }

  const tab = await createScope({
    ...(random ? { random } : {}),
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      ...side.tab,
      shell({ store: localStorage }),
    ],
    presets: side.tabPresets,
  }).ready;
  const element = document.createElement("div");
  document.body.append(element);
  const page = createRoot(element);
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <Shown row={row} /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(async () =>
    page.render(
      <ScopeProvider scope={tab}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  const close = async () => {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  };
  return { element, write, close, server, tab };
};

/** What a class gives, as the browser computes it. */
const computed = (className: string) => {
  const probe = document.createElement("span");
  probe.className = className;
  document.body.append(probe);

  const { color, backgroundColor } = getComputedStyle(probe);
  probe.remove();
  return { color, backgroundColor };
};

test("the menu in groups by project: a key or a drag moves a mission in its project, or a project; never across", async () => {
  const { element, close } = await open();
  const projects = () =>
    [...element.querySelectorAll("[data-group-of]")].map((one) =>
      one.getAttribute("data-group-of"),
    );
  const items = (project: string) =>
    [...element.querySelectorAll(`[data-group-of='${project}'] [data-mission]`)].map(
      (one) => one.getAttribute("data-mission")?.split("/")[1],
    );
  const at = (selector: string) => element.querySelector(selector) ?? document.body;
  const key = (selector: string, name: string) =>
    act(
      async () =>
        void at(selector).dispatchEvent(
          new KeyboardEvent("keydown", { key: name, altKey: true, shiftKey: true, bubbles: true }),
        ),
    );
  const drag = (from: string, to: string, lower: boolean) =>
    act(async () => {
      const carried = new DataTransfer();
      const box = at(to).getBoundingClientRect();
      const y = lower ? box.bottom - 2 : box.top + 2;

      at(from).dispatchEvent(new DragEvent("dragstart", { dataTransfer: carried, bubbles: true }));
      at(to).dispatchEvent(
        new DragEvent("dragover", {
          dataTransfer: carried,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );
      at(to).dispatchEvent(
        new DragEvent("drop", {
          dataTransfer: carried,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );
      at(from).dispatchEvent(new DragEvent("dragend", { dataTransfer: carried, bubbles: true }));
    });

  // by name at first: the projects, and in each its missions; a + in place of the count (new-new)
  await expect.poll(projects, { timeout: 5000 }).toEqual(["alpha", "gamma"]);
  expect(items("alpha")).toEqual(["a", "b"]);
  // its name, then the line of its counts (no mission count beside the name)
  expect(at("[data-group-of='alpha'] [data-project-head] a > span > span").textContent).toBe(
    "alpha",
  );
  expect(at("[data-group-of='alpha'] [data-project-counts]").textContent).toBe(
    "2missions0running0waiting",
  );

  // the + picks its project, then opens the New mission dialog by its own button
  const plus = at(
    "[data-group-of='gamma'] [data-project-head] button[aria-label='New mission in gamma']",
  );
  if (!(plus instanceof HTMLElement)) throw new Error("no + on gamma's head");
  expect(plus.getAttribute("data-tip")).toBe("New mission in gamma");
  await act(async () => plus.click());
  expect(at("button[aria-label='New mission']").getAttribute("data-opened")).toBe("yes");
  await expect
    .poll(() => at("button[aria-label='New mission']").getAttribute("data-for"))
    .toBe("gamma");
  // a key on the + does not move its project
  await act(async () =>
    plus.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, shiftKey: true, bubbles: true }),
    ),
  );
  expect(projects()).toEqual(["alpha", "gamma"]);

  // each head starts its area in primary (menu-tint): its name and a faint band, without an inset edge; light and dark
  const head = at("[data-group-of='alpha'] [data-project-head]");
  for (const dark of [false, true]) {
    document.documentElement.classList.toggle("dark", dark);
    expect(getComputedStyle(head).color).toBe(computed("text-primary").color);
    expect(getComputedStyle(head).backgroundColor).toBe(computed("bg-primary/5").backgroundColor);
    expect(getComputedStyle(head).boxShadow).not.toContain("inset");
  }
  document.documentElement.classList.remove("dark");

  // one line between projects: the group's own; its last row draws none (no double line over the next head)
  const rows = [...document.querySelectorAll("[data-group-of='alpha'] ul > li")];
  expect(rows.length).toBeGreaterThan(1);
  expect(rows.map((one) => getComputedStyle(one).borderBottomWidth)).toEqual([
    ...rows.slice(1).map(() => "1px"),
    "0px",
  ]);
  expect(getComputedStyle(at("[data-group-of='alpha']")).borderBottomWidth).toBe("1px");

  // Alt+Shift+↑ on b: it goes over a, and stays there; both glide to their places (side-motion), no jump
  const animated: string[] = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: Element, ...args: Parameters<Element["animate"]>) {
    animated.push(
      this.getAttribute("data-mission")?.split("/")[1] ?? this.getAttribute("data-group-of") ?? "",
    );
    return animate.apply(this, args);
  };

  await key("[data-mission='alpha/b']", "ArrowUp");
  await expect.poll(() => items("alpha")).toEqual(["b", "a"]);
  await expect.poll(() => animated).toEqual(expect.arrayContaining(["a", "b"]));
  Element.prototype.animate = animate;

  // a drag of b onto the lower half of a: under it again
  await drag("[data-mission='alpha/b']", "[data-mission='alpha/a']", true);
  await expect.poll(() => items("alpha")).toEqual(["a", "b"]);

  // a mission dropped on another project's row stays where it is
  await drag("[data-mission='alpha/a']", "[data-mission='gamma/z']", false);
  expect(items("alpha")).toEqual(["a", "b"]);
  expect(items("gamma")).toEqual(["z"]);

  // a project: Alt+Shift+↓ on its name, then a drag of its name over the other
  await key("[data-group-of='alpha'] [data-project-head]", "ArrowDown");
  await expect.poll(projects).toEqual(["gamma", "alpha"]);
  await drag("[data-group-of='alpha'] [data-project-head]", "[data-group-of='gamma']", false);
  await expect.poll(projects).toEqual(["alpha", "gamma"]);

  await close();
});

/** A screen `width` wide; `touch`: a phone's (a coarse pointer, no hover, touch events), else a mouse's. */
async function emulate(width: number, touch: boolean) {
  await browser.viewport(width, width < 640 ? 900 : 896);
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 5 });
  await cdp().send("Emulation.setEmulatedMedia", {
    features: touch
      ? [
          { name: "pointer", value: "coarse" },
          { name: "hover", value: "none" },
        ]
      : [],
  });
}

/** Whose each point of a head is: its name's link, its +, or another (its tag); whole pixels, as the browser hits them. */
function hitsOf(box: DOMRect, link: Element, plus: Element) {
  const tap = plus.getBoundingClientRect();
  const at = (x: number, y: number) => {
    const hit = document.elementFromPoint(Math.floor(x), Math.floor(y));
    if (plus.contains(hit)) return "+";
    return link.contains(hit) ? "link" : (hit?.tagName ?? "none");
  };
  const [top, bottom, middle] = [box.top, box.bottom - 1, box.top + box.height / 2];
  return {
    topLeft: at(box.left, top),
    bottomLeft: at(box.left, bottom),
    blank: at((box.left + tap.left) / 2 + 30, middle),
    blankTop: at(tap.left - 1, top),
    blankBottom: at(tap.left - 1, bottom),
    besidePlus: at(tap.left - 1, middle),
    plus: at(tap.left + tap.width / 2, middle),
    plusLeft: at(tap.left, middle),
    topRight: at(box.right - 1, top),
    bottomRight: at(box.right - 1, bottom),
  };
}

/** alpha's head, as the app's menu draws it on this screen: its height, its + and whose each point is. */
async function headOn(width: number, touch: boolean) {
  await emulate(width, touch);
  expect(matchMedia("(pointer: coarse)").matches).toBe(touch);
  const { element, close } = await open([], real);
  const head = () => element.querySelector("[data-group-of='alpha'] [data-project-head]");
  await expect.poll(head, { timeout: 5000 }).not.toBeNull();
  await expect.poll(() => element.querySelector("[data-mission='alpha/a']")).not.toBeNull();
  const link = element.querySelector("[data-group-of='alpha'] [data-project-chat]");
  const plus = element.querySelector(
    "[data-group-of='alpha'] button[aria-label='New mission in alpha']",
  );
  const line = element.querySelector("[data-mission='alpha/a']");
  if (!link || !plus || !line) throw new Error("no head, + or line in alpha");
  // the rows came in with a glide (auto-animate's scale): measured once it ends
  await Promise.all(document.getAnimations().map((one) => one.finished));
  const box = head()?.getBoundingClientRect() ?? new DOMRect();
  const tap = plus.getBoundingClientRect();

  // as tall as a mission's line, its line under it included
  expect(box.height).toBe(line.getBoundingClientRect().height);
  // the + takes the head's whole height, 40 px wide (a finger's), at the head's end
  expect(tap.height).toBe(box.height);
  expect(tap.width).toBeGreaterThanOrEqual(40);
  expect(tap.right).toBe(box.right);
  // a tap anywhere on it, its edge pixels and the blank between, is its name's; only the + is apart, with no gap
  expect(hitsOf(box, link, plus)).toEqual({
    topLeft: "link",
    bottomLeft: "link",
    blank: "link",
    blankTop: "link",
    blankBottom: "link",
    besidePlus: "link",
    plus: "+",
    plusLeft: "+",
    topRight: "+",
    bottomRight: "+",
  });
  // the name and the missions' names start at one x, 16 px in
  const name = link.querySelector("span")?.getBoundingClientRect().left;
  expect(name).toBe(box.left + 16);
  expect(line.querySelector("a")?.getBoundingClientRect().left).toBe(name);
  await close();
}

test("a project's head is as tall as a mission's line, on a phone and wide; a tap anywhere on it opens its chat, but on its +", async () => {
  localStorage.removeItem("mission.folded");
  // a phone (390, a finger), then a wide screen (1400, a mouse)
  await headOn(390, true);
  await headOn(1400, false);
  await emulate(414, false);
});

/** The short line of a project's head as the browser lays it out: its place, size and colour, and the head's height. */
function edgeOf(head: Element) {
  const line = getComputedStyle(head, "::after");
  const name = document.createRange();
  name.selectNodeContents(head.querySelector("[data-project-chat] span span") ?? head);
  const start = name.getBoundingClientRect().left - head.getBoundingClientRect().left;
  return {
    shown: line.content !== "none" && line.display !== "none",
    underName: Number.parseFloat(line.left) - start,
    size: `${line.width} ${line.height}`,
    bottom: line.bottom,
    color: line.backgroundColor,
    image: line.backgroundImage,
    tall: head.getBoundingClientRect().height,
  };
}

test("a project's head has a short red line over its bottom line, from its name's first letter; no mission's line has it", async () => {
  localStorage.removeItem("mission.folded");
  const heads = (element: Element) => [...element.querySelectorAll("[data-project-head]")];
  for (const width of [390, 1280]) {
    await emulate(width, width === 390);
    const { element, close } = await open([], real);
    await expect.poll(() => heads(element).length, { timeout: 5000 }).toBe(2);
    await expect.poll(() => element.querySelector("[data-mission='alpha/a']")).not.toBeNull();
    await Promise.all(document.getAnimations().map((one) => one.finished));

    for (const dark of [false, true]) {
      document.documentElement.classList.toggle("dark", dark);
      const red = computed("bg-[color-mix(in_oklab,var(--signal)_70%,var(--border))]");
      const edge = {
        shown: true,
        underName: 0,
        size: "40px 2px",
        // in the head, over its grey line, so the head is as tall as before
        bottom: "0px",
        color: red.backgroundColor,
        image: "none",
        tall: 65,
      };
      expect(red.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
      expect(heads(element).map(edgeOf)).toEqual([edge, edge]);
    }
    document.documentElement.classList.remove("dark");
    for (const line of element.querySelectorAll("[data-mission]")) {
      expect(getComputedStyle(line, "::after").content).toBe("none");
    }

    // folded, the head keeps it
    await fold(element.querySelector("[data-group-of='gamma'] [data-project-chat]"));
    (document.activeElement instanceof HTMLElement ? document.activeElement : document.body).blur();
    expect(heads(element).map((head) => edgeOf(head).size)).toEqual(["40px 2px", "40px 2px"]);
    expect(heads(element).map((head) => edgeOf(head).tall)).toEqual([65, 65]);
    localStorage.removeItem("mission.folded");
    await close();
  }
  await emulate(414, false);
});

async function fold(one: Element | null, keyboard = false) {
  if (!(one instanceof HTMLElement)) throw new Error("no project link");
  one.focus();
  if (keyboard) await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  else {
    await act(async () => {
      one.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 50,
          clientY: 80,
        }),
      );
    });
  }

  const item = () =>
    document.querySelector<HTMLElement>('[role="menu"]:not([data-closed]) [role="menuitem"]');
  await expect
    .poll(() => item()?.textContent)
    .toBe(one.getAttribute("aria-expanded") === "true" ? "Collapse" : "Expand");
  if (keyboard) {
    await userEvent.keyboard("{ArrowDown}{Enter}");
  } else await act(async () => item()?.click());
  await expect.poll(item).toBeNull();
}

function closingLine(element: Element, project: string) {
  const group = element.querySelector(`[data-group-of='${project}']`);
  if (!group) throw new Error("no project group");
  return getComputedStyle(group).borderBottomWidth;
}

test("a project's context menu folds by mouse and keyboard, keeps counts and the open mission", async () => {
  localStorage.removeItem("mission.folded");
  const first = await open();
  const toggle = (element: Element, project: string) =>
    element.querySelector<HTMLElement>(
      `[data-group-of='${project}'] [data-project-head] [data-project-chat]`,
    );
  const shown = (element: Element, project: string) =>
    [...element.querySelectorAll<HTMLElement>(`[data-group-of='${project}'] [data-mission]`)]
      .filter((one) => one.checkVisibility())
      .map((one) => one.getAttribute("data-mission")?.split("/")[1]);
  const count = (element: Element, project: string) =>
    element.querySelector(`[data-group-of='${project}'] [data-count='missions'] span`)
      ?.textContent ?? null;

  await expect.poll(() => toggle(first.element, "gamma"), { timeout: 5000 }).not.toBeNull();
  expect(toggle(first.element, "gamma")?.tagName).toBe("A");
  expect(toggle(first.element, "gamma")?.getAttribute("href")).toBe("/m/gamma/reporter");
  expect(toggle(first.element, "gamma")?.getAttribute("aria-expanded")).toBe("true");
  expect(toggle(first.element, "gamma")?.getAttribute("aria-controls")).toBe(
    first.element.querySelector("[data-group-of='gamma'] ul")?.id,
  );
  expect(shown(first.element, "gamma")).toEqual(["z"]);
  // open or folded, its count is in the line under its name, once
  expect(count(first.element, "gamma")).toBe("1");

  // the menu folds gamma: its line hidden, its count still shown
  await fold(toggle(first.element, "gamma"));
  await expect
    .poll(() => toggle(first.element, "gamma")?.getAttribute("aria-expanded"))
    .toBe("false");
  expect(shown(first.element, "gamma")).toEqual([]);
  expect(count(first.element, "gamma")).toBe("1");
  expect(closingLine(first.element, "gamma")).toBe("0px");

  // The keyboard menu folds alpha too, but the open mission (b) still shows
  await fold(toggle(first.element, "alpha"), true);
  await expect
    .poll(() => toggle(first.element, "alpha")?.getAttribute("aria-expanded"))
    .toBe("false");
  expect(shown(first.element, "alpha")).toEqual(["b"]);
  expect(count(first.element, "alpha")).toBe("2");
  expect(closingLine(first.element, "alpha")).toBe("1px");

  // Alt+Shift+↓ on the focused head still moves the project
  toggle(first.element, "alpha")?.focus();
  await userEvent.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
  await expect
    .poll(() =>
      [...first.element.querySelectorAll("[data-group-of]")].map((one) =>
        one.getAttribute("data-group-of"),
      ),
    )
    .toEqual(["gamma", "alpha"]);
  await first.close();

  // a new tab keeps what was folded; the menu opens gamma again
  const second = await open();
  await expect
    .poll(() => toggle(second.element, "gamma")?.getAttribute("aria-expanded"), { timeout: 5000 })
    .toBe("false");
  expect(toggle(second.element, "alpha")?.getAttribute("aria-expanded")).toBe("false");
  await fold(toggle(second.element, "gamma"));
  await expect.poll(() => shown(second.element, "gamma")).toEqual(["z"]);
  expect(localStorage.getItem("mission.folded")).toBe(JSON.stringify(["alpha"]));
  await second.close();
});

test("a folded group hides the missions that wait on you, and its head counts them in the red", async () => {
  // a project folded once that has no missions now: dropped at the next write
  localStorage.setItem("mission.folded", JSON.stringify(["gone"]));
  // alpha/d's one ask is answered: it does not wait on you, so the count leaves it out (b-answered)
  const answered = {
    leg: "logo",
    state: "ask" as const,
    text: "Which logo?",
    since: "2026-12-14T05:00:00Z",
    answered: "2026-12-14T05:30:00Z",
  };
  const { element, close } = await open([
    { ...mission("alpha", "c"), state: "ask" },
    { ...mission("alpha", "d"), state: "ask", legs: [answered] },
  ]);
  const head = (project: string) =>
    element.querySelector(`[data-group-of='${project}'] [data-project-chat]`);
  const shown = (project: string) =>
    [...element.querySelectorAll<HTMLElement>(`[data-group-of='${project}'] [data-mission]`)]
      .filter((one) => one.checkVisibility())
      .map((one) => one.getAttribute("data-mission")?.split("/")[1]);
  await expect.poll(() => head("alpha"), { timeout: 5000 }).not.toBeNull();
  await expect
    .poll(() => element.querySelector("[data-mission='alpha/c']")?.getAttribute("data-state"))
    .toBe("ask");
  const waits = (project: string) =>
    element.querySelectorAll(`[data-group-of='${project}'] [data-count='waiting']`);
  // open, the head says its name first, then its chat and counts
  expect(head("alpha")?.getAttribute("aria-label")).toBe(
    "Project chat for alpha, Project chat state not known, 4 missions, 1 waits on you",
  );
  expect(waits("alpha")[0]?.textContent).toBe("1waiting");

  // Folded, only the open mission stays. The head still counts the asks, once: no second count beside the name
  await fold(head("alpha"));
  await expect.poll(() => shown("alpha")).toEqual(["b"]);
  expect(waits("alpha")).toHaveLength(1);
  expect(waits("alpha")[0]?.textContent).toBe("1waiting");
  expect(
    element.querySelectorAll("[data-group-of='alpha'] [data-project-head] [data-count]"),
  ).toHaveLength(3);
  expect(head("alpha")?.getAttribute("aria-label")).toBe(
    "Project chat for alpha, Project chat state not known, 4 missions, 1 waits on you",
  );

  // one with none that asks: its waiting zero is faded and not said; one mission, said so
  await fold(head("gamma"));
  expect(head("gamma")?.getAttribute("aria-label")).toBe(
    "Project chat for gamma, Project chat state not known, 1 mission",
  );
  expect(waits("gamma")[0]?.hasAttribute("data-zero")).toBe(true);
  expect(localStorage.getItem("mission.folded")).toBe(JSON.stringify(["alpha", "gamma"]));
  await close();
});

/** The colour a stack of fills gives, bottom first, read off a canvas; each fill must parse. */
const painted = (...fills: string[]) => {
  const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!paint) throw new Error("no canvas");

  for (const fill of fills) {
    paint.fillStyle = "#010203";
    paint.fillStyle = fill;
    if (paint.fillStyle === "#010203" && fill !== "#010203") {
      throw new Error(`not a colour: ${fill}`);
    }
    paint.fillRect(0, 0, 1, 1);
  }
  const [r = 0, g = 0, b = 0] = paint.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
};

/** WCAG 2 contrast of two opaque colours given as [r, g, b]. */
const contrastOf = (one: number[], two: number[]) => {
  const lum = ([r = 0, g = 0, b = 0]: number[]) => {
    const linear = (c: number) =>
      c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4;
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  };
  const [hi = 0, lo = 0] = [lum(one), lum(two)].toSorted((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
};

test("a head's waiting count reads AA on the head's band, at rest and focused, on the page and the wide menu, light and dark", async () => {
  localStorage.removeItem("mission.folded");
  const { element, close } = await open([{ ...mission("alpha", "c"), state: "ask" }]);
  const toggle = () =>
    element.querySelector<HTMLElement>("[data-group-of='alpha'] [data-project-chat]");
  await expect.poll(toggle, { timeout: 5000 }).not.toBeNull();
  await fold(toggle());
  const waiting = () =>
    element.querySelector("[data-group-of='alpha'] [data-count='waiting']:not([data-zero])");
  await expect.poll(waiting).not.toBeNull();
  const head =
    element.querySelector("[data-group-of='alpha'] [data-project-head]") ?? document.body;
  const count = waiting() ?? document.body;

  /** The lowest contrast of the count on the head's band over each ground, in the current look and focus. */
  const lowest = () =>
    Math.min(
      ...["bg-background", "bg-card"].map((ground) => {
        const band = painted(
          computed(ground).backgroundColor,
          getComputedStyle(head).backgroundColor,
        );
        return contrastOf(
          painted(band.length ? `rgb(${band.join(",")})` : "", getComputedStyle(count).color),
          band,
        );
      }),
    );
  for (const dark of [false, true]) {
    document.documentElement.classList.toggle("dark", dark);

    // at rest
    (document.activeElement instanceof HTMLElement ? document.activeElement : document.body).blur();
    expect(lowest()).toBeGreaterThanOrEqual(4.5);
    // focused by the keyboard (focus-visible)
    await userEvent.keyboard("{Shift}");
    toggle()?.focus();
    expect(toggle()?.matches(":focus-visible")).toBe(true);
    expect(lowest()).toBeGreaterThanOrEqual(4.5);
  }
  document.documentElement.classList.remove("dark");
  await close();
});

test("a held Enter cannot fold or unfold the category", async () => {
  localStorage.removeItem("mission.folded");
  const { element, close } = await open();
  const toggle = () =>
    element.querySelector<HTMLElement>("[data-group-of='gamma'] [data-project-chat]");
  const press = (repeat: boolean) =>
    act(
      async () =>
        void toggle()?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", repeat, bubbles: true, cancelable: true }),
        ),
    );
  await expect.poll(toggle, { timeout: 5000 }).not.toBeNull();

  await press(true);
  expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
  await fold(toggle());
  await expect.poll(() => toggle()?.getAttribute("aria-expanded")).toBe("false");
  await press(true);
  expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
  localStorage.removeItem("mission.folded");
  await close();
});

test("in a folded group, Alt+Shift+↑/↓ leaves the order and focus alone", async () => {
  localStorage.removeItem("mission.folded");
  // alpha: a, b (open), c, d (asks); folded, only b shows
  const { element, close } = await open([
    mission("alpha", "c"),
    { ...mission("alpha", "d"), state: "ask" },
  ]);
  const items = () =>
    [...element.querySelectorAll("[data-group-of='alpha'] [data-mission]")].map(
      (one) => one.getAttribute("data-mission")?.split("/")[1],
    );
  const shown = () =>
    [...element.querySelectorAll<HTMLElement>("[data-group-of='alpha'] [data-mission]")]
      .filter((one) => one.checkVisibility())
      .map((one) => one.getAttribute("data-mission")?.split("/")[1]);
  const toggle = () =>
    element.querySelector<HTMLElement>("[data-group-of='alpha'] [data-project-chat]");
  await expect
    .poll(() => element.querySelector("[data-mission='alpha/d']")?.getAttribute("data-state"), {
      timeout: 5000,
    })
    .toBe("ask");
  expect(items()).toEqual(["a", "b", "c", "d"]);
  await fold(toggle());
  await expect.poll(shown).toEqual(["b"]);
  // folded, the one row it shows (not its last) draws no line under the group's own
  expect(
    getComputedStyle(element.querySelector("[data-mission='alpha/b']") ?? document.body)
      .borderBottomWidth,
  ).toBe("0px");

  const link = element.querySelector<HTMLElement>("[data-mission='alpha/b'] a");
  link?.focus();
  await userEvent.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
  expect(items()).toEqual(["a", "b", "c", "d"]);
  await userEvent.keyboard("{Alt>}{Shift>}{ArrowUp}{/Shift}{/Alt}");
  expect(items()).toEqual(["a", "b", "c", "d"]);
  expect(document.activeElement).toBe(link);
  await close();
});

test("in a folded group, Alt+Shift+↑/↓ does nothing while a mission retires", async () => {
  localStorage.removeItem("mission.folded");
  // alpha: a, b (open), c, d (asks); folded, only b shows
  const d = { ...mission("alpha", "d"), state: "ask" as const };
  const { element, write, close } = await open([mission("alpha", "c"), d]);
  const items = () =>
    [...element.querySelectorAll("[data-group-of='alpha'] [data-mission]")].map(
      (one) => one.getAttribute("data-mission")?.split("/")[1],
    );
  const toggle = () =>
    element.querySelector<HTMLElement>("[data-group-of='alpha'] [data-project-chat]");
  await expect
    .poll(() => element.querySelector("[data-mission='alpha/d']")?.getAttribute("data-state"), {
      timeout: 5000,
    })
    .toBe("ask");
  await fold(toggle());
  await expect.poll(() => toggle()?.getAttribute("aria-expanded")).toBe("false");
  const link = element.querySelector<HTMLElement>("[data-mission='alpha/b'] a");
  link?.focus();

  // A retiring mission must not change the order.
  await act(async () => write.set({ ...d, retired: "2026-12-14T07:00:00Z" }));
  expect(element.querySelector("[data-mission='alpha/d']")).not.toBeNull();
  await userEvent.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
  await expect.poll(() => element.querySelector("[data-mission='alpha/d']")).toBeNull();
  await expect.poll(items).toEqual(["a", "b", "c"]);
  await new Promise((done) => setTimeout(done, 100));
  expect(items()).toEqual(["a", "b", "c"]);
  await close();
});

/** An agent as the server lists it: a lead or a doer of a mission, or a project's chat (its reporter, verified). */
const worker = (
  id: string,
  project: string,
  mission: string,
  role: string,
  status: string,
): Agent => ({
  id,
  title: `m: ${project}/${mission}`,
  status,
  provider: "claude",
  project,
  workspaceId: "w1",
  cwd: "/repo",
  model: null,
  createdAt: "2026-12-14T05:00:00Z",
  updatedAt: "2026-12-14T06:00:00Z",
  attention: false,
  labels: { role, project, mission },
  asks: [],
  ...(mission === "reporter" ? { reporter: "verified" as const } : {}),
});

test("a head's counts and its Project chat's mark follow the state by themselves; a mission at work counts once; drawing sends nothing", async () => {
  localStorage.removeItem("mission.folded");
  invoked.length = 0;
  const { element, write, server, close } = await open();
  const agents = server.controller(liveAgents);
  const reach = server.controller(daemonReach);
  const counts = (project: string) =>
    element.querySelector(`[data-group-of='${project}'] [data-project-counts]`)?.textContent;
  const mark = (project: string) =>
    element
      .querySelector(`[data-group-of='${project}'] [data-chat-dot]`)
      ?.getAttribute("data-chat-dot");
  const name = (project: string) =>
    element
      .querySelector(`[data-group-of='${project}'] [data-project-chat]`)
      ?.getAttribute("aria-label");
  await expect.poll(() => counts("alpha"), { timeout: 5000 }).toBe("2missions0running0waiting");

  // Paseo not read yet: the mark is not known, said so after the name
  expect(mark("alpha")).toBe("unknown");
  expect(name("alpha")).toBe("Project chat for alpha, Project chat state not known, 2 missions");

  // in reach, no Project chat: idle; a mission whose lead and doer both run counts once
  reach.set("on");
  agents.set(worker("l-a", "alpha", "a", "lead", "running"));
  agents.set(worker("d-a", "alpha", "a", "doer", "running"));
  await expect.poll(() => counts("alpha")).toBe("2missions1running0waiting");
  expect(mark("alpha")).toBe("idle");
  expect(name("alpha")).toBe("Project chat for alpha, Project chat is idle, 2 missions, 1 running");

  // a lead starting counts as at work; gamma's doer alone does too; a mission that waits on you counts in waiting
  agents.set(worker("l-b", "alpha", "b", "lead", "initializing"));
  agents.set(worker("d-z", "gamma", "z", "doer", "running"));
  write.set({ ...mission("alpha", "b"), state: "ask" });
  await expect.poll(() => counts("alpha")).toBe("2missions2running1waiting");
  await expect.poll(() => counts("gamma")).toBe("1mission1running0waiting");

  // the Project chat runs, then rests; then Paseo goes out of reach: not known again
  agents.set(worker("r-alpha", "alpha", "reporter", "lead", "running"));
  await expect.poll(() => mark("alpha")).toBe("runs");
  expect(name("alpha")).toBe(
    "Project chat for alpha, Project chat runs, 2 missions, 2 running, 1 waits on you",
  );
  expect(mark("gamma")).toBe("idle");
  agents.set(worker("r-alpha", "alpha", "reporter", "lead", "idle"));
  await expect.poll(() => mark("alpha")).toBe("idle");
  reach.set("out");
  await expect.poll(() => mark("alpha")).toBe("unknown");

  // all at rest: running back to a faded zero, in its place
  agents.set(worker("l-a", "alpha", "a", "lead", "idle"));
  agents.set(worker("d-a", "alpha", "a", "doer", "closed"));
  agents.set(worker("l-b", "alpha", "b", "lead", "idle"));
  await expect.poll(() => counts("alpha")).toBe("2missions0running1waiting");
  expect(
    element
      .querySelector("[data-group-of='alpha'] [data-count='running']")
      ?.hasAttribute("data-zero"),
  ).toBe(true);

  // the menu never called the daemon nor set the order while it drew all that
  expect(invoked).toEqual([]);
  await close();
});

/** Where a head's parts are, as one string: its mark's box, its name, its counts, its + and its height. */
function placesOf(element: Element, project: string) {
  const at = (selector: string) =>
    element.querySelector(`[data-group-of='${project}'] ${selector}`)?.getBoundingClientRect();
  return JSON.stringify([
    at("[data-chat-dot]")?.width,
    at("[data-chat-dot]")?.height,
    at("[data-chat-dot]")?.left,
    at("[data-project-chat] span span")?.left,
    at("[data-project-counts]")?.left,
    at(`button[aria-label='New mission in ${project}']`)?.left,
    at("[data-project-head]")?.height,
  ]);
}

/** The mark a head shows now. */
const markOf = (element: Element, project: string) =>
  element
    .querySelector(`[data-group-of='${project}'] [data-chat-dot]`)
    ?.getAttribute("data-chat-dot");

/** A random that gives these, in turn, round and round: a test picks the marks. */
const picks = (...values: number[]): Random.Handle => {
  let at = 0;
  return {
    next: () => values[at++ % values.length] ?? 0,
    uuid: () => crypto.randomUUID(),
  };
};

/** The running mark a head shows now, by kind. */
const runMarkOf = (element: Element, project: string) =>
  element
    .querySelector(`[data-group-of='${project}'] [data-chat-dot]`)
    ?.getAttribute("data-run-mark") ?? null;

/**
 * At one width: not known, idle, then each of the three running marks (a run each), a head's parts stay where they
 * were, the mark's drawing 18 px in the middle of its 20 px place, inside it; the head is 65 px tall.
 */
async function placesStay(width: number, project: string) {
  await emulate(width, width < 640);
  const { element, server, close } = await open(
    [mission(project, "x")],
    standIn,
    picks(0, 0.4, 0.8),
  );
  const agents = server.controller(liveAgents);
  const head = () => element.querySelector(`[data-group-of='${project}'] [data-project-head]`);
  const box = () =>
    element
      .querySelector(`[data-group-of='${project}'] [data-chat-dot]`)
      ?.getBoundingClientRect() ?? new DOMRect();
  await expect.poll(() => markOf(element, project), { timeout: 5000 }).toBe("unknown");
  await Promise.all(document.getAnimations().map((one) => one.finished));

  const first = placesOf(element, project);
  expect(head()?.getBoundingClientRect().height).toBe(65);
  expect([box().width, box().height]).toEqual([20, 20]);

  server.controller(daemonReach).set("on");
  await expect.poll(() => markOf(element, project)).toBe("idle");
  expect(placesOf(element, project)).toBe(first);

  for (const kind of ["orbit", "ripple", "loop"]) {
    agents.set(worker(`r-${project}`, project, "reporter", "lead", "running"));
    await expect.poll(() => runMarkOf(element, project)).toBe(kind);
    expect(placesOf(element, project)).toBe(first);
    const drawn = element
      .querySelector(`[data-group-of='${project}'] [data-chat-dot] svg`)
      ?.getBoundingClientRect();
    expect([drawn?.width, drawn?.left === undefined ? 0 : drawn.left - box().left]).toEqual([
      18, 1,
    ]);

    agents.set(worker(`r-${project}`, project, "reporter", "lead", "idle"));
    await expect.poll(() => markOf(element, project)).toBe("idle");
  }
  await close();
}

test("a head's mark has one place in every state: the name, the counts and the + never move", async () => {
  localStorage.removeItem("mission.folded");
  await placesStay(390, "alpha");
  await placesStay(1400, "alpha");

  // a long name is cut short before its mark, on a phone and wide
  await placesStay(390, "a-very-long-project-name-that-cannot-fit");
  await placesStay(1400, "a-very-long-project-name-that-cannot-fit-even-in-the-wide-menu-column");
  await emulate(414, false);
});

/** Whether any part of a head's mark moves now. */
const moving = (element: Element, project: string) =>
  [...element.querySelectorAll(`[data-group-of='${project}'] [data-chat-dot] .run-move`)].some(
    (one) => one.getAnimations().some((each) => each.playState === "running"),
  );

test("a run keeps its mark at random over a redraw, a refresh, a fold and a moment not known; each project its own; a new run picks again", async () => {
  localStorage.removeItem("mission.folded");
  const { element, server, close } = await open([], standIn, picks(0.1, 0.5, 0.9));
  const agents = server.controller(liveAgents);
  server.controller(daemonReach).set("on");
  await expect.poll(() => markOf(element, "alpha"), { timeout: 5000 }).toBe("idle");
  expect(moving(element, "alpha")).toBe(false);

  // two Project chats start: each its own mark, and only a running one moves
  agents.set(worker("r-alpha", "alpha", "reporter", "lead", "running"));
  await expect.poll(() => runMarkOf(element, "alpha")).toBe("orbit");
  agents.set(worker("r-gamma", "gamma", "reporter", "lead", "running"));
  await expect.poll(() => runMarkOf(element, "gamma")).toBe("ripple");
  expect(moving(element, "alpha")).toBe(true);
  expect(
    element
      .querySelector("[data-group-of='alpha'] [data-project-chat]")
      ?.getAttribute("aria-label"),
  ).toContain("Project chat runs");

  // a status refresh, a fold, other agents changing, and a reconnect: the same marks
  agents.set({
    ...worker("r-alpha", "alpha", "reporter", "lead", "running"),
    updatedAt: "2026-12-14T07:00:00Z",
  });
  agents.set(worker("l-a", "alpha", "a", "lead", "running"));
  await fold(element.querySelector("[data-group-of='alpha'] [data-project-chat]"));
  server.controller(daemonReach).set("out");
  await expect.poll(() => markOf(element, "alpha")).toBe("unknown");
  server.controller(daemonReach).set("on");
  await expect.poll(() => runMarkOf(element, "alpha")).toBe("orbit");
  expect(runMarkOf(element, "gamma")).toBe("ripple");

  // alpha rests, then runs again: a new pick
  agents.set(worker("r-alpha", "alpha", "reporter", "lead", "idle"));
  await expect.poll(() => markOf(element, "alpha")).toBe("idle");
  expect(moving(element, "alpha")).toBe(false);
  agents.set(worker("r-alpha", "alpha", "reporter", "lead", "running"));
  await expect.poll(() => runMarkOf(element, "alpha")).toBe("loop");
  await close();
  localStorage.removeItem("mission.folded");
});

test("a phone that reduces motion sees each running mark still", async () => {
  localStorage.removeItem("mission.folded");
  await cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });

  const { element, server, close } = await open([], standIn, picks(0, 0.4, 0.8));
  const agents = server.controller(liveAgents);
  server.controller(daemonReach).set("on");

  // each of the three runs in turn, drawn and still
  for (const kind of ["orbit", "ripple", "loop"]) {
    agents.set(worker("r-alpha", "alpha", "reporter", "lead", "running"));
    await expect.poll(() => runMarkOf(element, "alpha"), { timeout: 5000 }).toBe(kind);
    expect(moving(element, "alpha")).toBe(false);
    agents.set(worker("r-alpha", "alpha", "reporter", "lead", "idle"));
    await expect.poll(() => markOf(element, "alpha")).toBe("idle");
  }
  await close();
  await cdp().send("Emulation.setEmulatedMedia", { features: [] });
});

test("markRun picks as a run starts, keeps it while it runs or is not known, and ends it as it rests", async () => {
  const tab = await createScope({ random: picks(0.5), capsules: [exits({ store: localStorage })] })
    .ready;
  const marks = tab.controller(runMarks);

  // at rest, nothing to end; a run starts: a pick

  expect(tab.run(markRun, { input: { project: "p", state: "idle" } })).toEqual({
    kind: "kept",
  });
  expect(tab.run(markRun, { input: { project: "p", state: "runs" } })).toEqual({
    kind: "picked",
    mark: "ripple",
  });

  // not known for a moment, or running on: the same pick
  expect(tab.run(markRun, { input: { project: "p", state: "unknown" } })).toEqual({
    kind: "kept",
  });
  expect(tab.run(markRun, { input: { project: "p", state: "runs" } })).toEqual({
    kind: "kept",
  });
  expect(marks.get()).toEqual({ p: "ripple" });
  expect(tab.run(markRun, { input: { project: "p", state: "idle" } })).toEqual({
    kind: "ended",
  });
  expect(marks.get()).toEqual({});
  await tab.close();
});

test("the browser link drops with a Project chat and mission running", async () => {
  const { element, server, close, tab } = await open();
  try {
    const agents = server.controller(liveAgents);
    server.controller(daemonReach).set("on");
    agents.set(worker("r", "alpha", "reporter", "lead", "running"));
    agents.set(worker("l", "alpha", "a", "lead", "running"));

    const counts = () =>
      element.querySelector("[data-group-of=alpha] [data-project-counts]")?.textContent;
    await expect.poll(() => markOf(element, "alpha")).toBe("runs");
    await expect.poll(counts).toBe("2missions1running0waiting");

    await server.close();
    await expect.poll(() => tab.resolve(bridge.live.faults).get().reach?.fault).toBe("link");
    await expect
      .poll(() => [markOf(element, "alpha"), counts()])
      .toEqual(["unknown", "2missions0running0waiting"]);
  } finally {
    await close();
  }
});

test("stale local and linked counters drop, with a lead and doer counted once when folded", async () => {
  localStorage.removeItem("mission.folded");
  const { element, server, close } = await open();
  try {
    const reach = server.controller(daemonReach);
    reach.set("on");
    const agents = server.controller(liveAgents);
    const counts = () =>
      element.querySelector("[data-group-of=alpha] [data-project-counts]")?.textContent;

    agents.set(worker("l", "alpha", "a", "lead", "running"));
    agents.set(worker("d", "alpha", "a", "doer", "running"));

    const lead = {
      agent: worker("far", "alpha", "b", "lead", "running"),
      stale: false,
      server: "srv",
      host: "Other",
    };
    const doer = { ...lead, agent: worker("far-d", "alpha", "b", "doer", "running") };

    server.controller(farLeads).set(lead);
    server.controller(farDoers).set(doer);
    await expect.poll(counts).toBe("2missions2running0waiting");
    await fold(element.querySelector("[data-group-of=alpha] [data-project-chat]"));

    server.controller(farLeads).set({ ...lead, stale: true });
    server.controller(farDoers).set({ ...doer, stale: true });
    await expect.poll(counts).toBe("2missions1running0waiting");
    await expect.poll(() => markOf(element, "alpha")).toBe("idle");

    reach.set("out");
    await expect.poll(() => markOf(element, "alpha")).toBe("unknown");
    await expect.poll(counts).toBe("2missions0running0waiting");
  } finally {
    await close();
    localStorage.removeItem("mission.folded");
  }
});

test("a Project chat first verified by a workspace refresh draws a running mark", async () => {
  const { element, server, close } = await open();
  try {
    const spaces = server.controller(workspaces);
    const w = {
      id: "w1",
      project: "alpha",
      name: "reporter",
      kind: "worktree",
      dir: "/repo",
      branch: null,
      status: "idle",
      dirty: false,
      additions: 0,
      deletions: 0,
      pr: null,
      labels: [],
      mission: null,
      updatedAt: "2026-12-14T05:00:00Z",
    };
    server.controller(daemonReach).set("on");

    spaces.set({ ...w, archiving: true });
    await expect.poll(() => markOf(element, "alpha")).toBe("idle");
    server.controller(liveAgents).set(worker("r", "alpha", "reporter", "lead", "running"));

    await expect.poll(() => markOf(element, "alpha")).toBe("unknown");
    spaces.set({ ...w, archiving: false });

    await expect.poll(() => markOf(element, "alpha")).toBe("runs");
    await expect.poll(() => runMarkOf(element, "alpha")).toBeTruthy();
  } finally {
    await close();
  }
});
