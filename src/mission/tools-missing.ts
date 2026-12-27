import { operation } from "@tinkered/core";

/** What the controller found (server/tools-came.ts), by agent id: the lead and the doers of project/slug that work without their Mission
 *  tools, a line each. A damaged file or entry is none. */
export const toolsMissing = operation({
  label: "tools.missing",
  run: (_, { input }: { input: { raw: string | null; key: string } }): string[] => {
    let all: unknown;
    try { all = JSON.parse(input.raw ?? ""); } catch { return []; }
    if (all === null || typeof all !== "object") return [];
    return Object.entries(all).filter(([, x]) => x?.mission === input.key && typeof x.provider === "string")
      .map(([id, x]) => `The Mission tools of ${x.role === "doer" ? "doer " + id.slice(0, 7) : "the lead"} did not come after its change to ${x.provider}. Reload the agent in Paseo when no turn of it runs.`);
  },
});
