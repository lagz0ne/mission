import { z } from "zod/mini";

export const brokerMetadata = { "mission.internal": "broker" } as const;
const workspace = z.object({
  id: z.string(),
  background: z.optional(z.boolean()),
  metadata: z.nullish(z.object({ "mission.internal": z.optional(z.unknown()) })),
});

// Paseo keeps metadata on the workspace. Scratch and login terminals are background too.
// Only filter user-facing lists. The controller needs the raw list to clean up old brokers.
export function terminalVisibility(
  fetch: (id: string, server?: string) => Promise<unknown>,
  now: () => number,
) {
  const cache = new Map<string, { hidden: boolean; until: number }>();
  const hidden = async (id: string, server?: string) => {
    const key = JSON.stringify([server, id]);
    const last = cache.get(key);
    if (last && last.until > now()) return last.hidden;
    try {
      const read = workspace.safeParse(await fetch(id, server));
      if (read.success && read.data.id === id) {
        const hide = read.data.background === true &&
          read.data.metadata?.["mission.internal"] === brokerMetadata["mission.internal"];
        if (cache.size >= 1024) cache.delete(cache.keys().next().value ?? "");
        cache.set(key, { hidden: hide, until: now() + 60_000 });
        return hide;
      }
    } catch {
      // A host may still list terminals during a workspace lookup outage.
    }
    return last?.hidden ?? false;
  };
  return async <T extends { workspaceId?: string | null }>(rows: readonly T[], server?: string) => {
    const ids = new Set(rows.flatMap((row) => row.workspaceId ? [row.workspaceId] : []));
    const skip = new Set<string>();
    await Promise.all(Array.from(ids, async (id) => {
      if (await hidden(id, server)) skip.add(id);
    }));
    return rows.filter((row) => !row.workspaceId || !skip.has(row.workspaceId));
  };
}
