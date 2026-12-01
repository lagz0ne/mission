// The entry of the plugin for Paseo. All of it is in server/plugin.ts.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { startPlugin } from "./server/plugin.ts";

export default function contribute(server: PluginServerContext) {
  return startPlugin(server, process.env);
}
