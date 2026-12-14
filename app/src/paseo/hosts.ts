import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import type { Agent, Workspace } from "./contract";
import { homes } from "./homes";

// Paseo's hosts, as Paseo's app has them (the human, 12-13: "connect to be host from mission. Make use of what's
// provided by paseo already"). The daemon keeps the hosts it reaches: its own, and each one added to it by a
// connection (ssh://host or a pairing link; the server refuses a plain address, host-rule.ts), and keeps them
// connected itself, as `paseo host` does from the command line. Mission lists them, adds one, turns one off or on, and removes one; the daemon does the rest.

type Directory = Awaited<ReturnType<DaemonClient["listHosts"]>>;

/** A host the daemon reaches, with how it is now. */
export type Host = Directory["hosts"][number];

/** The hosts as last read: the daemon's own name, and the hosts added to it. */
export type Hosts = {
  state: "idle" | "loading" | "done" | "failed";
  self: string;
  hosts: readonly Host[];
  error: string;
};

export const hostList = data<Hosts>({
  label: "paseo.hosts",
  initial: { state: "idle", self: "", hosts: [], error: "" },
});

const directory = z.custom<Directory>(
  (value) => typeof value === "object" && value !== null && "hosts" in value,
);

const summary = z.custom<Host>(
  (value) => typeof value === "object" && value !== null && "registrationId" in value,
);

/** Reads the daemon's hosts into `hostList`. */
export const loadHosts = operation({
  label: "paseo.hosts.load",
  input: z.object({}),
  depends: { call: bridge.api["daemon.call"], list: hostList.controller },
  run: async ({ call, list }) => {
    list.set({ ...list.get(), state: "loading", error: "" });
    const answer = await call.run({ input: { method: "listHosts", args: [] } });
    if (answer.kind === "failed") {
      list.set({ ...list.get(), state: "failed", error: answer.error });
      return answer;
    }

    const read = directory.parse(answer.value);
    list.set({ state: "done", self: read.self.label, hosts: read.hosts, error: "" });
    return { kind: "listed", count: read.hosts.length } as const;
  },
});

/** Adds a host by its connection, named `label` (none: the host's own name); the daemon connects to it. */
export const addHost = operation({
  label: "paseo.hosts.add",
  input: z.object({ connection: z.string().check(z.regex(/\S/)), label: z.string() }),
  depends: { call: bridge.api["daemon.call"], list: hostList.controller },
  run: async ({ call, list }, { input: { connection, label } }) => {
    // as typed or pasted: a space either side is no part of it
    const given = { connection: connection.trim(), label: label.trim() };
    const answer = await call.run({
      input: { method: "addHost", args: [given.label ? given : { connection: given.connection }] },
    });
    if (answer.kind === "failed") return answer;

    const added = summary.parse(answer.value);
    const now = list.get();
    list.set({
      ...now,
      hosts: [...now.hosts.filter((one) => one.registrationId !== added.registrationId), added],
    });
    return { kind: "added", status: added.status } as const;
  },
});

/** Turns a host off (the daemon lets it go, and keeps it listed) or on again. */
export const turnHost = operation({
  label: "paseo.hosts.turn",
  input: z.object({ registration: z.string(), on: z.boolean() }),
  depends: { call: bridge.api["daemon.call"], list: hostList.controller },
  run: async ({ call, list }, { input: { registration, on } }) => {
    const answer = await call.run({
      input: { method: "updateHost", args: [registration, { enabled: on }] },
    });
    if (answer.kind === "failed") return answer;

    const turned = summary.parse(answer.value);
    const now = list.get();
    list.set({
      ...now,
      hosts: now.hosts.map((one) => (one.registrationId === registration ? turned : one)),
    });
    return { kind: "turned", status: turned.status } as const;
  },
});

/** Removes a host: the daemon lets it go and forgets it. */
export const dropHost = operation({
  label: "paseo.hosts.remove",
  input: z.object({ registration: z.string() }),
  depends: { call: bridge.api["daemon.call"], list: hostList.controller },
  run: async ({ call, list }, { input: { registration } }) => {
    const answer = await call.run({ input: { method: "removeHost", args: [registration] } });
    if (answer.kind === "failed") return answer;

    const now = list.get();
    list.set({ ...now, hosts: now.hosts.filter((one) => one.registrationId !== registration) });
    return { kind: "removed" } as const;
  },
});

/** A host's workspaces and agents, as last read through the daemon; `state` says if a read runs or failed. */
export type HostView = {
  state: "loading" | "done" | "failed";
  workspaces: readonly Workspace[];
  agents: readonly Agent[];
  error: string;
};

/** Each host's view, by its server id. */
export const hostViews = data<Readonly<Record<string, HostView>>>({
  label: "paseo.hosts.views",
  initial: {},
});

/** Reads a host's workspaces and agents through the daemon (routed): what it read before stays while it reads. */
export const readHost = operation({
  label: "paseo.hosts.read",
  input: z.object({ server: z.string() }),
  depends: { read: bridge.api["host.read"], views: hostViews.controller },
  run: async ({ read, views }, { input: { server } }) => {
    const before = { workspaces: [], agents: [], ...views.get()[server] };
    views.set({ ...views.get(), [server]: { ...before, state: "loading", error: "" } });
    const answer = await read.run({ input: { server } });
    if (answer.kind === "failed") {
      views.set({ ...views.get(), [server]: { ...before, state: "failed", error: answer.error } });
      return answer;
    }

    const { workspaces, agents } = answer;
    views.set({ ...views.get(), [server]: { state: "done", workspaces, agents, error: "" } });
    return { kind: "read", workspaces: workspaces.length, agents: agents.length } as const;
  },
});

/** A chat with an agent on a host opens: its reads and sends go to that host, routed through the daemon. */
export const chatOnHost = operation({
  label: "paseo.hosts.chat",
  input: z.object({ server: z.string(), agent: z.string() }),
  depends: { homes: homes.controller },
  run: ({ homes }, { input: { server, agent } }) => {
    homes.set({ ...homes.get(), [agent]: server });
  },
});
