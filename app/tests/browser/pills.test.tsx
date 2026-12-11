import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { ComposerPills } from "@/paseo/pills";

/** What a test reads of a plugin's registration: Paseo's `update` and `remove`. */
type Registration = { update(patch: object): void; remove(): void };

// A plugin as Paseo bundles one: it adds a pill and hands its registration to the test.
const bundle = `(function (require) {
  return { default: function (ctx) {
    globalThis.missionPill = ctx.addComposerPill({
      id: "queue",
      workspaceId: "w1",
      agentId: "a1",
      button: {
        title: "Queued replies",
        icon: "list",
        behavior: { kind: "action", onPress: function () { globalThis.missionPressed = (globalThis.missionPressed || 0) + 1; } },
      },
    });
    return function () {};
  } };
})`;

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  // The plugin here calls no Paseo API: its parts, empty.
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
  agents: async () => [],
  timeline: () => Promise.reject(new Error("no timelines in this test")),
  follow: () => () => undefined,
  send: async () => undefined,
};

function registration(): Registration {
  const held: unknown = Reflect.get(globalThis, "missionPill");
  if (typeof held !== "object" || held === null) throw new Error("the plugin added no pill");
  return {
    update: (patch) => Reflect.apply(Reflect.get(held, "update"), held, [patch]),
    remove: () => Reflect.apply(Reflect.get(held, "remove"), held, []),
  };
}

test("a plugin's composer pill shows for its agent, changes in place, and goes once", async () => {
  const backend = paseo({
    url: "ws://test/paseo/ws",
    clientId: "test",
    store: localStorage,
    go: () => undefined,
  });
  const scope = createScope({
    capsules: [exits({ store: localStorage }), backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const live = await scope.ready;

  expect(
    await live.run(backend.launch, {
      input: [{ id: "queue-demo", clientBundle: bundle, clientBundleHash: "h1" }],
    }),
  ).toEqual({ kind: "launched", running: 1, failed: 0 });

  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () => {
    root.render(
      <ScopeProvider scope={scope}>
        <ComposerPills agent="a1" />
      </ScopeProvider>,
    );
  });
  await expect.poll(() => element.textContent).toBe("Queued replies");

  element.querySelector("button")?.click();
  expect(Reflect.get(globalThis, "missionPressed")).toBe(1);

  await act(async () => registration().update({ label: "3 queued" }));
  await expect.poll(() => element.textContent).toBe("3 queued");

  await act(async () => registration().remove());
  await expect.poll(() => element.textContent).toBe("");
  // A change after the remove does nothing.
  await act(async () => registration().update({ label: "back" }));
  expect(element.textContent).toBe("");

  root.unmount();
  await live.close();
});
