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
  account: z.nullish(z.object({ label: z.nullish(z.string()) })),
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
    type Answer = Awaited<ReturnType<typeof read>> | undefined;
    const cache = new Map<
      string | undefined,
      { until: number; chat: Promise<Answer>; rolling: Promise<Answer> }
    >();
    const keyOf = (server?: string) => (server === link.localId?.() ? undefined : server);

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

      if (!rows.length) return { show: async () => [], dates: undefined };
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
          server: keyOf(server),
        });
      };

      const entries = new Map<string, z.infer<typeof report>[]>();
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
            if (found) entries.set(id, [found]);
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

      // A single profile needs a report only for a sign-in date or a verified
      // chat owner. Share that lookup without holding up the command's list.
      const legacy = own.filter((row) => rows.some((one) => one === row));
      const dated = async () => {
        const answer = await call("listUsageReports", {}).catch(() => null);
        const all = reports.safeParse(answer).data?.reports ?? [];
        for (const row of legacy) {
          entries.set(
            row.id,
            all.filter((one) => one.sourceId === row.id),
          );
        }
      };
      const undated = legacy.filter(({ id }) => verdict(id)?.changedAt === undefined);
      const dates = undated.length === legacy.length ? undefined : dated();
      let pending = dates;
      const waitForOwner = async () => {
        if (!dates && !legacy.some(({ id }) => verdict(id)?.email)) return;
        pending ??= dated();
        const stop = new AbortController();
        try {
          await Promise.race([pending, clock.sleep(1000, stop.signal)]);
        } finally {
          stop.abort();
        }
      };

      // Only chat may disambiguate reports by the owner known at display time.
      const unique = (id: string, owner?: string) => {
        const all = entries.get(id) ?? [];
        const matches = owner
          ? all.filter(
              (one) => one.account?.label?.trim().toLowerCase() === owner.trim().toLowerCase(),
            )
          : all;
        return matches.length === 1 ? matches[0] : undefined;
      };

      const readingOf = (row: PortUsage): Reading => {
        // An owner lookup started later cannot date a cached list for Rolling.
        const found = undated.includes(row) ? undefined : unique(row.id);
        const entry = found?.report.status === row.status ? found : undefined;
        const from = rows.find((one) => one === row) ?? entry?.report;
        return {
          id: row.id,
          status: row.status,
          error: row.error,
          successfulAt: successful(entry),
          plan: from?.planLabel ?? "",
          windows: row.windows.map((w) => ({
            ...w,
            label: from?.windows.find((v) => v.id === w.id)?.label || w.id,
          })),
        };
      };

      // Only the display checks ownership. Rolling still uses the command's reading.
      const verified = (id: string, owner: string): Reading | undefined => {
        const entry = unique(id, owner);
        if (entry?.report.status !== "available") return;
        const { status, windows, planLabel } = entry.report;
        return {
          id,
          status,
          error: "",
          windows,
          plan: planLabel ?? "",
          successfulAt: successful(entry),
        };
      };

      // A sign-in or refusal can land while the answer is in flight or cached.
      const show = async (display: boolean) => {
        if (display) await waitForOwner();
        return own.map(readingOf).flatMap((reading) => {
          const check = verdict(reading.id);
          if (!check) return [reading];

          const row = display && check.email ? verified(reading.id, check.email) : reading;
          if (!row) return [];
          if (!check.ok && row.status === "available") return [];
          const fresh = () =>
            check.changedAt === undefined || Date.parse(row.successfulAt ?? "") > check.changedAt;
          return fresh() ? [row] : [];
        });
      };
      return { show, dates };
    };

    const active = () => {
      const now = clock.currentTimeMillis();
      for (const [id, past] of cache) {
        if (now >= past.until) cache.delete(id);
      }
      return cache;
    };

    const ask = (
      server: string | undefined,
      agents: () => Promise<Source[]>,
      providers?: Providers,
      fresh?: boolean,
    ) => {
      const now = clock.currentTimeMillis();
      const key = keyOf(server);
      const last = active().get(key);
      if (!fresh && last) return last;

      // Bound both the caller's wait and the shared entry. A late answer
      // can only touch its own entry, never a replacement.
      const stop = new AbortController();
      const late = clock.sleep(30_000, stop.signal).then(() => undefined);
      const query = read(server, agents, providers).catch(() => undefined);
      const dated = query.then(async (answer) => {
        await answer?.dates;
        if (!stop.signal.aborted) entry.until = now + 60_000;
        return answer;
      });
      const entry = {
        until: now + 30_000,
        chat: Promise.race([query, late]),
        rolling: Promise.race([dated, late]).finally(() => stop.abort()),
      };
      cache.set(key, entry);
      return entry;
    };

    return {
      active: () => [...active().keys()],
      drop: (server?: string) => cache.delete(keyOf(server)),
      read: async (
        server: string | undefined,
        agents: () => Promise<Source[]>,
        options: { providers?: Providers; fresh?: boolean; display?: boolean },
      ) => {
        const entry = ask(server, agents, options.providers, options.fresh);
        const answer = await (options.display ? entry.chat : entry.rolling);
        return answer ? answer.show(!!options.display) : answer;
      },
    };
  },
});
