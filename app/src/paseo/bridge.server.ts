import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { capsule, channel, operation, type Operation, resource, tag } from "@tinkered/core";

import {
  type Agent,
  agents,
  daemonReach,
  type Observed,
  paseoApi,
  type PermitAnswer,
  type Update,
} from "./contract";
import type { TimelineCursor, TimelineMessage, TimelinePage } from "./daemon";

// The server's one link to the Paseo daemon. It mirrors the daemon's agents into the live cells the
// tabs read, and makes the calls the tabs ask for.

/** An agent as the daemon lists it, with its project (none in a change that has none). */
type Entry = {
  agent: Awaited<ReturnType<DaemonClient["fetchAgents"]>>["entries"][number]["agent"];
  project: Awaited<ReturnType<DaemonClient["fetchAgents"]>>["entries"][number]["project"] | null;
};

/** A watch of the daemon's agents. */
type Owned = ReturnType<DaemonClient["observeAgents"]>;

/** What the link tells the mirror: every agent, one that changed or went, and whether it is in reach. */
export type Told =
  | { kind: "all"; entries: readonly Entry[] }
  | { kind: "upsert"; entry: Entry }
  | { kind: "remove"; id: string }
  | { kind: "reach"; reach: "on" | "out" };

/** What the server asks of the daemon. A test fakes this shape, not the client. */
export type Link = {
  /** Follows the agents: all of them at each connect, then each change. The call it gives stops it. */
  watch(listener: (told: Told) => void): () => void;
  send(agent: string, text: string): Promise<unknown>;
  /**
   * The newest items of an agent's timeline, or with `after` the items past that cursor (a reset page if it is lost),
   * or with `before` the items before it.
   */
  timeline(
    agent: string,
    limit: number,
    after?: TimelineCursor,
    before?: TimelineCursor,
  ): Promise<TimelinePage>;
  /** Follows an agent's timeline; the call it gives stops that. */
  follow(agent: string, listener: (message: TimelineMessage) => void): () => void;
  /** The human's answer to a permission an agent waits on. */
  permit(agent: string, request: string, answer: PermitAnswer): Promise<unknown>;
  /** Any call of the daemon's client, by its method name. */
  call(method: string, args: readonly unknown[]): Promise<unknown>;
  /** Any watch of the daemon's client, by its method name; the call it gives stops it. */
  observe(method: string, args: readonly unknown[], listener: (seen: Observed) => void): () => void;
};

/**
 * The client's calls a tab may make, for the plugins' Paseo API (`createPaseoApi` calls these): the async ones.
 * Not the connection's own (connect, close) or the client's local stores (agentQueue).
 */
const calls = new Set([
  "archiveAgent",
  "archiveWorkspace",
  "buildAgentForkContext",
  "cancelAgent",
  "createAgent",
  "createWorkspace",
  "detachAgent",
  "fetchAgent",
  "fetchAgentHistory",
  "fetchAgentTimeline",
  "fetchAgents",
  "fetchRecentProviderSessions",
  "fetchWorkspaces",
  "findWorkspace",
  "getDaemonConfig",
  "getDirectorySuggestions",
  "getLastServerInfoMessage",
  "getPluginCatalog",
  "getProviderDiagnostic",
  "getProvidersSnapshot",
  "importAgent",
  "invokePluginRpc",
  "listAgentBackgroundWork",
  "listAgentQueue",
  "listAvailableProviders",
  "listCommands",
  "listPlugins",
  "listProjects",
  "listProviderControls",
  "listProviderFeatures",
  "listProviderModels",
  "listProviderModes",
  "listProviderUsage",
  "listWorkspaceLabels",
  "openProject",
  "patchDaemonConfig",
  "promoteAgentQueueItem",
  "refreshAgent",
  "refreshProvidersSnapshot",
  "respondToPermission",
  "rewindAgent",
  "searchAgentTimeline",
  "sendAgentMessage",
  "setAgentFeature",
  "setAgentMetadata",
  "setAgentMode",
  "setAgentModel",
  "setAgentOptions",
  "setAgentThinkingOption",
  "setWorkspaceBaseBranch",
  "setWorkspaceLabel",
  "setWorkspaceMetadata",
  "setWorkspacePinned",
  "setWorkspaceTitle",
  "stopAgentBackgroundWork",
  "updateAgent",
  "waitForFinish",
  "withdrawAgentQueueItem",
]);

/** The client's watches a tab may hold: each gives an owned subscription. */
const watches = new Set([
  "observeAgents",
  "observeWorkspaces",
  "observeEvents",
  "observeAgentBackgroundWork",
  "observePluginRpc",
]);

/** The daemon's socket, as this machine runs it. */
export const daemonUrl = tag<string>({ label: "paseo.server.url" });

/** Paseo's daemon client, loaded when the link opens. */
const daemonClientModule = resource({
  label: "module:@getpaseo/client/internal/daemon-client",
  factory: async () => {
    const { DaemonClient } = await import("@getpaseo/client/internal/daemon-client");
    return { DaemonClient };
  },
});

/**
 * The daemon, through `@getpaseo/client` on the server. It connects, and again after a loss, by itself; at each connect
 * the agents are read whole again, so a tab never keeps an agent the daemon forgot.
 */
export const link = resource({
  label: "paseo.server.link",
  depends: { url: daemonUrl, lib: daemonClientModule },
  factory: async ({ url, lib }, { defer, closing }): Promise<Link> => {
    const client = new lib.DaemonClient({
      url,
      clientId: "mission-server",
      clientType: "browser",
      appVersion: "0.21.0",
    });
    defer(() => client.close());
    // in the background: the server starts and serves while the daemon is slow or away
    void client.connect().catch(() => undefined);

    const self = {
      watch: (listener: (told: Told) => void) => {
        const held: { owned: Owned | null } = { owned: null };
        const stop = client.subscribeConnectionStatus((state) => {
          if (state.status === "connected") self.reread(listener, held);
          if (state.status === "disconnected") listener({ kind: "reach", reach: "out" });
        });
        // already in: read now; still connecting: the status above says when
        if (client.getConnectionState().status === "connected") self.reread(listener, held);

        return () => {
          stop();
          void held.owned?.release().catch(() => undefined);
        };
      },
      /** Reads the agents whole, then each change; at a new connect, the old watch goes. */
      reread: (listener: (told: Told) => void, held: { owned: Owned | null }) => {
        void held.owned?.release().catch(() => undefined);
        const owned = client.observeAgents({ sort: [{ key: "updated_at", direction: "desc" }] });
        held.owned = owned;
        owned.ready.catch(() => listener({ kind: "reach", reach: "out" }));
        owned.subscribe({
          snapshot: (snapshot) => {
            listener({ kind: "reach", reach: "on" });
            listener({ kind: "all", entries: snapshot.entries });
          },
          update: (message) => {
            if (message.type !== "agent_update") return;
            const change = message.payload;
            listener(
              change.kind === "upsert"
                ? {
                    kind: "upsert",
                    entry: { agent: change.agent, project: change.project ?? null },
                  }
                : { kind: "remove", id: change.agentId },
            );
          },
          error: () => listener({ kind: "reach", reach: "out" }),
        });
      },
      send: (agent: string, text: string) => client.sendAgentMessage(agent, text),
      timeline: (agent: string, limit: number, after?: TimelineCursor, before?: TimelineCursor) =>
        client.fetchAgentTimeline(agent, {
          limit,
          projection: "projected",
          ...(after
            ? { direction: "after", cursor: after }
            : before
              ? { direction: "before", cursor: before }
              : { direction: "tail" }),
        }),
      follow: (agent: string, listener: (message: TimelineMessage) => void) => {
        const followed = client.subscribeAgentTimeline(agent, listener);
        // A failed subscribe reaches the listener as an error message; the promise has nothing more to say.
        followed.ready.catch(() => undefined);
        return followed;
      },
      permit: (agent: string, request: string, answer: PermitAnswer) =>
        client.respondToPermission(agent, request, answer),
      // A method found by name: the server checked it is one a tab may call (`calls`, `watches`).
      call: async (method: string, args: readonly unknown[]) =>
        Reflect.apply(Reflect.get(client, method), client, args),
      observe: (method: string, args: readonly unknown[], listener: (seen: Observed) => void) => {
        const owned: Owned = Reflect.apply(Reflect.get(client, method), client, args);
        const observer = self.observer(listener);
        owned.ready.catch(observer.error);
        owned.subscribe(observer);
        return () => void owned.release().catch(() => undefined);
      },
      /** What a watch says, as the wire carries it: an error as its message, a binary frame as base64. */
      observer: (listener: (seen: Observed) => void) => ({
        snapshot: (value: unknown) => self.tell(listener, { kind: "snapshot", value }),
        update: (message: Update) => self.tell(listener, { kind: "update", message }),
        binary: (payload: Uint8Array) =>
          self.tell(listener, { kind: "binary", data: Buffer.from(payload).toString("base64") }),
        error: (error: unknown) =>
          self.tell(listener, {
            kind: "error",
            error: error instanceof Error ? error.message : String(error),
          }),
      }),
      /** The link closes: its watches say nothing more. */
      tell: (listener: (seen: Observed) => void, seen: Observed) => {
        if (!closing.aborted) listener(seen);
      },
    };
    return self;
  },
});

/** What an agent's turn uses: its context, its provider's figures, when its turn began, its jobs in the background. */
export const usageOf = operation({
  label: "paseo.server.usage",
  run: (_, { input: agent }: Operation.Ctx<Entry["agent"]>) => {
    // no figure from the provider reads as none: no ring for a context whose size is unknown
    const usage = { contextWindowMaxTokens: 0, contextWindowUsedTokens: 0, ...agent.lastUsage };
    const work = { count: 0, ...agent.backgroundWork };
    return {
      context: usage.contextWindowMaxTokens
        ? { used: usage.contextWindowUsedTokens, max: usage.contextWindowMaxTokens }
        : null,
      metrics: agent.sessionMetrics ?? [],
      turnSince: agent.activeTurn?.startedAt ?? null,
      background: work.runningCount ?? work.count,
    };
  },
});

/** An agent as a row shows it, from the daemon's entry. */
export const agentOf = operation({
  label: "paseo.server.agent",
  depends: { usageOf },
  run: ({ usageOf }, { input: { agent, project } }: Operation.Ctx<Entry>): Agent => ({
    id: agent.id,
    title: agent.title ?? "",
    status: agent.status,
    provider: agent.provider,
    project: project?.projectName ?? "",
    workspaceId: agent.workspaceId ?? "",
    cwd: agent.cwd,
    model: agent.model ?? null,
    mode: agent.currentModeId,
    modes: agent.availableModes,
    thinking: agent.thinkingOptionId,
    features: agent.features,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    attention: agent.requiresAttention ?? false,
    labels: agent.labels ?? {},
    asks: agent.pendingPermissions,
    ...usageOf.run({ input: agent }),
  }),
});

/** Keeps the live `agents` and `reach` as the daemon says, from the server's start to its close. */
export const mirror = resource({
  label: "paseo.server.mirror",
  depends: { link, agentOf, agents: agents.controller, reach: daemonReach.controller },
  factory: async ({ link, agentOf, agents, reach }, { defer, closing }) => {
    const self = {
      /** Every agent: one the daemon no longer lists leaves. */
      all: (entries: readonly Entry[]) => {
        const kept = new Set(entries.map((entry) => entry.agent.id));
        for (const gone of agents.get()) if (!kept.has(gone.id)) agents.delete({ id: gone.id });
        for (const entry of entries) agents.set(agentOf.run({ input: entry }));
      },
      told: (told: Told) => {
        // the scope closes: its cells refuse a write before the watch below is stopped
        if (closing.aborted) return;
        switch (told.kind) {
          case "all":
            return self.all(told.entries);
          case "upsert":
            return agents.set(agentOf.run({ input: told.entry }));
          case "remove":
            return agents.delete({ id: told.id });
          case "reach":
            return reach.set(told.reach);
        }
      },
    };

    defer(link.watch(self.told));
    return self;
  },
});

/** A message to an agent, as `mission send` sends it: the daemon takes it, or says why not. */
export const sendOf = operation({
  label: "paseo.server.send",
  input: paseoApi["agent.send"].input,
  depends: { link },
  run: async ({ link }, { input }) => {
    const error = await link.send(input.agent, input.text).then(
      () => undefined,
      (failed: unknown) => String(failed),
    );
    return error === undefined ? ({ kind: "sent" } as const) : ({ kind: "failed", error } as const);
  },
});

/** The newest items of an agent's timeline as the chat opens; shown again, what came after its cursor; or older ones. */
export const timelineOf = operation({
  label: "paseo.server.timeline",
  input: paseoApi["agent.timeline"].input,
  depends: { link },
  run: ({ link }, { input }) => link.timeline(input.agent, input.limit, input.after, input.before),
});

/** An agent's timeline as it streams, to the tab that follows it, until that tab leaves. */
export const followOf = operation({
  label: "paseo.server.follow",
  input: paseoApi["agent.follow"].input,
  depends: { link, channel },
  run: async ({ link, channel }, { input }) => {
    const stop = link.follow(input.agent, (message) => channel.send(message));
    if (!channel.closed.aborted) {
      await new Promise((done) => channel.closed.addEventListener("abort", done, { once: true }));
    }
    stop();
  },
});

/** The human's answer to a permission an agent waits on: the daemon takes it, or says why not. */
export const permitOf = operation({
  label: "paseo.server.permit",
  input: paseoApi["agent.permit"].input,
  depends: { link },
  run: async ({ link }, { input }) => {
    const error = await link.permit(input.agent, input.request, input.answer).then(
      () => undefined,
      (failed: unknown) => (failed instanceof Error ? failed.message : String(failed)),
    );
    return error === undefined ? ({ kind: "sent" } as const) : ({ kind: "failed", error } as const);
  },
});

/** A call of the daemon's client for a tab: what the daemon gave, or why not. */
export const callOf = operation({
  label: "paseo.server.call",
  input: paseoApi["daemon.call"].input,
  depends: { link },
  run: async ({ link }, { input: { method, args } }) => {
    if (!calls.has(method)) {
      return { kind: "failed", error: `Mission does not pass ${method} to Paseo` } as const;
    }

    return link.call(method, args).then(
      (value: unknown) => ({ kind: "done", value }) as const,
      (failed: unknown) =>
        ({
          kind: "failed",
          error: failed instanceof Error ? failed.message : String(failed),
        }) as const,
    );
  },
});

/** A watch of the daemon's client for a tab: what it says, until the tab lets it go. */
export const observeOf = operation({
  label: "paseo.server.observe",
  input: paseoApi["daemon.observe"].input,
  depends: { link, channel },
  run: async ({ link, channel }, { input: { method, args } }) => {
    if (!watches.has(method)) {
      channel.send({ kind: "error", error: `Mission does not pass ${method} to Paseo` });
      return;
    }

    const stop = link.observe(method, args, (seen) => channel.send(seen));
    if (!channel.closed.aborted) {
      await new Promise((done) => channel.closed.addEventListener("abort", done, { once: true }));
    }
    stop();
  },
});

/** Paseo on the server: the link to its daemon, the mirror of its agents, and the calls. */
export const paseoServer = capsule({
  label: "paseo.server",
  config: { url: daemonUrl.required },
  exports: {
    send: sendOf,
    timeline: timelineOf,
    follow: followOf,
    permit: permitOf,
    call: callOf,
    observe: observeOf,
    mirror,
    link,
  },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(mirror, { role: "worker", explain: "Mirrors the daemon's agents for the tabs" });
      return done;
    },
  },
});
