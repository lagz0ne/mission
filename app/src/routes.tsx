import { createRootRouteWithContext, createRoute, Outlet } from "@tanstack/react-router";
import type { Scope } from "@tinkered/core";
import { lazy } from "react";

import { baseVersion } from "~/components/health";

import { board } from "@/board";
import { BoardScreen } from "@/board/board-screen";
import { paseo } from "@/paseo";
import { Frame } from "@/shell/frame";
import { Soon } from "@/shell/soon";

// Settings and plugin screens are not start code: each loads with its route.
const SettingsScreen = lazy(() =>
  import("@/paseo/screens").then((m) => ({ default: m.SettingsScreen })),
);

const PluginSettingsScreen = lazy(() =>
  import("@/paseo/screens").then((m) => ({ default: m.PluginSettingsScreen })),
);

const PluginScreen = lazy(() =>
  import("@/paseo/screens").then((m) => ({ default: m.PluginScreen })),
);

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

// Settings: each visit reads the daemon's plugins again. The page shows at once; the list fills in.
const settings = createRoute({
  getParentRoute: () => root,
  path: "/settings",
  loader: ({ context }) => {
    void context.scope.run(paseo.sync, {}).catch(() => undefined);
  },
  component: () => <SettingsScreen />,
});

const pluginSettings = createRoute({
  getParentRoute: () => root,
  path: "/settings/plugins/$plugin/$screen",
  component: () => <PluginSettingsScreen {...pluginSettings.useParams()} />,
});

// A plugin's screen; its params are the search, as strings.
const pluginScreen = createRoute({
  getParentRoute: () => root,
  path: "/plugins/$plugin/$screen",
  validateSearch: (search: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(search).map(([key, value]) => [key, String(value)])),
  component: () => <PluginScreen {...pluginScreen.useParams()} params={pluginScreen.useSearch()} />,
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

export const routeTree = root.addChildren([
  index,
  asks,
  agents,
  settings,
  pluginSettings,
  pluginScreen,
  tinker,
]);
