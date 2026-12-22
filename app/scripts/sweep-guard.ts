import { z } from "zod";

// The sweep's hold on Generative UI reads (scripts/sweep.ts): no side effects, so a test can load it.

/** JSON read, or undefined when it is not JSON. */
const json = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

// Generative UI loads data, images and project diffs by itself when a chat opens. Keep them all local to the sweep:
// load_data may create a storage directory, load_image reads the agent's files, and project_changes,
// project_patches and project_commits (a Commits() card) run git in the user's checkout. A read routed to a linked host names its `server`.
const genuiWidget = z.strictObject({
  method: z.literal("invokePluginRpc"),
  args: z.tuple([
    z.literal("genui"),
    z.enum([
      "genui.load_data",
      "genui.load_image",
      "genui.project_changes",
      "genui.project_patches",
      "genui.project_commits",
    ]),
    z.looseObject({ agentId: z.string().min(1) }),
  ]),
  server: z.optional(z.string()),
});

/** The GenUI read a daemon call's input (its JSON text) makes, held and never forwarded; "" for any other call. */
export const widgetRead = (text: string) => {
  const widget = genuiWidget.safeParse(json(text));
  return widget.success ? widget.data.args[1] : "";
};
