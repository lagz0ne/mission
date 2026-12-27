// The agents that work without their Mission tools: the controller writes them (server/tools-came.ts), mission road shows them
// (src/mission/ledger-cmds.ts).

/** beside the ledgers: Missing by agent id */
export const MISSING_FILE = ".tools-missing.json";
/** a mission can have its lead and doers in it */
export interface Missing { mission: string; role: "lead" | "doer"; host: string; provider: string; since: number }

const read = (raw: string | null): unknown => { try { return JSON.parse(raw ?? ""); } catch { return null; } };
const at = (v: unknown, k: string): unknown => (v !== null && typeof v === "object" ? Reflect.get(v, k) : undefined);
const rows = (v: unknown): [string, unknown][] => (v !== null && typeof v === "object" ? Object.entries(v) : []);

/** A line for each agent of the mission in the file. tokens: the files of the credentials for home (leads, doers). A retire takes those away
 *  at once and the controller's file is up to a minute older, so only an agent that still holds one has a line. A damaged file or entry is none. */
export function missingLines(raw: string | null, tokens: readonly (string | null)[], key: string): string[] {
  const now = new Set(tokens.flatMap((x) => rows(at(read(x), "leads"))).map(([, x]) => (at(x, "mission") === key ? at(x, "agentId") : undefined)));
  return rows(read(raw)).flatMap(([id, x]) => {
    const to = at(x, "provider");
    if (at(x, "mission") !== key || typeof to !== "string" || !now.has(id)) return [];
    return [`The Mission tools of ${at(x, "role") === "doer" ? "doer " + id.slice(0, 7) : "the lead"} did not come after its change to ${to}. Reload the agent in Paseo when no turn of it runs.`];
  });
}
