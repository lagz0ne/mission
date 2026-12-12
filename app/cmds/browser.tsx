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
import { lastChatKey } from "@/shell/state";

/**
 * The first data the server put in the page (src/first.server.ts): each screen draws before the socket opens, and
 * the socket brings only the changes. None in dev.
 */
const first = JSON.parse(document.getElementById("first")?.textContent ?? "{}");

/** The tab's one root. A real page hide, or a hot swap of this module, closes it. */
const stop = new AbortController();

/** The tab's history, made before the scope: a plugin moves the tab with it, and the router reads it. */
const history = createBrowserHistory();

// The app opens on the last chat it showed (Duke, 2026-12-12). Only a fresh open of the home: Chats in the tab
// shows the list.
const lastChat = localStorage.getItem(lastChatKey);

if (location.pathname === "/" && location.search === "" && lastChat) {
  history.replace(lastChat);
}

const app = createScope({
  signal: stop.signal,
  capsules: [
    telemetry.browser({ service: "mission-browser", console }),
    ws.client({ url: `${location.origin.replace(/^http/, "ws")}/rpc` }),
    // The board: the missions, live from the server, which follows the ledgers; one mission in full.
    board.live({
      read: ws.client,
      initial: first.missions
        ? { missions: [{ read: "where", part: {}, members: first.missions }] }
        : {},
    }),
    board.api({ remote: ws.client }),
    // The frame: the project shown, the theme, the progress panel and the last chat.
    shell({ store: localStorage }),
    // Paseo through the server: its agents live, and its calls.
    bridge.live({
      read: ws.client,
      initial: first.agents
        ? { agents: [{ read: "where", part: {}, members: first.agents }], reach: first.reach }
        : {},
    }),
    bridge.api({ remote: ws.client }),
    // Paseo: its chats and its plugins, through the server.
    paseo({
      store: localStorage,
      go: history.push,
      seed: first.chat ?? null,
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

  // The worker found the session gone: the reload goes to the network, which sends it to the sign-in.
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data === "signed-out") {
      location.reload();
    }
  });
}
