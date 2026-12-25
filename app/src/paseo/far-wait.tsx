import { resource, tag } from "@tinkered/core";
import { useData } from "@tinkered/react";

import { bridge } from "./bridge";
import type { Feed } from "./feed";
import { chatHost } from "./homes";
import { hostViews } from "./hosts";

// A chat of an agent on a linked server: what it says while it waits for that server.

const agentId = tag<string>({ label: "paseo.chat.farAgent" });

/** The linked server a chat's agent is on: its name, and whether it is out of reach. An agent of home: no name. */
export const farServer = resource({
  label: "paseo.chat.farServer",
  config: { agent: agentId.required },
  depends: (c) => ({
    home: chatHost({ agent: c.agent }),
    hosts: bridge.live.farReach,
    views: hostViews,
  }),
  factory: ({ home, hosts, views }) => {
    const server = home.get();
    if (!server) return { name: "", out: false };

    const known = Object.entries(hosts.get()).filter(([, one]) => one.server === server);
    const reach = known[0]?.[1].reach;
    // a host with no name is kept by its id, which says nothing to a person
    const [name = "Its server"] = known.map(([each]) => each).filter((each) => each !== server);
    return { name, out: reach === "out" || (reach !== "on" && views[server]?.out === true) };
  },
});

/** The first read of a linked chat that takes over a second says what it waits for; its place is kept from the start. */
export function FarWaiting({ agent }: { agent: string }) {
  const { name } = useData(farServer({ agent }));
  return name ? (
    <p
      data-far-waiting
      className="animate-in text-center text-xs text-muted-foreground delay-1000 fade-in-0 fill-mode-backwards"
    >
      Waiting for {name}…
    </p>
  ) : null;
}

/** At the newest end of a linked chat whose server went away: its lines stay, and the feed goes on by itself. */
export function FarOut({ feed }: { feed: Feed }) {
  const { name, out } = useData(farServer({ agent: feed.agent }));
  return feed.state === "out" && out ? (
    <p role="status" data-far-out className="text-center text-xs text-muted-foreground">
      {name} does not answer. New messages show when it is back.
    </p>
  ) : null;
}
