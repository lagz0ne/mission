// The client side of the plugin: one tab of a workspace, with the board and the road of each mission.
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { MissionPanel } from "./client/panel.tsx";

export default function contribute(client: PluginClientContext) {
  return client.addWorkspacePanel({ id: "mission", title: "Mission", icon: "Route", Component: MissionPanel });
}
