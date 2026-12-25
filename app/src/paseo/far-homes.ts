import { data, operation, type Operation, resource } from "@tinkered/core";

import { bridge } from "./bridge";
import { agents } from "./chat";
import { chatPlace } from "./chat-place";
import { homes } from "./homes";
import { dropSubagent, subagents } from "./subagents";

/** An agent's place: its id, and the server it is on, "" for this daemon. */
export type ChatPlace = { agent: string; server: string };

/** The chats on screen, each with the server its page is for; the newest page last. */
const shownChats = data<readonly ChatPlace[]>({ label: "paseo.chat.shownChats", initial: [] });

/**
 * Sets the server each of these agents is on ("" for this daemon, as chatPlace says it). A cached helper belongs to the
 * old server, even when the next server uses the same agent id.
 */
export const routeChats = operation({
  label: "paseo.chat.routeChats",
  depends: {
    homes: homes.controller,
    helpers: subagents.controller,
    drop: dropSubagent,
    place: chatPlace,
  },
  run: ({ homes, helpers, drop, place }, { input }: Operation.Ctx<Record<string, string>>) => {
    const now = new Map(Object.entries(homes.get()));
    const moved = Object.entries(input)
      .map(([agent, server]) => [agent, place({ agent, server })] as const)
      .filter(([agent, server]) => (now.get(agent) ?? "") !== server);
    if (moved.length === 0) return;

    for (const [agent, server] of moved) {
      for (const { id } of [...helpers.where({ agent }).get()]) {
        drop.run({ input: { agent, id } });
      }
      if (server) now.set(agent, server);
      else now.delete(agent);
    }
    homes.set(Object.fromEntries(now));
  },
});

/**
 * A page's hold on the chats it shows: a ref drawn on the page, with each agent's server. Two servers can have an agent
 * of one id, and `homes` names one server for an id: the page on screen says which.
 */
export const chatPlaces = resource({
  label: "paseo.chat.places",
  depends: { shown: shownChats.controller, routeChats },
  factory: ({ shown, routeChats }) => {
    const refs = new Map<string, (node: HTMLElement | null) => () => void>();
    return {
      of: (places: readonly ChatPlace[]) => {
        const key = JSON.stringify(places.map(({ agent, server }) => [agent, server]));
        const known = refs.get(key);
        if (known) return known;

        const hold = () => {
          const mine = places.map(({ agent, server }) => ({ agent, server }));
          shown.update((all) => [...all, ...mine]);
          routeChats.run({
            input: Object.fromEntries(mine.map(({ agent, server }) => [agent, server])),
          });
          return () => shown.update((all) => all.filter((one) => !mine.includes(one)));
        };
        refs.set(key, hold);
        return hold;
      },
    };
  },
});

/** A chat with an agent on a host opens: its reads and sends go to that host, routed through the daemon. */
export const chatOnHost = operation({
  label: "paseo.hosts.chat",
  depends: { shown: shownChats.controller, routeChats },
  run: ({ shown, routeChats }, { input: { server, agent } }: Operation.Ctx<ChatPlace>) => {
    // a link only pointed at never moves a chat on screen; its page says it as it shows (chatPlaces)
    if (shown.get().some((one) => one.agent === agent && one.server !== server)) return;

    routeChats.run({ input: { [agent]: server } });
  },
});

/**
 * Each lead and doer on a linked host (far.ts) in `homes`, so its chat reads, follows and sends through that host wherever it
 * shows: on its mission's page as a lead here does (the human, 12-17: "i should not care where it is, i just want to
 * always talk to the chat lead"). An id this daemon has too is its own agent's, but for the page of the other one. A
 * closed one here can be the copy a move left: it is the host's while that one is open or newer, as leadOf picks.
 */
export const farHomes = resource({
  label: "paseo.chat.farHomes",
  depends: {
    live: bridge.live.farLeads.where({}),
    doers: bridge.live.farDoers.where({}),
    hosts: bridge.live.farReach,
    agents: agents.controller,
    shown: shownChats.controller,
    homes: homes.controller,
    routeChats,
  },
  factory: ({ live, doers, hosts, agents, shown, homes, routeChats }, { defer }) => {
    const settle = () => {
      const far = [...live.get(), ...doers.get()];
      const rows = far.map((one) => [one.agent.id, one.server] as const);
      const now = Object.entries(homes.get());

      // one id on two hosts: the one it goes to now stays, while it is there
      const kept = new Set(
        now.flatMap(([id, server]) =>
          rows.some((one) => one[0] === id && one[1] === server) ? [id] : [],
        ),
      );

      const theirs = new Map(rows.map(([id]) => [id, far.filter((one) => one.agent.id === id)]));
      const here = new Set(
        agents.get().flatMap((one) => {
          const others = theirs.get(one.id) ?? [];
          const old = others.some(
            ({ agent }) => agent.status !== "closed" || agent.updatedAt > one.updatedAt,
          );
          // closed, and only opened from its host's page: that one's
          const moved = one.status === "closed" && (old || others.length === 0);
          return moved ? [] : [one.id];
        }),
      );

      const input = Object.fromEntries([
        ...now,
        ...rows.filter(([id]) => !kept.has(id)),
        ...[...now, ...rows].flatMap(([id]) => (here.has(id) ? [[id, ""] as const] : [])),
        ...shown.get().map((one) => [one.agent, one.server] as const),
      ]);
      routeChats.run({ input });
    };
    settle();

    defer(live.watch(settle));
    defer(doers.watch(settle));
    defer(hosts.watch(settle));
    defer(agents.watch(settle));
    defer(shown.watch(settle));
  },
});
