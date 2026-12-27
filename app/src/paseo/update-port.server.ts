import { resource } from "@tinkered/core";
import { z } from "zod/mini";

import { link, type IdleRoute } from "./bridge.server";
import type { Observed } from "./contract";
import { probes, serverInfo } from "./update-read.server";
import { toolNames, type Roll, type RollFailure, type RollReason } from "./updates";

const count = z.int().check(z.nonnegative());

const agent = z.object({
  id: z.string().check(z.minLength(1)),
  status: z.enum(["idle", "error", "closed", "initializing", "running"]),
  updatedAt: z.optional(z.string()),
  pendingPermissions: z.array(z.unknown()),
  activeTurn: z.nullish(z.object({ turnId: z.string() })),
  waitingOn: count,
  nextTurnPending: z.optional(z.boolean()),
  // Paseo omits runningCount when all work runs, including an empty list.
  backgroundWork: z.optional(
    z.object({ count, runningCount: z.optional(count), heartbeatCount: z.optional(count) }).check(
      z.refine((work) => (work.runningCount ?? work.count) <= work.count),
      z.refine((work) => (work.heartbeatCount ?? 0) <= work.count),
    ),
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
  message: z.optional(z.string()),
});

const progress = z.object({
  operation,
  output: z.optional(z.array(z.object({ type: z.string(), text: z.string() }))),
});

const reply = z.object({
  provider: z.string(),
  error: z.nullable(z.string()),
  update: z.nullable(progress),
});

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
    // Never carry a command, path or provider text past this read. A mere mention of npm
    // or a lock file proves nothing. Keep only a fixed hint until the operation settles.
    const causes: [RegExp, RollFailure][] = [
      [/\b(EACCES|EPERM|permission denied|operation not permitted)\b/i, "Permission denied"],
      [
        /\b(another (?:update|installation) is (?:already )?(?:running|in progress)|(?:could not|failed to) acquire (?:the )?(?:update|install) lock)\b/i,
        "Installer locked",
      ],
      [
        /\b(?:update|upgrade)d? (?:using|with|via|through) (?:(?:your|the) )?(?:package manager|npm|pnpm|yarn|brew|homebrew)\b/i,
        "Package manager required",
      ],
      [/^(?:Claude Code|Codex) is not installed$/, "Couldn’t start update"],
    ];
    const hint = (text = "") => causes.find(([pattern]) => pattern.test(text))?.[1];

    const evidence = (update: z.infer<typeof progress>) => {
      const cause = hint(update.operation.message);
      if (cause) return cause;

      for (const part of update.output ?? []) {
        if (part.type !== "stdout" && part.type !== "stderr") continue;
        const found = hint(part.text);
        if (found) return found;
      }
      return;
    };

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
      featureProblem: async (
        server: string,
        route?: IdleRoute,
      ): Promise<RollReason | undefined> => {
        const remote = route
          ? serverInfo.safeParse(route.getLastServerInfoMessage()).data
          : (await probe.identity(server, server)).data;
        if (remote?.serverId !== server) return "Link not confirmed";

        const features = remote.features;
        if (!features?.providerInstallation) return "Provider updates unavailable";

        // The client also requires backgroundWorkspaces for includeBackground.
        if (![features.backgroundAgents, features.backgroundWorkspaces].every(Boolean)) {
          return "Background checks unavailable";
        }
        if (!features.agentMessageQueue) return "Queue checks unavailable";
        return;
      },
      agents: async (route: IdleRoute) => {
        const ids = new Map<string, string>();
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
          ids.set(one.id, JSON.stringify(one));
          const working = () => {
            const work = one.backgroundWork;
            if (!work?.count) return false;
            return work.runningCount !== 0 || work.heartbeatCount !== work.count;
          };

          return (
            ["idle", "error", "closed"].includes(one.status) &&
            !one.pendingPermissions.length &&
            !one.activeTurn &&
            !one.nextTurnPending &&
            !one.waitingOn &&
            !working()
          );
        };

        do {
          closing.throwIfAborted();
          const ask = {
            filter: { includeBackground: true },
            page: { limit: 200, ...(cursor ? { cursor } : {}) },
          };

          const answer = page.parse(await route.fetchAgents(ask));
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

        const route = await link.idleRoute?.(server);
        if (!route) return "Link not confirmed";
        try {
          const wrong = await self.featureProblem(server, route);
          if (wrong) return wrong;

          return await self.scan(route).catch(() => "Couldn’t read agents" as const);
        } finally {
          await route.close();
        }
      },
      // Internal agents and the last instant before update are unseen. Running programs keep their version until next start.
      scan: async (route: IdleRoute): Promise<"busy" | "idle" | RollReason> => {
        const before = await self.agents(route);
        if (!before) return "busy";
        const queues = await self.queues(route, before.keys());
        if (queues !== "idle") return queues;

        const after = await self.agents(route);
        if (!after || before.size !== after.size) return "busy";
        for (const [id, state] of before) {
          if (after.get(id) !== state) return "busy";
        }
        return "idle";
      },
      queues: async (
        route: IdleRoute,
        ids: Iterable<string>,
      ): Promise<"busy" | "idle" | RollReason> => {
        try {
          for (const id of ids) {
            closing.throwIfAborted();
            const { held, items } = queue.parse(await route.listAgentQueue(id));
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
      wait: async (
        row: Roll,
        id: string,
        cause?: RollFailure,
      ): Promise<RollFailure | undefined> => {
        const observed = (value: Observed) => {
          const tool = row.tool;
          if (value.kind === "snapshot") {
            const snapshot = reply.safeParse(value.value).data;
            return snapshot?.provider === tool && snapshot.error === null
              ? snapshot.update
              : undefined;
          }
          if (
            value.kind !== "update" ||
            value.message.type !== "provider.installation.update.progress"
          ) {
            return;
          }
          const change = value.message.payload;
          return change.provider === tool ? progress.safeParse(change).data : undefined;
        };

        const until = new AbortController();
        const signal = AbortSignal.any([closing, until.signal]);
        let release: (() => void) | undefined;
        try {
          const done = new Promise<RollFailure | undefined>((resolve) => {
            const receive = (value: Observed) => {
              const update = observed(value);
              if (!update || update.operation.id !== id) return resolve("Lost update status");
              if (update.operation.status === "succeeded") return resolve(undefined);

              cause = evidence(update) ?? cause;
              if (update.operation.status === "failed") resolve(cause ?? "Updater failed");
            };
            release = link.observe("observeProviderUpdates", [row.tool], receive, row.server);
          });
          const timeout = clock.sleep(10 * 60000, signal).then(() => "Update timed out" as const);
          return await Promise.race([done, timeout]);
        } finally {
          release?.();
          until.abort();
        }
      },
      update: async (row: Roll): Promise<RollFailure | undefined> => {
        closing.throwIfAborted();
        const answer = reply.parse(await link.call("updateProvider", [row.tool], row.server));
        if (answer.provider !== row.tool) return "Lost update status";
        if (answer.error !== null) return hint(answer.error) ?? "Couldn’t start update";
        if (!answer.update) return "Lost update status";

        const { status, id } = answer.update.operation;
        if (status === "running") return self.wait(row, id, evidence(answer.update));
        if (status === "failed") return evidence(answer.update) ?? "Updater failed";
        return;
      },
      verify: async (row: Roll) => {
        // The daemon emits success before its own catalog refresh finishes.
        refreshed.parse(
          await link.call("refreshProvidersSnapshot", [{ providers: [row.tool] }], row.server),
        );
        const result = models.parse(await link.call("listProviderModels", [row.tool], row.server));
        return result.provider === row.tool && result.error == null && result.models.length > 0;
      },
      afterUpdate: async (row: Roll, success: boolean) => {
        const inspect = async () => (await probe.inspect(row.server, row.tool)).data?.version;
        const installed = await inspect();
        if (!success || installed !== row.previous) return installed;

        await clock.sleep(2000, closing);
        return inspect();
      },
      apply: async (row: Roll): Promise<Roll> => {
        const start = clock.currentTimeMillis();
        const failure = await self.update(row).catch(() => "Lost update status" as const);
        const installed = await self.afterUpdate(row, !failure);
        const result = { ...row, at: clock.currentTimeMillis(), installed };
        const fail = (reason: RollFailure): Roll => {
          const seconds = Math.round((clock.currentTimeMillis() - start) / 1000);
          console.warn(toolNames[row.tool] + " · " + reason + " · " + seconds + " s");
          return { ...result, state: "failed", reason };
        };

        if (failure) return fail(failure);
        if (!installed) return fail("Couldn’t read version");
        if (installed === row.previous) return fail("Version unchanged");
        if (!Bun.semver.satisfies(installed, ">" + row.previous)) return fail("Updater failed");
        if (!(await self.verify(row).catch(() => false))) return fail("Couldn’t verify models");
        return { ...result, state: installed === row.target ? "updated" : "untested" };
      },
    };
    return self;
  },
});
