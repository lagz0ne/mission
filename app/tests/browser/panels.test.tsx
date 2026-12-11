import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { ChatPanels } from "@/paseo/panels";

// A plugin as Paseo bundles one: a workspace panel, an agent panel, and one whose params Mission cannot give.
const bundle = `(function (require) {
  var h = require("react").createElement;
  return { default: function (ctx) {
    ctx.addWorkspacePanel({
      id: "notes",
      title: "Workspace notes",
      icon: "LayoutGrid",
      Component: function (props) { return h("p", null, "workspace " + props.workspaceId + " " + props.context); },
    });
    ctx.addAgentPanel({
      id: "trace",
      title: "Agent trace",
      icon: "List",
      Component: function (props) {
        return h("button", {
          onClick: function () { props.tab.setTitle("Traced"); props.tab.setModified(true); },
        }, "agent " + props.params.agentId + " " + props.context);
      },
    });
    ctx.addWorkspacePanel({
      id: "file",
      title: "One file",
      icon: "File",
      params: { safeParse: function (data) { return { success: typeof data.path === "string" }; } },
      Component: function () { return h("p", null, "file"); },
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

test("a plugin's panels open beside the chat, with the chat's workspace and agent", async () => {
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
      input: [{ id: "panel-demo", clientBundle: bundle, clientBundleHash: "h1" }],
    }),
  ).toEqual({ kind: "launched", running: 1, failed: 0 });

  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () => {
    root.render(
      <ScopeProvider scope={scope}>
        <ChatPanels agent="a1" workspace="w1" />
      </ScopeProvider>,
    );
  });
  // The panel that needs a file's path does not show: a chat has no file to give it.
  await expect
    .poll(() => [...element.querySelectorAll("button")].map((button) => button.title))
    .toEqual(["Workspace notes", "Agent trace"]);

  element.querySelectorAll("button")[0]?.click();
  await expect.poll(() => document.body.textContent).toContain("workspace w1 workspace");

  document.querySelector<HTMLElement>("[data-slot=sheet-close]")?.click();
  element.querySelectorAll("button")[1]?.click();
  await expect.poll(() => document.body.textContent).toContain("agent a1 agent");

  // The panel names its tab and marks it unsaved, both in one press: neither write loses the other.
  [...document.querySelectorAll("button")]
    .find((button) => button.textContent === "agent a1 agent")
    ?.click();
  await expect
    .poll(() => document.querySelector("[data-slot=sheet-content] h2")?.textContent)
    .toBe("Traced•");

  root.unmount();
  await live.close();
});
