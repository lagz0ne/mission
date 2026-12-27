import { operation } from "@tinkered/core";

const read = (raw: string | null): unknown => { try { return JSON.parse(raw ?? ""); } catch { return null; } };
const rows = (v: unknown): [string, any][] => (v !== null && typeof v === "object" ? Object.entries(v) : []);

/** What the controller found (server/tools-came.ts), by agent id: the lead and the doers of project/slug that work without their Mission
 *  tools, a line each. tokens: the files of the credentials for home (leads, doers). A retire takes those away at once and the controller's file
 *  is up to a minute older, so only an agent that still holds one has a line. A damaged file or entry is none. */
export const toolsMissing = operation({
  label: "tools.missing",
  run: (_, { input }: { input: { raw: string | null; tokens: (string | null)[]; key: string } }): string[] => {
    const mine = rows(read(input.raw)).filter(([, x]) => x?.mission === input.key && typeof x.provider === "string");
    if (mine.length === 0) return [];
    const now = new Set(input.tokens.flatMap((raw) => rows((read(raw) as { leads?: unknown } | null)?.leads).filter(([, x]) => x?.mission === input.key).map(([, x]) => x.agentId)));
    return mine.filter(([id]) => now.has(id))
      .map(([id, x]) => `The Mission tools of ${x.role === "doer" ? "doer " + id.slice(0, 7) : "the lead"} did not come after its change to ${x.provider}. Reload the agent in Paseo when no turn of it runs.`);
  },
});
