import { createRootRouteWithContext, createRoute, Outlet } from "@tanstack/react-router";
import type { Scope } from "@tinkered/core";

import { baseVersion } from "~/components/health";

import { board } from "@/board";
import { BoardScreen } from "@/board/board-screen";
import { TooltipProvider } from "@/components/ui/tooltip";

const root = createRootRouteWithContext<{ scope: Scope.Starting }>()({
  component: () => (
    <TooltipProvider>
      <Outlet />
    </TooltipProvider>
  ),
});

// The Board: the route asks the server for the board once, as the page loads.
const index = createRoute({
  getParentRoute: () => root,
  path: "/",
  loader: ({ context, abortController }) =>
    context.scope.run(board.api["board.read"], { input: {}, signal: abortController.signal }),
  // The screen lives in its own module, so Fast Refresh swaps it in place.
  component: () => <BoardScreen board={index.useLoaderData()} />,
});

const tinker = createRoute({
  getParentRoute: () => root,
  path: "/tinker",
  component: () => (
    <main>
      <h1>Tinker base</h1>
      <p>tinker-app {baseVersion}</p>
    </main>
  ),
});

export const routeTree = root.addChildren([index, tinker]);
