import { resource } from "@tinkered/core";
import { z } from "zod/mini";

import { link } from "./bridge.server";
import type { Observed } from "./contract";
import { probes } from "./update-read.server";
import type { Roll } from "./updates";

const agent = z.object({
  id: z.string(),
  status: z.string(),
  pendingPermissions: z.array(z.unknown()),
  activeTurn: z.optional(z.unknown()),
  nextTurnPending: z.optional(z.boolean()),
  backgroundWork: z.nullish(z.object({ runningCount: z.number() })),
});

const page = z.object({
  entries: z.array(z.object({ agent })),
  pageInfo: z.object({
    nextCursor: z.nullable(z.string()),
    hasMore: z.boolean(),
    totalCount: z.optional(z.number()),
  }),
});

const queue = z.object({ items: z.array(z.unknown()), held: z.boolean() });

const operation = z.object({
  id: z.string().check(z.minLength(1)),
  status: z.enum(["running", "succeeded", "failed"]),
});

const reply = z.object({ provider: z.string(), error: z.null(), update: z.object({ operation }) });

const refreshed = z.object({ acknowledged: z.literal(true) });

const models = z.object({
  provider: z.string(),
  error: z.nullish(z.string()),
  models: z.array(z.object({ id: z.string().check(z.minLength(1)) })),
});

/** The server worker alone can call updateProvider. Never put it on the tab RPC allowlist. */
export const rollPort = resource({
  label: "updates.rollPort",
  depends: { link, probe: probes },
  factory: async ({ link, probe }, { clock, closing }) => {
    const self = {
      linked: async (home: string, server: string) => {
        if (server === home || server === link.besideId?.()) return false;
        const list = (await probe.directory()).data;
        if (list?.self?.serverId !== home) return false;
        return self.online(server, list.hosts);
      },
      online: async (
        server: string,
        hosts: { serverId: string | null; enabled: boolean; status: string }[],
      ) => {
        const matches = hosts.filter((h) => h.serverId === server);
        const target = matches[0];
        if (matches.length !== 1 || !target?.enabled || target.status !== "online") return false;
        return self.capable(server);
      },
      capable: async (server: string) => {
        const remote = (await probe.identity(server, server)).data?.features;
        return !!(
          remote?.providerInstallation &&
          remote.backgroundAgents &&
          remote.agentMessageQueue
        );
      },
      agents: async (server: string) => {
        const ids = new Set<string>();
        let cursor: string | null = null;
        const cursors = new Set<string>();
        const next = (info: z.infer<typeof page>["pageInfo"]) => {
          const token = info.nextCursor;
          if (info.hasMore !== !!token) throw Error("Incomplete list");
          if (token && cursors.has(token)) throw Error("Repeated page");
          if (token) cursors.add(token);

          if (!token && info.totalCount !== undefined && ids.size !== info.totalCount) {
            throw Error("Partial page");
          }
          return token;
        };
        const add = (one: z.infer<typeof agent>) => {
          if (ids.has(one.id)) throw Error("Duplicate agent");
          ids.add(one.id);
          return (
            ["idle", "error"].includes(one.status) &&
            !one.pendingPermissions.length &&
            !one.activeTurn &&
            !one.nextTurnPending &&
            !one.backgroundWork?.runningCount
          );
        };

        do {
          const ask = {
            filter: { includeBackground: true },
            page: { limit: 200, ...(cursor ? { cursor } : {}) },
          };
          const answer = page.parse(await link.call("fetchAgents", [ask], server));
          for (const { agent: one } of answer.entries) {
            if (!add(one)) return;
          }

          cursor = next(answer.pageInfo);
        } while (cursor);
        return ids;
      },
      idle: async (home: string, server: string): Promise<"unknown" | "busy" | "idle"> => {
        if (!(await self.linked(home, server))) return "unknown";
        const ids = await self.agents(server);
        if (!ids) return "busy";
        for (const id of ids) {
          if (closing.aborted) return "unknown";
          const { items } = queue.parse(await link.call("listAgentQueue", [id], server));
          if (items.length) return "busy";
        }
        return "idle";
      },
      localVersion: async (home: string, tool: Roll["tool"]) => {
        if (!(await probe.identity(undefined, home)).data) return;
        return (await probe.inspect(undefined, tool)).data?.version;
      },
      /** Check both installations again, and the release last. Only a link can update. */
      latest: async (home: string, row: Roll) => {
        const { tool, server } = row;
        if ((await self.localVersion(home, tool)) !== row.target) return;

        if (!(await self.installed(row))) return;
        return self.release(server, tool);
      },
      installed: async (row: Roll) => {
        const { tool, server } = row;
        const enabled = await probe.bases(server);
        if (!enabled.data?.has(tool)) return false;
        const installed = (await probe.inspect(server, tool)).data;
        return installed?.canUpdate && installed.version === row.previous;
      },
      release: async (server: string, tool: string) => {
        const check = (await probe.lookup(server, tool)).data;
        if (check?.status !== "available" || check.versions?.length !== 1) return "";
        return check.versions[0];
      },
      wait: async (row: Roll, id: string) => {
        const status = (value: Observed) => {
          const tool = row.tool;
          if (value.kind === "snapshot") {
            const snapshot = reply.safeParse(value.value).data;
            return snapshot?.provider === tool ? snapshot.update.operation : undefined;
          }
          if (
            value.kind !== "update" ||
            value.message.type !== "provider.installation.update.progress"
          ) {
            return;
          }
          const change = value.message.payload;
          return change.provider === tool ? operation.safeParse(change.operation).data : undefined;
        };

        const until = new AbortController();
        const signal = AbortSignal.any([closing, until.signal]);
        let release: (() => void) | undefined;
        try {
          const done = new Promise<boolean>((resolve) => {
            const receive = (value: Observed) => {
              const current = status(value);
              if (!current || current.id !== id) resolve(false);
              else if (current.status !== "running") resolve(current.status === "succeeded");
            };
            release = link.observe("observeProviderUpdates", [row.tool], receive, row.server);
          });
          return await Promise.race([done, clock.sleep(10 * 60000, signal).then(() => false)]);
        } finally {
          release?.();
          until.abort();
        }
      },
      update: async (row: Roll) => {
        closing.throwIfAborted();
        const answer = reply.parse(await link.call("updateProvider", [row.tool], row.server));
        if (answer.provider !== row.tool) return false;
        const { status, id } = answer.update.operation;
        return status === "running" ? self.wait(row, id) : status === "succeeded";
      },
      verify: async (row: Roll) => {
        // The daemon emits success before its own catalog refresh finishes.
        refreshed.parse(
          await link.call("refreshProvidersSnapshot", [{ providers: [row.tool] }], row.server),
        );
        const result = models.parse(await link.call("listProviderModels", [row.tool], row.server));
        return result.provider === row.tool && result.error == null && result.models.length > 0;
      },
      apply: async (row: Roll): Promise<Roll> => {
        const ok = await self.update(row).catch(() => false);
        const installed = (await probe.inspect(row.server, row.tool)).data?.version;
        const result = { ...row, at: clock.currentTimeMillis(), installed };
        if (!ok || !installed || !Bun.semver.satisfies(installed, ">" + row.previous)) {
          return { ...result, state: "failed" };
        }

        if (!(await self.verify(row).catch(() => false))) return { ...result, state: "failed" };
        return { ...result, state: installed === row.target ? "updated" : "untested" };
      },
    };
    return self;
  },
});
