import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { resource } from "@tinkered/core";

import { bridge } from "./bridge";
import { cardSends } from "./card-sends";
import type { Observed, Update } from "./contract";
import type { TimelineMessage } from "./daemon";
import { homes } from "./homes";

// Paseo's client in the page, with no socket of its own: each call and each watch goes to Mission's
// server, which makes it on its one daemon link. Paseo's own `createPaseoApi` runs on it for the
// plugins, so they keep the whole Paseo API while the page loads none of the daemon's protocol.

/** A watch's observer, as Paseo's client takes it. */
type Observer = {
  snapshot(value: unknown): void;
  update(message: Update): void;
  binary?(payload: Uint8Array): void;
  error?(error: unknown): void;
};

/** One watch in the page: its observers, its first state, what came before an observer did. */
type Watch = {
  observers: Set<Observer>;
  snapshot: { value: unknown } | null;
  early: Update[];
  failed: boolean;
  ready: PromiseWithResolvers<unknown>;
};

/** The client's watches: the server streams each one. */
const watches = new Set([
  "observeAgents",
  "observeWorkspaces",
  "observeEvents",
  "observeAgentBackgroundWork",
  "observePluginRpc",
]);

// Agent files and project reads belong to the checkout. Gallery and settings
// requests still belong to the daemon that supplied the plugin.
const genuiReads = new Set([
  "genui.load_data",
  "genui.load_image",
  "genui.load_audio",
  "genui.project_changes",
  "genui.project_patches",
  "genui.project_commits",
  "genui.project_pull_request",
  "genui.project_threads",
  "genui.project_environments",
  "genui.project_environment",
]);

/**
 * The relay: a stand-in for Paseo's `DaemonClient` (`client`), and the watches it streams (`stream`). A call by name
 * goes to `daemon.call`, a watch to `daemon.observe`, an agent's timeline to `agent.follow`. Its close ends every watch.
 */
export const relay = resource({
  label: "paseo.relay",
  depends: {
    call: bridge.api["daemon.call"],
    homes: homes.controller,
    sends: cardSends.controller,
    observe: bridge.api["daemon.observe"],
    follow: bridge.api["agent.follow"],
  },
  factory: async ({ call, homes, sends, observe, follow }, { defer }) => {
    const lifetime = new AbortController();
    defer(lifetime.abort.bind(lifetime));

    const self = {
      /** A plugin can outlive the chat that opened it. Resolve the host at call time. */
      host: (agent: unknown) => {
        const now = homes.get();
        return typeof agent === "string" && Object.hasOwn(now, agent) ? now[agent] : undefined;
      },
      readHost: ([plugin, name, input]: unknown[]) => {
        if (plugin !== "genui" || typeof name !== "string" || !genuiReads.has(name)) {
          return undefined;
        }
        const id =
          input && typeof input === "object" && "agentId" in input ? input.agentId : undefined;
        return self.host(id);
      },
      route: (method: string, args: unknown[]) => {
        if (method === "invokePluginRpc") return { method, args, server: self.readHost(args) };
        if (method !== "sendAgentMessage") return { method, args };

        const [agent, text, raw] = args;
        const server = self.host(agent);
        if (!server) return { method, args };

        // A plain GenUI reply must not interrupt a linked lead. Keep an explicit send policy intact.
        const options = typeof raw === "object" && raw !== null ? raw : {};
        const behavior = "activeTurnBehavior" in options ? options.activeTurnBehavior : undefined;
        const sent = [agent, text, { ...options, activeTurnBehavior: behavior ?? "steer" }];
        return { method, args: sent, server };
      },
      /** A call by name; an options' `signal` stays in the page. */
      call: async (method: string, args: readonly unknown[]) => {
        const plain = args.map((arg) =>
          arg instanceof Object && "signal" in arg ? { ...arg, signal: undefined } : arg,
        );
        // The wire is JSON: an argument left out would come to the server as null, and Paseo's client fills only a
        // missing one with its default. `agents.ref(id).send(text)` (a genui button) would read null.sourceAgentId.
        const given = plain.slice(0, plain.findLastIndex((arg) => arg !== undefined) + 1);
        const answer = await call.run({ input: self.route(method, given) });
        if (answer.kind === "failed") throw new Error(answer.error);

        const [to] = args;
        if (method === "sendAgentMessage" && typeof to === "string") {
          sends.update((all) => ({ ...all, [to]: (all[to] ?? 0) + 1 }));
        }
        return answer.value;
      },
      /** A watch on the server: what it says goes to `told` until `signal` ends it; a lost stream says its error. */
      stream: async (
        method: string,
        args: readonly unknown[],
        signal: AbortSignal,
        told: (seen: Observed) => void,
      ) => {
        const both = AbortSignal.any([signal, lifetime.signal]);
        const plain = args.map((arg) =>
          arg instanceof Object && "signal" in arg ? { ...arg, signal: undefined } : arg,
        );
        try {
          const seen = await observe.run({ input: { method, args: plain }, signal: both });
          for await (const one of seen) told(one);
        } catch (error) {
          if (both.aborted) return;
          told({ kind: "error", error: error instanceof Error ? error.message : String(error) });
        }
      },
      /** A watch, as Paseo's `OwnedSubscription`: a new observer gets the first state and what came before it. */
      watch: (method: string, args: readonly unknown[]) => {
        const left = new AbortController();
        const watch: Watch = {
          observers: new Set(),
          snapshot: null,
          early: [],
          failed: false,
          ready: Promise.withResolvers(),
        };
        // a watch nobody waits on must not fail the page
        watch.ready.promise.catch(() => undefined);
        void self.stream(method, args, left.signal, (seen) => self.tell(watch, seen));

        const handle = {
          subscriptionId: null,
          ready: watch.ready.promise,
          subscribe: (observer: Observer) => {
            watch.observers.add(observer);
            if (watch.snapshot) observer.snapshot(watch.snapshot.value);
            for (const message of watch.early.splice(0)) observer.update(message);
            return () => void watch.observers.delete(observer);
          },
          release: async () => left.abort(),
        };
        return handle;
      },
      /** What the server says to a watch, to its observers. The first error ends it. */
      tell: (watch: Watch, seen: Observed) => {
        if (watch.failed || lifetime.signal.aborted) return;
        switch (seen.kind) {
          case "snapshot":
            watch.snapshot = { value: seen.value };
            watch.ready.resolve(seen.value);
            return watch.observers.forEach((observer) => observer.snapshot(seen.value));
          case "update":
            if (watch.observers.size === 0) watch.early.push(seen.message);
            return watch.observers.forEach((observer) => observer.update(seen.message));
          case "binary": {
            const payload = Uint8Array.from(atob(seen.data), (char) => char.charCodeAt(0));
            return watch.observers.forEach((observer) => observer.binary?.(payload));
          }
          case "error":
            watch.failed = true;
            watch.ready.reject(new Error(seen.error));
            return watch.observers.forEach((observer) => observer.error?.(new Error(seen.error)));
        }
      },
      /** An agent's timeline, as Paseo's `TimelineSubscription`: a call that stops it, with `ready` and `release`. */
      follow: (agent: string, handler: (message: TimelineMessage) => void) => {
        const left = new AbortController();
        const signal = AbortSignal.any([left.signal, lifetime.signal]);
        void follow
          .run({ input: { agent }, signal })
          .then(async (told) => {
            for await (const message of told) handler(message);
          })
          .catch(() => undefined);
        const handle = { ready: Promise.resolve(), release: async () => left.abort() };
        return Object.assign(left.abort.bind(left), handle);
      },
      /** A member of the client by name: a watch, the timeline, a local answer, or a call. */
      member: (name: string) => {
        if (watches.has(name)) return (...args: unknown[]) => self.watch(name, args);
        switch (name) {
          case "subscribeAgentTimeline":
            return self.follow;
          case "getLastServerInfoMessage":
            return () => info;
          case "getConnectionState":
            return () => ({ status: "connected" });
          case "ensureConnected":
            return () => undefined;
          // not a promise: `await` on the client must not call the server
          case "then":
            return undefined;
        }
        return (...args: unknown[]) => self.call(name, args);
      },
      /**
       * The client Paseo's API takes, made of the members above by name. A Proxy has no type of its own: this is where
       * the page says it is a DaemonClient (the server allows only the calls it lists).
       */
      client: new Proxy<DaemonClient>(Object.create(null), {
        get: (_, name) => (typeof name === "string" ? self.member(name) : undefined),
      }),
    };

    // Paseo's API reads the server's id at once, to name it on a new agent.
    const info = await self.call("getLastServerInfoMessage", []).catch(() => null);
    return self;
  },
});
