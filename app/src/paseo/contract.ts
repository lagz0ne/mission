import { data, remoteData, rpc } from "@tinkered/core";
import { z } from "zod/mini";

import type { TimelineMessage, TimelinePage } from "./daemon";

// Paseo through Mission's server: the server holds the one daemon connection; a tab reads what it
// mirrors and calls what it needs. No daemon client in the page for these.

/** An agent in the list: what a row and the chat's bar show, and what a slash command is told. */
export type Agent = {
  id: string;
  title: string;
  status: string;
  provider: string;
  project: string;
  workspaceId: string;
  cwd: string;
  model: string | null;
  createdAt: string;
  updatedAt: string;
  attention: boolean;
  /** Its labels: a mission's lead has `role: lead`, `project` and `mission`. */
  labels: Readonly<Record<string, string>>;
};

/**
 * The daemon's agents, one member each. The server keeps them as the daemon says; a tab reads them.
 * The server makes each row from the daemon's own checked message, so the wire has no schema here.
 */
export const agents = data({
  label: "paseo.live.agents",
  mode: "keyed",
  key: (one: Agent) => ({ id: one.id }),
});

/** Whether the server reaches the daemon: `unknown` until it tries, then `on` or `out`. */
export const daemonReach = data<"unknown" | "on" | "out">({
  label: "paseo.live.reach",
  initial: "unknown",
});

/** Paseo, live: its agents and whether it is in reach, served to each tab that reads them. */
export const paseoLive = remoteData({ agents, reach: daemonReach });

/** A message to an agent: sent, or why not. */
export const sent = z.union([
  z.object({ kind: z.literal("sent") }),
  z.object({ kind: z.literal("failed"), error: z.string() }),
]);

/**
 * Paseo's calls through the server: a message to an agent, the newest page of its timeline, and its
 * timeline as it streams. The daemon's own messages pass as they are; the daemon checked them.
 */
export const paseoApi = rpc({
  "agent.send": {
    input: z.object({ agent: z.string(), text: z.string().check(z.minLength(1)) }),
    output: sent,
  },
  "agent.timeline": {
    input: z.object({ agent: z.string(), limit: z.number() }),
    output: z.custom<TimelinePage>(),
  },
  "agent.follow": {
    input: z.object({ agent: z.string() }),
    output: z.custom<TimelineMessage>(),
    mode: "stream" as const,
  },
});
