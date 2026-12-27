import { resource } from "@tinkered/core";
import { z } from "zod/mini";

import { link } from "./bridge.server";
import type { Observed } from "./contract";
import { probes } from "./update-read.server";
import type { Roll, RollReason } from "./updates";

const count = z.int().check(z.nonnegative());

const agent = z.object({
  id: z.string().check(z.minLength(1)),
  status: z.enum(["idle", "error", "closed", "initializing", "running"]),
  pendingPermissions: z.array(z.unknown()),
  activeTurn: z.nullish(z.object({ turnId: z.string() })),
  waitingOn: count,
  nextTurnPending: z.optional(z.boolean()),
  // Paseo omits runningCount when all work runs, including an empty list.
  backgroundWork: z.optional(
    z
      .object({ count, runningCount: z.optional(count) })
      .check(z.refine((work) => (work.runningCount ?? work.count) <= work.count)),
  ),
});

const page = z.object({
  entries: z.array(z.object({ agent })),
  pageInfo: z.object({
    nextCursor: z.nullable(z.string().check(z.minLength(1))),
    hasMore: z.boolean(),
    totalCount: count,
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
      linkProblem: async (home: string, server: string): Promise<RollReason | undefined> => {
        if (server === home || server === link.besideId?.()) return "Link not confirmed";
        const list = (await probe.directory()).data;
        if (list?.self?.serverId !== home) return "Link not confirmed";
        return self.online(server, list.hosts);
      },
      online: async (
        server: string,
        hosts: { serverId: string | null; enabled: boolean; status: string }[],
      ): Promise<RollReason | undefined> => {
        const matches = hosts.filter((h) => h.serverId === server);
        const target = matches[0];
        if (matches.length !== 1 || !target?.enabled || target.status !== "online") {
          return "Link not confirmed";
        }
        return self.featureProblem(server);
      },
      featureProblem: async (server: string): Promise<RollReason | undefined> => {
        const remote = (await probe.identity(server, server)).data;
        if (!remote) return "Link not confirmed";

        const features = remote.features;
        if (!features?.providerInstallation) return "Provider updates unavailable";

        // The client also requires backgroundWorkspaces for includeBackground.
        if (!features.backgroundAgents || !features.backgroundWorkspaces) {
          return "Background checks unavailable";
        }
        if (!features.agentMessageQueue) return "Queue checks unavailable";
        return;
      },
      agents: async (server: string) => {
        const ids = new Set<string>();
        let cursor: string | null = null;
        const cursors = new Set<string>();
        let total: number | undefined;

        const complete = (size: number, more: boolean) => {
          total ??= size;
          return total === size && (more ? ids.size < size : ids.size === size);
        };
        const next = (info: z.infer<typeof page>["pageInfo"]) => {
          const token = info.nextCursor;
          if (info.hasMore !== !!token) throw Error("Incomplete list");
          if (token && cursors.has(token)) throw Error("Repeated page");
          if (token) cursors.add(token);

          if (!complete(info.totalCount, info.hasMore)) {
            throw Error("Partial page");
          }
          return token;
        };
        const add = (one: z.infer<typeof agent>) => {
          if (ids.has(one.id)) throw Error("Duplicate agent");
          ids.add(one.id);

          return (
            ["idle", "error", "closed"].includes(one.status) &&
            !one.pendingPermissions.length &&
            !one.activeTurn &&
            !one.nextTurnPending &&
            !one.waitingOn &&
            !one.backgroundWork?.count
          );
        };

        do {
          const ask = {
            filter: { includeBackground: true },
            page: { limit: 200, ...(cursor ? { cursor } : {}) },
          };

          const answer = page.parse(await link.call("fetchAgents", [ask], server));
          if (!answer.entries.length && answer.pageInfo.hasMore) throw Error("Empty page");
          for (const { agent: one } of answer.entries) {
            if (!add(one)) return;
          }

          cursor = next(answer.pageInfo);
        } while (cursor);
        return ids;
      },
      idle: async (home: string, server: string): Promise<"busy" | "idle" | RollReason> => {
        const problem = await self.linkProblem(home, server);
        if (problem) return problem;

        const ids = await self.agents(server).catch(() => null);
        if (ids === null) return "Couldn’t read agents";
        if (!ids) return "busy";
        return self.queues(server, ids);
      },
      queues: async (server: string, ids: Set<string>): Promise<"busy" | "idle" | RollReason> => {
        try {
          for (const id of ids) {
            closing.throwIfAborted();
            const { held, items } = queue.parse(await link.call("listAgentQueue", [id], server));
            if (held || items.length) return "busy";
          }
          return "idle";
        } catch {
          return "Couldn’t read a queue";
        }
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
        if (!check || check.status === "unknown") return;
        if (check.status !== "available" || check.versions?.length !== 1) return "";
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
