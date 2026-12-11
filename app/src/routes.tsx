import { createRootRouteWithContext, createRoute, Outlet } from "@tanstack/react-router";
import type { Scope } from "@tinkered/core";

import { baseVersion } from "~/components/health";

import { board } from "@/board";
import { BoardScreen } from "@/board/board-screen";
import { Frame } from "@/shell/frame";
import { Soon } from "@/shell/soon";

// Every place sits in the frame: the Rail (the bottom bar on a phone), the ⌘K palette and the toasts.
const root = createRootRouteWithContext<{ scope: Scope.Starting }>()({
  component: () => (
    <Frame>
      <Outlet />
    </Frame>
  ),
});

// Missions: the route asks the server for the board once, as the page loads.
const index = createRoute({
  getParentRoute: () => root,
  path: "/",
  loader: ({ context, abortController }) =>
    context.scope.run(board.api["board.read"], { input: {}, signal: abortController.signal }),
  // The screen lives in its own module, so Fast Refresh swaps it in place.
  component: () => <BoardScreen board={index.useLoaderData()} />,
});

const asks = createRoute({
  getParentRoute: () => root,
  path: "/asks",
  component: () => <Soon title="Asks" leg="asks" />,
});

const agents = createRoute({
  getParentRoute: () => root,
  path: "/agents",
  component: () => <Soon title="Agents" leg="paseo-backend" />,
});

const settings = createRoute({
  getParentRoute: () => root,
  path: "/settings",
  component: () => <Soon title="Settings" leg="paseo-backend" />,
});

const tinker = createRoute({
  getParentRoute: () => root,
  path: "/tinker",
  component: () => (
    <div className="p-6">
      <h1>Tinker base</h1>
      <p>tinker-app {baseVersion}</p>
    </div>
  ),
});

export const routeTree = root.addChildren([index, asks, agents, settings, tinker]);
