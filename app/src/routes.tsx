import { createRootRouteWithContext, createRoute, Outlet } from "@tanstack/react-router";
import type { Scope } from "@tinkered/core";
import { lazy } from "react";

import { baseVersion } from "~/components/health";

import { board } from "@/board";
import { BoardScreen } from "@/board/board-screen";
import { paseo } from "@/paseo";
import { Frame } from "@/shell/frame";

// Settings, plugin, agent and not-yet-built screens are not start code: each loads with its route.
const SettingsScreen = lazy(() =>
  import("@/paseo/screens").then((m) => ({ default: m.SettingsScreen })),
);

const PluginSettingsScreen = lazy(() =>
  import("@/paseo/screens").then((m) => ({ default: m.PluginSettingsScreen })),
);

const AgentsScreen = lazy(() =>
  import("@/paseo/chat-screen").then((m) => ({ default: m.AgentsScreen })),
);

const ChatScreen = lazy(() =>
  import("@/paseo/chat-screen").then((m) => ({ default: m.ChatScreen })),
);

const AsksScreen = lazy(() =>
  import("@/board/asks-screen").then((m) => ({ default: m.AsksScreen })),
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

// Missions: the live board. The server writes it as the ledgers change; the screen reads it.
const index = createRoute({
  getParentRoute: () => root,
  path: "/",
  // Each mission's lead, from Paseo: not waited for, so the list shows from the ledgers first.
  loader: ({ context }) => {
    void context.scope.run(paseo.listAgents, {}).catch(() => undefined);
  },
  // `?m=<project>/<slug>` opens that mission in a sheet over the list.
  validateSearch: (search: Record<string, unknown>): { m?: string } =>
    typeof search.m === "string" ? { m: search.m } : {},
  // The screen lives in its own module, so Fast Refresh swaps it in place.
  component: () => <BoardScreen open={index.useSearch().m} />,
});

// Asks: what waits on the human, from the live board; each answer goes to the mission's lead.
const asks = createRoute({
  getParentRoute: () => root,
  path: "/asks",
  loader: ({ context }) => {
    void context.scope.run(paseo.listAgents, {}).catch(() => undefined);
  },
  component: () => <AsksScreen />,
});

// Agents: each visit reads the daemon's list again. The page shows at once; the list fills in.
const agents = createRoute({
  getParentRoute: () => root,
  path: "/agents",
  loader: ({ context }) => {
    void context.scope.run(paseo.listAgents, {}).catch(() => undefined);
  },
  component: () => <AgentsScreen />,
});

// One agent's chat: it follows the agent while it shows. The list gives its name.
const chat = createRoute({
  getParentRoute: () => root,
  path: "/agents/$agent",
  loader: ({ context }) => {
    void context.scope.run(paseo.listAgents, {}).catch(() => undefined);
  },
  component: () => <ChatScreen {...chat.useParams()} />,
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
  chat,
  settings,
  pluginSettings,
  pluginScreen,
  tinker,
]);
