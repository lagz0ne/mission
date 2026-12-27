import { profileUsage } from "@repo/server/profile-usage.ts";
import { rootOf } from "@repo/shared/provider-mode.ts";
import type { PortUsage } from "@repo/src/mission/types.ts";
import { resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { Lead } from "./accounts.server";
import { link } from "./bridge.server";
import { loginChecks } from "./profile-cli.server";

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

const report = z.object({
  sourceId: z.string(),
  fetchedAt: z.optional(z.string()),
  successfulAt: z.optional(z.string()),
  refreshDeferred: z.optional(z.object({})),
  report: z.extend(details, { status: z.string(), observedAt: z.optional(z.string()) }),
  lastSuccessful: z.optional(
    z.object({ fetchedAt: z.string(), report: z.object({ observedAt: z.optional(z.string()) }) }),
  ),
});

const reports = z.object({ reports: z.array(report) });

const settings = z.object({
  config: z.object({
    providers: z.optional(
      z.record(
        z.string(),
        z.object({
          extends: z.optional(z.string()),
          enabled: z.optional(z.boolean()),
          env: z.optional(
            z.object({
              CLAUDE_CONFIG_DIR: z.optional(z.string()),
              CODEX_HOME: z.optional(z.string()),
            }),
          ),
        }),
      ),
    ),
  }),
});

export type Source = Pick<Lead, "id" | "status" | "provider" | "updatedAt" | "usageScopeKey">;

export type Providers = NonNullable<z.infer<typeof settings>["config"]["providers"]>;

type Reading = Omit<PortUsage, "windows"> & {
  plan: string;
  successfulAt?: string;
  windows: z.infer<typeof details>["windows"];
};

/** fetchedAt dates an attempt. A deferred refresh still shows a previous reading. */
export const usageTime = resource({
  label: "accounts.usageTime",
  factory: () => ({
    available(
      entry: {
        report: { observedAt?: string };
        successfulAt?: string;
        refreshDeferred?: unknown;
        fetchedAt?: string;
      },
      measured = true,
    ) {
      const observed = measured ? entry.report.observedAt : undefined;
      return (
        observed ?? entry.successfulAt ?? (entry.refreshDeferred ? undefined : entry.fetchedAt)
      );
    },
    previous(last: { report: { observedAt?: string }; fetchedAt: string }, measured = true) {
      return measured ? (last.report.observedAt ?? last.fetchedAt) : last.fetchedAt;
    },
  }),
});

/** Share a question, including a failed one, for a minute on this server only. The command
 * decides whose reading it is. Keep the display labels only from that same report. */
export const usageReader = resource({
  label: "accounts.usageReader",
  depends: { link, loginChecks, usageTime },
  factory: async ({ link, loginChecks, usageTime }, { clock }) => {
    const cache = new Map<
      string | undefined,
      { at: number; answer: Promise<(() => Reading[]) | null | undefined> }
    >();

    const successful = (entry?: z.infer<typeof report>) => {
      if (!entry) return;
      if (entry.report.status === "available") return usageTime.available(entry);
      return entry.lastSuccessful ? usageTime.previous(entry.lastSuccessful) : undefined;
    };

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

      if (!rows.length) return () => [];
      const sets =
        providers ?? settings.parse(await call("getDaemonConfig")).config.providers ?? {};
      const bases = Object.fromEntries(
        Object.entries(sets).map(([id, p]) => [id, p.extends ?? id]),
      );
      const verdict = (id: string) => {
        const base = rootOf(id, bases);
        const env = sets[id]?.env;
        const folder = base === "claude" ? env?.CLAUDE_CONFIG_DIR : env?.CODEX_HOME;
        return loginChecks.get({
          id,
          base,
          folder,
          server: server === link.localId?.() ? undefined : server,
        });
      };

      const entries = new Map<string, z.infer<typeof report>>();
      const profiles = new Map<string, string>();
      const client = {
        getDaemonConfig: async () => ({ config: { providers: sets } }),
        listAgentQueue: (id: string) => call("listAgentQueue", id),
        fetchAgent: (id: string) => call("fetchAgent", id),
        listUsageReports: async (ask: { agentId: string }) => {
          const answer = await call("listUsageReports", ask);
          const id = profiles.get(ask.agentId);
          if (id) {
            const found = reports
              .safeParse(answer)
              .data?.reports.find((one) => one.sourceId === rootOf(id, bases));
            if (found) entries.set(id, found);
          }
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

      // The legacy list dates the whole batch, never the successful reading. After
      // a login change a single-profile tool also needs its own dated report.
      const legacy = own.filter(
        (row) => rows.some((one) => one === row) && verdict(row.id)?.changedAt !== undefined,
      );
      const dated = async () => {
        if (!legacy.length) return;
        const answer = await call("listUsageReports", {}).catch(() => null);
        const all = reports.safeParse(answer).data?.reports ?? [];
        for (const row of legacy) {
          const matches = all.filter((one) => one.sourceId === row.id);
          if (matches.length === 1 && matches[0]?.report.status === row.status) {
            entries.set(row.id, matches[0]);
          }
        }
      };
      await dated();

      const readings = own.map((row): Reading => {
        const entry = entries.get(row.id);
        const from = entry?.report ?? rows.find((one) => one === row);
        const windows = entry?.report.status === "available" ? entry.report.windows : row.windows;
        return {
          id: row.id,
          status: row.status,
          error: row.error,
          successfulAt: successful(entry),
          plan: from?.planLabel ?? "",
          windows: windows.map((w) => ({
            ...w,
            label: from?.windows.find((v) => v.id === w.id)?.label || w.id,
          })),
        };
      });

      // A sign-in or refusal can land while the answer is in flight or cached.
      return () =>
        readings.filter((row) => {
          const check = verdict(row.id);
          if (!check) return true;
          if (!check.ok && row.status === "available") return false;
          return (
            check.changedAt === undefined || Date.parse(row.successfulAt ?? "") > check.changedAt
          );
        });
    };

    const ask = (
      key: string | undefined,
      agents: () => Promise<Source[]>,
      providers?: Providers,
    ) => {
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

    return async (...args: Parameters<typeof ask>) => {
      const answer = await ask(...args);
      return answer ? answer() : answer;
    };
  },
});
