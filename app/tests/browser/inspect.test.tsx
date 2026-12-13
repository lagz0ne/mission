import { exits } from "@tinkered/cli/test";
import { createScope, data, operation } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { inspect } from "@/inspect";
import { inspectBook } from "@/inspect/book";
import { asks } from "@/inspect/contract";
import { answerer, reactOf, scopeOf, storageOf, summary, whereOf, workerOf } from "@/inspect/tab";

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

test("each collector reads the tab: storage, worker, scope, React, where; a value is summed up to a depth", async () => {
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
  expect(await tab.run(whereOf, { input: { filter: "" } })).toMatchObject({ url: location.href, online: true });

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
  await expect.poll(() => took.map((one) => one.id).sort()).toEqual(["a1", "a3"]);
  expect(took.find((one) => one.id === "a3")).toEqual({
    tab: me.tab,
    id: "a3",
    body: { local: {}, session: {} },
  });

  // a change to the list does not answer an ask twice
  list.delete({ tab: "someone-else", id: "a2" });
  await new Promise((done) => setTimeout(done, 100));
  expect(took).toHaveLength(2);

  await tab.close();
  await server.close();
});
