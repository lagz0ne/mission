import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { ScopeProvider, useData } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { missions, type Mission } from "@/board/contract";
import { newFor } from "@/board/new-for";
import { groupsOf, menuOrder, menus, order } from "@/board/order";
import { MenuGroups } from "@/chats/menu-groups";
import { shell } from "@/shell";

import "@/style.css";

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
    <li data-mission={`${project}/${slug}`} data-state={state}>
      <a href={`/m/${project}/${slug}`} aria-current={slug === "b" ? "page" : undefined}>
        {slug}
      </a>
    </li>
  );
}

function Shown() {
  const groups = useData(groupsOf({}));
  const picked = useData(newFor);
  return (
    <>
      <button
        type="button"
        aria-label="New mission"
        data-for={picked}
        onClick={(event) => event.currentTarget.setAttribute("data-opened", "yes")}
      />
      <MenuGroups
        groups={groups.active}
        all={groups.all}
        row={(project, slug) => <Row project={project} slug={slug} />}
      />
    </>
  );
}

/** A server with alpha's two missions and gamma's one, its order in memory, and the menu drawn in a tab. */
const open = async (more: Mission[] = []) => {
  // the server keeps the order in its live cell, as order.server.ts does without a file
  const set = operation({
    label: "test.menu.order",
    input: menuOrder,
    depends: { kept: order.controller },
    run: ({ kept }, { input }) => {
      kept.set(input);
      return input;
    },
  });
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      menus.live({ serve: true }),
      menus.api({ implement: { "order.set": set } }),
      memory.server({ services: [board.live, menus.live, menus.api] }),
    ],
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
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      menus.live({ read: memory.client }),
      menus.api({ remote: memory.client }),
      shell({ store: localStorage }),
    ],
  }).ready;
  const element = document.createElement("div");
  document.body.append(element);
  const page = createRoot(element);
  await act(async () =>
    page.render(
      <ScopeProvider scope={tab}>
        <Shown />
      </ScopeProvider>,
    ),
  );
  const close = async () => {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  };
  return { element, close };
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
  expect(at("[data-group-of='alpha'] [data-project-head]").textContent).toBe("alpha");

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

  // each head starts its area in primary (menu-tint): its name, a faint band, an edge on the left; light and dark
  const head = at("[data-group-of='alpha'] [data-project-head]");
  for (const dark of [false, true]) {
    document.documentElement.classList.toggle("dark", dark);
    expect(getComputedStyle(head).color).toBe(computed("text-primary").color);
    expect(getComputedStyle(head).backgroundColor).toBe(computed("bg-primary/5").backgroundColor);
    expect(getComputedStyle(head).boxShadow).toContain(computed("text-primary").color);
  }
  document.documentElement.classList.remove("dark");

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

test("a project's head folds its group: a chevron, a click or Enter, aria-expanded, its count; the tab keeps it; the open mission stays", async () => {
  localStorage.removeItem("mission.folded");
  const first = await open();
  const toggle = (element: Element, project: string) =>
    element.querySelector<HTMLElement>(
      `[data-group-of='${project}'] [data-project-head] [data-group-toggle]`,
    );
  const shown = (element: Element, project: string) =>
    [...element.querySelectorAll<HTMLElement>(`[data-group-of='${project}'] [data-mission]`)]
      .filter((one) => one.checkVisibility())
      .map((one) => one.getAttribute("data-mission")?.split("/")[1]);
  const count = (element: Element, project: string) =>
    element.querySelector(`[data-group-of='${project}'] [data-group-count]`)?.textContent ?? null;

  await expect.poll(() => toggle(first.element, "gamma"), { timeout: 5000 }).not.toBeNull();
  // a button by its role, not a <button>: Firefox lets no drag start on a button inside the draggable head
  const shape = (one: HTMLElement | null) => [
    one?.tagName,
    one?.getAttribute("role"),
    one?.tabIndex,
  ];
  expect(shape(toggle(first.element, "gamma"))).toEqual(["SPAN", "button", 0]);
  // open: every line, no count, the button says it is open and what it folds
  expect(toggle(first.element, "gamma")?.getAttribute("aria-expanded")).toBe("true");
  expect(toggle(first.element, "gamma")?.getAttribute("aria-controls")).toBe(
    first.element.querySelector("[data-group-of='gamma'] ul")?.id,
  );
  expect(shown(first.element, "gamma")).toEqual(["z"]);
  expect(count(first.element, "gamma")).toBeNull();

  // a click folds gamma: its line hidden, its count shown
  await act(async () => toggle(first.element, "gamma")?.click());
  await expect
    .poll(() => toggle(first.element, "gamma")?.getAttribute("aria-expanded"))
    .toBe("false");
  expect(shown(first.element, "gamma")).toEqual([]);
  expect(count(first.element, "gamma")).toBe("1");

  // Enter on alpha's head folds it too, but the open mission (b) still shows
  toggle(first.element, "alpha")?.focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => toggle(first.element, "alpha")?.getAttribute("aria-expanded"))
    .toBe("false");
  expect(shown(first.element, "alpha")).toEqual(["b"]);
  expect(count(first.element, "alpha")).toBe("2");

  // Alt+Shift+↓ on the focused head still moves the project
  await userEvent.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
  await expect
    .poll(() =>
      [...first.element.querySelectorAll("[data-group-of]")].map((one) =>
        one.getAttribute("data-group-of"),
      ),
    )
    .toEqual(["gamma", "alpha"]);
  await first.close();

  // a new tab keeps what was folded; Space opens gamma again
  const second = await open();
  await expect
    .poll(() => toggle(second.element, "gamma")?.getAttribute("aria-expanded"), { timeout: 5000 })
    .toBe("false");
  expect(toggle(second.element, "alpha")?.getAttribute("aria-expanded")).toBe("false");
  toggle(second.element, "gamma")?.focus();
  await userEvent.keyboard(" ");
  await expect.poll(() => shown(second.element, "gamma")).toEqual(["z"]);
  expect(localStorage.getItem("mission.folded")).toBe(JSON.stringify(["alpha"]));
  await second.close();
});

test("a folded group still shows the missions that wait on you, and its head counts them in the red", async () => {
  // a project folded once that has no missions now: dropped at the next write
  localStorage.setItem("mission.folded", JSON.stringify(["gone"]));
  const { element, close } = await open([{ ...mission("alpha", "c"), state: "ask" }]);
  const head = (project: string) =>
    element.querySelector(`[data-group-of='${project}'] [data-group-toggle]`);
  const shown = (project: string) =>
    [...element.querySelectorAll<HTMLElement>(`[data-group-of='${project}'] [data-mission]`)]
      .filter((one) => one.checkVisibility())
      .map((one) => one.getAttribute("data-mission")?.split("/")[1]);
  await expect.poll(() => head("alpha"), { timeout: 5000 }).not.toBeNull();
  await expect
    .poll(() => element.querySelector("[data-mission='alpha/c']")?.getAttribute("data-state"))
    .toBe("ask");
  // open, the head is its name alone
  expect(head("alpha")?.getAttribute("aria-label")).toBeNull();

  // folded: the open mission (b) and the one that asks (c) stay; the head says how many, and how many ask
  await act(async () =>
    head("alpha") instanceof HTMLElement ? head("alpha")?.click() : undefined,
  );
  await expect.poll(() => shown("alpha")).toEqual(["b", "c"]);
  const asks = element.querySelector("[data-group-of='alpha'] [data-group-asks]");
  expect(asks?.textContent).toBe("1");
  expect(getComputedStyle(asks ?? document.body).color).toBe(computed("text-signal-text").color);
  expect(head("alpha")?.getAttribute("aria-label")).toBe("alpha, 3 missions, 1 waits on you");

  // one with none that asks: no red count; one mission, said so
  await act(async () =>
    head("gamma") instanceof HTMLElement ? head("gamma")?.click() : undefined,
  );
  await expect.poll(() => head("gamma")?.getAttribute("aria-label")).toBe("gamma, 1 mission");
  expect(element.querySelector("[data-group-of='gamma'] [data-group-asks]")).toBeNull();
  expect(localStorage.getItem("mission.folded")).toBe(JSON.stringify(["alpha", "gamma"]));
  await close();
});
