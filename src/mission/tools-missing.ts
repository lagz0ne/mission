import { operation } from "@tinkered/core";

/** What the controller found (server/tools-came.ts), by project/slug: a lead that works without its Mission tools. A damaged entry is none. */
export const toolsMissing = operation({
  label: "tools.missing",
  run: (_, { input }: { input: { raw: string | null; key: string } }): string => {
    if (!input.raw) return "";
    let provider: unknown;
    try { provider = JSON.parse(input.raw)?.[input.key]?.provider; } catch { return ""; }
    return typeof provider !== "string" ? "" : `The lead's Mission tools did not come after its change to ${provider}. Reload the agent in Paseo when no turn of it runs.`;
  },
});
