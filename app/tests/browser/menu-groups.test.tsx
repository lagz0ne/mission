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
  return { element, write, close };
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
  await act(async () => {
    const one = head("alpha");
    if (one instanceof HTMLElement) one.click();
  });
  await expect.poll(() => shown("alpha")).toEqual(["b", "c"]);
  const asks = element.querySelector("[data-group-of='alpha'] [data-group-asks]");
  expect(asks?.textContent).toBe("1");
  expect(getComputedStyle(asks ?? document.body).color).toBe(computed("text-signal-text").color);
  expect(head("alpha")?.getAttribute("aria-label")).toBe("alpha, 3 missions, 1 waits on you");

  // one with none that asks: no red count; one mission, said so
  await act(async () => {
    const one = head("gamma");
    if (one instanceof HTMLElement) one.click();
  });
  await expect.poll(() => head("gamma")?.getAttribute("aria-label")).toBe("gamma, 1 mission");
  expect(element.querySelector("[data-group-of='gamma'] [data-group-asks]")).toBeNull();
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

test("a folded head's red count reads AA on the head's band, at rest and focused, on the page and the wide menu, light and dark", async () => {
  localStorage.removeItem("mission.folded");
  const { element, close } = await open([{ ...mission("alpha", "c"), state: "ask" }]);
  const toggle = () =>
    element.querySelector<HTMLElement>("[data-group-of='alpha'] [data-group-toggle]");
  await expect.poll(toggle, { timeout: 5000 }).not.toBeNull();
  await act(async () => toggle()?.click());
  await expect
    .poll(() => element.querySelector("[data-group-of='alpha'] [data-group-asks]"))
    .not.toBeNull();
  const head =
    element.querySelector("[data-group-of='alpha'] [data-project-head]") ?? document.body;
  const count = element.querySelector("[data-group-of='alpha'] [data-group-asks]") ?? document.body;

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

test("a held key does not flap a group open and shut: the fold takes the first press only", async () => {
  localStorage.removeItem("mission.folded");
  const { element, close } = await open();
  const toggle = () =>
    element.querySelector<HTMLElement>("[data-group-of='gamma'] [data-group-toggle]");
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
  await press(false);
  await expect.poll(() => toggle()?.getAttribute("aria-expanded")).toBe("false");
  await press(true);
  expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
  localStorage.removeItem("mission.folded");
  await close();
});

test("in a folded group, Alt+Shift+↑/↓ steps over the hidden lines: the line moves past the next one seen, focus stays", async () => {
  localStorage.removeItem("mission.folded");
  // alpha: a, b (open), c, d (asks); folded, b and d show, a and c are hidden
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
    element.querySelector<HTMLElement>("[data-group-of='alpha'] [data-group-toggle]");
  await expect
    .poll(() => element.querySelector("[data-mission='alpha/d']")?.getAttribute("data-state"), {
      timeout: 5000,
    })
    .toBe("ask");
  expect(items()).toEqual(["a", "b", "c", "d"]);
  await act(async () => toggle()?.click());
  await expect.poll(shown).toEqual(["b", "d"]);

  // ↓ on b: it goes under d, the next line seen, not under the hidden c
  const link = element.querySelector<HTMLElement>("[data-mission='alpha/b'] a");
  link?.focus();
  await userEvent.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
  await expect.poll(items).toEqual(["a", "c", "d", "b"]);
  expect(shown()).toEqual(["d", "b"]);
  expect(document.activeElement).toBe(link);

  // ↓ again on b: no line seen under it, so nothing moves; ↑ goes over d again, past the hidden c
  await userEvent.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
  await userEvent.keyboard("{Alt>}{Shift>}{ArrowUp}{/Shift}{/Alt}");
  await expect.poll(items).toEqual(["a", "c", "b", "d"]);
  expect(shown()).toEqual(["b", "d"]);
  expect(document.activeElement).toBe(link);
  await close();
});

test("a folded group's keys on a browser without checkVisibility (Safari before 17.4): a plain key throws nothing, Alt+Shift+↓ still steps over the hidden lines", async () => {
  localStorage.removeItem("mission.folded");
  // alpha: a, b (open), c, d (asks); folded, b and d show, a and c are hidden
  const { element, close } = await open([
    mission("alpha", "c"),
    { ...mission("alpha", "d"), state: "ask" },
  ]);
  const items = () =>
    [...element.querySelectorAll("[data-group-of='alpha'] [data-mission]")].map(
      (one) => one.getAttribute("data-mission")?.split("/")[1],
    );
  const toggle = () =>
    element.querySelector<HTMLElement>("[data-group-of='alpha'] [data-group-toggle]");
  await expect
    .poll(() => element.querySelector("[data-mission='alpha/d']")?.getAttribute("data-state"), {
      timeout: 5000,
    })
    .toBe("ask");
  await act(async () => toggle()?.click());
  await expect.poll(() => toggle()?.getAttribute("aria-expanded")).toBe("false");

  const had = Object.getOwnPropertyDescriptor(Element.prototype, "checkVisibility");
  Reflect.deleteProperty(Element.prototype, "checkVisibility");
  const thrown: unknown[] = [];
  const caught = (event: ErrorEvent) => thrown.push(event.error);
  window.addEventListener("error", caught);
  try {
    const link = element.querySelector<HTMLElement>("[data-mission='alpha/b'] a");
    link?.focus();
    await userEvent.keyboard("x");
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    expect(thrown).toEqual([]);

    // ↓ on b: it goes under d, the next line seen, not under the hidden c
    await userEvent.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
    await expect.poll(items).toEqual(["a", "c", "d", "b"]);
    expect(thrown).toEqual([]);
  } finally {
    window.removeEventListener("error", caught);
    if (had) Object.defineProperty(Element.prototype, "checkVisibility", had);
  }
  await close();
});

test("in a folded group, Alt+Shift+↑/↓ goes by the lines the menu shows: a retired one still fading out is not one", async () => {
  localStorage.removeItem("mission.folded");
  // alpha: a, b (open), c, d (asks); folded, b and d show
  const d = { ...mission("alpha", "d"), state: "ask" as const };
  const { element, write, close } = await open([mission("alpha", "c"), d]);
  const items = () =>
    [...element.querySelectorAll("[data-group-of='alpha'] [data-mission]")].map(
      (one) => one.getAttribute("data-mission")?.split("/")[1],
    );
  const toggle = () =>
    element.querySelector<HTMLElement>("[data-group-of='alpha'] [data-group-toggle]");
  await expect
    .poll(() => element.querySelector("[data-mission='alpha/d']")?.getAttribute("data-state"), {
      timeout: 5000,
    })
    .toBe("ask");
  await act(async () => toggle()?.click());
  await expect.poll(() => toggle()?.getAttribute("aria-expanded")).toBe("false");
  const link = element.querySelector<HTMLElement>("[data-mission='alpha/b'] a");
  link?.focus();

  // d retires: its row fades out a moment (auto-animate keeps it in the list), seen, but no longer the menu's; ↓ on b
  // has no line under it, so nothing moves (not b to the top, past a place d no longer has)
  await act(async () => write.set({ ...d, retired: "2026-12-14T07:00:00Z" }));
  expect(element.querySelector("[data-mission='alpha/d']")).not.toBeNull();
  await userEvent.keyboard("{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}");
  await expect.poll(() => element.querySelector("[data-mission='alpha/d']")).toBeNull();
  await expect.poll(items).toEqual(["a", "b", "c"]);
  await new Promise((done) => setTimeout(done, 100));
  expect(items()).toEqual(["a", "b", "c"]);
  await close();
});
