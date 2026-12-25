import { data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";

/**
 * The agents that live on another host, by id: the server id of their host. A chat with one reads, follows and sends
 * through Mission's daemon, routed to that host (src/paseo/host-chat.tsx). An agent not here is on this daemon. Two
 * servers can have an agent of one id: the chat on screen says which it is now (far-homes.ts, chatPlaces).
 */
export const homes = data<Readonly<Record<string, string>>>({
  label: "paseo.chat.homes",
  initial: {},
});

/**
 * A daemon call about one agent (`agent`): to the host it lives on (`homes`), through its route; an agent not there is
 * on this daemon. An agent's own calls go this way, so a far lead's stop, sub-agents, jobs and find reach its host (the
 * human, 12-17: "Agent not found" on a far lead's chat).
 */
export const agentCall = operation({
  label: "paseo.chat.agentCall",
  input: z.object({
    agent: z.string(),
    method: z.string(),
    args: z.array(z.unknown()),
    /** its server, "" for this daemon, when the caller knows it: two servers can have an agent of one id */
    server: z.optional(z.string()),
  }),
  depends: { call: bridge.api["daemon.call"], homes: homes.controller },
  run: ({ call, homes }, { input: { agent, method, args, server } }) => {
    const now = homes.get();

    // an own key only: "constructor" is no agent's
    const routed = Object.hasOwn(now, agent) ? now[agent] : undefined;
    return call.run({ input: { method, args, server: (server ?? routed) || undefined } });
  },
});

const agentId = tag<string>({ label: "paseo.chat.homeAgent" });

/** Restart only this agent's watches when its chat moves to a different server. */
export const chatHost = resource({
  label: "paseo.chat.home",
  config: { agent: agentId.required },
  depends: { homes },
  factory: ({ homes }, { config: { agent } }) =>
    Object.hasOwn(homes, agent) ? (homes[agent] ?? "") : "",
});
