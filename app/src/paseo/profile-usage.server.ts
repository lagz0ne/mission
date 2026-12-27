import { profileUsage } from "@repo/server/profile-usage.ts";
import type { PortUsage } from "@repo/src/mission/types.ts";
import { resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { Lead } from "./accounts.server";
import { link } from "./bridge.server";

const details = z.object({
  planLabel: z.nullish(z.string()),
  windows: z._default(
    z.array(
      z.object({
        id: z.catch(z.string(), ""),
        label: z.catch(z.string(), ""),
        usedPct: z.catch(z.nullable(z.number()), null),
        resetsAt: z.catch(z.string(), ""),
      }),
    ),
    [],
  ),
});

const listed = z.object({
  providers: z.array(
    z.extend(details, {
      providerId: z.string(),
      status: z.string(),
      error: z.nullish(z.string()),
    }),
  ),
});

const reports = z.object({ reports: z.array(z.object({ sourceId: z.string(), report: details })) });

const settings = z.object({
  config: z.object({
    providers: z.optional(
      z.record(
        z.string(),
        z.object({
          extends: z.optional(z.string()),
          enabled: z.optional(z.boolean()),
        }),
      ),
    ),
  }),
});

export type Source = Pick<Lead, "id" | "status" | "provider" | "updatedAt" | "usageScopeKey">;

type Providers = NonNullable<z.infer<typeof settings>["config"]["providers"]>;

type Reading = Omit<PortUsage, "windows"> & {
  plan: string;
  windows: z.infer<typeof details>["windows"];
};

/** Share a question, including a failed one, for a minute on this server only. The command
 * decides whose reading it is. Keep the display labels only from that same report. */
export const usageReader = resource({
  label: "accounts.usageReader",
  depends: { link },
  factory: async ({ link }, { clock }) => {
    const cache = new Map<
      string | undefined,
      { at: number; answer: Promise<Reading[] | null | undefined> }
    >();

    const read = async (
      server: string | undefined,
      agents: () => Promise<Source[]>,
      providers?: Providers,
    ) => {
      const call = (method: string, ...args: unknown[]) => link.call(method, args, server);
      const list = listed.safeParse(await call("listProviderUsage"));
      if (!list.success) return null;

      const rows = list.data.providers.map((one) => ({
        id: one.providerId,
        status: one.status,
        error: one.error ?? "",
        windows: one.windows,
        planLabel: one.planLabel,
      }));

      const labels = new Map<string, z.infer<typeof details>>();
      const profiles = new Map<string, string>();
      const client = {
        getDaemonConfig: async () =>
          providers ? { config: { providers } } : settings.parse(await call("getDaemonConfig")),
        listAgentQueue: (id: string) => call("listAgentQueue", id),
        fetchAgent: (id: string) => call("fetchAgent", id),
        listUsageReports: async (ask: { agentId: string }) => {
          const answer = await call("listUsageReports", ask);
          const id = profiles.get(ask.agentId);
          const found = reports.safeParse(answer).data?.reports;
          if (id && found?.length === 1 && found[0]) labels.set(id, found[0].report);
          return answer;
        },
      };

      const own = await profileUsage(client, rows, {
        agents: async () => {
          const all = await agents();
          for (const a of all) profiles.set(a.id, a.provider);
          return all.map((a) => ({
            ...a,
            status: a.status ?? "",
            updatedAt: a.updatedAt ?? undefined,
            usageScopeKey: a.usageScopeKey ?? undefined,
          }));
        },
      });

      return own.map((row): Reading => {
        const from = labels.get(row.id) ?? rows.find((one) => one === row);
        return {
          ...row,
          plan: from?.planLabel ?? "",
          windows: row.windows.map((w) => ({
            ...w,
            label: from?.windows.find((v) => v.id === w.id)?.label || w.id,
          })),
        };
      });
    };

    return (key: string | undefined, agents: () => Promise<Source[]>, providers?: Providers) => {
      const now = clock.currentTimeMillis();
      for (const [id, past] of cache) {
        if (now - past.at >= 60_000) cache.delete(id);
      }

      const last = cache.get(key);
      if (last) return last.answer;

      const entry = { at: Infinity, answer: read(key, agents, providers).catch(() => undefined) };
      cache.set(key, entry);
      return entry.answer.finally(() => {
        entry.at = now;
      });
    };
  },
});
