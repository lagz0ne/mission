import { operation, resource } from "@tinkered/core";
import { Fragment, Suspense } from "react";
import { z } from "zod/mini";

import { book } from "./book";
import { acts } from "./contract";
import { errorKeeper } from "./errors";
import { inspect } from "./index";

// A tab's side of an inspection: what it answers with. Loaded after the first screen (cmds/browser.tsx), so the start
// stays in its budget. Read only: it reads storage, the service worker, the scope's cells and React's tree, and runs
// nothing it is sent.

/** A ask's narrowing: a key, a label, a component's name, a selector; empty for all. */
const narrow = z.object({ filter: z.string() });

/** An act's input: the element's selector (or a path), and the text it types or the key it presses. */
const actInput = z.object({ filter: z.string(), text: z._default(z.string(), "") });

/** The largest answer, as JSON: a deeper one is sent shallower. */
const most = 300_000;

/**
 * A value as JSON a person can read: functions by name, a Map as an object, a loop once, nothing deeper than
 * `depth`; shallower still while it is over `most`.
 */
export const summary = operation({
  label: "inspect.summary",
  input: z.object({ value: z.unknown(), depth: z.number() }),
  run: (_, { input }) => {
    for (let depth = input.depth; depth > 0; depth--) {
      const seen = new WeakSet<object>();
      const depthOf = new WeakMap<object, number>();
      const text = JSON.stringify(input.value, function (this: unknown, _key: string, value: unknown) {
        if (typeof value === "function") return `ƒ ${value.name}`;
        if (!(value instanceof Object)) return value;

        const level = (depthOf.get(Object(this)) ?? 0) + 1;
        if (seen.has(value)) return "[seen]";
        if (level > depth) return Array.isArray(value) ? `[${value.length}]` : "{…}";

        seen.add(value);
        const shown = value instanceof Map ? Object.fromEntries(value) : value;
        depthOf.set(shown, level);
        return shown;
      });
      if (text === undefined || text.length <= most || depth === 1) return JSON.parse(text ?? "null");
    }
    return null;
  },
});

/** localStorage and sessionStorage: each key with `filter` in it, with its value. */
export const storageOf = operation({
  label: "inspect.storage",
  input: narrow,
  run: (_, { input }) => {
    const [local = {}, session = {}] = [localStorage, sessionStorage].map((store) =>
      Object.fromEntries(Object.entries(store).filter(([key]) => key.includes(input.filter))),
    );
    return { local, session };
  },
});

/** The service worker: who controls the tab, each registration, each cache and its count. */
export const workerOf = operation({
  label: "inspect.worker",
  input: narrow,
  run: async () => {
    const sw = "serviceWorker" in navigator ? navigator.serviceWorker : null;
    const registrations = sw ? await sw.getRegistrations() : [];
    const names = "caches" in globalThis ? await caches.keys() : [];
    return {
      controller: sw?.controller ? { url: sw.controller.scriptURL, state: sw.controller.state } : null,
      registrations: registrations.map((one) => ({
        scope: one.scope,
        active: one.active ? { url: one.active.scriptURL, state: one.active.state } : null,
        waiting: one.waiting?.scriptURL ?? null,
        installing: one.installing?.scriptURL ?? null,
      })),
      caches: await Promise.all(
        names.map(async (name) => ({ name, entries: (await (await caches.open(name)).keys()).length })),
      ),
    };
  },
});

/** The scope: each cell written so far with what it holds now, and the last runs; each with `filter` in its label. */
export const scopeOf = operation({
  label: "inspect.scope",
  input: narrow,
  depends: { book, summary },
  run: async ({ book, summary }, { input }) => {
    const cells = [...(book?.cells ?? [])]
      .filter(([label]) => label.includes(input.filter))
      .map(([label, cell]) => [label, cell.get()] as const);
    const runs = (book?.runs ?? []).filter((one) => one.label.includes(input.filter)).slice(-30);

    const value = { cells: Object.fromEntries(cells), runs };
    return summary.run({ input: { value, depth: input.filter === "" ? 3 : 7 } });
  },
});

/** A component's name from its fiber's type: a function's, or a wrapper's (memo, forwardRef) inner one; "" for none. */
export const nameOf = operation({
  label: "inspect.react.name",
  input: z.object({ type: z.unknown() }),
  run: (_, { input }) => {
    let type = input.type;
    for (let step = 0; step < 3 && typeof type === "object" && type !== null; step++) {
      type = Reflect.get(type, "render") ?? Reflect.get(type, "type");
    }
    return typeof type === "function" ? String(Reflect.get(type, "displayName") ?? type.name) : "";
  },
});

/** The state of each hook of a fiber, in order (React keeps them as a list), 30 at most. */
export const hooksOf = operation({
  label: "inspect.react.hooks",
  input: z.object({ fiber: z.unknown() }),
  run: (_, { input }) => {
    const states: unknown[] = [];
    for (
      let hook = Object(Reflect.get(Object(input.fiber), "memoizedState"));
      "next" in hook && states.length < 30;
      hook = Object(Reflect.get(hook, "next"))
    ) {
      states.push(Reflect.get(hook, "memoizedState"));
    }
    return states;
  },
});

/**
 * The same of a Preact node: its component (`__c`) keeps its hooks (`__H`) as a list (`__`), each with its value
 * (`__`). A state hook is the one that knows its component; its value is the state and its setter.
 */
export const preactHooksOf = operation({
  label: "inspect.react.preactHooks",
  input: z.object({ node: z.unknown() }),
  run: (_, { input }) => {
    const component = Object(Reflect.get(Object(input.node), "__c"));
    const list: unknown = Reflect.get(Object(Reflect.get(component, "__H")), "__");
    if (!Array.isArray(list)) return [];

    return list.slice(0, 30).map((one: unknown): unknown => {
      const value: unknown = Reflect.get(Object(one), "__");
      return Array.isArray(value) && "__c" in Object(one) ? value[0] : value;
    });
  },
});

/** One fiber, or one Preact node (its children are its `__k`): its component's name, and its row when the name has
 * `filter` in it (with props and hooks if a filter). Preact's own Fragment and Suspense are functions: no name. */
export const fiberOf = operation({
  label: "inspect.react.fiber",
  input: z.object({ fiber: z.unknown(), depth: z.number(), filter: z.string() }),
  depends: { nameOf, hooksOf, preactHooksOf },
  run: async ({ nameOf, hooksOf, preactHooksOf }, { input }) => {
    const at = Object(input.fiber);
    const type: unknown = Reflect.get(at, "type");
    const own = type === Fragment || type === Suspense;
    const name = own ? "" : await nameOf.run({ input: { type } });
    if (name === "" || !name.includes(input.filter)) return { name, row: null };
    if (input.filter === "") return { name, row: { depth: input.depth, name } };

    const [props, hooks] =
      "__k" in at
        ? [Reflect.get(at, "props"), preactHooksOf.run({ input: { node: at } })]
        : [Reflect.get(at, "memoizedProps"), hooksOf.run({ input: { fiber: at } })];
    return { name, row: { depth: input.depth, name, props, hooks: await hooks } };
  },
});

/** Where the walk goes from a fiber, the last first: its sibling, then its child; from a Preact node, its children. */
const nextOf = operation({
  label: "inspect.react.next",
  input: z.object({ fiber: z.unknown(), depth: z.number(), under: z.number() }),
  run: (_, { input }): [unknown, number][] => {
    const at = Object(input.fiber);
    const kids: unknown = Reflect.get(at, "__k");
    if (Array.isArray(kids)) return kids.toReversed().map((kid: unknown) => [kid, input.under]);
    return [
      [Reflect.get(at, "sibling"), input.depth],
      [Reflect.get(at, "child"), input.under],
    ];
  },
});

/** Where the walk starts: Preact's root node on the container, or the fiber the tree on screen hangs from. */
const firstOf = operation({
  label: "inspect.react.first",
  run: (): unknown => {
    const root = Object(document.getElementById("app"));
    const key = Object.keys(root).find((one) => one.startsWith("__reactContainer$")) ?? "";
    // the container keeps the root's first fiber; the tree on screen hangs from the root's current one
    const kept = Object(Reflect.get(Object(Reflect.get(root, key)), "stateNode"));
    return Reflect.get(root, "__k") ?? Reflect.get(kept, "current");
  },
});

/**
 * React's tree, from the root's fiber (as React DevTools reads it), or Preact's, from the node its root keeps on the
 * container (`__k`): every component by name and depth; with a `filter`, the components whose name has it, with their
 * props and each hook's state.
 */
export const reactOf = operation({
  label: "inspect.react",
  input: narrow,
  depends: { summary, firstOf, fiberOf, nextOf },
  run: async ({ summary, firstOf, fiberOf, nextOf }, { input }) => {
    const rows: unknown[] = [];
    const stack: [unknown, number][] = [[await firstOf.run(), 0]];

    while (stack.length > 0 && rows.length < 600) {
      const [fiber, depth] = stack.pop() ?? [null, 0];
      const at = Object(fiber);
      if (!("type" in at)) continue;

      const seen = await fiberOf.run({ input: { fiber: at, depth, filter: input.filter } });
      if (seen.row) rows.push(seen.row);

      const under = depth + Number(seen.name !== "");
      stack.push(...(await nextOf.run({ input: { fiber: at, depth, under } })));
    }
    return summary.run({ input: { value: rows, depth: input.filter === "" ? 2 : 5 } });
  },
});

/** Where the tab is: its address, its view, its build, whether it shows and is online. */
export const whereOf = operation({
  label: "inspect.where",
  input: narrow,
  run: () => ({
    url: location.href,
    title: document.title,
    visible: document.visibilityState,
    online: navigator.onLine,
    agent: navigator.userAgent,
    view: `${innerWidth}x${innerHeight}@${devicePixelRatio}`,
    build: [...document.scripts].map((one) => one.src).filter((src) => src !== ""),
    at: new Date().toISOString(),
  }),
});

/** Chromium's heap as `performance.memory` tells it (Edge too); no other browser has it. */
const heapSaid = z.object({
  usedJSHeapSize: z.number(),
  totalJSHeapSize: z.number(),
  jsHeapSizeLimit: z.number(),
});

/** What `measureUserAgentSpecificMemory` answers: every byte of the tab's pages and workers. */
const measureSaid = z.object({ bytes: z.number() });

/** How long the measure may take: less than the server's wait for an answer (2 s). */
const measureWait = 1500;

/**
 * The whole tab's bytes, by `measureUserAgentSpecificMemory` (`measure`): only in a cross-origin isolated tab
 * (`isolated`) whose browser has it. The measure waits for the next collection, up to 20 s, so it gets `wait` ms; no
 * answer in time, or a failure, is null with a note that says which.
 */
export const measureOf = operation({
  label: "inspect.memory.measure",
  input: z.object({ isolated: z.boolean(), measure: z.unknown(), wait: z.number() }),
  run: async (_, { input: { isolated, measure, wait } }) => {
    const name = "measureUserAgentSpecificMemory";
    if (!isolated) {
      return { measured: null, note: name + " needs a cross-origin isolated tab; this one is not" };
    }
    if (typeof measure !== "function") {
      return { measured: null, note: "this browser has no " + name };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((done) => {
      timer = setTimeout(() => done("late"), wait);
    });
    const said = await Promise.race([
      Promise.resolve(Reflect.apply(measure, performance, [])),
      late,
    ]).then(
      (value: unknown) => value,
      (error: unknown) => ({ failed: error instanceof Error ? error.message : String(error) }),
    );
    clearTimeout(timer);

    if (said === "late") {
      return { measured: null, note: name + " gave no answer in " + wait + " ms" };
    }
    const bytes = measureSaid.safeParse(said);
    if (bytes.success) return { measured: { bytes: bytes.data.bytes }, note: "" };
    return {
      measured: null,
      note: name + " failed: " + String(Reflect.get(Object(said), "failed")),
    };
  },
});

/**
 * How much the tab holds: Chromium's JS heap (null in another browser), its elements, the chat's rows ([data-at]), and
 * the whole tab's bytes when it can be measured (else null, and the note says why).
 */
export const memoryOf = operation({
  label: "inspect.memory",
  input: narrow,
  depends: { measureOf },
  run: async ({ measureOf }) => {
    const heap = heapSaid.safeParse(Reflect.get(performance, "memory"));
    const measured = await measureOf.run({
      input: {
        isolated: Reflect.get(globalThis, "crossOriginIsolated") === true,
        measure: Reflect.get(performance, "measureUserAgentSpecificMemory"),
        wait: measureWait,
      },
    });
    return {
      heap: heap.success ? heap.data : null,
      elements: document.getElementsByTagName("*").length,
      rows: document.querySelectorAll("[data-at]").length,
      ...measured,
    };
  },
});

/** The roles of the tags that have one of their own. */
const roles: Readonly<Record<string, string>> = {
  A: "link",
  BUTTON: "button",
  INPUT: "textbox",
  TEXTAREA: "textbox",
  SELECT: "combobox",
  IMG: "img",
  H1: "heading",
  H2: "heading",
  H3: "heading",
  H4: "heading",
  DIALOG: "dialog",
  NAV: "navigation",
  MAIN: "main",
};

/** Text, cut to `most` characters, in one line. */
export const cut = operation({
  label: "inspect.cut",
  input: z.object({ text: z.string(), most: z.number() }),
  run: (_, { input }) => {
    const line = input.text.replace(/\s+/g, " ").trim();
    return line.length > input.most ? line.slice(0, input.most) + "…" : line;
  },
});

/** A selector that finds an element again: its id, its test id, else its tag and first class. */
export const atOf = operation({
  label: "inspect.at",
  input: z.object({ element: z.instanceof(Element) }),
  run: (_, { input: { element } }) => {
    const test = element.getAttribute("data-testid");
    if (element.id) return "#" + CSS.escape(element.id);
    if (test) return `[data-testid="${test}"]`;

    const first = element.classList[0];
    return element.tagName.toLowerCase() + (first ? "." + CSS.escape(first) : "");
  },
});

/** The attributes that name an element, the first one it has. */
const naming = ["aria-label", "title", "alt", "placeholder"] as const;

/** An element as a person names it: its tag, role, accessible name, a selector to find it again, and its box. */
export const describe = operation({
  label: "inspect.describe",
  input: z.object({ element: z.unknown() }),
  depends: { cut, atOf },
  run: async ({ cut, atOf }, { input }) => {
    const element = input.element;
    if (!(element instanceof Element)) return null;

    const box = element.getBoundingClientRect();
    const name = naming.map((one) => element.getAttribute(one)).find((one) => one !== null) ?? "";
    return {
      tag: element.tagName.toLowerCase(),
      role: element.getAttribute("role") ?? roles[element.tagName] ?? "",
      name: await cut.run({ input: { text: name, most: 80 } }),
      at: await atOf.run({ input: { element } }),
      box: [box.x, box.y, box.width, box.height].map(Math.round),
    };
  },
});

/** Whether an element's box is in the view, with a size. */
export const inView = operation({
  label: "inspect.in-view",
  input: z.object({ element: z.instanceof(Element) }),
  run: (_, { input: { element } }) => {
    const box = element.getBoundingClientRect();
    const sized = box.width >= 1 && box.height >= 1;
    return sized && box.bottom >= 0 && box.right >= 0 && box.top <= innerHeight && box.left <= innerWidth;
  },
});

/** Whether an element shows: in the view, with a size, not hidden or see-through. */
export const shows = operation({
  label: "inspect.shows",
  input: z.object({ element: z.instanceof(Element) }),
  depends: { inView },
  run: async ({ inView }, { input: { element } }) => {
    if (!(await inView.run({ input: { element } }))) return false;

    const style = getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0;
  },
});

/** An element's own text: its text nodes only, not its children's; a field's value. */
export const ownTextOf = operation({
  label: "inspect.own-text",
  input: z.object({ element: z.instanceof(Element) }),
  run: (_, { input: { element } }) => {
    const own = [...element.childNodes]
      .filter((one) => one.nodeType === Node.TEXT_NODE)
      .map((one) => one.textContent ?? "")
      .join(" ");
    const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
    if (own.trim() !== "" || !field) return own;

    // a password stays hidden, as on the screen
    return element instanceof HTMLInputElement && element.type === "password" ? "•".repeat(element.value.length) : element.value;
  },
});

/** The tags a person acts on. */
const controls = "a,button,input,textarea,select,summary,[role],[tabindex],[contenteditable=true]";

/**
 * One element as the screen shows it: its row (role, name, text, box, a selector) when it holds text or a person acts
 * on it, it shows, and its text or name has `needle`; else null.
 */
export const rowOf = operation({
  label: "inspect.screen.row",
  input: z.object({ element: z.instanceof(Element), needle: z.string() }),
  depends: { describe, shows, cut, ownTextOf },
  run: async ({ describe, shows, cut, ownTextOf }, { input: { element, needle } }) => {
    const text = await cut.run({ input: { text: await ownTextOf.run({ input: { element } }), most: 160 } });
    const wanted = text !== "" || element.matches(controls);
    const said = wanted && (await shows.run({ input: { element } })) ? await describe.run({ input: { element } }) : null;

    const found = said !== null && (needle === "" || (text + " " + said.name).toLowerCase().includes(needle));
    return found ? { ...said, text } : null;
  },
});

/**
 * What is on the screen now, as a person sees it: each element in the view that holds text or that a person acts on
 * (role, name, text, box, a selector), 400 at most; the focus, the open dialogs and menus, the scroll. `filter`
 * keeps the elements whose text or name has it.
 */
export const screenOf = operation({
  label: "inspect.screen",
  input: narrow,
  depends: { describe, shows, rowOf },
  run: async ({ describe, shows, rowOf }, { input }) => {
    const elements: unknown[] = [];
    const needle = input.filter.toLowerCase();
    for (const element of document.body.querySelectorAll(":not(script, style)")) {
      if (elements.length >= 400) break;

      const row = await rowOf.run({ input: { element, needle } });
      if (row) elements.push(row);
    }

    const open = [
      ...document.querySelectorAll("dialog[open],[role=dialog],[role=alertdialog],[role=menu],[aria-modal=true]"),
    ];
    const shown = await Promise.all(
      open.map(async (element) => ((await shows.run({ input: { element } })) ? describe.run({ input: { element } }) : null)),
    );
    return {
      url: location.href,
      title: document.title,
      view: [innerWidth, innerHeight],
      scroll: [Math.round(scrollX), Math.round(scrollY)],
      focus: await describe.run({ input: { element: document.activeElement } }),
      open: shown.filter((one) => one !== null),
      elements,
    };
  },
});

/** The styles that tell why an element shows as it does. */
const styleKeys = [
  "display",
  "visibility",
  "opacity",
  "position",
  "zIndex",
  "overflow",
  "transform",
  "pointerEvents",
  "color",
  "backgroundColor",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "margin",
  "padding",
  "border",
  "width",
  "height",
] as const;

/**
 * How the elements of a selector look, 20 at most: each one's box, its key styles, its text, and what is on top at its
 * centre when that is not itself or inside it (a cover). A bad selector is said.
 */
export const lookOf = operation({
  label: "inspect.look",
  input: narrow,
  depends: { describe, shows, cut },
  run: async ({ describe, shows, cut }, { input }) => {
    let found: Element[] = [];
    try {
      found = [...document.querySelectorAll(input.filter || "body")].slice(0, 20);
    } catch (error) {
      return { error: "bad selector: " + (error instanceof Error ? error.message : String(error)) };
    }

    return Promise.all(
      found.map(async (element) => {
        const said = await describe.run({ input: { element } });
        const style = getComputedStyle(element);

        const box = element.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        const covered =
          top && top !== element && !element.contains(top)
            ? await describe.run({ input: { element: top } })
            : null;
        return {
          ...said,
          shows: await shows.run({ input: { element } }),
          text: await cut.run({ input: { text: element.textContent ?? "", most: 300 } }),
          style: Object.fromEntries(styleKeys.map((key) => [key, style[key]])),
          covered,
        };
      }),
    );
  },
});

/** The tab's errors since it loaded, 50 at most, the oldest first; `filter` keeps those whose message has it. */
export const errorsOf = operation({
  label: "inspect.errors",
  input: narrow,
  depends: { errorKeeper },
  run: ({ errorKeeper }, { input }) => ({
    errors: errorKeeper.kept.filter((one) => one.message.includes(input.filter)),
  }),
});

/** The element of an act: the first for its selector, or what has the focus for none; null for a bad selector. */
export const targetOf = operation({
  label: "inspect.target",
  input: z.object({ filter: z.string() }),
  run: (_, { input }) => {
    try {
      return input.filter === "" ? document.activeElement : document.querySelector(input.filter);
    } catch {
      return null;
    }
  },
});

/** modern-screenshot, which draws the page into a PNG: loaded at the first picture, not before. */
export const screenshotModule = resource({
  label: "module:modern-screenshot",
  factory: async () => {
    const { domToPng } = await import("modern-screenshot");
    return { domToPng };
  },
});

/** How long a picture may take: less than the wait the operator gives it (10 s in scripts/inspect.ts). */
const pictureWait = 8000;

/**
 * A picture of the tab as it shows now (or of one element, by its selector), a PNG drawn from the page (modern-
 * screenshot, loaded only for this): the server keeps it as a file. Not pixel-exact: the browser's own paint is not
 * read. A bad selector, or no picture in time, is said.
 */
export const pictureOf = operation({
  label: "inspect.picture",
  input: narrow,
  depends: { targetOf, screenshotModule },
  run: async ({ targetOf, screenshotModule: { domToPng } }, { input }) => {
    const element = input.filter === "" ? document.body : await targetOf.run({ input });
    if (!element) return { error: "no element for " + input.filter };

    const whole = element === document.body;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((done) => {
      timer = setTimeout(() => done("late"), pictureWait);
    });
    const png = await Promise.race([
      domToPng(element, {
        scale: 1,
        ...(whole
          ? {
              width: innerWidth,
              height: innerHeight,
              style: { transform: `translate(${-scrollX}px, ${-scrollY}px)` },
            }
          : {}),
      }),
      late,
    ]).catch((error: unknown) => ({
      error: error instanceof Error ? error.message : String(error),
    }));
    clearTimeout(timer);

    if (png === "late") return { error: "no picture in " + pictureWait + " ms" };
    if (typeof png !== "string") return png;
    return { png, view: [innerWidth, innerHeight], of: whole ? "view" : input.filter };
  },
});


/** A click on an element as a pointer gives it: down, up, click. */
export const clickOn = operation({
  label: "inspect.click",
  input: actInput,
  depends: { describe, targetOf },
  run: async ({ describe, targetOf }, { input }) => {
    const element = await targetOf.run({ input: { filter: input.filter } });
    if (!(element instanceof HTMLElement)) return { error: "no element for " + input.filter };

    element.scrollIntoView({ block: "nearest" });
    const box = element.getBoundingClientRect();
    const at = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: box.x + box.width / 2,
      clientY: box.y + box.height / 2,
    };
    element.dispatchEvent(
      new PointerEvent("pointerdown", { ...at, pointerType: "mouse", isPrimary: true }),
    );
    element.dispatchEvent(new MouseEvent("mousedown", at));
    element.focus();
    element.dispatchEvent(
      new PointerEvent("pointerup", { ...at, pointerType: "mouse", isPrimary: true }),
    );
    element.dispatchEvent(new MouseEvent("mouseup", at));
    element.click();
    return { done: "click", on: await describe.run({ input: { element } }) };
  },
});

/** Types `text` into a field as a person does: a React field sees the change, an editable element gets the text. */
export const typeIn = operation({
  label: "inspect.type",
  input: actInput,
  depends: { describe, targetOf },
  run: async ({ describe, targetOf }, { input }) => {
    const element = await targetOf.run({ input: { filter: input.filter } });
    if (!(element instanceof HTMLElement)) return { error: "no element for " + input.filter };

    element.focus();
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      // React keeps its own copy of the value: the prototype's setter, then an input event, as a key would
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set;
      setter?.call(element, element.value + input.text);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    } else if (element.isContentEditable) {
      document.execCommand("insertText", false, input.text);
    } else {
      return { error: "not a field: " + input.filter };
    }
    return { done: "type", on: await describe.run({ input: { element } }) };
  },
});

/** Presses a key (`text`, as KeyboardEvent.key names it: Enter, Escape, a) on an element, or on what has the focus. */
export const keyOn = operation({
  label: "inspect.key",
  input: actInput,
  depends: { describe, targetOf },
  run: async ({ describe, targetOf }, { input }) => {
    if (input.text === "") return { error: "no key: give it as text (Enter, Escape, a)" };

    const element = (await targetOf.run({ input: { filter: input.filter } })) ?? (input.filter === "" ? document.body : null);
    if (!element) return { error: "no element for " + input.filter };

    const at = { key: input.text, bubbles: true, cancelable: true, composed: true };
    element.dispatchEvent(new KeyboardEvent("keydown", at));
    element.dispatchEvent(new KeyboardEvent("keyup", at));
    return { done: "key", on: await describe.run({ input: { element } }) };
  },
});

/** Scrolls an element into the view (`filter`), or the page to `text` as "x,y". */
export const scrollOn = operation({
  label: "inspect.scroll",
  input: actInput,
  depends: { targetOf },
  run: async ({ targetOf }, { input }) => {
    if (input.filter === "") {
      const [x = 0, y = 0] = input.text.split(",").map(Number);
      window.scrollTo({ left: x, top: y });
      return { done: "scroll", scroll: [Math.round(scrollX), Math.round(scrollY)] };
    }
    const element = await targetOf.run({ input: { filter: input.filter } });
    if (!element) return { error: "no element for " + input.filter };

    element.scrollIntoView({ block: "center" });
    return { done: "scroll", scroll: [Math.round(scrollX), Math.round(scrollY)] };
  },
});

/** Goes to a path of this app (`filter`, such as /m/mission/app), as a link does: the router moves, no reload. */
export const goTo = operation({
  label: "inspect.go",
  input: actInput,
  run: (_, { input }) => {
    if (!input.filter.startsWith("/") || input.filter.startsWith("//")) {
      return { error: "a path of this app, starting with one /: " + input.filter };
    }
    history.pushState(history.state, "", input.filter);
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
    return { done: "go", url: location.href };
  },
});

/** How the tab reloads: the browser's own reload; a test gives its own. */
export const reloader = resource({
  label: "inspect.reloader",
  factory: () => () => location.reload(),
});

/** Reloads the tab, after the answer is sent: a new tab id comes with it. */
export const reloadTab = operation({
  label: "inspect.reload",
  input: actInput,
  depends: { reloader },
  run: ({ reloader }) => {
    setTimeout(reloader, 300);
    return { done: "reload" };
  },
});

/**
 * Answers the asks for this tab (or every tab) as they come: each one once, with what its collector found. The
 * tab's id is new at each load.
 */
export const answerer = resource({
  label: "inspect.answerer",
  depends: {
    asks: inspect.live.inspectAsks.where({}),
    answer: inspect.api["inspect.answer"],
    storage: storageOf,
    worker: workerOf,
    scope: scopeOf,
    react: reactOf,
    where: whereOf,
    memory: memoryOf,
    screen: screenOf,
    look: lookOf,
    errors: errorsOf,
    picture: pictureOf,
    click: clickOn,
    type: typeIn,
    key: keyOn,
    scroll: scrollOn,
    go: goTo,
    reload: reloadTab,
  },
  factory: ({ asks, answer, ...collectors }, { defer }) => {
    const tab = crypto.randomUUID();
    const done = new Set<string>();

    const reply = () => {
      for (const one of asks.get()) {
        // an act comes to one named tab only, never to every tab
        const mine = one.tab === tab || (one.tab === "*" && !acts.has(one.what));
        if (done.has(one.id) || !mine) continue;

        done.add(one.id);
        // an ask this tab's build does not know (a newer server): said so, not thrown
        const collector = Object.hasOwn(collectors, one.what) ? collectors[one.what] : null;
        const found = collector
          ? collector.run({ input: { filter: one.filter, text: one.text } })
          : { unknown: "this tab cannot answer " + String(one.what) };
        void Promise.resolve(found)
          .then((body) => answer.run({ input: { tab, id: one.id, body } }))
          .catch(() => undefined);
      }
    };

    defer(asks.watch(reply));
    reply();

    return { tab };
  },
});
