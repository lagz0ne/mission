import { data } from "@tinkered/core";

/**
 * The agents that live on another host, by id: the server id of their host. A chat with one reads, follows and sends
 * through Mission's daemon, routed to that host (src/paseo/host-chat.tsx). An agent not here is on this daemon.
 */
export const homes = data<Readonly<Record<string, string>>>({
  label: "paseo.chat.homes",
  initial: {},
});
