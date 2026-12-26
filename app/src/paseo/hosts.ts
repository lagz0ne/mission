import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import type { Agent, HostSeen, Workspace } from "./contract";
import { readFault } from "./read-fault";

// Paseo's hosts, as Paseo's app has them (the human, 12-13: "connect to be host from mission. Make use of what's
// provided by paseo already"). The daemon keeps the hosts it reaches: its own, and each one added to it by a
// connection (ssh://host or a pairing link; the server refuses a plain address, host-rule.ts), and keeps them
// connected itself, as `paseo host` does from the command line. Mission lists them, adds one, turns one off or on, and removes one; the daemon does the rest.

type Directory = Awaited<ReturnType<DaemonClient["listHosts"]>>;

/** A host the daemon reaches, with how it is now. */
export type Host = Directory["hosts"][number];

/** The hosts as last read: the daemon's own name and id, and the hosts added to it. */
export type Hosts = {
  state: "idle" | "loading" | "done" | "failed";
  self: string;
  selfId?: string;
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

// Only the latest list request may settle. Replay successful changes made
// during that request, including removals, over its complete directory.
const hostEdits = resource({
  label: "paseo.hosts.edits",
  factory: () => {
    let active: Map<string, Host | null> | undefined;
    return {
      start: () => (active = new Map<string, Host | null>()),
      record: (id: string, host: Host | null) => active?.set(id, host),
      merge: (hosts: readonly Host[], changes: Map<string, Host | null>) => {
        const rows = [...hosts];
        for (const [id, host] of changes) {
          const at = rows.findIndex((one) => one.registrationId === id);
          if (at >= 0) rows.splice(at, 1, ...(host ? [host] : []));
          else if (host) rows.push(host);
        }
        return rows;
      },
      finish: (read: Map<string, Host | null>) => {
        if (read !== active) return false;
        active = undefined;
        return true;
      },
    };
  },
});

/** Reads the daemon's hosts into `hostList`. */
export const loadHosts = operation({
  label: "paseo.hosts.load",
  input: z.object({}),
  depends: {
    readFault,
    call: bridge.api["daemon.call"],
    list: hostList.controller,
    edits: hostEdits,
  },
  run: async ({ readFault, call, list, edits }) => {
    const reading = edits.start();
    list.set({ ...list.get(), state: "loading", error: "" });

    // offline, the socket fails the call unsent and it throws a fault of the wire: a failed list with why, as
    // terms.ts listTerminals does (mission/bugee b-offline-link); the list never stays "loading"
    const answer = await call.run({ input: { method: "listHosts", args: [] } }).catch(readFault);
    const current = edits.finish(reading);
    if (answer.kind === "failed") {
      if (current) {
        list.set({ ...list.get(), state: "failed", error: answer.error });
      }
      return answer;
    }

    const read = directory.parse(answer.value);
    if (current) {
      list.set({
        state: "done",
        self: read.self.label,
        selfId: read.self.serverId,
        hosts: edits.merge(read.hosts, reading),
        error: "",
      });
    }
    return { kind: "listed", count: read.hosts.length } as const;
  },
});

/** Adds a host by its connection, named `label` (none: the host's own name); the daemon connects to it. */
export const addHost = operation({
  label: "paseo.hosts.add",
  input: z.object({ connection: z.string().check(z.regex(/\S/)), label: z.string() }),
  depends: { call: bridge.api["daemon.call"], list: hostList.controller, edits: hostEdits },
  run: async ({ call, list, edits }, { input: { connection, label } }) => {
    // as typed or pasted: a space either side is no part of it
    const given = { connection: connection.trim(), label: label.trim() };
    const answer = await call.run({
      input: { method: "addHost", args: [given.label ? given : { connection: given.connection }] },
    });
    if (answer.kind === "failed") return answer;

    const added = summary.parse(answer.value);
    edits.record(added.registrationId, added);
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
  depends: { call: bridge.api["daemon.call"], list: hostList.controller, edits: hostEdits },
  run: async ({ call, list, edits }, { input: { registration, on } }) => {
    const answer = await call.run({
      input: { method: "updateHost", args: [registration, { enabled: on }] },
    });
    if (answer.kind === "failed") return answer;

    const turned = summary.parse(answer.value);
    edits.record(registration, turned);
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
  depends: { call: bridge.api["daemon.call"], list: hostList.controller, edits: hostEdits },
  run: async ({ call, list, edits }, { input: { registration } }) => {
    const answer = await call.run({ input: { method: "removeHost", args: [registration] } });
    if (answer.kind === "failed") return answer;

    edits.record(registration, null);
    const now = list.get();
    list.set({
      ...now,
      hosts: now.hosts.filter((one) => one.registrationId !== registration),
    });
    return { kind: "removed" } as const;
  },
});

/**
 * A host's workspaces and agents, as last read through the daemon. `state` says if a read runs or failed; `read`, that
 * one has landed (till then the page has nothing to count); `out`, that its agents' watch lost the host.
 */
export type HostView = {
  state: "loading" | "done" | "failed";
  read: boolean;
  out: boolean;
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
  depends: { readFault, read: bridge.api["host.read"], views: hostViews.controller },
  run: async ({ readFault, read, views }, { input: { server } }) => {
    const before = { read: false, out: false, workspaces: [], agents: [], ...views.get()[server] };
    views.set({ ...views.get(), [server]: { ...before, state: "loading", error: "" } });
    const answer = await read.run({ input: { server } }).catch(readFault);
    // what the watch said while it read stays
    const now = { ...before, ...views.get()[server] };
    if (answer.kind === "failed") {
      views.set({ ...views.get(), [server]: { ...now, state: "failed", error: answer.error } });
      return answer;
    }

    const { workspaces, agents } = answer;
    views.set({
      ...views.get(),
      [server]: { ...now, state: "done", read: true, workspaces, agents, error: "" },
    });
    return { kind: "read", workspaces: workspaces.length, agents: agents.length } as const;
  },
});

/**
 * What a host's watch said, put in its view: its agents, one changed, one gone; out of reach, the agents stay. The read
 * alone says the page is read: the watch can answer first, before the workspaces come.
 */
export const hostSaw = operation({
  label: "paseo.hosts.saw",
  input: z.object({ server: z.string(), seen: z.custom<HostSeen>() }),
  depends: { views: hostViews.controller },
  run: ({ views }, { input: { server, seen } }) => {
    const before: HostView = {
      state: "loading",
      read: false,
      out: false,
      workspaces: [],
      agents: [],
      error: "",
      ...views.get()[server],
    };
    const { agents } = before;
    switch (seen.kind) {
      case "all":
        views.set({ ...views.get(), [server]: { ...before, out: false, agents: seen.agents } });
        return { kind: "all", agents: seen.agents.length } as const;
      case "agent":
        views.set({
          ...views.get(),
          [server]: {
            ...before,
            agents: agents.some((one) => one.id === seen.agent.id)
              ? agents.map((one) => (one.id === seen.agent.id ? seen.agent : one))
              : [seen.agent, ...agents],
          },
        });
        return { kind: "agent", id: seen.agent.id } as const;
      case "gone":
        views.set({
          ...views.get(),
          [server]: { ...before, agents: agents.filter((one) => one.id !== seen.id) },
        });
        return { kind: "gone", id: seen.id } as const;
      case "out":
        views.set({ ...views.get(), [server]: { ...before, out: true } });
        return { kind: "out" } as const;
    }
  },
});

const hostTag = tag<string>({ label: "paseo.hosts.server" });

/**
 * Keeps a host's agents live in its view while one of its pages shows, as the host's daemon tells each change. A watch
 * that ends (the server ends it when the host's route drops) or fails watches again while the page shows: after 1 s,
 * then slower, at most every 30 s; the page shows what it read last meanwhile (bugee xr2 item 21: it stayed so until
 * the next visit).
 */
export const watchHost = resource({
  label: "paseo.hosts.watch",
  config: { server: hostTag.required },
  depends: { watch: bridge.api["host.agents"], saw: hostSaw },
  factory: ({ watch, saw }, { config, defer }) => {
    const server = config.server;
    const left = new AbortController();
    defer(() => left.abort());

    // the watches since one last told an agent: the wait before the next doubles with each
    const held = { tries: 0 };
    const once = () =>
      watch
        .run({ input: { server }, signal: left.signal })
        .then(async (told) => {
          for await (const seen of told) {
            if (seen.kind !== "out") held.tries = 0;
            saw.run({ input: { server, seen } });
          }
        })
        .catch(() => undefined);
    // a pause the page's leave cuts short; its watch for the leave goes when the pause ends
    const pause = (ms: number) =>
      new Promise<void>((done) => {
        const cut = () => (clearTimeout(timer), done());
        const timer = setTimeout(() => (left.signal.removeEventListener("abort", cut), done()), ms);
        left.signal.addEventListener("abort", cut, { once: true });
      });
    const again = async (): Promise<void> => {
      await once();
      if (left.signal.aborted) return;

      await pause(Math.min(30_000, 1_000 * 2 ** held.tries));
      held.tries += 1;
      if (!left.signal.aborted) return again();
    };

    void again();
    return server;
  },
});
