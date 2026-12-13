import { type Capsule, createScope, type Scope } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";

import { bridge } from "@/paseo/bridge";
import { link, paseoServer, type Link, type SpaceTold, type Told } from "@/paseo/bridge.server";

// Paseo's side of a test: Mission's server with its bridge on a fake daemon link, and what a tab
// installs to reach it. Only the daemon is fake; the mirror, the calls and the wire are the app's.

type Capsules = readonly Capsule.Installable[];

type Presets = NonNullable<Scope.RootOptions["presets"]>;

type Entries = Extract<Told, { kind: "all" }>["entries"];

type Spaces = Extract<SpaceTold, { kind: "spaces" }>["entries"];

/**
 * A daemon link with these agents (as the daemon lists them), told at each watch; `down`: out of
 * reach; `more`: its timelines, calls and watches. `tell` sends a change; `sent` keeps each message as `<agent>: <text>`. "boom" is refused,
 * as by a closed agent, and a text that ends in "unsent" fails, as when Paseo is down. `permits` keeps each answer to a
 * permission as `<agent> <request> <answer>`; the request "gone" is refused, as one already answered.
 */
export function fakeLink(
  entries: Entries,
  down = false,
  more: Partial<Pick<Link, "timeline" | "follow" | "permit" | "call" | "observe">> = {},
  spaces: Spaces = [],
) {
  const listeners = new Set<(told: Told) => void>();
  const spaceListeners = new Set<(told: SpaceTold) => void>();
  const sent: string[] = [];
  const permits: string[] = [];

  const link: Link = {
    watch: (listener) => {
      listeners.add(listener);
      const first = setTimeout(() => {
        listener({ kind: "reach", reach: down ? "out" : "on" });
        if (!down) listener({ kind: "all", entries });
      }, 0);
      return () => {
        clearTimeout(first);
        listeners.delete(listener);
      };
    },
    watchSpaces: (listener) => {
      spaceListeners.add(listener);
      const first = setTimeout(() => {
        if (down) return;
        listener({ kind: "spaces", entries: spaces });
        listener({ kind: "labels", labels: [] });
      }, 0);
      return () => {
        clearTimeout(first);
        spaceListeners.delete(listener);
      };
    },
    send: async (agent, text) => {
      if (text === "boom") throw new Error("agent a1 is closed");
      if (text.endsWith("unsent")) throw new Error("Paseo is down");
      sent.push(`${agent}: ${text}`);
    },
    timeline: () => Promise.reject(new Error("no timelines in this test")),
    follow: () => () => undefined,
    permit: async (agent, request, answer) => {
      if (request === "gone") throw new Error(`agent ${agent} has no permission ${request}`);
      permits.push(`${agent} ${request} ${JSON.stringify(answer)}`);
    },
    call: () => Promise.reject(new Error("no calls in this test")),
    observe: () => () => undefined,
    ...more,
  };
  const tell = (told: Told) => listeners.forEach((listener) => listener(told));
  const tellSpaces = (told: SpaceTold) => spaceListeners.forEach((listener) => listener(told));
  return { link, sent, permits, tell, tellSpaces };
}

/** The server's half: Paseo's bridge on `fake`, the services it serves, the preset of its link. */
export function serverSide(fake: Link) {
  const side = paseoServer({ url: "ws://test/ws" });
  return {
    capsules: [
      side,
      bridge.api({
        implement: {
          "agent.send": side.send,
          "agent.timeline": side.timeline,
          "agent.follow": side.follow,
          "agent.permit": side.permit,
          "daemon.call": side.call,
          "daemon.observe": side.observe,
        },
      }),
      bridge.live({ serve: true }),
    ],
    services: [bridge.api, bridge.live],
    presets: [preset(link, async () => fake)],
  };
}

/** The tab's half: the live agents and the calls, over the memory wire. */
export const tabSide = () => [
  bridge.live({ read: memory.client }),
  bridge.api({ remote: memory.client }),
];

/**
 * A server with Paseo's bridge on `fake`, and a tab joined to it: `first` makes the exits capsule each starts with; then the
 * wire, Paseo's half, then the tab's own capsules. Closing the tab closes the server.
 */
export async function joined(
  fake: Link,
  tab: { first: () => Capsule.Installable; capsules: Capsules; presets?: Presets },
) {
  const side = serverSide(fake);
  const server = await createScope({
    capsules: [tab.first(), ...side.capsules, memory.server({ services: side.services })],
    presets: side.presets,
  }).ready;
  const live = await createScope({
    capsules: [tab.first(), memory.client({ peer: server }), ...tabSide(), ...tab.capsules],
    presets: tab.presets ?? [],
  }).ready;
  live.onClose(async () => {
    await server.close();
  });
  return live;
}
