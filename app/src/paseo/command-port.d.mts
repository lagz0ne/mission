// The types of command-port.mjs: only what the app uses of the command's port.
import type { PortAgent } from "@repo/src/mission/types.ts";

/** The command's port over a client of a daemon: here, one that lists agents. */
export function portOn(client: { fetchAgents: (ask: unknown) => Promise<unknown> }): {
  /** every agent that is not archived, with the background ones */
  agents: (view: "all") => Promise<PortAgent[]>;
};
