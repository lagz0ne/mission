import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { capsule, channel, operation, type Operation, resource, tag } from "@tinkered/core";

import { type Agent, agents, daemonReach, paseoApi } from "./contract";
import type { TimelineMessage, TimelinePage } from "./daemon";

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
  /** The newest items of an agent's timeline. */
  timeline(agent: string, limit: number): Promise<TimelinePage>;
  /** Follows an agent's timeline; the call it gives stops that. */
  follow(agent: string, listener: (message: TimelineMessage) => void): () => void;
};

/** The daemon's socket, as this machine runs it. */
export const daemonUrl = tag<string>({ label: "paseo.server.url" });

/**
 * The daemon, through `@getpaseo/client` on the server. It connects, and again after a loss, by itself; at each connect
 * the agents are read whole again, so a tab never keeps an agent the daemon forgot.
 */
export const link = resource({
  label: "paseo.server.link",
  depends: { url: daemonUrl },
  factory: async ({ url }, { defer }): Promise<Link> => {
    const { DaemonClient } = await import("@getpaseo/client/internal/daemon-client");
    const client = new DaemonClient({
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
          if (state.status === "connected") self.observe(listener, held);
          if (state.status === "disconnected") listener({ kind: "reach", reach: "out" });
        });
        // already in: read now; still connecting: the status above says when
        if (client.getConnectionState().status === "connected") self.observe(listener, held);

        return () => {
          stop();
          void held.owned?.release().catch(() => undefined);
        };
      },
      /** Reads the agents whole, then each change; at a new connect, the old watch goes. */
      observe: (listener: (told: Told) => void, held: { owned: Owned | null }) => {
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
      timeline: (agent: string, limit: number) =>
        client.fetchAgentTimeline(agent, { direction: "tail", limit, projection: "projected" }),
      follow: (agent: string, listener: (message: TimelineMessage) => void) => {
        const followed = client.subscribeAgentTimeline(agent, listener);
        // A failed subscribe reaches the listener as an error message; the promise has nothing more to say.
        followed.ready.catch(() => undefined);
        return followed;
      },
    };
    return self;
  },
});

/** An agent as a row shows it, from the daemon's entry. */
export const agentOf = operation({
  label: "paseo.server.agent",
  run: (_, { input: { agent, project } }: Operation.Ctx<Entry>): Agent => ({
    id: agent.id,
    title: agent.title ?? "",
    status: agent.status,
    provider: agent.provider,
    project: project?.projectName ?? "",
    workspaceId: agent.workspaceId ?? "",
    cwd: agent.cwd,
    model: agent.model ?? null,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    attention: agent.requiresAttention ?? false,
    labels: agent.labels ?? {},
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

/** The newest items of an agent's timeline, as the chat reads them when it opens. */
export const timelineOf = operation({
  label: "paseo.server.timeline",
  input: paseoApi["agent.timeline"].input,
  depends: { link },
  run: ({ link }, { input }) => link.timeline(input.agent, input.limit),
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

/** Paseo on the server: the link to its daemon, the mirror of its agents, and the calls. */
export const paseoServer = capsule({
  label: "paseo.server",
  config: { url: daemonUrl.required },
  exports: { send: sendOf, timeline: timelineOf, follow: followOf, mirror, link },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(mirror, { role: "worker", explain: "Mirrors the daemon's agents for the tabs" });
      return done;
    },
  },
});
