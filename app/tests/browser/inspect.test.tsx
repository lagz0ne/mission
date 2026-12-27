import { exits } from "@tinkered/cli/test";
import { createScope, data, operation } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { inspect } from "@/inspect";
import { inspectBook } from "@/inspect/book";
import { asks } from "@/inspect/contract";
import type { CopyLine } from "@/inspect/copy-contract";
import { errorKeeper, inspectErrors } from "@/inspect/errors";
import {
  answerer,
  clickOn,
  errorsOf,
  goTo,
  keyOn,
  lookOf,
  measureOf,
  memoryOf,
  reactOf,
  reloader,
  reloadTab,
  screenOf,
  scrollOn,
  scopeOf,
  storageOf,
  summary,
  typeIn,
  whereOf,
  workerOf,
} from "@/inspect/tab";

// A tab's side of an inspection: what each collector finds in a real browser, and the answerer, which answers the
// asks for this tab or every tab, once each, and leaves the others.

const count = data({ label: "test.inspect.count", initial: 0 });

const bump = operation({
  label: "test.inspect.bump",
  depends: { count: count.controller },
  run: ({ count }) => count.set(count.get() + 1),
});

/** A component with a hook's state, as React DevTools would show it. */
function Probe() {
  const [kept] = useState(41);
  return <p>{kept}</p>;
}

/** What the test's server took from the tab. */
const took: { tab: string; id: string; body: unknown }[] = [];

const keep = operation({
  label: "test.inspect.keep",
  input: inspect.api["inspect.answer"].input,
  run: (_, { input }) => {
    took.push(input);
    return { kind: "taken" as const };
  },
});

/** The pieces of a copy the test's server took. */
const pieces: CopyLine[][] = [];

const keepPiece = operation({
  label: "test.inspect.piece",
  input: inspect.api["inspect.piece"].input,
  run: (_, { input }) => {
    pieces[input.at] = input.lines;
    return { kind: "taken" as const };
  },
});

const drawNone = operation({
  label: "test.inspect.draw",
  input: inspect.api["inspect.draw"].input,
  run: () => ({ kind: "none" as const, why: "the test draws nothing" }),
});

test("a storage inspection never returns words waiting for a chat to reopen", async () => {
  const tab = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  sessionStorage.setItem("mission.chat-drafts", "unfinished");
  try {
    const kept = await tab.run(storageOf, { input: { filter: "chat-drafts" } });
    expect(kept.session).toEqual({});
  } finally {
    sessionStorage.removeItem("mission.chat-drafts");
    await tab.close();
  }
});

test("each collector reads the tab: storage, worker, scope, React, where, memory; a value is summed up to a depth", async () => {
  const tab = await createScope({ capsules: [exits({ store: localStorage }), inspectBook] }).ready;
  localStorage.setItem("inspect-test.kept", "yes");
  await tab.run(bump);
  await tab.run(bump);

  const host = document.createElement("div");
  host.id = "app";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Probe />));

  const storage = await tab.run(storageOf, { input: { filter: "inspect-test" } });
  expect(storage.local).toEqual({ "inspect-test.kept": "yes" });
  const worker = await tab.run(workerOf, { input: { filter: "" } });
  expect(worker).toMatchObject({ controller: null, registrations: [] });
  expect(await tab.run(scopeOf, { input: { filter: "test.inspect" } })).toMatchObject({
    cells: { "test.inspect.count": 2 },
    runs: [{ label: "test.inspect.bump" }, { label: "test.inspect.bump" }],
  });
  expect(await tab.run(reactOf, { input: { filter: "Probe" } })).toEqual([
    { depth: 0, name: "Probe", props: {}, hooks: [41] },
  ]);
  expect(await tab.run(reactOf, { input: { filter: "" } })).toEqual([{ depth: 0, name: "Probe" }]);
  expect(await tab.run(whereOf, { input: { filter: "" } })).toMatchObject({ url: location.href, online: navigator.onLine });

  // memory: Chromium's heap, the elements and the chat's rows; the measure needs a cross-origin isolated tab
  const rows = document.createElement("div");
  rows.innerHTML = "<p data-at='1'></p><p data-at='2'></p>";
  host.append(rows);
  const memory = await tab.run(memoryOf, { input: { filter: "" } });
  expect(memory).toEqual({
    heap: {
      usedJSHeapSize: expect.any(Number),
      totalJSHeapSize: expect.any(Number),
      jsHeapSizeLimit: expect.any(Number),
    },
    elements: document.getElementsByTagName("*").length,
    rows: 2,
    measured: null,
    note: "measureUserAgentSpecificMemory needs a cross-origin isolated tab; this one is not",
  });
  expect(memory.heap?.usedJSHeapSize).toBeGreaterThan(0);

  // a loop shows once; past the depth, a count or a mark; a function by its name
  const loop: Record<string, unknown> = { name: "loop", run: function go() {}, deep: { list: [1, 2] } };
  loop.self = loop;
  expect(await tab.run(summary, { input: { value: loop, depth: 2 } })).toEqual({
    name: "loop",
    run: "ƒ go",
    deep: { list: "[2]" },
    self: "[seen]",
  });
  expect(await tab.run(summary, { input: { value: loop, depth: 0 } })).toBeNull();

  root.unmount();
  host.remove();
  localStorage.removeItem("inspect-test.kept");
  await tab.close();
});

test("the memory measure: only in an isolated tab with the API, in time, and a failure said", async () => {
  const tab = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const bytes = () => Promise.resolve({ bytes: 5 });
  const never = () => new Promise(() => undefined);
  const fails = () => Promise.reject(new Error("SecurityError"));
  const run = (isolated: boolean, measure: unknown) =>
    tab.run(measureOf, { input: { isolated, measure, wait: 50 } });

  expect(await run(false, bytes)).toEqual({
    measured: null,
    note: "measureUserAgentSpecificMemory needs a cross-origin isolated tab; this one is not",
  });
  expect(await run(true, undefined)).toEqual({
    measured: null,
    note: "this browser has no measureUserAgentSpecificMemory",
  });
  expect(await run(true, bytes)).toEqual({ measured: { bytes: 5 }, note: "" });
  expect(await run(true, never)).toEqual({
    measured: null,
    note: "measureUserAgentSpecificMemory gave no answer in 50 ms",
  });
  expect(await run(true, fails)).toEqual({
    measured: null,
    note: "measureUserAgentSpecificMemory failed: SecurityError",
  });

  await tab.close();
});

test("the answerer answers each ask for this tab or every tab once, and leaves the others", async () => {
  const server = await createScope({
    capsules: [
      inspect.api({
        implement: { "inspect.answer": keep, "inspect.piece": keepPiece, "inspect.draw": drawNone },
      }),
      inspect.live({ serve: true }),
      memory.server({ services: [inspect.api, inspect.live] }),
    ],
  }).ready;
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      inspectBook,
      inspectErrors,
      memory.client({ peer: server }),
      inspect.live({ read: memory.client }),
      inspect.api({ remote: memory.client }),
    ],
  }).ready;
  const me = await tab.resolve(answerer);

  const list = server.controller(asks);
  list.set({ tab: "*", id: "a1", what: "where", filter: "", text: "" });
  list.set({ tab: "someone-else", id: "a2", what: "where", filter: "", text: "" });
  list.set({ tab: me.tab, id: "a3", what: "storage", filter: "nothing-here", text: "" });
  list.set({ tab: me.tab, id: "a4", what: "memory", filter: "", text: "" });
  list.set({ tab: me.tab, id: "a6", what: "facts", filter: "", text: "" });
  // an act to every tab: no tab takes it
  list.set({ tab: "*", id: "a5", what: "reload", filter: "", text: "" });
  await expect.poll(() => took.map((one) => one.id).sort()).toEqual(["a1", "a3", "a4", "a6"]);
  expect(took.find((one) => one.id === "a6")?.body).toMatchObject({
    facts: { path: location.pathname + location.search, errors: [] },
  });
  expect(took.find((one) => one.id === "a4")?.body).toMatchObject({ rows: 0, measured: null });
  expect(took.find((one) => one.id === "a3")).toEqual({
    tab: me.tab,
    id: "a3",
    body: { local: {}, session: {} },
  });

  // a change to the list does not answer an ask twice
  list.delete({ tab: "someone-else", id: "a2" });
  await new Promise((done) => setTimeout(done, 100));
  expect(took).toHaveLength(4);

  await tab.close();
  await server.close();
});

/** A screen to read and act on: a heading, a button that counts, a field React holds, a key that is heard, a cover. */
function Page() {
  const [clicks, setClicks] = useState(0);
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  return (
    <main onKeyDown={(event) => setKey(event.key)}>
      <h1>Inspect page</h1>
      <button type="button" aria-label="Count" onClick={() => setClicks(clicks + 1)}>
        clicked {clicks}
      </button>
      <input
        id="who"
        placeholder="Name"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <input id="secret" type="password" placeholder="Token" defaultValue="hush" />
      <p id="said">{name}</p>
      <p id="key">{key}</p>
      <div style={{ position: "relative", width: 100, height: 40 }}>
        <div id="under" style={{ position: "relative", width: 100, height: 40 }}>
          under
        </div>
        <div id="cover" style={{ position: "absolute", inset: 0, background: "white" }} />
      </div>
      <p id="far" style={{ marginTop: 3000 }}>
        far below
      </p>
    </main>
  );
}

test("screen, look and errors read what the tab shows", async () => {
  const tab = await createScope({ capsules: [exits({ store: localStorage }), inspectErrors] })
    .ready;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Page />));

  const screen = await tab.run(screenOf, { input: { filter: "" } });
  expect(screen.elements).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ tag: "h1", role: "heading", text: "Inspect page" }),
      expect.objectContaining({ tag: "button", role: "button", name: "Count", text: "clicked 0" }),
      expect.objectContaining({ tag: "input", at: "#who", name: "Name" }),
      expect.objectContaining({ tag: "input", at: "#secret", text: "••••" }),
    ]),
  );
  expect(JSON.stringify(screen)).not.toContain("hush");
  expect(screen.elements.some((one) => JSON.stringify(one).includes("far below"))).toBe(false);
  expect(screen).toMatchObject({ url: location.href, view: [innerWidth, innerHeight], open: [] });
  const narrowed = await tab.run(screenOf, { input: { filter: "count" } });
  expect(narrowed.elements).toEqual([expect.objectContaining({ tag: "button" })]);

  const looked = await tab.run(lookOf, { input: { filter: "#under" } });
  expect(looked).toEqual([
    expect.objectContaining({
      tag: "div",
      at: "#under",
      shows: true,
      style: expect.objectContaining({ position: "relative", width: "100px" }),
      covered: expect.objectContaining({ at: "#cover" }),
    }),
  ]);
  expect(await tab.run(lookOf, { input: { filter: "h1" } })).toEqual([
    expect.objectContaining({ covered: null }),
  ]);
  expect(await tab.run(lookOf, { input: { filter: "[[" } })).toEqual({
    error: expect.stringContaining("bad selector"),
  });

  const keeper = await tab.resolve(errorKeeper);
  console.error("inspect-test boom");
  keeper.keep("rejection", [new Error("inspect-test gone")]);
  const errors = await tab.run(errorsOf, { input: { filter: "inspect-test" } });
  expect(errors.errors).toEqual([
    expect.objectContaining({ kind: "console.error", message: "inspect-test boom", stack: "" }),
    expect.objectContaining({
      kind: "rejection",
      message: "inspect-test gone",
      stack: expect.stringContaining("Error"),
    }),
  ]);
  console.warn("inspect-test", { a: 1 });
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  console.error("inspect-test loop", loop, 1n);
  expect(keeper.kept.at(-1)).toMatchObject({ message: "inspect-test loop [object Object] [object BigInt]" });
  window.dispatchEvent(new ErrorEvent("error", { error: new Error("inspect-test thrown") }));
  window.dispatchEvent(
    new PromiseRejectionEvent("unhandledrejection", {
      promise: Promise.resolve(),
      reason: "inspect-test said",
    }),
  );
  expect(
    (await tab.run(errorsOf, { input: { filter: "inspect-test" } })).errors.map((one) => one.kind),
  ).toEqual([
    "console.error",
    "rejection",
    "console.warn",
    "console.error",
    "error",
    "rejection",
  ]);
  for (let one = 0; one < 60; one++) keeper.keep("console.error", ["n " + one]);
  expect(keeper.kept).toHaveLength(50);
  expect(keeper.kept.at(-1)).toMatchObject({ message: "n 59" });

  root.unmount();
  host.remove();
  await tab.close();
});

test("acts: click, type, a key, scroll, go and reload change the tab as a person would", async () => {
  let reloads = 0;
  const tab = await createScope({
    capsules: [exits({ store: localStorage })],
    presets: [preset(reloader, () => () => void reloads++)],
  }).ready;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Page />));

  expect(await tab.run(clickOn, { input: { filter: "button", text: "" } })).toMatchObject({
    done: "click",
  });
  await expect.poll(() => document.querySelector("button")?.textContent).toBe("clicked 1");
  expect(await tab.run(clickOn, { input: { filter: "#none", text: "" } })).toEqual({
    error: "no element for #none",
  });

  expect(await tab.run(typeIn, { input: { filter: "#who", text: "Ann" } })).toMatchObject({
    done: "type",
  });
  await expect.poll(() => document.getElementById("said")?.textContent).toBe("Ann");
  expect(await tab.run(typeIn, { input: { filter: "h1", text: "x" } })).toEqual({
    error: "not a field: h1",
  });
  expect(await tab.run(typeIn, { input: { filter: "#none", text: "x" } })).toEqual({
    error: "no element for #none",
  });
  const editable = document.createElement("div");
  editable.contentEditable = "true";
  editable.id = "edit";
  host.append(editable);
  expect(await tab.run(typeIn, { input: { filter: "#edit", text: "hi" } })).toMatchObject({
    done: "type",
  });
  expect(editable.textContent).toBe("hi");

  expect(await tab.run(keyOn, { input: { filter: "#who", text: "Escape" } })).toMatchObject({
    done: "key",
  });
  await expect.poll(() => document.getElementById("key")?.textContent).toBe("Escape");
  expect(await tab.run(keyOn, { input: { filter: "#none", text: "Enter" } })).toEqual({ error: "no element for #none" });
  expect(await tab.run(keyOn, { input: { filter: "", text: "" } })).toEqual({
    error: "no key: give it as text (Enter, Escape, a)",
  });

  expect(await tab.run(scrollOn, { input: { filter: "#far", text: "" } })).toMatchObject({
    done: "scroll",
  });
  expect(scrollY).toBeGreaterThan(0);
  expect(await tab.run(scrollOn, { input: { filter: "", text: "0,0" } })).toEqual({
    done: "scroll",
    scroll: [0, 0],
  });
  expect(await tab.run(scrollOn, { input: { filter: "#none", text: "" } })).toEqual({
    error: "no element for #none",
  });

  const back = location.pathname + location.search;
  const moves: string[] = [];
  const heard = () => moves.push(location.pathname);
  window.addEventListener("popstate", heard);
  expect(await tab.run(goTo, { input: { filter: "/inspect-test", text: "" } })).toMatchObject({
    done: "go",
  });
  expect(moves).toEqual(["/inspect-test"]);
  window.removeEventListener("popstate", heard);
  history.replaceState(history.state, "", back);
  expect(await tab.run(goTo, { input: { filter: "https://elsewhere", text: "" } })).toEqual({
    error: "a path of this app, starting with one /: https://elsewhere",
  });

  expect(await tab.run(reloadTab, { input: { filter: "", text: "" } })).toEqual({ done: "reload" });
  await expect.poll(() => reloads).toBe(1);

  root.unmount();
  host.remove();
  await tab.close();
});
