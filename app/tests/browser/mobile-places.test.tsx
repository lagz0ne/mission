import {
  type AnyRoute,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { memory } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { board } from "@/board";
import { paseo } from "@/paseo";
import { routeTree } from "@/routes";
import { shell } from "@/shell";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

// Hold the screen and its first read separately. No terminal is contacted.
const open = async (path: "/terminals" | "/accounts") => {
  const chunk = Promise.withResolvers<void>();
  const read = Promise.withResolvers<void>();
  const link = fakeLink([], false, {
    call: async (method) => {
      if (method === "listHosts") return { self: { label: "home" }, hosts: [] };
      if (method === "getDaemonConfig") return { config: {} };
      if (method === "getProvidersSnapshot") {
        await read.promise;
        return { entries: [{ provider: "example", status: "ready" }] };
      }

      if (method !== "listTerminals") return null;
      await read.promise;
      return { terminals: [] };
    },
  });
  const live = await joined(link.link, {
    first: () => exits({ store: localStorage }),
    capsules: [
      shell({ store: localStorage }),
      // The terminal list reads agents for duplicate names, even while the first list is held.
      paseo({ store: { getItem: () => "[]", setItem: () => undefined }, go: () => undefined }),
      board.live({ serve: true }),
      board.api({ remote: memory.client }),
    ],
  });

  const root = createRootRoute();
  // /accounts sits under a pathless route that holds the Accounts and Harnesses setup reads
  const all = (route: AnyRoute): AnyRoute[] => [
    route,
    ...((route.children as AnyRoute[] | undefined) ?? []).flatMap(all),
  ];
  const screen = all(routeTree).find((one) => "path" in one.options && one.options.path === path);
  const place = createRoute({
    getParentRoute: () => root,
    path,
    component: screen?.options.component,
    pendingComponent: screen?.options.pendingComponent,
    pendingMs: screen?.options.pendingMs,
    pendingMinMs: screen?.options.pendingMinMs,
    loader: () => chunk.promise,
  });
  const router = createRouter({
    routeTree: root.addChildren([place]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });

  const host = document.createElement("main");
  document.body.append(host);
  const view = createRoot(host);
  await act(async () =>
    view.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  return {
    host,
    chunk,
    read,
    close: async () => {
      chunk.resolve();
      read.resolve();
      await act(async () => view.unmount());
      host.remove();
      await live.close();
    },
  };
};

for (const path of ["/terminals", "/accounts"] as const) {
  test(
    path + " on a phone keeps navigation consistent while loading the screen and list",
    async () => {
      await page.viewport(390, 844);
      const { host, chunk, read, close } = await open(path);
      const name = { "/terminals": "Terminals", "/accounts": "Accounts" }[path];
      const checkHeader = () => {
        expect(host.querySelector("[aria-label^=Back]")).toBeNull();
      };
      try {
        await expect.poll(() => host.querySelector("h1")?.textContent).toBe(name);
        checkHeader();
        expect(host.querySelector("[role=status]")?.textContent).toContain("Loading");

        chunk.resolve();
        const action =
          path === "/accounts"
            ? '[aria-label="Read the accounts again"]'
            : "[aria-label='New terminal']";
        // Loading the lazy screen includes its first Vite transform. The data request stays held.
        await expect
          .poll(() => Boolean(host.querySelector(action)), { timeout: 15_000 })
          .toBe(true);
        checkHeader();
        // Accounts reads its logins apart from the held read: its menu may be drawn already
        if (path !== "/accounts") {
          expect(host.querySelector("[role=status]")?.textContent).toContain("Loading");
        }

        read.resolve();
        const empty = path === "/accounts" ? "No account here." : "No terminals.";
        // the read draws the whole screen; a busy box needs more than 1 s
        await expect.poll(() => host.innerText, { timeout: 5_000 }).toContain(empty);
        expect(host.innerText).not.toContain("Loading");
      } finally {
        await close();
      }
    },
  );
}
