import { createBrowserHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { ws } from "@tinkered/bun/client";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { createRoot } from "react-dom/client";

import { TinkerError, TinkerNotFound } from "~/base/fallbacks";
import { abortReasons } from "~/components/errors";
import { telemetry } from "~/components/telemetry";

import { board } from "@/board";
import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import { routeTree } from "@/routes";

import "@/style.css";
import { shell } from "@/shell";

/** The tab's one root. A real page hide, or a hot swap of this module, closes it. */
const stop = new AbortController();

/** The tab's history, made before the scope: a plugin moves the tab with it, and the router reads it. */
const history = createBrowserHistory();

const app = createScope({
  signal: stop.signal,
  capsules: [
    telemetry.browser({ service: "mission-browser", console }),
    ws.client({ url: `${location.origin.replace(/^http/, "ws")}/rpc` }),
    // The board: the missions, live from the server, which follows the ledgers; one mission in full.
    board.live({ read: ws.client }),
    board.api({ remote: ws.client }),
    // The frame: the project shown and the theme.
    shell(),
    // Paseo through the server: its agents live, and its calls.
    bridge.live({ read: ws.client }),
    bridge.api({ remote: ws.client }),
    // Paseo: its chats and its plugins, through the server.
    paseo({
      store: localStorage,
      go: history.push,
    }),
  ],
});

window.addEventListener("pagehide", (event) => {
  if (!event.persisted) stop.abort(abortReasons.closed);
});

import.meta.hot?.dispose(async () => {
  stop.abort(abortReasons.closed);
  await app.closed;
});

const router = createRouter({
  routeTree,
  history,
  context: { scope: app },
  scrollRestoration: true,
  // A link fetches its route's code and loader on hover or focus, before the click (TanStack's default advice).
  defaultPreload: "intent",
  defaultErrorComponent: TinkerError,
  defaultNotFoundComponent: TinkerNotFound,
  Wrap: ({ children }) => <ScopeProvider scope={app}>{children}</ScopeProvider>,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("app")!).render(<RouterProvider router={router} />);

// The next open comes from the service worker's cache (cmds/public/sw.js). It registers after the load, so it
// takes nothing from the start.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js"));
}
