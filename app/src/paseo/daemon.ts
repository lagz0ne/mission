import type { PaseoApi } from "@getpaseo/client";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { PluginSubscribe } from "@getpaseo/plugin/client/host";
import { resource } from "@tinkered/core";

import { relay } from "./relay";

/** A plugin as the daemon's catalog gives it: its client bundle, when it has one. */
export type CatalogEntry = Awaited<ReturnType<DaemonClient["getPluginCatalog"]>>[number];

/** A plugin as the daemon lists it: its name, status and version. */
export type PluginInfo = Awaited<ReturnType<DaemonClient["listPlugins"]>>[number];

/** The newest page of an agent's timeline, its items whole (the daemon's projection). */
export type TimelinePage = Awaited<ReturnType<DaemonClient["fetchAgentTimeline"]>>;

/** Where a chat read up to: the timeline's epoch and the last sequence number it has. */
export type TimelineCursor = NonNullable<TimelinePage["endCursor"]>;

/** One item of an agent's timeline: a message, a thought, a tool call, a todo list. */
export type TimelineItem = TimelinePage["entries"][number]["item"];

/** What the daemon sends while the tab follows an agent: stream events, and a notice to read the timeline again. */
export type TimelineMessage = Parameters<Parameters<DaemonClient["subscribeAgentTimeline"]>[1]>[0];

/** What Mission asks of the Paseo daemon. A test fakes this shape, not the client. */
export type Daemon = {
  catalog(): Promise<readonly CatalogEntry[]>;
  plugins(): Promise<readonly PluginInfo[]>;
  invoke(plugin: string, method: string, input: unknown): Promise<unknown>;
  subscribe(plugin: string, lifetime: AbortSignal): PluginSubscribe;
  api(signal: AbortSignal): PaseoApi;
};

/** Paseo's API on a client, loaded on first use. The page build has no DaemonClient in it (vite.config.ts). */
const paseoApiModule = resource({
  label: "module:@getpaseo/client",
  factory: async () => {
    const { createPaseoApi } = await import("@getpaseo/client");
    return { createPaseoApi };
  },
});

/**
 * The daemon, through Mission's server (`relay`), opened on first use: Paseo's API code loads then, not at start. While
 * the daemon is away, its calls fail, and the caller says the daemon is out of reach.
 */
export const daemon = resource({
  label: "paseo.daemon",
  depends: { relay, lib: paseoApiModule },
  factory: async ({ relay, lib }): Promise<Daemon> => {
    const client = relay.client;
    // this is the API, on the relay
    const { createPaseoApi } = lib;
    return {
      catalog: () => client.getPluginCatalog(),
      plugins: () => client.listPlugins(),
      invoke: (plugin, method, input) => client.invokePluginRpc(plugin, method, input),
      // Paseo's own wrapper (APP/subscriptions.ts), on the server's stream: ready at the first state or an error.
      subscribe: (plugin, lifetime) => (method, input, observer) => {
        const left = new AbortController();
        const ready = Promise.withResolvers<void>();
        const signal = AbortSignal.any([left.signal, lifetime]);

        void relay.stream("observePluginRpc", [plugin, method, input], signal, (seen) => {
          switch (seen.kind) {
            case "snapshot":
              return ready.resolve();
            case "update":
              if (seen.message.type === "plugin.rpc.event") {
                return observer.event(seen.message.payload.event);
              }
              if (seen.message.type !== "plugin.rpc.closed") return;
              return observer.closed(
                seen.message.payload.error ? new Error(seen.message.payload.error) : undefined,
              );
            case "binary":
              return observer.event(Uint8Array.from(atob(seen.data), (char) => char.charCodeAt(0)));
            case "error":
              ready.resolve();
              return observer.closed(new Error(seen.error));
          }
        });

        const handle = { ready: ready.promise, release: async () => left.abort() };
        return Object.assign(left.abort.bind(left), handle);
      },
      api: (signal) => createPaseoApi(client, { signal }),
    };
  },
});
