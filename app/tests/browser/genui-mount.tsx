import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect } from "vite-plus/test";

import { paseo } from "@/paseo";
import { Row } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";
import { lines, type Line } from "@/paseo/feed";

import type { Genui } from "./genui/bundles";
import { fakeLink, joined } from "./paseo-side";

export const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

/** The daemon has the plugin, with its client code: this browser may let it run. */
export const offered = (genui: Genui): Daemon => ({
  ...daemon,
  catalog: async () => [{ id: "genui", ...genui }],
  plugins: async () => [
    { id: "genui", name: "Generative UI", path: "/p/genui", enabled: true, status: "running" },
  ],
});

export const fence = "```";

export const reply = (
  phase: "streaming" | "complete",
  text: string,
  type: "assistant_message" | "user_message" = "assistant_message",
): Line =>
  JSON.parse(
    JSON.stringify({
      agent: "a1",
      id: "7",
      at: 7,
      item: { type, text, messageId: "m7" },
      phase,
      time: "t7",
    }),
  );

/** Mission's chat of agent a1, with this release of the plugin running, or with none (null). */
export const open = async (
  genui: Genui | null,
  answers = daemon,
  wire?: ReturnType<typeof fakeLink>["link"],
) => {
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(wire ?? fakeLink([]).link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: wire ? [] : [preset(backend.daemon, async () => answers)],
  });
  if (genui) {
    const started = await live.run(backend.launch, {
      input: [{ id: "genui", ...genui }],
    });
    expect(started).toEqual({ kind: "launched", running: 1, failed: 0 });
  }

  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => <Row agent="a1" id="7" />,
      }),
      createRoute({ getParentRoute: () => root, path: "/settings", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const page = createRoot(host);
  await act(async () =>
    page.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );

  return {
    host,
    live,
    backend,
    write: (line: Line) => live.controller(lines).set(line),
    close: async () => {
      await act(async () => page.unmount());
      host.remove();
      await live.close();
      // the plugin keeps a block's answer by its message: the next test's block has the same one
      for (const key of Object.keys(localStorage)) {
        if (key.includes("genui:")) localStorage.removeItem(key);
      }
    },
  };
};
