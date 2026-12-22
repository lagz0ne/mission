import { widgetRead } from "@repo/app/scripts/sweep-guard";
import { expect, test } from "vite-plus/test";

// The sweep's guard (scripts/sweep.ts allowed, heldWidget): a GenUI read a chat makes by itself is held, counted by its
// name, never forwarded; any other plugin call is no widget read, so the sweep drops it (mission/bugee b-sweep-image).

const call = (name: string, input: object = { agentId: "a1" }, server?: string) =>
  JSON.stringify({
    method: "invokePluginRpc",
    args: ["genui", name, input],
    ...(server ? { server } : {}),
  });

test("GenUI's own reads are held by name, here and routed to a linked host", () => {
  for (const name of [
    "genui.load_data",
    "genui.load_image",
    "genui.project_changes",
    "genui.project_patches",
    "genui.project_commits",
  ]) {
    expect(widgetRead(call(name))).toBe(name);
    expect(widgetRead(call(name, { agentId: "a1", path: "x.png" }, "srv-b"))).toBe(name);
  }
});

test("any other plugin call is no widget read: the sweep drops it", () => {
  // a GenUI call that is no read of its own, and another plugin's call
  expect(widgetRead(call("genui.save_data"))).toBe("");
  expect(widgetRead(call("settings.preferences.read", {}))).toBe("");

  // a read's name from another plugin
  expect(
    widgetRead(
      JSON.stringify({
        method: "invokePluginRpc",
        args: ["other", "genui.load_image", { agentId: "a1" }],
      }),
    ),
  ).toBe("");

  // a read with no agent, one with a field the shape does not know, and text that is not JSON
  expect(widgetRead(call("genui.load_image", {}))).toBe("");
  expect(
    widgetRead(
      JSON.stringify({
        method: "invokePluginRpc",
        args: ["genui", "genui.load_image", { agentId: "a1" }],
        extra: 1,
      }),
    ),
  ).toBe("");
  expect(widgetRead("not json")).toBe("");
});
