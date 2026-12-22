import { createBrowserHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { ws } from "@tinkered/bun/client";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { createRoot } from "react-dom/client";

import { TinkerNotFound } from "~/base/fallbacks";
import { abortReasons } from "~/components/errors";
import { telemetry } from "~/components/telemetry";

import { board } from "@/board";
import { menus } from "@/board/order";
import { inspect } from "@/inspect";
import { inspectBook } from "@/inspect/book";
import { inspectErrors } from "@/inspect/errors";
import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import { push } from "@/push";
import { routeTree } from "@/routes";

import "@/style.css";
import { shell } from "@/shell";
import { connection, linkNoteEvent, socketEvent, workerProbe } from "@/shell/connection";
import { stale } from "@/shell/stale";
import { AppError } from "@/shell/stale-error";
import { lastChatKey } from "@/shell/state";
import { link, wake } from "@/shell/wake";
import { terms } from "@/terms/contract";

import { offlineSocket, pageBuild } from "./offline-socket";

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

// The heartbeat observes the same socket that carries the app’s calls and watches.
const wire: { current?: WebSocket; generation: number; dialedHidden?: boolean } = { generation: 0 };

const handshakes = new EventTarget();

const app = createScope({
  signal: stop.signal,
  capsules: [
    // First, so it sees every write: the scope's cells for an inspection from the server (src/inspect).
    inspectBook,
    // The tab's errors from the start, for the server's `errors` ask (src/inspect/errors.ts).
    inspectErrors,
    telemetry.browser({ service: "mission-browser", console }),
    offlineSocket({ link: { events: handshakes } }),
    ws.client({
      url: `${location.origin.replace(/^http/, "ws")}/rpc`,
      socket: (url) => {
        const socket = new WebSocket(url);
        let opened = false;
        // the tab's link record (src/shell/connection.ts, linkNoteEvent): each dial, its open and its close, timed
        const began = Date.now();
        const dial = `dial ${document.visibilityState === "hidden" ? "hidden" : "shown"}`;
        window.dispatchEvent(new CustomEvent(linkNoteEvent, { detail: dial }));
        // the socket in use is not open yet (src/shell/connection.ts, socketEvent)
        window.dispatchEvent(new CustomEvent(socketEvent, { detail: false }));

        socket.addEventListener("open", () => {
          opened = true;
          const open = `socket open +${Date.now() - began} ms`;
          window.dispatchEvent(new CustomEvent(linkNoteEvent, { detail: open }));
          if (wire.current !== socket) return;

          handshakes.dispatchEvent(new Event("open"));
          window.dispatchEvent(new CustomEvent(socketEvent, { detail: true }));
        });
        socket.addEventListener("close", (event) => {
          const how = `${event.code}${event.reason ? ` ${event.reason}` : ""}`;
          const shut = `socket closed ${how} +${Date.now() - began} ms${opened ? "" : ", never open"}`;
          window.dispatchEvent(new CustomEvent(linkNoteEvent, { detail: shut }));
          if (wire.current !== socket) return;

          window.dispatchEvent(new CustomEvent(socketEvent, { detail: false }));
          if (!opened) handshakes.dispatchEvent(new Event("failed"));
        });

        wire.current = socket;
        wire.generation += 1;
        // a dial made while the page is hidden: a phone can freeze it half open (src/shell/wake.ts, unfreeze)
        wire.dialedHidden = document.visibilityState === "hidden";
        return wire.current;
      },
    }),
    // The board: the missions, live from the server, which follows the ledgers; one mission in full.
    board.live({
      read: ws.client,
      initial: first.missions
        ? { missions: [{ read: "where", part: {}, members: first.missions }] }
        : {},
    }),
    board.api({ remote: ws.client }),
    // The missions menu's order, live from the server, which keeps it; a move sets it there (src/board/order.ts). From
    // the first data too, so the menu draws its rows in their places before the socket opens, also from the worker's
    // shell offline: else they drew newest first and moved when the order came in (the sweep, run 28: 0.018).
    menus.live({ read: ws.client, initial: first.order ? { order: first.order } : {} }),
    menus.api({ remote: ws.client }),
    // The frame: the project shown, the theme and the last chat.
    shell({ store: localStorage }),
    // Paseo through the server: its agents live, and its calls.
    bridge.live({
      read: ws.client,
      initial: {
        ...(first.agents
          ? { agents: [{ read: "where", part: {}, members: first.agents }], reach: first.reach }
          : {}),
        // the leads on linked hosts: a far lead's mission opens on its chat on its first frame (src/paseo/far-homes.ts)
        ...(first.farLeads
          ? { farLeads: [{ read: "where", part: {}, members: first.farLeads }] }
          : {}),
        // and their doers: a far pair opens on its two chats on its first frame
        ...(first.farDoers
          ? { farDoers: [{ read: "where", part: {}, members: first.farDoers }] }
          : {}),
        // each linked host's reach too: a far mission whose host is on does not read "not known" till the socket opens
        ...(first.farReach ? { farReach: first.farReach } : {}),
        // the workspaces too: a brief draws its workspace over its road on its first frame (src/paseo/spaces.ts)
        ...(first.workspaces
          ? { workspaces: [{ read: "where", part: {}, members: first.workspaces }] }
          : {}),
      },
    }),
    bridge.api({ remote: ws.client }),
    // The terminals' owners, live from the server, which follows their file (src/terms).
    terms.live({ read: ws.client }),
    terms.api({ remote: ws.client }),
    // The link to Mission, for the frame's connection bar: the browser's online and offline events, the live data's
    // faults and Paseo's reach; while the link stays down, the worker says how the page answers (src/shell/connection.ts).
    workerProbe(),
    connection({ probe: workerProbe.ask }),
    // A wake check may reset a silent socket. Its deadline accounts for traffic on that same socket.
    link.api({ remote: ws.client }),
    wake({ drop: ws.client.reset, socket: wire }),
    // Push: the server's key, and this device kept or dropped.
    push.api({ remote: ws.client }),
    // Inspection: the server's asks to this tab, and its answers (src/inspect/tab.ts, loaded after the start).
    inspect.live({ read: ws.client }),
    inspect.api({ remote: ws.client }),
    // The build the server serves: another than this page's, and the frame offers the update (src/shell/build.ts).
    pageBuild,
    // A file of an older build is gone after a deploy: the worker takes the new page, then the tab reloads on it, once
    // per build (src/shell/stale.ts; Vite's advice for `vite:preloadError`).
    stale({
      page: window,
      store: sessionStorage,
      tab: location,
      online: navigator,
      workers: navigator.serviceWorker ?? null,
    }),
    // Paseo: its chats and its plugins, through the server.
    paseo({
      store: localStorage,
      go: history.push,
      seed: first.chat ?? null,
    }),
  ],
});

// The keyboard: Chrome and Firefox shrink the layout as it comes up (interactive-widget in index.html); Safari keeps the
// layout and lays the keyboard over it. So the frame takes the height a person sees (--app-h, src/shell/frame.tsx):
// the chat's box sits on the keyboard and grows up, its buttons in sight. Not while zoomed in: that is not a keyboard.
const view = window.visualViewport;

if (view) {
  document.documentElement.style.setProperty("--app-h", `${view.height}px`);

  view.addEventListener("resize", () => {
    if (Math.abs(view.scale - 1) > 0.01) return;

    document.documentElement.style.setProperty("--app-h", `${view.height}px`);
    if (view.offsetTop > 0) window.scrollTo(0, 0);
  });
}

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
  defaultErrorComponent: AppError,
  defaultNotFoundComponent: TinkerNotFound,
  Wrap: ({ children }) => <ScopeProvider scope={app}>{children}</ScopeProvider>,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("app")!).render(<RouterProvider router={router} />);

// The chat screens' code loads a second after the first screen, so the first switch to a chat waits for
// no file. Once; it runs nothing. Then the tab starts to answer the server's inspections.
window.addEventListener("load", () => {
  setTimeout(
    () =>
      void Promise.all([import("@/chats/mission-chat"), import("@/paseo/chat-screen")]).catch(
        () => undefined,
      ),
    1000,
  );
  // Prepare the Queue screen and its first snapshot off the startup path. Opening
  // Queue directly already starts a read; hidden tabs never start one here.
  setTimeout(() => {
    if (document.hidden || !navigator.onLine || location.pathname === "/queue") return;

    void Promise.all([app.ready, import("@/paseo/queue"), import("@/paseo/queue-screen")])
      .then(([scope, { warmQueue }]) => {
        return document.hidden || !navigator.onLine ? undefined : scope.run(warmQueue);
      })
      .catch(() => undefined);
  }, 1000);

  // Keep Accounts off the first screen's critical path. Its route and mount join this read.
  setTimeout(() => {
    if (document.hidden || !navigator.onLine || location.pathname === "/accounts") return;

    void Promise.all([app.ready, import("@/paseo/profiles"), import("@/paseo/profiles-screen")])
      .then(([scope, { readProfiles }]) => {
        if (document.hidden || !navigator.onLine) return;
        return scope.run(readProfiles, { input: { automatic: true } });
      })
      .catch(() => undefined);
  }, 1500);

  setTimeout(
    () =>
      void import("@/inspect/tab").then((tab) => app.resolve(tab.answerer)).catch(() => undefined),
    2000,
  );
});

// One mission to another crossfades the mission pane (shell.switchTypes, src/style.css); no other move has a view
// transition. The started scope answers each move at once, so the router gets it once the scope has started. A browser
// with no typed view transitions gets none: TanStack would run an untyped one on every move.
window.addEventListener("load", () => {
  if (!CSS.supports("selector(:active-view-transition-type(a))")) return;
  void app.ready
    .then((scope) =>
      router.update({
        ...router.options,
        defaultViewTransition: {
          types: ({ fromLocation, toLocation }) =>
            scope.run(shell.switchTypes, {
              input: { from: fromLocation?.pathname ?? "", to: toLocation.pathname },
            }),
        },
      }),
    )
    .catch(() => undefined);
});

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
