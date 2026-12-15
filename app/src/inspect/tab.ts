import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { book } from "./book";
import { inspect } from "./index";

// A tab's side of an inspection: what it answers with. Loaded after the first screen (cmds/browser.tsx), so the start
// stays in its budget. Read only: it reads storage, the service worker, the scope's cells and React's tree, and runs
// nothing it is sent.

/** A ask's narrowing: a key, a label, a component's name; empty for all. */
const narrow = z.object({ filter: z.string() });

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

/** One fiber: its component's name, and its row when the name has `filter` in it (with props and hooks if a filter). */
export const fiberOf = operation({
  label: "inspect.react.fiber",
  input: z.object({ fiber: z.unknown(), depth: z.number(), filter: z.string() }),
  depends: { nameOf, hooksOf },
  run: async ({ nameOf, hooksOf }, { input }) => {
    const at = Object(input.fiber);
    const name = await nameOf.run({ input: { type: Reflect.get(at, "type") } });
    const shown = name !== "" && name.includes(input.filter);
    const row = !shown
      ? null
      : input.filter === ""
        ? { depth: input.depth, name }
        : {
            depth: input.depth,
            name,
            props: Reflect.get(at, "memoizedProps"),
            hooks: await hooksOf.run({ input: { fiber: at } }),
          };
    return { name, row };
  },
});

/**
 * React's tree, from the root's fiber (as React DevTools reads it): every component by name and depth; with a
 * `filter`, the components whose name has it, with their props and each hook's state.
 */
export const reactOf = operation({
  label: "inspect.react",
  input: narrow,
  depends: { summary, fiberOf },
  run: async ({ summary, fiberOf }, { input }) => {
    const root = Object(document.getElementById("app"));
    const key = Object.keys(root).find((one) => one.startsWith("__reactContainer$")) ?? "";
    // the container keeps the root's first fiber; the tree on screen hangs from the root's current one
    const first = Reflect.get(Object(Reflect.get(Object(Reflect.get(root, key)), "stateNode")), "current");
    const rows: unknown[] = [];
    const stack: [unknown, number][] = [[first, 0]];

    while (stack.length > 0 && rows.length < 600) {
      const [fiber, depth] = stack.pop() ?? [null, 0];
      const at = Object(fiber);
      if (!("type" in at)) continue;

      const seen = await fiberOf.run({ input: { fiber: at, depth, filter: input.filter } });
      if (seen.row) rows.push(seen.row);
      stack.push([Reflect.get(at, "sibling"), depth], [Reflect.get(at, "child"), depth + Number(seen.name !== "")]);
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
  },
  factory: ({ asks, answer, ...collectors }, { defer }) => {
    const tab = crypto.randomUUID();
    const done = new Set<string>();

    const reply = () => {
      for (const one of asks.get()) {
        if (done.has(one.id) || (one.tab !== tab && one.tab !== "*")) continue;

        done.add(one.id);
        // an ask this tab's build does not know (a newer server): said so, not thrown
        const collector = Object.hasOwn(collectors, one.what) ? collectors[one.what] : null;
        const found = collector
          ? collector.run({ input: { filter: one.filter } })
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
