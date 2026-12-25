import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { routeTree } from "@/routes";
import { shell } from "@/shell";
import { Palette } from "@/shell/palette";
import { setPalette } from "@/shell/state";

import { fakeLink, joined } from "./paseo-side";

test("each place in the palette opens a page of the app, and none is the Asks that is gone", async () => {
  const live = await joined(fakeLink([], false).link, {
    first: () => exits({ store: localStorage }),
    capsules: [shell({ store: localStorage }), paseo({ store: localStorage, go: () => undefined })],
  });
  const root = createRootRoute({ component: Palette });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "$", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/start"] }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const view = createRoot(host);
  await act(async () =>
    view.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );

  const open = async () => {
    await act(async () => live.run(setPalette, { input: true }));
    await expect.poll(() => document.querySelector("[data-slot='command-group']")).not.toBeNull();
    const group = document.querySelector("[data-slot='command-group']");
    return [...(group?.querySelectorAll<HTMLElement>("[data-slot='command-item']") ?? [])];
  };
  const names = (await open()).map((one) => one.textContent?.replace(/\W.*$/, "") ?? "");
  expect(names).toContain("Missions");
  expect(names).not.toContain("Asks");

  // the app's own routes, as src/routes.tsx has them
  const app = createRouter({
    routeTree,
    history: createMemoryHistory(),
    context: { scope: createScope({ capsules: [shell({ store: localStorage })] }) },
  });
  const pages = Object.keys(app.routesByPath);
  for (const at of names.keys()) {
    const item = (await open())[at];
    await act(async () => item?.click());
    await expect.poll(() => pages).toContain(router.state.location.pathname);
    await act(async () => router.history.push("/start"));
  }

  view.unmount();
  host.remove();
  await live.close();
});
