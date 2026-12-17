import { exits } from "@tinkered/cli/test";
import { createScope, data, operation } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { inspect } from "@/inspect";
import { inspectBook } from "@/inspect/book";
import { asks } from "@/inspect/contract";
import {
  answerer,
  measureOf,
  memoryOf,
  reactOf,
  scopeOf,
  storageOf,
  summary,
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
      inspect.api({ implement: { "inspect.answer": keep } }),
      inspect.live({ serve: true }),
      memory.server({ services: [inspect.api, inspect.live] }),
    ],
  }).ready;
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      inspectBook,
      memory.client({ peer: server }),
      inspect.live({ read: memory.client }),
      inspect.api({ remote: memory.client }),
    ],
  }).ready;
  const me = await tab.resolve(answerer);

  const list = server.controller(asks);
  list.set({ tab: "*", id: "a1", what: "where", filter: "" });
  list.set({ tab: "someone-else", id: "a2", what: "where", filter: "" });
  list.set({ tab: me.tab, id: "a3", what: "storage", filter: "nothing-here" });
  list.set({ tab: me.tab, id: "a4", what: "memory", filter: "" });
  await expect.poll(() => took.map((one) => one.id).sort()).toEqual(["a1", "a3", "a4"]);
  expect(took.find((one) => one.id === "a4")?.body).toMatchObject({ rows: 0, measured: null });
  expect(took.find((one) => one.id === "a3")).toEqual({
    tab: me.tab,
    id: "a3",
    body: { local: {}, session: {} },
  });

  // a change to the list does not answer an ask twice
  list.delete({ tab: "someone-else", id: "a2" });
  await new Promise((done) => setTimeout(done, 100));
  expect(took).toHaveLength(3);

  await tab.close();
  await server.close();
});
