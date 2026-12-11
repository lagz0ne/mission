import type { PaseoApi } from "@getpaseo/client";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { PluginSubscribe } from "@getpaseo/plugin/client/host";
import { resource, tag } from "@tinkered/core";

/** A plugin as the daemon's catalog gives it: its client bundle, when it has one. */
export type CatalogEntry = Awaited<ReturnType<DaemonClient["getPluginCatalog"]>>[number];

/** A plugin as the daemon lists it: its name, status and version. */
export type PluginInfo = Awaited<ReturnType<DaemonClient["listPlugins"]>>[number];

/** An agent as the daemon lists it, with its project. */
export type AgentEntry = Awaited<ReturnType<DaemonClient["fetchAgents"]>>["entries"][number];

/** The newest page of an agent's timeline, its items whole (the daemon's projection). */
export type TimelinePage = Awaited<ReturnType<DaemonClient["fetchAgentTimeline"]>>;

/** One item of an agent's timeline: a message, a thought, a tool call, a todo list. */
export type TimelineItem = TimelinePage["entries"][number]["item"];

/** What the daemon sends while the tab follows an agent: stream events, and a notice to read the timeline again. */
export type TimelineMessage = Parameters<Parameters<DaemonClient["subscribeAgentTimeline"]>[1]>[0];

/** What Mission asks of the Paseo daemon. A test fakes this shape, not the client. */
export type Daemon = {
  agents(): Promise<readonly AgentEntry[]>;
  timeline(agent: string, limit: number): Promise<TimelinePage>;
  /** Follows an agent's timeline; the call it gives stops that. */
  follow(agent: string, listener: (message: TimelineMessage) => void): () => void;
  send(agent: string, text: string): Promise<unknown>;
  catalog(): Promise<readonly CatalogEntry[]>;
  plugins(): Promise<readonly PluginInfo[]>;
  invoke(plugin: string, method: string, input: unknown): Promise<unknown>;
  subscribe(plugin: string, lifetime: AbortSignal): PluginSubscribe;
  api(signal: AbortSignal): PaseoApi;
};

/** The daemon's socket on Mission's own origin (`/paseo/ws`): the server in front of it passes it on. */
export const url = tag<string>({ label: "paseo.url" });

/** This tab's id with the daemon. */
export const clientId = tag<string>({ label: "paseo.clientId" });

/**
 * The daemon, opened on first use: `@getpaseo/client` loads then, not at start. A failed connect still gives a
 * daemon; its calls fail, and the caller says the daemon is out of reach.
 */
export const daemon = resource({
  label: "paseo.daemon",
  depends: { url, clientId },
  factory: async ({ url, clientId }, { defer }): Promise<Daemon> => {
    const [{ DaemonClient }, { createPaseoApi }] = await Promise.all([
      import("@getpaseo/client/internal/daemon-client"),
      import("@getpaseo/client"),
    ]);
    const client = new DaemonClient({ url, clientId, clientType: "browser", appVersion: "0.21.0" });
    defer(() => client.close());
    await client.connect().catch(() => undefined);
    return {
      agents: async () =>
        (await client.fetchAgents({ sort: [{ key: "updated_at", direction: "desc" }] })).entries,
      timeline: (agent, limit) =>
        client.fetchAgentTimeline(agent, { direction: "tail", limit, projection: "projected" }),
      follow: (agent, listener) => {
        const followed = client.subscribeAgentTimeline(agent, listener);
        // A failed subscribe reaches the listener as an error message; the promise has nothing more to say.
        followed.ready.catch(() => undefined);
        return followed;
      },
      send: (agent, text) => client.sendAgentMessage(agent, text),
      catalog: () => client.getPluginCatalog(),
      plugins: () => client.listPlugins(),
      invoke: (plugin, method, input) => client.invokePluginRpc(plugin, method, input),
      // Paseo's own wrapper, less the re-subscribe after a reconnect (APP/subscriptions.ts).
      subscribe: (plugin, lifetime) => (method, input, observer) => {
        const owned = client.observePluginRpc(plugin, method, input, { signal: lifetime });
        owned.subscribe({
          snapshot: () => undefined,
          update: (message) => {
            if (message.type === "plugin.rpc.event") observer.event(message.payload.event);
            if (message.type !== "plugin.rpc.closed") return;
            const error = message.payload.error;
            observer.closed(error === undefined ? undefined : new Error(error));
          },
          binary: (payload) => observer.event(payload),
          error: (error) =>
            observer.closed(error instanceof Error ? error : new Error(String(error))),
        });
        const handle = { ready: owned.ready.then(() => undefined), release: () => owned.release() };
        return Object.assign(() => void handle.release().catch(() => undefined), handle);
      },
      api: (signal) => createPaseoApi(client, { signal }),
    };
  },
});
