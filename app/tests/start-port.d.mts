import type { RunRequest } from "@repo/src/mission/types.ts";

/** The command's port over a client of a daemon: here, one that starts an agent. */
export function portOn(client: Record<string, (...args: never[]) => Promise<unknown>>): {
  run: (request: RunRequest) => Promise<string>;
};
