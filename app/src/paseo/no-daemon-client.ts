// The page build's stand-in for Paseo's daemon client (vite.config.ts). The page reaches the daemon through Mission's
// server (relay.ts), so the client and the protocol schemas it checks every message with stay out of the page.

/** Paseo's API names it, and only a remote host makes one: Mission's page has none. */
export class DaemonClient {
  constructor() {
    throw new Error(
      "Mission's page has no daemon client: Paseo is reached through Mission's server",
    );
  }
}

/** Paseo's client exports it; the page never sees one. */
export class DaemonRpcError extends Error {}
