import { resource } from "@tinkered/core";

/**
 * Paseo's API over a daemon client, loaded on first use: the page's daemon (daemon.ts, on the relay) and the server's
 * link (bridge.server.ts, for its hosts) share it. The page build has no DaemonClient in it (vite.config.ts).
 */
export const paseoApiModule = resource({
  label: "module:@getpaseo/client",
  factory: async () => {
    const { createPaseoApi } = await import("@getpaseo/client");
    return { createPaseoApi };
  },
});
