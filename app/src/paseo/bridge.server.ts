import { terminalVisibility } from "@repo/server/terminal-visibility.ts";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { capsule, channel, operation, type Operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import {
  type Agent,
  agents,
  daemonReach,
  type FileRead,
  type HostRead,
  type HostSeen,
  humanMessageId,
  humanMessagePrefix,
  type Label,
  labels,
  type Observed,
  paseoApi,
  type PermitAnswer,
  type TermInput,
  type TermSeen,
  type Update,
  type Workspace,
  workspaces,
} from "./contract";
import type { TimelineCursor, TimelineMessage, TimelinePage } from "./daemon";
import { sentFile } from "./file-contract";
import { hostRefusal } from "./host-rule";
import {
  farDoers,
  farLeads,
  farReach,
  type FarHost,
  type FarLead,
  type FarReach,
  offWords,
} from "./far";
import { type HostEntry, hostEntries, hostNames } from "./far-names.server";
import { daemonEnv, otherDaemon, ownDaemon, textOf } from "./own.server";
import { peerOf } from "./peer";
import { paseoApiModule } from "./paseo-api";
import { sentFiles } from "./sent-files.server";
import { turnEnds } from "./turn-end.server";

// The server's one link to the Paseo daemon. It mirrors the daemon's agents into the live cells the
// tabs read, and makes the calls the tabs ask for.

/** An agent as the daemon lists it, with its project (none in a change that has none). */
export type Entry = {
  agent: Awaited<ReturnType<DaemonClient["fetchAgents"]>>["entries"][number]["agent"];
  project: Awaited<ReturnType<DaemonClient["fetchAgents"]>>["entries"][number]["project"] | null;
};

/** A watch of the daemon's agents. */
type Owned = ReturnType<DaemonClient["observeAgents"]>;

/** What the link tells the mirror: every agent, one that changed or went, and whether it is in reach. */
export type Told =
  | { kind: "all"; entries: readonly Entry[] }
  | { kind: "upsert"; entry: Entry }
  | { kind: "remove"; id: string }
  | { kind: "reach"; reach: "on" | "out" };

/** A workspace as the daemon lists it. */
type Space = Awaited<ReturnType<DaemonClient["fetchWorkspaces"]>>["entries"][number];

/** What the link tells the workspaces' mirror: every workspace or label at each connect, then each change. */
export type SpaceTold =
  | { kind: "spaces"; entries: readonly Space[] }
  | { kind: "space"; entry: Space }
  | { kind: "space-gone"; id: string }
  | { kind: "labels"; labels: readonly Label[] }
  | { kind: "label"; label: Label }
  | { kind: "label-gone"; name: string };

type Size = { rows: number; cols: number };
type PreferredSize = () => Size | undefined;

/** A file's bytes for a daemon, with its name and type. */
export type UploadFile = { fileName: string; mimeType: string; bytes: Uint8Array };

/** A daemon's answer to one: where the file is on its machine, or why not. */
type Uploaded = Awaited<ReturnType<DaemonClient["uploadFile"]>>;

/** A single idle check owns and closes this route. */
export type IdleRoute = {
  getLastServerInfoMessage(): unknown;
  fetchAgents(ask: Parameters<DaemonClient["fetchAgents"]>[0]): Promise<unknown>;
  listAgentQueue(id: string): Promise<unknown>;
  close(): Promise<void>;
};

/** What the server asks of the daemon. A test fakes this shape, not the client. */
export type Link = {
  /** Server-only access to a linked host's daemon. */
  via?: (server: string) => Promise<DaemonClient>;
  idleRoute?: (server: string) => Promise<IdleRoute>;
  /** Follows the agents: all of them at each connect, then each change. The call it gives stops it. */
  watch(listener: (told: Told) => void): () => void;
  /** Follows the workspaces and their labels: all of them at each connect, then each change. The call it gives stops it. */
  watchSpaces(listener: (told: SpaceTold) => void): () => void;
  /**
   * A message to an agent: on this daemon, or with `server` on that host, through its route. `id`: the tab's id for it
   * (humanMessageId), checked by the call's input.
   */
  send(agent: string, text: string, server?: string, id?: string): Promise<unknown>;
  /** Writes a file on the machine of the agent's daemon: this one, or with `server` that host, through its route. */
  upload(agent: string, file: UploadFile, server?: string): Promise<Uploaded>;
  /**
   * The newest items of an agent's timeline, or with `after` the items past that cursor (a reset page if it is lost),
   * or with `before` the items before it.
   */
  timeline(
    agent: string,
    limit: number,
    after?: TimelineCursor,
    before?: TimelineCursor,
    server?: string,
  ): Promise<TimelinePage>;
  /**
   * Follows an agent's timeline; the call it gives stops that. A host's follow whose route cannot open, or drops,
   * calls `ended`: it streams no more (timelineVia).
   */
  follow(agent: string, listener: (message: TimelineMessage) => void, server?: string, ended?: () => void): () => void;
  /** The human's answer to a permission an agent waits on. */
  permit(agent: string, request: string, answer: PermitAnswer, server?: string): Promise<unknown>;
  /** Any call of the daemon's client, by its method name; with `server`, of that host's, through its route. */
  call(method: string, args: readonly unknown[], server?: string): Promise<unknown>;
  /** A watch by name, routed through a linked host when given. The returned call releases it. */
  observe(
    method: string,
    args: readonly unknown[],
    listener: (seen: Observed) => void,
    server?: string,
  ): () => void;
  /** Explicit links and implicit local links share a terminal owner. */
  localId?: () => string | undefined;
  /** The server id of the daemon beside home, while both run and once it has told it: its agents are in `watch` too. */
  besideId?: () => string | undefined;
  /**
   * Follows a terminal: the replay of its screen, then its output, then its end; with `server`, of that host's, through
   * its route. The call it gives stops it.
   */
  term(
    terminal: string,
    listener: (seen: TermSeen) => void,
    server?: string,
    preferred?: PreferredSize,
  ): () => void;
  /**
   * Keys or a new size for a terminal: this daemon's throws when its link is gone. With `server`, of that host's,
   * through its route: `told` hears null once they are sent, or why not.
   */
  input(
    terminal: string,
    message: TermInput,
    server?: string,
    told?: (error: string | null) => void,
  ): void;
  /** A file of a workspace, as Paseo reads it: its kind, its type, its size, and its bytes up to `most`. */
  file(
    dir: string,
    path: string,
    most: number,
    server?: string,
  ): Promise<{ kind: string; mime: string; size: number; bytes: Uint8Array }>;
  /** Follows a host's agents through its route: all of them, then each change. The call it gives stops it. */
  watchHost(server: string, listener: (told: Told) => void): () => void;
  /** A host added to the daemon: its workspaces and agents, read through the daemon (routed), never a client of its own. */
  host(server: string): Promise<{ spaces: readonly Space[]; entries: readonly Entry[] }>;
  /** The hosts the daemon links to, as its listHosts gives them (the far leads' watch reads them). */
  hosts(): Promise<unknown>;
};

/**
 * The client's calls a tab may make, for the plugins' Paseo API (`createPaseoApi` calls these): the async ones.
 * Not the connection's own (connect, close) or the client's local stores (agentQueue).
 */
const calls = new Set([
  "addHost",
  "addProject",
  "archiveAgent",
  "archiveWorkspace",
  "buildAgentForkContext",
  "cancelAgent",
  "captureTerminal",
  "cloneGithubProject",
  "createAgent",
  "createProjectDirectory",
  "createTerminal",
  "createWorkspace",
  "detachAgent",
  "fetchAgent",
  "fetchAgentHistory",
  "fetchAgentTimeline",
  "fetchAgents",
  "fetchProviderSubagentTimeline",
  "fetchRecentProviderSessions",
  "fetchWorkspaces",
  "findWorkspace",
  "getCheckoutDiff",
  "getCommitFileDiff",
  "getDaemonConfig",
  "getDirectorySuggestions",
  "getLastServerInfoMessage",
  "getPluginCatalog",
  "getProviderDiagnostic",
  "getProvidersSnapshot",
  "importAgent",
  "invokePluginRpc",
  "killTerminal",
  "listAgentBackgroundWork",
  "listAgentQueue",
  "listAvailableProviders",
  "listCheckoutCommits",
  "listCommands",
  "listDirectory",
  "listHosts",
  "listPlugins",
  "listProjects",
  "listProviderControls",
  "listProviderFeatures",
  "listProviderModels",
  "listProviderModes",
  "listProviderSubagents",
  "listProviderUsage",
  "listTerminals",
  "listWorkspaceLabels",
  "openProject",
  "patchDaemonConfig",
  "promoteAgentQueueItem",
  "refreshAgent",
  "refreshProvidersSnapshot",
  "removeHost",
  "renameTerminal",
  "respondToPermission",
  "rewindAgent",
  "searchAgentTimeline",
  "sendAgentMessage",
  "setAgentFeature",
  "setAgentMetadata",
  "setAgentMode",
  "setAgentModel",
  "setAgentOptions",
  "setAgentThinkingOption",
  "setWorkspaceBaseBranch",
  "setWorkspaceLabel",
  "setWorkspaceMetadata",
  "setWorkspacePinned",
  "setWorkspaceTitle",
  "switchAgentProvider",
  "stopAgentBackgroundWork",
  "updateAgent",
  "updateHost",
  "waitForFinish",
  "withdrawAgentQueueItem",
]);

/** The client's watches a tab may hold: each gives an owned subscription. */
const watches = new Set([
  "observeAgents",
  "observeWorkspaces",
  "observeEvents",
  "observeAgentBackgroundWork",
  "observePluginRpc",
  "observeTerminals",
]);

/** The daemon's socket, as this machine runs it. */
export const daemonUrl = tag<string>({ label: "paseo.server.url" });

/** Paseo's daemon client, loaded when the link opens. */
const daemonClientModule = resource({
  label: "module:@getpaseo/client/internal/daemon-client",
  factory: async () => {
    const { DaemonClient } = await import("@getpaseo/client/internal/daemon-client");
    return { DaemonClient };
  },
});

/** Paseo's host client, loaded when the link opens: it reaches a daemon's Unix socket, with its token. */
const hostClientModule = resource({
  label: "module:@getpaseo/client/node",
  factory: async () => {
    const { createHostTransportFactory } = await import("@getpaseo/client/node");
    return { createHostTransportFactory };
  },
});

/** Paseo's routes to a host through the daemon, loaded when the link opens: a host's agents chat through them. */
const routeModule = resource({
  label: "module:@getpaseo/client/internal/hosts",
  factory: async () => {
    const { createHostChannelTransport } = await import("@getpaseo/client/internal/hosts");
    return { createHostChannelTransport };
  },
});

/**
 * Why a call to Paseo failed, for a person: Paseo's own words, which its client's error keeps apart (`userMessage`); its
 * message has the request's name and code after them ("requestType=hosts.route.open.request code=host_offline").
 */
const whyOf = operation({
  label: "paseo.server.why",
  run: (_, { input: failed }: Operation.Ctx<unknown>): string => {
    if (!(failed instanceof Error)) return String(failed);
    return "userMessage" in failed && typeof failed.userMessage === "string" ? failed.userMessage : failed.message;
  },
});

/**
 * A terminal followed through a daemon's client, as the wire carries it: its bytes as base64, a replay that begins with
 * the screen's size and ends when the screen is live, and its end. A terminal that is not there ends with the daemon's
 * own words ("Terminal not found"): the client throws them as a DaemonRpcError, whose message adds its class and the
 * request's type, so the page reads its `userMessage`. Gives the call that lets it go.
 */
export const followTerm = operation({
  label: "paseo.server.term.follow",
  run: (
    _,
    {
      input: { client, terminal, listener },
    }: Operation.Ctx<{
      client: Pick<DaemonClient, "observeTerminal">;
      terminal: string;
      listener: (seen: TermSeen) => void;
    }>,
  ) => {
    const owned = client.observeTerminal(terminal, (event) => {
      const replay =
        event.type === "output" ? { type: "data" as const, data: event.data } : event.replay;
      if (replay.type === "data") {
        listener({ kind: "data", data: Buffer.from(replay.data).toString("base64") });
      } else if (replay.type === "begin") {
        listener({ kind: "begin", rows: replay.rows ?? null, cols: replay.cols ?? null });
      } else {
        listener({ kind: "ready" });
      }
    });
    // a terminal that is not there says so in the first answer; one that exits, in its last
    owned.ready.then(
      (first) => {
        if (first.error !== null) listener({ kind: "end", error: first.error });
      },
      (failed: unknown) => {
        const said =
          failed instanceof Error && "userMessage" in failed && typeof failed.userMessage === "string"
            ? failed.userMessage
            : String(failed);
        listener({ kind: "end", error: said });
      },
    );
    owned.subscribe({
      // the first answer is read from `ready` above
      snapshot: () => void owned.subscriptionId,
      update: (message) => {
        if (message.type === "terminal_stream_exit") {
          listener({ kind: "end", error: message.payload.error ?? null });
        }
      },
    });
    return () => void owned.release().catch(() => undefined);
  },
});

/** A daemon's client, as a terminal's follow and keys need it: its streams, its input, whether its link holds. */
type TermClient = Pick<DaemonClient, "observeTerminal" | "subscribeConnectionStatus" | "sendTerminalInput">;

/** How often a host's terminal follow opens its route again after it drops, and the first wait, in ms (it doubles). */
const reopenTries = 4;
const reopenAfter = 500;

/**
 * A terminal followed on the daemon that has it: this one, or with `server` a host's, through its route (`via`). A
 * route that cannot open ends the follow with why; one that drops is opened again (`reopenTries` times, waits that
 * double), and the follow with it, as a terminal here comes back with its daemon; only then the follow ends with why.
 * Never Paseo's "Terminal not found", so a tab cannot read a host it does not reach as a terminal that is gone. Gives the
 * call that lets it go, also before the route opens.
 */
export const followVia = operation({
  label: "paseo.server.term.via",
  depends: { followTerm, whyOf },
  run: (
    { followTerm, whyOf },
    {
      input: { via, terminal, listener, server, preferred },
      clock,
    }: Operation.Ctx<{
      via: (server?: string) => Promise<TermClient>;
      preferred?: PreferredSize;
      terminal: string;
      listener: (seen: TermSeen) => void;
      server?: string;
    }>,
  ) => {
    const quit = new AbortController();
    // `tried`: the reopens since the terminal was last ready; a route that drops before then does not start again at 0
    const held: { stops: (() => void)[]; dropped: boolean; tried: number } = {
      stops: [],
      dropped: false,
      tried: 0,
    };
    const told = (seen: TermSeen) => {
      if (seen.kind === "ready") held.tried = 0;
      listener(seen);
    };
    const letGo = () => {
      for (const stop of held.stops.splice(0)) stop();
    };
    const open = (on: TermClient) => {
      if (quit.signal.aborted) return;

      held.dropped = false;
      // On a route reopen only the current owner can set the PTY size. A presence probe has no grid.
      const size = preferred?.();
      if (size) {
        try {
          on.sendTerminalInput(terminal, {
            type: "resize",
            rows: size.rows,
            cols: size.cols,
            intent: "claim",
          });
        } catch (failed) {
          listener({
            kind: "end",
            error: failed instanceof Error ? failed.message : String(failed),
          });
          return;
        }
      }
      held.stops.push(followTerm.run({ input: { client: on, terminal, listener: told } }));
      if (server === undefined) return;

      // the status watch tells the state now, then each change: a drop lets this follow go, and opens a new route
      held.stops.push(
        on.subscribeConnectionStatus((state) => {
          if (state.status !== "disconnected" || held.dropped || quit.signal.aborted) return;
          held.dropped = true;
          queueMicrotask(() => {
            letGo();
            void again();
          });
        }),
      );
    };
    const again = async (): Promise<void> => {
      const tried = held.tried;
      if (tried >= reopenTries) {
        listener({ kind: "end", error: `The route to host ${server ?? ""} closed` });
        return;
      }

      const waited = await clock.sleep(reopenAfter * 2 ** tried, quit.signal).then(
        () => true,
        () => false,
      );
      if (!waited) return;

      held.tried = tried + 1;
      const on = await via(server).catch(() => null);
      if (quit.signal.aborted) return;
      if (on === null) return again();

      open(on);
    };

    void via(server).then(open, (failed: unknown) => {
      if (quit.signal.aborted) return;
      const why = whyOf.run({ input: failed });
      listener({ kind: "end", error: `Host ${server ?? ""} out of reach: ${why}` });
    });
    return () => {
      quit.abort();
      letGo();
    };
  },
});

/** What a watch of the daemon's client is told, as the link's observer says it on the wire. */
type Observer = {
  snapshot: (value: unknown) => void;
  update: (message: Update) => void;
  binary: (payload: Uint8Array) => void;
  error: (error: unknown) => void;
};

/** A daemon's client, as a watch by name needs it: its watches (found by name), whether its link holds. */
type WatchClient = Pick<DaemonClient, "subscribeConnectionStatus">;

/**
 * A watch of the daemon's client by its method name, on the daemon that has it: this one, or with `server` a host's,
 * through its route (`via`). A route that cannot open, or that drops, ends the watch with an error: the tab's watch
 * opens it again (watchSubagents), as a far chat's follow does (timelineVia; bugee xr2 item 9). Gives the call that lets
 * it go, also before the route opens.
 */
export const observeVia = operation({
  label: "paseo.server.observe.via",
  run: (
    _,
    {
      input: { via, method, args, observer, server },
    }: Operation.Ctx<{
      via: (server?: string) => Promise<WatchClient>;
      method: string;
      args: readonly unknown[];
      observer: Observer;
      server?: string;
    }>,
  ) => {
    const held: { gone: boolean; ended: boolean; stops: (() => void)[] } = {
      gone: false,
      ended: false,
      stops: [],
    };
    // the one way a watch ends: once, with why; nothing after it ends, or after it is let go
    const live = () => !held.gone && !held.ended;
    const finish = (error: unknown) => {
      if (!live()) return;
      held.ended = true;
      observer.error(error);
    };
    const end = (why: string) => finish(new Error(`Host ${server ?? ""} out of reach: ${why}`));
    // what the daemon's watch says, only while it is live
    const guarded: Observer = {
      snapshot: (value) => void (live() && observer.snapshot(value)),
      update: (message) => void (live() && observer.update(message)),
      binary: (payload) => void (live() && observer.binary(payload)),
      error: finish,
    };
    const open = (on: WatchClient) => {
      if (held.gone) return;

      const owned: Owned = Reflect.apply(Reflect.get(on, method), on, args);
      owned.ready.catch(finish);
      held.stops.push(() => void owned.release().catch(() => undefined));
      owned.subscribe(guarded);
      if (server === undefined) return;

      // the status watch tells the state now, then each change: a drop ends this watch
      held.stops.push(
        on.subscribeConnectionStatus((state) => {
          if (state.status === "disconnected") end("its route dropped");
        }),
      );
    };

    // a route that cannot open ends it with why; a watch that throws as it opens (a method an older host lacks) too
    void via(server).then(
      (on) => {
        try {
          open(on);
        } catch (error) {
          finish(error);
        }
      },
      (failed: unknown) => end(failed instanceof Error ? failed.message : String(failed)),
    );
    return () => {
      held.gone = true;
      for (const stop of held.stops.splice(0)) stop();
    };
  },
});

/** A daemon's client, as an agent's timeline follow needs it: the stream of one agent, whether its link holds. */
type TimelineClient = Pick<DaemonClient, "subscribeAgentTimeline" | "subscribeConnectionStatus">;

/**
 * An agent's timeline followed on the daemon that has it: this one, or with `server` a host's, through its route
 * (`via`). A host's route that cannot open, or that drops, ends the follow (`ended`): the tab's feed opens it again and
 * reads what came meanwhile, so a far chat never waits on a stream that nothing feeds (bugee xr2 item 6). Home's own
 * link comes back by itself, and its rounds wake the feed. Gives the call that lets it go, also before the route opens.
 */
export const timelineVia = operation({
  label: "paseo.server.timeline.via",
  run: (
    _,
    {
      input: { via, agent, listener, server, ended },
    }: Operation.Ctx<{
      via: (server?: string) => Promise<TimelineClient>;
      agent: string;
      listener: (message: TimelineMessage) => void;
      server?: string;
      ended?: () => void;
    }>,
  ) => {
    const held: { gone: boolean; stops: (() => void)[] } = { gone: false, stops: [] };
    const end = () => {
      if (!held.gone && server !== undefined) ended?.();
    };
    const open = (on: TimelineClient) => {
      if (held.gone) return;

      const followed = on.subscribeAgentTimeline(agent, listener);
      // A failed subscribe reaches the listener as an error message; the promise has nothing more to say.
      followed.ready.catch(() => undefined);
      held.stops.push(followed);
      if (server === undefined) return;

      // the status watch tells the state now, then each change: a drop ends this follow
      held.stops.push(
        on.subscribeConnectionStatus((state) => {
          if (state.status === "disconnected") end();
        }),
      );
    };

    void via(server).then(open, end);
    return () => {
      held.gone = true;
      for (const stop of held.stops.splice(0)) stop();
    };
  },
});

/**
 * Keys or a new size to a host's terminal, through its route (`via`): sent, or why not (no route, or its link gone),
 * never a throw that nobody hears.
 */
export const inputVia = operation({
  label: "paseo.server.term.input",
  depends: { whyOf },
  run: async (
    { whyOf },
    {
      input: { via, terminal, message, server },
    }: Operation.Ctx<{
      via: (server?: string) => Promise<TermClient>;
      terminal: string;
      message: TermInput;
      server?: string;
    }>,
  ) => {
    try {
      (await via(server)).sendTerminalInput(terminal, message);
      return { kind: "sent" } as const;
    } catch (failed) {
      return {
        kind: "failed",
        error: whyOf.run({ input: failed }),
      } as const;
    }
  },
});

/**
 * Keep the human's message human without changing its text: the tab's own id (humanMessageId, made in the tab), else
 * for a pasted peer prompt one minted here. Like Paseo, mint an id only if none was supplied. An id with the human mark
 * in another shape is refused: the mark is the tab's, never text an agent wrote.
 */
export const humanSend = resource({
  label: "paseo.server.humanSend",
  depends: { peerOf },
  factory: ({ peerOf }) => {
    const id = (text: unknown, given?: string) => {
      if (given !== undefined) return { messageId: humanMessageId.parse(given) };
      return typeof text === "string" && peerOf.fromText(text)
        ? { messageId: humanMessagePrefix + crypto.randomUUID() }
        : undefined;
    };

    const positions: Readonly<Record<string, number>> = {
      sendAgentMessage: 2,
      switchAgentProvider: 1,
    };
    const withId = (raw: object, text: unknown) => {
      const given = "messageId" in raw ? raw.messageId : undefined;
      if (typeof given === "string" && given.startsWith(humanMessagePrefix)) {
        humanMessageId.parse(given);
      }
      if ("messageId" in raw || "sourceAgentId" in raw) return undefined;
      return id(text);
    };

    return {
      id,
      args: (method: string, args: readonly unknown[]) => {
        const at = positions[method];
        if (!at) return args;
        const raw = args[at] ?? {};
        if (typeof raw !== "object") return args;

        const text = at === 2 ? args[1] : "text" in raw ? raw.text : undefined;
        const mark = withId(raw, text);
        return mark ? [...args.slice(0, at), { ...raw, ...mark }, ...args.slice(at + 1)] : args;
      },
    };
  },
});

/**
 * The daemons, through `@getpaseo/client` on the server: home, the one the config's daemon word names; other, the one
 * beside it while both run (null: none). Each connects, and again after a loss, by itself; at each connect the agents
 * are read whole again, so a tab never keeps an agent the daemon forgot.
 */
export const daemonLinks = resource({
  label: "paseo.server.daemons",
  depends: {
    humanSend,
    url: daemonUrl,
    own: ownDaemon,
    beside: otherDaemon,
    textOf,
    lib: daemonClientModule,
    host: hostClientModule,
    paseo: paseoApiModule,
    hosts: routeModule,
    followVia,
    inputVia,
    timelineVia,
    observeVia,
  },
  factory: async (
    { humanSend, url, own, beside, textOf, lib, host, paseo, hosts, followVia, inputVia, timelineVia, observeVia },
    { defer, closing },
  ): Promise<{ home: Link; other: Link | null }> => {
    // Paseo resumes a session by its client id: one id for each server process, so a check or a probe that starts
    // a server never joins the live one's session (all copies said "mission-server" and shared one, 12-16)
    const clientId = `mission-server-${crypto.randomUUID().slice(0, 8)}`;

    // Mission's own daemon when the config says so (own.server.ts): its socket (Paseo 0.22: its owner socket), and its
    // token where it has no owner socket (a daemon before 0.22), read as the link opens; listen "": the daemon at the url
    const reaches = [own ?? { listen: "", credential: "" }, beside];
    const tokens = await Promise.all(
      reaches.map(async (reach) =>
        reach?.credential ? (await textOf.run({ input: reach.credential })).trim() : "",
      ),
    );
    const [home, other] = reaches.map(
      (reach, at): Link | null => {
        if (reach === null) return null;

        const client = new lib.DaemonClient({
          url: reach.listen ? "ws://host-connector/ws" : url,
          clientId,
          clientType: "browser",
          appVersion: "0.22.3",
          transportFactory: reach.listen
            ? host.createHostTransportFactory(reach.listen)
            : undefined,
          ...(tokens[at] ? { legacyLocalCredential: tokens[at] } : {}),
        });
        defer(() => client.close());
        // the hosts, as Paseo's app reaches them: a route through this daemon (docs/research/embed.md, Daemon to daemon)
        const api = paseo.createPaseoApi(client);
        defer(() => api.dispose());
        // in the background: the server starts and serves while the daemon is slow or away
        void client.connect().catch(() => undefined);
        // each host's route, opened when a chat with one of its agents needs it; closed with the link
        const routes = new Map<string, Promise<typeof client>>();
        defer(async () => {
          for (const route of routes.values()) {
            await route.then(
              (routed) => routed.close(),
              () => undefined,
            );
          }
        });

        const self = {
          watch: (listener: (told: Told) => void) => {
            const held: { owned: Owned | null } = { owned: null };
            const stop = client.subscribeConnectionStatus((state) => {
              if (state.status === "connected") self.reread(listener, held);
              if (state.status === "disconnected") listener({ kind: "reach", reach: "out" });
            });
            // already in: read now; still connecting: the status above says when
            if (client.getConnectionState().status === "connected") self.reread(listener, held);

            return () => {
              stop();
              void held.owned?.release().catch(() => undefined);
            };
          },
          /** Reads the agents whole, then each change; at a new connect, the old watch goes. */
          reread: (listener: (told: Told) => void, held: { owned: Owned | null }) => {
            void held.owned?.release().catch(() => undefined);
            const owned = client.observeAgents({
              sort: [{ key: "updated_at", direction: "desc" }],
            });
            held.owned = owned;
            owned.ready.catch(() => listener({ kind: "reach", reach: "out" }));
            owned.subscribe(self.told(listener));
          },
          /** What an agents watch says, as the link tells it: of this daemon, or of a host through its route; closing, nothing. */
          told: (listener: (told: Told) => void) => ({
            snapshot: (snapshot: { entries: readonly Entry[] }) => {
              if (closing.aborted) return;
              listener({ kind: "reach", reach: "on" });
              listener({ kind: "all", entries: snapshot.entries });
            },
            update: (message: Update) => {
              if (message.type !== "agent_update" || closing.aborted) return;
              const change = message.payload;
              listener(
                change.kind === "upsert"
                  ? {
                      kind: "upsert",
                      entry: { agent: change.agent, project: change.project ?? null },
                    }
                  : { kind: "remove", id: change.agentId },
              );
            },
            error: () => listener({ kind: "reach", reach: "out" }),
          }),
          file: async (dir: string, path: string, most: number, server?: string) =>
            (await self.via(server)).readFile(dir, path, undefined, most),
          watchHost: (server: string, listener: (told: Told) => void) => {
            // the host's route opens first; a stop before then stops the watch as it comes
            const held: { owned: Owned | null; gone: boolean; lost: (() => void) | null } = {
              owned: null,
              gone: false,
              lost: null,
            };
            void self.via(server).then(
              (on) => {
                if (held.gone) return;

                const owned = on.observeAgents({
                  sort: [{ key: "updated_at", direction: "desc" }],
                });
                held.owned = owned;
                owned.ready.catch(() => listener({ kind: "reach", reach: "out" }));
                owned.subscribe(self.told(listener));

                // a route that closed comes back only as a new route: the watch says so, and its owner opens a new one
                held.lost = on.subscribeConnectionStatus((state) => {
                  if (state.status === "disconnected") listener({ kind: "reach", reach: "out" });
                });
              },
              () => listener({ kind: "reach", reach: "out" }),
            );
            return () => {
              held.gone = true;
              held.lost?.();
              void held.owned?.release().catch(() => undefined);
            };
          },
          watchSpaces: (listener: (told: SpaceTold) => void) => {
            const held: { owned: { release(): Promise<unknown> }[] } = { owned: [] };
            const stop = client.subscribeConnectionStatus((state) => {
              if (state.status === "connected") self.rereadSpaces(listener, held);
            });
            if (client.getConnectionState().status === "connected") {
              self.rereadSpaces(listener, held);
            }

            return () => {
              stop();
              for (const one of held.owned) void one.release().catch(() => undefined);
            };
          },
          /** Reads the workspaces and the labels whole, then each change; at a new connect, the old watches go. */
          rereadSpaces: (
            listener: (told: SpaceTold) => void,
            held: { owned: { release(): Promise<unknown> }[] },
          ) => {
            for (const one of held.owned) void one.release().catch(() => undefined);

            const spaces = client.observeWorkspaces({});
            const named = client.observeWorkspaceLabels();
            held.owned = [spaces, named];
            spaces.ready.catch(() => undefined);
            named.ready.catch(() => undefined);

            spaces.subscribe({
              snapshot: (snapshot) => listener({ kind: "spaces", entries: snapshot.entries }),
              update: (message) => {
                if (message.type !== "workspace_update") return;
                const change = message.payload;
                listener(
                  change.kind === "upsert"
                    ? { kind: "space", entry: change.workspace }
                    : { kind: "space-gone", id: change.id },
                );
              },
              error: () => undefined,
            });
            named.subscribe({
              snapshot: (snapshot) => listener({ kind: "labels", labels: snapshot.labels }),
              update: (message) => {
                if (message.type !== "workspace.label.update") return;
                const change = message.payload;
                listener(
                  change.kind === "upsert"
                    ? { kind: "label", label: change.label }
                    : { kind: "label-gone", name: change.name },
                );
              },
              error: () => undefined,
            });
          },
          /** The daemon an agent is on: this one, or a host's, through a route that stays open. */
          via: (server?: string): Promise<typeof client> => {
            if (server === undefined || client.getLastServerInfoMessage()?.serverId === server) {
              return Promise.resolve(client);
            }

            const open = routes.get(server) ?? self.route(server);
            routes.set(server, open);
            return open;
          },
          idleRoute: (server: string) => self.route(server, true),
          /** A route to a host, as Paseo's app opens one (`hosts.client`); a failed one is tried again at the next call. */
          route: async (server: string, idle = false) => {
            const scope = crypto.randomUUID();
            const held = { id: "" };
            try {
              const id = await client.openHostRoute(server, scope);
              held.id = id;

              const codecs = [...client.getFrameCodecs()];
              const routed = new lib.DaemonClient({
                url: "ws://routed-host/ws",
                clientId: scope,
                ...(idle ? { capabilities: { projectless_workspaces: true } } : {}),
                ...(codecs.length > 0 ? { frameCodecs: codecs } : {}),
                transportFactory: hosts.createHostChannelTransport(client, server, scope, id),
                // a route that drops does not come back: the status watch below lets it go
                reconnect: { enabled: false },
              });

              await routed.connect().catch(async (failed: unknown) => {
                await routed.close();
                throw failed;
              });

              if (idle) return routed;

              // a route does not come back by itself: once it is lost, the next call opens a new one
              routed.subscribeConnectionStatus((state) => {
                if (state.status !== "disconnected") return;
                routes.delete(server);
                void routed.close().catch(() => undefined);
                self.unroute(scope, id);
              });
              return routed;
            } catch (failed) {
              if (!idle) routes.delete(server);
              self.unroute(scope, held.id);
              throw failed;
            }
          },
          /** Lets a route go at the daemon: one asked for and not opened is cancelled, an open one closed (else it leaks). */
          unroute: (scope: string, id: string) => {
            try {
              if (id === "") client.cancelHostRoute(scope);
              else client.closeHostRoute(id);
            } catch {
              // the daemon's link is gone, and its routes with it
            }
          },
          send: async (agent: string, text: string, server?: string, id?: string) =>
            (await self.via(server)).sendAgentMessage(agent, text, humanSend.id(text, id)),
          upload: async (_agent: string, file: UploadFile, server?: string) => {
            const on = await self.via(server);
            // the client waits for a lost link with no end: the human hears it now, and can try again
            if (!on.isConnected) throw new Error("Paseo is not connected");
            return on.uploadFile(file);
          },
          timeline: async (
            agent: string,
            limit: number,
            after?: TimelineCursor,
            before?: TimelineCursor,
            server?: string,
          ) =>
            (await self.via(server)).fetchAgentTimeline(agent, {
              limit,
              projection: "projected",
              ...(after
                ? { direction: "after", cursor: after }
                : before
                  ? { direction: "before", cursor: before }
                  : { direction: "tail" }),
            }),
          follow: (
            agent: string,
            listener: (message: TimelineMessage) => void,
            server?: string,
            ended?: () => void,
          ) => timelineVia.run({ input: { via: self.via, agent, listener, server, ended } }),
          permit: async (agent: string, request: string, answer: PermitAnswer, server?: string) =>
            (await self.via(server)).respondToPermission(agent, request, answer),
          // A method found by name: the server checked it is one a tab may call (`calls`, `watches`).
          call: async (method: string, args: readonly unknown[], server?: string) => {
            const on = await self.via(server);
            return Reflect.apply(Reflect.get(on, method), on, humanSend.args(method, args));
          },
          observe: (
            method: string,
            args: readonly unknown[],
            listener: (seen: Observed) => void,
            server?: string,
          ) => {
            if (server !== undefined) {
              return observeVia.run({
                input: { via: self.via, method, args, observer: self.observer(listener), server },
              });
            }

            const owned: Owned = Reflect.apply(Reflect.get(client, method), client, args);
            const observer = self.observer(listener);
            owned.ready.catch(observer.error);
            owned.subscribe(observer);
            return () => void owned.release().catch(() => undefined);
          },
          /** What a watch says, as the wire carries it: an error as its message, a binary frame as base64. */
          observer: (listener: (seen: Observed) => void) => ({
            snapshot: (value: unknown) => self.tell(listener, { kind: "snapshot", value }),
            update: (message: Update) => self.tell(listener, { kind: "update", message }),
            binary: (payload: Uint8Array) =>
              self.tell(listener, {
                kind: "binary",
                data: Buffer.from(payload).toString("base64"),
              }),
            error: (error: unknown) =>
              self.tell(listener, {
                kind: "error",
                error: error instanceof Error ? error.message : String(error),
              }),
          }),
          /** The link closes: its watches say nothing more. */
          tell: (listener: (seen: Observed) => void, seen: Observed) => {
            if (!closing.aborted) listener(seen);
          },
          localId: () => client.getLastServerInfoMessage()?.serverId,
          term: (
            terminal: string,
            listener: (seen: TermSeen) => void,
            server?: string,
            preferred?: PreferredSize,
          ) => followVia.run({ input: { via: self.via, terminal, listener, server, preferred } }),
          input: (
            terminal: string,
            message: TermInput,
            server?: string,
            told?: (error: string | null) => void,
          ) => {
            if (server === undefined) return client.sendTerminalInput(terminal, message);

            void inputVia
              .run({ input: { via: self.via, terminal, message, server } })
              .then((sent) => told?.(sent.kind === "sent" ? null : sent.error));
          },
          hosts: () => client.listHosts(),
          host: async (server: string) => {
            // one route for one read: it opens, reads the host's first pages, and closes
            const remote = await api.hosts.client(server);
            try {
              const [spaces, agents] = await Promise.all([
                remote.workspaces.list(),
                remote.agents.list(),
              ]);
              return { spaces: spaces.entries, entries: agents.entries };
            } finally {
              await remote.dispose();
            }
          },
        };
        return self;
      },
    );
    if (!home) throw new Error("Mission has no home daemon");

    return { home, other: other ?? null };
  },
});

/** What the other daemon's calls say of a terminal they list or make: its id, so its screen and keys go there too. */
const terminalsSaid = z.object({
  terminal: z.optional(z.object({ id: z.string() })),
  terminals: z.optional(z.array(z.object({ id: z.string() }))),
});

/** The agents, workspaces and labels each daemon last told, by side: the union is what the tabs see. */
type Held = {
  agents: { home: Map<string, Entry>; other: Map<string, Entry> };
  spaces: { home: Map<string, Space>; other: Map<string, Space> };
  labels: { home: Map<string, Label>; other: Map<string, Label> };
  /** who hears of the workspaces and labels, while they are watched */
  spacesTold: ((told: SpaceTold) => void) | null;
};

/**
 * The daemons as one: the home daemon's link; while another runs beside it (the trial, both at once), both, as one. Reads
 * are the union of both (agents, workspaces, labels); each call goes to the daemon that holds the agent, workspace or
 * terminal it names, a host's to home; a new agent is home's (mission/embed's both-port.ts does the same for the CLI).
 */
const joinedLink = resource({
  label: "paseo.server.joined",
  depends: { links: daemonLinks },
  factory: async ({ links }): Promise<Link> => {
    const { home, other } = links;
    if (other === null) return home;

    // what each told last; the other's ids (its agents, workspaces, and the terminals its calls listed) are its own
    const held: Held = {
      agents: { home: new Map(), other: new Map() },
      spaces: { home: new Map(), other: new Map() },
      labels: { home: new Map(), other: new Map() },
      spacesTold: null,
    };
    const terminals = new Set<string>();
    const self = {
      /** Whether the other daemon holds this id. */
      theirs: (id: unknown) =>
        typeof id === "string" &&
        (held.agents.other.has(id) || held.spaces.other.has(id) || terminals.has(id)),
      /** The daemon that holds what these arguments name: one of the other's ids, top level or one level in. */
      at: (args: readonly unknown[]) =>
        args.some(
          (one) =>
            self.theirs(one) ||
            (typeof one === "object" && one !== null && Object.values(one).some(self.theirs)),
        )
          ? other
          : home,
      /** An agent's daemon; a host's (with `server`) is reached through home. */
      of: (agent: string, server?: string) =>
        server === undefined && self.theirs(agent) ? other : home,
      /** What one side told of its agents, kept; the tabs hear the union at each whole list, else the change. */
      agentsHeard: (side: "home" | "other", listener: (told: Told) => void) => (told: Told) => {
        const mine = held.agents[side];
        switch (told.kind) {
          case "all":
            held.agents[side] = new Map(told.entries.map((one) => [one.agent.id, one]));
            listener({ kind: "all", entries: self.agents() });
            return;
          case "upsert":
            mine.set(told.entry.agent.id, told.entry);
            listener(told);
            return;
          case "remove":
            mine.delete(told.id);
            listener(told);
            return;
          case "reach":
            self.reached(side, told.reach, listener);
        }
      },
      /** Every agent both told. */
      agents: () => [...held.agents.home.values(), ...held.agents.other.values()],
      /**
       * Home's reach is the link's; the other out of reach: its agents, workspaces and labels leave the lists until it
       * is back (a call that names one would only fail).
       */
      reached: (side: "home" | "other", reach: "on" | "out", listener: (told: Told) => void) => {
        if (side === "home") {
          listener({ kind: "reach", reach });
          return;
        }

        if (reach === "on") return;

        held.agents.other.clear();
        listener({ kind: "all", entries: self.agents() });

        held.spaces.other.clear();
        held.labels.other.clear();
        held.spacesTold?.(self.spaces());
        held.spacesTold?.(self.labels());
      },
      /** Every workspace both told. */
      spaces: (): SpaceTold => ({
        kind: "spaces",
        entries: [...held.spaces.home.values(), ...held.spaces.other.values()],
      }),
      /** Every label both told; one both have: home's. */
      labels: (): SpaceTold => ({
        kind: "labels",
        labels: [...new Map([...held.labels.other, ...held.labels.home]).values()],
      }),
      /** What one side told of its workspaces and labels, kept; whole lists go out as the union. */
      spacesHeard:
        (side: "home" | "other", listener: (told: SpaceTold) => void) => (told: SpaceTold) => {
          self.keep(side, told);
          if (told.kind === "spaces") return listener(self.spaces());
          if (told.kind === "labels") return listener(self.labels());

          listener(told);
        },
      /** One side's workspaces and labels as it told them. */
      keep: (side: "home" | "other", told: SpaceTold) => {
        switch (told.kind) {
          case "spaces":
            held.spaces[side] = new Map(told.entries.map((one) => [one.id, one]));
            return;
          case "space":
            held.spaces[side].set(told.entry.id, told.entry);
            return;
          case "space-gone":
            held.spaces[side].delete(told.id);
            return;
          case "labels":
            held.labels[side] = new Map(told.labels.map((one) => [one.name, one]));
            return;
          case "label":
            held.labels[side].set(told.label.name, told.label);
            return;
          case "label-gone":
            held.labels[side].delete(told.name);
        }
      },
      watch: (listener: (told: Told) => void) => {
        const stops = [
          home.watch(self.agentsHeard("home", listener)),
          other.watch(self.agentsHeard("other", listener)),
        ];
        return () => stops.forEach((stop) => stop());
      },
      watchSpaces: (listener: (told: SpaceTold) => void) => {
        held.spacesTold = listener;
        const stops = [
          home.watchSpaces(self.spacesHeard("home", listener)),
          other.watchSpaces(self.spacesHeard("other", listener)),
        ];
        return () => {
          held.spacesTold = null;
          stops.forEach((stop) => stop());
        };
      },
      send: (agent: string, text: string, server?: string, id?: string) =>
        self.of(agent, server).send(agent, text, server, id),
      upload: (agent: string, file: UploadFile, server?: string) =>
        self.of(agent, server).upload(agent, file, server),
      timeline: (
        agent: string,
        limit: number,
        after?: TimelineCursor,
        before?: TimelineCursor,
        server?: string,
      ) => self.of(agent, server).timeline(agent, limit, after, before, server),
      follow: (agent: string, listener: (message: TimelineMessage) => void, server?: string, ended?: () => void) =>
        self.of(agent, server).follow(agent, listener, server, ended),
      permit: (agent: string, request: string, answer: PermitAnswer, server?: string) =>
        self.of(agent, server).permit(agent, request, answer, server),
      /** A terminal the other lists or makes: its screen and keys go there too. */
      listed: (answer: unknown) => {
        const said = terminalsSaid.safeParse(answer);
        if (!said.success) return;

        for (const one of [said.data.terminal ?? [], said.data.terminals ?? []].flat()) {
          terminals.add(one.id);
        }
      },
      call: async (method: string, args: readonly unknown[], server?: string) => {
        // a host's through home; a new agent is home's
        const to = server !== undefined || method === "createAgent" ? home : self.at(args);
        const answer = await to.call(method, args, server);
        if (to === other) self.listed(answer);
        return answer;
      },
      observe: (
        method: string,
        args: readonly unknown[],
        listener: (seen: Observed) => void,
        server?: string,
      ) =>
        server === undefined
          ? self.at(args).observe(method, args, listener)
          : home.observe(method, args, listener, server),
      localId: () => home.localId?.(),
      besideId: () => other.localId?.(),
      // a host's through home
      term: (
        terminal: string,
        listener: (seen: TermSeen) => void,
        server?: string,
        preferred?: PreferredSize,
      ) =>
        server === undefined
          ? self.at([terminal]).term(terminal, listener, undefined, preferred)
          : home.term(terminal, listener, server, preferred),
      input: (
        terminal: string,
        message: TermInput,
        server?: string,
        told?: (error: string | null) => void,
      ) =>
        server === undefined
          ? self.at([terminal]).input(terminal, message)
          : home.input(terminal, message, server, told),
      // the same disk: a file reads the same from either
      file: (dir: string, path: string, most: number, server?: string) =>
        home.file(dir, path, most, server),
      watchHost: (server: string, listener: (told: Told) => void) =>
        home.watchHost(server, listener),
      via: home.via,
      idleRoute: home.idleRoute,
      host: (server: string) => home.host(server),
      hosts: () => home.hosts(),
    };
    return self;
  },
});

/** What listHosts gives, as far as the switched-off servers need it: every other word of it stays. */
const hostRows = z.looseObject({
  hosts: z.array(
    z.looseObject({
      serverId: z.optional(z.nullable(z.string())),
      label: z.optional(z.nullable(z.string())),
      status: z.string(),
    }),
  ),
});

/**
 * The server's one link (joinedLink), which never tries to reach a server that was switched off for good (the config's
 * host entry says its day): each call to it says so at once, whoever asks. In the hosts it is off, so what reads every
 * online host (the accounts, the GitHub checks) leaves it out. The days are read with the hosts, so a change in the
 * config shows at their next read, with no restart.
 */
export const link = resource({
  label: "paseo.server.link",
  depends: { joined: joinedLink, hostEntries, hostNames, offWords },
  factory: async ({ joined, hostEntries, hostNames, offWords }): Promise<Link> => {
    // server id -> its day; before the hosts are read, the ones the config names by their server id
    const days = new Map<string, string>();
    const self = {
      keep: (found: readonly { serverId: string; off?: string }[]) => {
        days.clear();
        for (const { serverId, off } of found) if (off) days.set(serverId, off);
      },
      /** Why a call to this server is not made; "" when it is. */
      why: (server?: string) => {
        const day = server === undefined ? undefined : days.get(server);
        return day ? offWords(day) : "";
      },
      /** A call, unless its server was switched off. */
      ask: async <Said>(server: string | undefined, call: () => Promise<Said>) => {
        const why = self.why(server);
        if (why) throw new Error(why);
        return call();
      },
      /** A follow, unless its server was switched off: `told` then hears why, once, after the call; the stop ends that. */
      follow: (server: string | undefined, open: () => () => void, told: (why: string) => void) => {
        const why = self.why(server);
        if (!why) return open();
        const soon = setTimeout(() => told(why), 0);
        return () => clearTimeout(soon);
      },
      /** The daemon's hosts, a switched-off one as disabled. */
      hosts: async (read: () => Promise<unknown>) => {
        const [answer, words] = await Promise.all([read(), hostEntries.run()]);
        const listed = hostRows.safeParse(answer);
        if (!listed.success) return answer;

        const rows = listed.data.hosts.map((one) => ({
          label: one.label ?? "",
          serverId: one.serverId ?? "",
          online: one.status === "online",
        }));
        self.keep(
          hostNames.run({ input: { words, rows: rows.filter((one) => one.serverId !== "") } }),
        );
        return {
          ...listed.data,
          hosts: listed.data.hosts.map((one) =>
            days.has(one.serverId ?? "") ? { ...one, enabled: false, status: "disabled", error: null } : one,
          ),
        };
      },
    };
    self.keep(await hostEntries.run());

    const { via, idleRoute } = joined;
    return {
      ...joined,
      ...(idleRoute ? { idleRoute: (server: string) => self.ask(server, () => idleRoute(server)) } : {}),
      ...(via ? { via: (server: string) => self.ask(server, () => via(server)) } : {}),
      send: (agent, text, server, id) =>
        self.ask(server, () => joined.send(agent, text, server, id)),
      upload: (agent, file, server) => self.ask(server, () => joined.upload(agent, file, server)),
      timeline: (agent, limit, after, before, server) =>
        self.ask(server, () => joined.timeline(agent, limit, after, before, server)),
      permit: (agent, request, answer, server) =>
        self.ask(server, () => joined.permit(agent, request, answer, server)),
      call: (method, args, server) => {
        const read = () => joined.call(method, args, server);
        return method === "listHosts" && server === undefined
          ? self.hosts(read)
          : self.ask(server, read);
      },
      file: (dir, path, most, server) =>
        self.ask(server, () => joined.file(dir, path, most, server)),
      host: (server) => self.ask(server, () => joined.host(server)),
      hosts: () => self.hosts(() => joined.hosts()),
      follow: (agent, listener, server, ended) =>
        self.follow(
          server,
          () => joined.follow(agent, listener, server, ended),
          () => ended?.(),
        ),
      observe: (method, args, listener, server) =>
        self.follow(
          server,
          () => joined.observe(method, args, listener, server),
          (error) => listener({ kind: "error", error }),
        ),
      term: (terminal, listener, server, preferred) =>
        self.follow(
          server,
          () => joined.term(terminal, listener, server, preferred),
          (error) => listener({ kind: "end", error }),
        ),
      watchHost: (server, listener) =>
        self.follow(
          server,
          () => joined.watchHost(server, listener),
          () => listener({ kind: "reach", reach: "out" }),
        ),
      input: (terminal, message, server, told) => {
        const why = self.why(server);
        if (why) told?.(why);
        else joined.input(terminal, message, server, told);
      },
    };
  },
});

/** What a lead's `mission term` puts in its metadata while it waits on the human: the terminal to type in. */
const termWait = z.object({
  terminal: z.object({ id: z.string(), workspace: z.string(), name: z.string() }),
});

/** The terminal an agent waits on the human in; an agent that waits in none keeps its shape. */
export const waitOf = operation({
  label: "paseo.server.wait",
  run: (_, { input: metadata }: Operation.Ctx<unknown>) => {
    const read = termWait.safeParse(metadata);
    return read.success ? { terminal: read.data.terminal } : {};
  },
});

/** What an agent's turn uses: its context, its provider's figures, when its turn began, its jobs in the background. */
export const usageOf = operation({
  label: "paseo.server.usage",
  run: (_, { input: agent }: Operation.Ctx<Entry["agent"]>) => {
    // no figure from the provider reads as none: no ring for a context whose size is unknown
    const usage = { contextWindowMaxTokens: 0, contextWindowUsedTokens: 0, ...agent.lastUsage };
    const work = { count: 0, ...agent.backgroundWork };
    return {
      context: usage.contextWindowMaxTokens
        ? { used: usage.contextWindowUsedTokens, max: usage.contextWindowMaxTokens }
        : null,
      metrics: agent.sessionMetrics ?? [],
      turnSince: agent.activeTurn?.startedAt ?? null,
      background: work.runningCount ?? work.count,
    };
  },
});

const reporterTag = z.object({
  id: z.string().check(z.regex(/^(?!null$|undefined$)\S+$/)),
  archivingAt: z.optional(z.null()),
  metadata: z.nullish(
    z.object({
      mission: z.optional(
        z.object({
          key: z.optional(z.string()),
          role: z.optional(z.literal("lead")),
        }),
      ),
    }),
  ),
});

/** A title, workspace or labels alone cannot authorize a Project chat. */
const reporterOf = operation({
  label: "paseo.server.reporter",
  run: (_, { input: { agent } }: Operation.Ctx<Entry>): Pick<Agent, "reporter"> => {
    if (agent.labels?.mission !== "reporter") return {};
    if (agent.archivedAt != null) return { reporter: "archived" };

    const tag = reporterTag.safeParse(agent);
    if (!tag.success) return { reporter: "invalid" };
    const keyOf = () => tag.data.metadata?.mission?.key;
    const key = keyOf();
    if (key === undefined) return { reporter: "pending" };
    const valid = key === `${agent.labels.project}/reporter`;
    return { reporter: valid ? "verified" : "invalid" };
  },
});

/** An agent as a row shows it, from the daemon's entry. */
export const agentOf = operation({
  label: "paseo.server.agent",
  depends: { usageOf, waitOf, reporterOf },
  run: (
    { usageOf, waitOf, reporterOf },
    { input: { agent, project } }: Operation.Ctx<Entry>,
  ): Agent => ({
    id: agent.id,
    title: agent.title ?? "",
    status: agent.status,
    provider: agent.provider,
    project: project?.projectName ?? "",
    workspaceId: agent.workspaceId ?? "",
    cwd: agent.cwd,
    model: agent.model ?? null,
    mode: agent.currentModeId,
    modes: agent.availableModes,
    thinking: agent.thinkingOptionId,
    features: agent.features,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    attention: agent.requiresAttention ?? false,
    labels: agent.labels ?? {},
    asks: agent.pendingPermissions,
    ...reporterOf.run({ input: { agent, project } }),
    ...waitOf.run({ input: agent.metadata }),
    ...usageOf.run({ input: agent }),
  }),
});

/** Keeps the live `agents` and `reach` as the daemon says, from the server's start to its close. */
export const mirror = resource({
  label: "paseo.server.mirror",
  depends: { link, agentOf, turnEnds, agents: agents.controller, reach: daemonReach.controller },
  factory: async ({ link, agentOf, turnEnds, agents, reach }, { defer, closing }) => {
    const self = {
      /** One agent's row, with the mark its turns' ends leave. */
      row: (entry: Entry) => {
        const { id } = entry.agent;
        const marks = turnEnds.take({
          server: "",
          entry,
          read: (limit, before) => link.timeline(id, limit, undefined, before),
          later: (marks) => {
            const now = agents.of({ id }).get();
            if (now) agents.set({ ...now, ...marks });
          },
        });
        agents.set({ ...agentOf.run({ input: entry }), ...marks });
      },
      /** Every agent: one the daemon no longer lists leaves. */
      all: (entries: readonly Entry[]) => {
        const kept = new Set(entries.map((entry) => entry.agent.id));
        for (const gone of agents.get()) if (!kept.has(gone.id)) agents.delete({ id: gone.id });
        turnEnds.only("", kept);
        for (const entry of entries) self.row(entry);
      },
      told: (told: Told) => {
        // the scope closes: its cells refuse a write before the watch below is stopped
        if (closing.aborted) return;
        switch (told.kind) {
          case "all":
            return self.all(told.entries);
          case "upsert":
            return self.row(told.entry);
          case "remove":
            turnEnds.forget("", told.id);
            return agents.delete({ id: told.id });
          case "reach":
            return reach.set(told.reach);
        }
      },
    };

    defer(link.watch(self.told));
    return self;
  },
});

/** How often the server reads the daemon's hosts again: a host that came online is watched from then. */
const hostsEvery = 30_000;

/** After a read that failed (at the start, the daemon's link is still connecting), the next one comes this soon. */
const hostsRetry = 2_000;

/** The daemon's hosts as listHosts gives them: the parts the far leads need. */
const linkedHosts = z.object({
  hosts: z.array(
    z.object({
      serverId: z.optional(z.nullable(z.string())),
      label: z.optional(z.nullable(z.string())),
      targetDescription: z.string(),
      status: z.string(),
      enabled: z.boolean(),
    }),
  ),
});

/** A host the daemon lists: its server id, its name, and whether it is enabled and online. */
type LinkedHost = z.infer<typeof linkedHosts>["hosts"][number];

/**
 * Keeps `farLeads` and `farDoers`: the leads and doers of each online host the daemon links to, watched through its
 * route. The hosts are read again every 30 s; a host out of reach keeps its rows, stale, until it is back or the daemon
 * lists it no more. One that was switched off (the config's host entry) is not watched, and its rows go.
 */
export const farMirror = resource({
  label: "paseo.server.far",
  depends: {
    link,
    agentOf,
    turnEnds,
    hostEntries,
    hostNames,
    leads: farLeads.controller,
    doers: farDoers.controller,
    reach: farReach.controller,
  },
  factory: async ({ link, agentOf, turnEnds, hostEntries, hostNames, leads, doers, reach }, { defer, closing, clock }) => {
    // the two cells of a host's rows: what one does to a host's rows, it does to both
    const cells = [leads, doers];
    const byRole = new Map([
      ["lead", leads],
      ["doer", doers],
    ]);
    // each host watched, with the name its rows carry: a host renamed is watched again, so its rows take the new one
    const watched = new Map<string, { stop: () => void; host: string }>();
    // each host's turn, one more at each let go: a watch let go may still say something (a route that fails late), and
    // only the current turn's counts
    const turns = new Map<string, number>();
    const self = {
      /** One host's word: its leads and doers as rows; its other agents are not kept. */
      told: (server: string, host: string, turn: number) => (told: Told) => {
        // the scope closes: its cells refuse a write before the watches are stopped
        if (closing.aborted || !self.current(server, turn)) return;
        switch (told.kind) {
          case "all":
            return self.all(server, host, told.entries);
          case "upsert":
            return self.one(server, host, told.entry);
          case "remove":
            turnEnds.forget(server, told.id);
            return self.forget(told.id);
          case "reach":
            return told.reach === "out" ? self.out(server) : undefined;
        }
      },
      /** Whether this turn's watch is the host's watch now. */
      current: (server: string, turn: number) => turns.get(server) === turn,
      /** A host's whole list: its leads, and one it no longer lists leaves. */
      all: (server: string, host: string, entries: readonly Entry[]) => {
        const listed = new Set(entries.map((entry) => entry.agent.id));
        self.sweep((one) => one.server === server && !listed.has(one.agent.id));

        turnEnds.only(server, listed);
        for (const entry of entries) self.one(server, host, entry);
        // its whole list is in: its leads are known now
        self.reached(server, "on");
      },
      /** A listed host's reach, by its server id, as `farReach` keeps it under each of its names. */
      reached: (server: string, now: FarReach) => {
        const all = Object.entries(reach.get());
        const changed = all.some(([, one]) => one.listed && one.server === server && one.reach !== now);
        const next = all.map(([name, one]) => [name, one.listed && one.server === server ? { ...one, reach: now } : one]);
        if (changed) reach.set(Object.fromEntries(next));
      },
      /** One agent that changed: kept while it is a mission's lead or doer, as `mission start --host` labels it there; in
       *  the cell of its role, and out of the other (a role changed). */
      one: (server: string, host: string, entry: Entry) => {
        const agent = agentOf.run({ input: entry });
        const { role, project, mission } = agent.labels;
        const kept = project && mission ? byRole.get(role ?? "") : undefined;
        for (const cell of cells) if (cell !== kept) cell.delete({ id: agent.id });
        if (!kept) return turnEnds.unkept(server, entry.agent);

        kept.set({ agent: { ...agent, ...self.marks(server, entry) }, server, host, stale: false });
      },
      /** The mark a host's agent has by its turns' ends; what a later read says changes its row, stale or not. */
      marks: (server: string, entry: Entry) => {
        const { id } = entry.agent;
        return turnEnds.take({
          server,
          entry,
          read: (limit, before) => link.timeline(id, limit, undefined, before, server),
          later: (marks) => {
            for (const cell of cells) {
              const now = cell.of({ id }).get();
              if (now?.server === server) cell.set({ ...now, agent: { ...now.agent, ...marks } });
            }
          },
        });
      },
      /** One agent out of both cells. */
      forget: (id: string) => {
        for (const cell of cells) cell.delete({ id });
      },
      /** Each row of both cells that is gone leaves. */
      sweep: (gone: (one: FarLead) => boolean) => {
        for (const cell of cells) {
          for (const one of cell.get()) if (gone(one)) cell.delete({ id: one.agent.id });
        }
      },
      /** A host's watch stops; the next read of the hosts opens a new one. */
      drop: (server: string) => {
        turnEnds.away(server);
        watched.get(server)?.stop();
        watched.delete(server);
        turns.set(server, (turns.get(server) ?? 0) + 1);
      },
      /** A host out of reach: its watch stops; its rows stay, stale, and are not known. */
      out: (server: string) => {
        self.drop(server);
        self.reached(server, "out");
        self.stale(server);
      },
      /** A host's rows, the last it told: stale until it tells them again (its whole list comes). */
      stale: (server: string) => {
        for (const cell of cells) {
          for (const one of cell.get()) {
            if (one.server === server && !one.stale) cell.set({ ...one, stale: true });
          }
        }
      },
      /**
       * The hosts now: each online one is watched, one offline goes stale. One not listed, or listed with no server id
       * now, loses its leads, its watch and its reach: a mission that names it has a lead not known.
       */
      read: async () => {
        const listed = linkedHosts.safeParse(await link.hosts().catch(() => null));
        // the config's host names first: no wait between the cells' changes, so no tab sees a gone host as read
        const entries = await hostEntries.run();
        if (!listed.success || closing.aborted) return false;

        const all = listed.data.hosts.filter((one) => (one.serverId ?? "") !== "");
        const named = self.named(all, entries);
        const off = new Set(Object.values(named).flatMap((one) => (one.off ? [one.server] : [])));
        const hosts = all.filter((one) => !off.has(one.serverId ?? ""));
        const known = new Set(hosts.map((one) => one.serverId ?? ""));
        self.sweep((one) => !known.has(one.server));
        for (const server of watched.keys()) if (!known.has(server)) self.drop(server);
        reach.set(named);

        for (const one of hosts) self.host(one);
        return true;
      },
      /**
       * The hosts as `farReach` keeps them: by each name `mission start --host` takes (joinHosts, in its order); a
       * listed one's reach as it was (unread when it is new); one the config names that Paseo does not list, or that was
       * switched off: out.
       */
      named: (hosts: readonly LinkedHost[], entries: HostEntry[]): Record<string, FarHost> => {
        const rows = hosts.map((one) => ({
          label: one.label ?? "",
          serverId: one.serverId ?? "",
          online: one.status === "online",
        }));
        const was = Object.values(reach.get()).filter((one) => one.listed);
        const names = hostNames.run({ input: { words: entries, rows } });
        // a name two hosts have: the first keeps it, as findHost takes the first; the order stays, so a server id finds
        // the listed host before a config entry that names it too
        return Object.fromEntries(
          names
            .filter((one, at) => names.findIndex((other) => other.name === one.name) === at)
            .map(({ name, serverId, listed, ...day }) => {
              // one that was off is read anew when it is on again
              const last = was.find((one) => one.server === serverId && !one.off);
              const before = last?.reach ?? "unread";
              const beside =
                serverId !== "" && serverId === link.besideId?.() ? { beside: true } : {};
              const reach = listed && !day.off ? before : "out";
              return [name, { server: serverId, listed, reach, ...beside, ...day }];
            }),
        );
      },
      /** One listed host: watched when it is on and online, else out of reach. */
      host: (one: LinkedHost) => {
        const server = one.serverId ?? "";
        const host = one.label ?? one.targetDescription;
        if (!one.enabled || one.status !== "online") return self.out(server);
        if (watched.get(server)?.host === host) return;

        // watched now, or again under its new name: its leads are not known until its whole list comes
        self.watch(server, host);
      },
      /** A host's watch opens in a new turn, set before it opens: a watch may tell its first word as it opens. */
      watch: (server: string, host: string) => {
        self.drop(server);
        self.reached(server, "unread");
        // a host watched again (renamed): its leads are not known until the new watch tells them
        self.stale(server);

        const turn = turns.get(server) ?? 0;
        const stop = link.watchHost(server, self.told(server, host, turn));
        // out of reach as it opened: let go at once
        if (self.current(server, turn)) watched.set(server, { stop, host });
        else stop();
      },
    };

    defer(() => {
      for (const one of watched.values()) one.stop();
    });

    // the reads run after the start, until the scope closes
    void Promise.resolve()
      .then(async () => {
        while (!closing.aborted) {
          const read = await self.read().catch(() => false);
          await clock.sleep(read ? hostsEvery : hostsRetry, closing).catch(() => undefined);
        }
      })
      .catch(() => undefined);
    return self;
  },
});

/** A mission's lead keeps its mission's key on its workspace (`metadata.mission.key`). */
const missionMeta = z.object({ mission: z.object({ key: z.string() }) });

/** A workspace's git as a row shows it: its branch, whether it has changes, how many lines, its pull request. */
export const spaceGitOf = operation({
  label: "paseo.server.workspace.git",
  run: (_, { input: space }: Operation.Ctx<Space>) => {
    // no figure from the daemon reads as none
    const git = { isDirty: false, currentBranch: undefined, ...space.gitRuntime };
    const diff = { additions: 0, deletions: 0, ...space.diffStat };
    const pr = space.githubRuntime?.pullRequest;
    return {
      branch: git.currentBranch ?? space.branch ?? null,
      dirty: git.isDirty === true,
      additions: diff.additions,
      deletions: diff.deletions,
      pr: pr ? { number: pr.number ?? null, title: pr.title, url: pr.url, state: pr.state } : null,
    };
  },
});

/** A workspace as a row shows it, from the daemon's entry. */
export const workspaceOf = operation({
  label: "paseo.server.workspace",
  depends: { spaceGitOf },
  run: ({ spaceGitOf }, { input: space }: Operation.Ctx<Space>): Workspace => {
    const meta = missionMeta.safeParse(space.metadata);
    const archiving = () => (space.archivingAt == null ? {} : { archiving: true });
    return {
      id: space.id,
      ...archiving(),
      project: space.projectDisplayName ?? "",
      name: space.title ?? space.name,
      kind: space.workspaceKind,
      dir: space.workspaceDirectory ?? space.projectRootPath,
      status: space.status,
      ...spaceGitOf.run({ input: space }),
      labels: space.labels ?? [],
      mission: meta.success ? meta.data.mission.key : null,
      updatedAt: space.updatedAt ?? space.createdAt ?? "",
    };
  },
});

/** Keeps the live `workspaces` and `labels` as the daemon says, from the server's start to its close. */
export const spaceMirror = resource({
  label: "paseo.server.spaces",
  depends: { link, workspaceOf, spaces: workspaces.controller, named: labels.controller },
  factory: async ({ link, workspaceOf, spaces, named }, { defer, closing }) => {
    const self = {
      /** Every workspace: one the daemon no longer lists leaves. */
      spaces: (entries: readonly Space[]) => {
        const kept = new Set(entries.map((entry) => entry.id));
        for (const gone of spaces.get()) if (!kept.has(gone.id)) spaces.delete({ id: gone.id });
        for (const entry of entries) spaces.set(workspaceOf.run({ input: entry }));
      },
      /** Every label: one the daemon no longer has leaves. */
      labels: (all: readonly Label[]) => {
        const kept = new Set(all.map((one) => one.name));
        for (const gone of named.get()) if (!kept.has(gone.name)) named.delete({ name: gone.name });
        for (const one of all) named.set({ name: one.name, color: one.color });
      },
      told: (told: SpaceTold) => {
        // the scope closes: its cells refuse a write before the watch below is stopped
        if (closing.aborted) return;
        switch (told.kind) {
          case "spaces":
            return self.spaces(told.entries);
          case "space":
            return spaces.set(workspaceOf.run({ input: told.entry }));
          case "space-gone":
            return spaces.delete({ id: told.id });
          case "labels":
            return self.labels(told.labels);
          case "label":
            return named.set({ name: told.label.name, color: told.label.color });
          case "label-gone":
            return named.delete({ name: told.name });
        }
      },
    };

    defer(link.watchSpaces(self.told));
    return self;
  },
});

/** A message to an agent, as `mission send` sends it: the daemon takes it, or says why not. */
export const sendOf = operation({
  label: "paseo.server.send",
  input: paseoApi["agent.send"].input,
  depends: { link, whyOf },
  run: async ({ link, whyOf }, { input }) => {
    const error = await link.send(input.agent, input.text, input.server, input.id).then(
      () => undefined,
      (failed: unknown) => whyOf.run({ input: failed }),
    );
    return error === undefined ? ({ kind: "sent" } as const) : ({ kind: "failed", error } as const);
  },
});

/** The newest items of an agent's timeline as the chat opens; shown again, what came after its cursor; or older ones. */
export const timelineOf = operation({
  label: "paseo.server.timeline",
  input: paseoApi["agent.timeline"].input,
  depends: { link, sentFiles },
  run: async ({ link, sentFiles }, { input }) =>
    sentFiles.page(
      await link.timeline(input.agent, input.limit, input.after, input.before, input.server),
    ),
});

/** A file of the human's to the Paseo that holds the agent; its answer says where the file is there. */
export const fileSendOf = operation({
  label: "paseo.server.file.send",
  input: paseoApi["file.send"].input,
  depends: { link, whyOf },
  run: async ({ link, whyOf }, { input: { agent, server, name, mimeType, file } }) => {
    try {
      const bytes = await file.bytes();
      // a file the browser knows no type for: Paseo takes none without one
      const given = {
        fileName: decodeURIComponent(name),
        mimeType: mimeType || "application/octet-stream",
        bytes,
      };
      const put = await link.upload(agent, given, server);
      return put.file
        ? ({ kind: "taken", file: sentFile.parse(put.file) } as const)
        : ({ kind: "failed", error: put.error ?? "" } as const);
    } catch (failed) {
      return {
        kind: "failed",
        error: whyOf.run({ input: failed }),
      } as const;
    }
  },
});

/**
 * An agent's timeline as it streams, to the tab that follows it, until that tab leaves; or until a host's route drops:
 * then the stream ends, and the tab's feed opens it again (timelineVia).
 */
export const followOf = operation({
  label: "paseo.server.follow",
  input: paseoApi["agent.follow"].input,
  depends: { link, channel, sentFiles },
  run: async ({ link, channel, sentFiles }, { input }) => {
    const lost = new AbortController();
    const stop = link.follow(
      input.agent,
      (message) => channel.send(sentFiles.message(message)),
      input.server,
      () => lost.abort(),
    );
    const end = AbortSignal.any([channel.closed, lost.signal]);
    if (!end.aborted) {
      await new Promise((done) => end.addEventListener("abort", done, { once: true }));
    }
    stop();
  },
});

/** The human's answer to a permission an agent waits on: the daemon takes it, or says why not. */
export const permitOf = operation({
  label: "paseo.server.permit",
  input: paseoApi["agent.permit"].input,
  depends: { link, whyOf },
  run: async ({ link, whyOf }, { input }) => {
    const error = await link.permit(input.agent, input.request, input.answer, input.server).then(
      () => undefined,
      (failed: unknown) => whyOf.run({ input: failed }),
    );
    return error === undefined ? ({ kind: "sent" } as const) : ({ kind: "failed", error } as const);
  },
});

/** Mission shares one Paseo client across tabs. A passive resize belongs only to the view that
 * last claimed this terminal. Keep the owner for exactly the lifetime of its stream. */
const terminalViews = resource({
  label: "paseo.server.terminal.views",
  depends: { link },
  factory: async ({ link }) => {
    type View = { at: string; size: Size; server: string | undefined };
    const owners = new Map<string, View>();
    const views = new Map<string, View>();
    const key = (terminal: string, server?: string) =>
      JSON.stringify([server ?? link.localId?.(), terminal]);
    return {
      open(terminal: string, server: string | undefined, grid: Size & { id: string }) {
        const at = key(terminal, server);
        const view = { at, server, size: { rows: grid.rows, cols: grid.cols } };
        views.set(grid.id, view);
        owners.set(at, view);
        return {
          preferred: () => (owners.get(at) === view ? view.size : undefined),
          close: () => {
            if (views.get(grid.id) === view) views.delete(grid.id);
            if (owners.get(at) !== view) return;
            owners.delete(at);

            // Resume the most recent surviving view, including any layout changes
            // it made while another view owned the terminal. Never claim from another app.
            const next = [...views.values()].findLast((other) => other.at === at);
            if (!next) return;
            owners.set(at, next);
            try {
              link.input(terminal, { ...next.size, type: "resize", intent: "update" }, next.server);
            } catch {
              // A dropped link will read the preferred size when the route opens again.
            }
          },
        };
      },
      resize(
        terminal: string,
        server: string | undefined,
        viewer: string,
        size: Extract<TermInput, { type: "resize" }>,
      ) {
        const view = views.get(viewer);
        if (!view || view.at !== key(terminal, server)) return false;

        view.size = size;
        if (size.intent === "claim") {
          views.delete(viewer);
          views.set(viewer, view);
          owners.set(view.at, view);
        }
        return owners.get(view.at) === view;
      },
    };
  },
});

/** A terminal for a tab, live: the replay of its screen, its output, its end; until the tab lets it go. */
export const termFollowOf = operation({
  label: "paseo.server.terminal.follow",
  input: paseoApi["terminal.follow"].input,
  depends: { link, channel, terminalViews },
  run: async ({ link, channel, terminalViews }, { input }) => {
    const view = input.view && terminalViews.open(input.terminal, input.server, input.view);
    try {
      const stop = link.term(
        input.terminal,
        (seen) => channel.send(seen),
        input.server,
        view?.preferred,
      );
      if (!channel.closed.aborted) {
        await new Promise((done) => channel.closed.addEventListener("abort", done, { once: true }));
      }
      stop();
    } finally {
      view?.close();
    }
  },
});

/** A host's workspaces and agents, as the rows show them; a host that is off, gone or not reached says why. */
/** What a host's watch says, as a tab keeps it: its agents as rows, one changed, one gone, or out of reach. */
export const hostSeenOf = operation({
  label: "paseo.server.host.seen",
  depends: { agentOf },
  run: ({ agentOf }, { input: told }: Operation.Ctx<Told>): HostSeen | null => {
    switch (told.kind) {
      case "all":
        return { kind: "all", agents: told.entries.map((entry) => agentOf.run({ input: entry })) };
      case "upsert":
        return { kind: "agent", agent: agentOf.run({ input: told.entry }) };
      case "remove":
        return { kind: "gone", id: told.id };
      case "reach":
        // reached: the agents come next
        return told.reach === "out" ? { kind: "out" } : null;
    }
  },
});

/**
 * A host's agents for a tab, live, while it shows one of that host's pages; out of reach (its route cannot open, or
 * dropped), the watch says so and ends: the tab's watchHost watches again (bugee xr2 item 21).
 */
export const hostAgentsOf = operation({
  label: "paseo.server.host.agents",
  input: paseoApi["host.agents"].input,
  depends: { link, channel, hostSeenOf },
  run: async ({ link, channel, hostSeenOf }, { input }) => {
    const lost = new AbortController();
    const stop = link.watchHost(input.server, (told) => {
      const seen = hostSeenOf.run({ input: told });
      if (seen) channel.send(seen);
      if (seen?.kind === "out") lost.abort();
    });
    const end = AbortSignal.any([channel.closed, lost.signal]);
    if (!end.aborted) {
      await new Promise((done) => end.addEventListener("abort", done, { once: true }));
    }
    stop();
  },
});

/**
 * A path a tab asks for in a workspace, from its folder `dir` (Fable's review, 12-16): "" for the folder itself, the
 * path from the folder after each "." and ".." is walked, or null when it leaves the folder (an absolute path elsewhere,
 * or one that climbs out). The tab names the folder too: one that is not absolute, is "/" or has a "." or ".." part is
 * no workspace, so nothing in it is read (Fable's second review). The daemon reads, maybe on another host: a symlink
 * inside is the daemon's to follow.
 */
export const insideOf = operation({
  label: "paseo.server.file.inside",
  run: (_, { input: { dir, path } }: { input: { dir: string; path: string } }) => {
    const parts = dir.split("/");
    if (!dir.startsWith("/") || parts.some((part) => part === "." || part === "..")) return null;
    if (parts.every((part) => part === "")) return null;

    // each part walked: "" and "." stay, ".." goes up one, and one above the top is no path
    const [root, full] = [dir, path.startsWith("/") ? path : `${dir}/${path}`].map((text) => {
      const kept: string[] = [];
      for (const part of text.split("/")) {
        if (part === ".." && kept.length === 0) return null;
        if (part === "..") kept.pop();
        else if (part !== "" && part !== ".") kept.push(part);
      }
      return kept;
    });
    if (!root || !full || root.some((part, at) => full[at] !== part)) return null;

    return full.slice(root.length).join("/");
  },
});

/** What a tab is told for a path that leaves its workspace. */
const outsideError = "outside the workspace";

/** Why a folder the daemon's listDirectory is asked for (its workspace's folder, then the path) is refused; "" when it is not. */
export const folderRefusal = operation({
  label: "paseo.server.folder.refusal",
  depends: { insideOf },
  run: ({ insideOf }, { input: [dir, path] }: { input: readonly unknown[] }) =>
    typeof dir === "string" &&
    typeof path === "string" &&
    insideOf.run({ input: { dir, path } }) !== null
      ? ""
      : outsideError,
});

/** What a tab is told for a folder that is no workspace's of that daemon. */
const unknownError = "not a folder of a workspace";

/** What the daemon's list of workspaces says of their folders, a page at a time. */
const spacesSaid = z.object({
  entries: z.array(
    z.object({
      workspaceDirectory: z.optional(z.nullable(z.string())),
      projectRootPath: z.optional(z.nullable(z.string())),
    }),
  ),
  pageInfo: z.optional(z.object({ nextCursor: z.optional(z.nullable(z.string())) })),
});

/** The most pages of workspaces read for one folder not known. */
const mostPages = 20;

/** The workspaces' folders each daemon gave when last asked, by its host ("": this daemon's). */
export const spaceDirs = resource({
  label: "paseo.server.dirs",
  factory: () => new Map<string, readonly string[]>(),
});

/** How long a read of a daemon's folders stands for the next folder not known (Fable's review: a tab that asks for a
 *  gone folder in a loop dials the daemon each time). This daemon's mirror hears a new workspace live meanwhile. */
const readGap = 2000;

/** The last read of each daemon's folders a folder not known made, by its host: calls meanwhile share it. */
export const dirReads = resource({
  label: "paseo.server.dirs.reads",
  factory: () => new Map<string, { read: Promise<readonly string[]>; ended: number | null }>(),
});

/** This daemon's workspaces' folders, every page of them; a page not read ends the list. */
export const spacesReadOf = operation({
  label: "paseo.server.dirs.read",
  depends: { link },
  run: async ({ link }) => {
    const dirs: (string | null | undefined)[] = [];
    let cursor: string | undefined = undefined;
    for (let page = 0; page < mostPages; page += 1) {
      const said = spacesSaid.safeParse(
        await link
          .call("fetchWorkspaces", [{ page: { limit: 200, ...(cursor ? { cursor } : {}) } }])
          .catch(() => null),
      );
      if (!said.success) break;

      dirs.push(
        ...said.data.entries.flatMap((one) => [one.workspaceDirectory, one.projectRootPath]),
      );
      cursor = said.data.pageInfo?.nextCursor ?? undefined;
      if (!cursor) break;
    }
    return dirs;
  },
});

/**
 * A daemon's workspaces' folders read again for a folder not known (by its host, or this daemon's for none): one read at
 * a time for each daemon, and none again within readGap of the last, as a call meanwhile shares it. A read that failed
 * (or a host no one has) keeps the last list and adds no key.
 */
export const dirsReadOf = operation({
  label: "paseo.server.dirs.again",
  depends: { link, spacesReadOf, spaceDirs, dirReads },
  run: async (
    { link, spacesReadOf, spaceDirs, dirReads },
    { input: { server } }: { input: { server?: string } },
  ): Promise<readonly string[]> => {
    const key = server ?? "";
    const last = dirReads.get(key);
    if (last && (last.ended === null || Date.now() - last.ended < readGap)) return last.read;

    const one: { read: Promise<readonly string[]>; ended: number | null } = {
      read: (server === undefined
        ? spacesReadOf.run({})
        : link.host(server).then(
            (host) => [
              ...host.spaces.flatMap((space) => [space.workspaceDirectory, space.projectRootPath]),
              ...host.entries.map((entry) => entry.agent.cwd),
            ],
            () => [],
          )
      ).then((read) => read.filter((dir): dir is string => typeof dir === "string")),
      ended: null,
    };
    // a tab that names many hosts no one has keeps no long list
    if (dirReads.size >= 100) dirReads.clear();
    dirReads.set(key, one);
    const dirs = await one.read;
    one.ended = Date.now();
    if (dirs.length > 0) spaceDirs.set(key, dirs);
    return dirs;
  },
});

/**
 * Whether a folder a tab names is a workspace's folder of that daemon, or one under it (Fable's review, 12-16): this
 * daemon's workspaces and its agents' folders, as the mirror keeps them; a host's, as its route reads them. A folder not
 * known reads the daemon's list again (dirsReadOf), so a workspace made a moment ago reads at once.
 */
export const knownOf = operation({
  label: "paseo.server.folder.known",
  depends: {
    insideOf,
    dirsReadOf,
    spaceDirs,
    spaces: workspaces.controller,
    held: agents.controller,
  },
  run: async (
    { insideOf, dirsReadOf, spaceDirs, spaces, held },
    { input: { dir, server } }: { input: { dir: unknown; server?: string } },
  ) => {
    // the folder is a clean absolute one, as insideOf reads a workspace's
    if (typeof dir !== "string" || insideOf.run({ input: { dir, path: "" } }) === null) return false;

    const under = (roots: readonly string[]) =>
      roots.some((root) => insideOf.run({ input: { dir: root, path: dir } }) !== null);
    const mirrored =
      server === undefined
        ? [...spaces.get().map((one) => one.dir), ...held.get().map((one) => one.cwd)]
        : [];
    if (under([...mirrored, ...(spaceDirs.get(server ?? "") ?? [])])) return true;

    return under(await dirsReadOf.run({ input: { server } }));
  },
});

/** The most of a file a tab is shown: a longer one says how long it is. */
const mostShown = 256 * 1024;

/** A workspace's file for a tab: its text when it is text and not too long; else what it is, or why it was not read. */
export const fileReadOf = operation({
  label: "paseo.server.file.read",
  input: paseoApi["file.read"].input,
  depends: { link, insideOf, knownOf, whyOf },
  run: async ({ link, insideOf, knownOf, whyOf }, { input }): Promise<FileRead> => {
    const path = insideOf.run({ input });
    if (path === null) return { kind: "failed", error: outsideError };
    if (!(await knownOf.run({ input: { dir: input.dir, server: input.server } }))) {
      return { kind: "failed", error: unknownError };
    }

    const read = await link
      .file(input.dir, path, mostShown, input.server)
      .catch((failed: unknown) => ({ error: whyOf.run({ input: failed }) }));
    if ("error" in read) return { kind: "failed", error: read.error };
    if (read.size > mostShown || read.bytes.length < read.size) {
      return { kind: "large", size: read.size };
    }
    if (read.kind !== "text") return { kind: "bytes", mime: read.mime, size: read.size };

    return { kind: "text", text: new TextDecoder().decode(read.bytes), size: read.size };
  },
});

export const hostReadOf = operation({
  label: "paseo.server.host.read",
  input: paseoApi["host.read"].input,
  depends: { link, agentOf, workspaceOf, whyOf },
  run: async ({ link, agentOf, workspaceOf, whyOf }, { input }): Promise<HostRead> => {
    try {
      const read = await link.host(input.server);
      return {
        kind: "read",
        workspaces: read.spaces.map((space) => workspaceOf.run({ input: space })),
        agents: read.entries.map((entry) => agentOf.run({ input: entry })),
      };
    } catch (failed) {
      return { kind: "failed", error: whyOf.run({ input: failed }) };
    }
  },
});

/**
 * A tab's keys or new size, to a terminal. The daemon takes input with no answer: a gone link fails here; a host's
 * route that cannot open, or whose link is gone, too.
 */
export const termInputOf = operation({
  label: "paseo.server.terminal.input",
  input: paseoApi["terminal.input"].input,
  depends: { link, terminalViews, whyOf },
  run: async ({ link, terminalViews, whyOf }, { input }) => {
    if (
      input.message.type === "resize" &&
      input.viewer !== undefined &&
      !terminalViews.resize(input.terminal, input.server, input.viewer, input.message)
    ) {
      return { kind: "sent" } as const;
    }

    try {
      const { server } = input;
      const error =
        server === undefined
          ? link.input(input.terminal, input.message)
          : await new Promise<string | null>((told) =>
              link.input(input.terminal, input.message, server, told),
            );
      if (typeof error === "string") return { kind: "failed", error } as const;

      return { kind: "sent" } as const;
    } catch (failed) {
      return {
        kind: "failed",
        error: whyOf.run({ input: failed }),
      } as const;
    }
  },
});

/** A tab sees names only. A start argument can contain the entire Claude settings file. */
export const hiddenValue = "(hidden by Mission)";
const namesOnly = z.catch(z.record(z.string(), z.transform(() => hiddenValue)), {});
const shownOptions = z.nullish(z.catch(z.looseObject({ extraArgs: z.optional(namesOnly) }), {}));

const shownProvider = z.looseObject({
  env: z._default(namesOnly, {}),
  options: shownOptions,
  params: shownOptions,
});

const shownProfile = z.object({
  id: z.string().check(z.minLength(1)),
  provider: z.string().check(z.minLength(1)),
  model: z.optional(z.string()),
  modeId: z.optional(z.string()),
  thinkingOptionId: z.optional(z.string()),
});

const configAnswer = z.looseObject({
  config: z.looseObject({
    agentProfiles: z.optional(z.unknown()),
    providers: z.optional(z.catch(z.record(z.string(), shownProvider), {})),
  }),
});

export const configShown = operation({
  label: "paseo.server.config.shown",
  run: (_, { input }: { input: unknown }) => {
    const answer = configAnswer.safeParse(input).data;
    if (!answer) return null;
    const list = answer.config.agentProfiles;
    if (Array.isArray(list)) {
      answer.config.agentProfiles = list.flatMap((one) => shownProfile.safeParse(one).data ?? []);
    } else {
      delete answer.config.agentProfiles;
    }
    return answer;
  },
});

/** Only the server can write fields whose values a tab never sees. */
const patchOptions = z.optional(z.object({ extraArgs: z.optional(z.unknown()) }));

const patchSaid = z.object({
  agentProfiles: z.optional(z.unknown()),
  providers: z.optional(
    z.record(
      z.string(),
      z.object({ env: z.optional(z.unknown()), options: patchOptions, params: patchOptions }),
    ),
  ),
});

export const patchRefusal = operation({
  label: "paseo.server.config.patch",
  run: (_, { input: args }: { input: readonly unknown[] }) => {
    const read = patchSaid.safeParse(args[0]);
    if (!read.success) return "Mission could not read this settings change.";

    if ("agentProfiles" in read.data) return "Change profile defaults in Accounts.";
    const providers = Object.values(read.data.providers ?? {});
    const startArgs = providers.some(
      (one) => one.options?.extraArgs !== undefined || one.params?.extraArgs !== undefined,
    );
    if (startArgs) {
      return "Change start arguments in Harnesses.";
    }
    return providers.some((one) => one.env !== undefined)
      ? "Mission does not let a tab write a provider's env: its secrets stay on the server"
      : "";
  },
});

/** What a file search names as its folder. */
const searchSaid = z.object({ cwd: z.string() });

/** The calls that read a folder's files or its git, by their first argument. */
const folderCalls = new Set(["listDirectory", "getCheckoutDiff", "listCheckoutCommits", "getCommitFileDiff"]);

/**
 * The folder a call reads: the first argument, or a file search's cwd (no cwd: the daemon's home folder, so none).
 * None for the calls that make or open a folder (the New project form names one anywhere), nor an agent's or a
 * terminal's (each runs what it likes there).
 */
export const folderNamed = operation({
  label: "paseo.server.folder.named",
  run: (_, { input: { method, args } }: { input: { method: string; args: readonly unknown[] } }) => {
    if (method === "getDirectorySuggestions") {
      const said = searchSaid.safeParse(args[0]);
      return { kind: "folder", dir: said.success ? said.data.cwd : undefined } as const;
    }
    return folderCalls.has(method)
      ? ({ kind: "folder", dir: args[0] } as const)
      : ({ kind: "none" } as const);
  },
});

/**
 * Why a call's folder is refused: a listed folder that leaves its workspace, or a folder that is no workspace's of that
 * daemon; "" when it is not.
 */
export const dirRefusal = operation({
  label: "paseo.server.folder.dir",
  depends: { folderRefusal, folderNamed, knownOf },
  run: async (
    { folderRefusal, folderNamed, knownOf },
    { input: { method, args, server } }: {
      input: { method: string; args: readonly unknown[]; server?: string };
    },
  ) => {
    const outside = method === "listDirectory" ? folderRefusal.run({ input: args }) : "";
    if (outside !== "") return outside;

    const folder = folderNamed.run({ input: { method, args } });
    switch (folder.kind) {
      case "none":
        return "";
      case "folder":
        return (await knownOf.run({ input: { dir: folder.dir, server } })) ? "" : unknownError;
    }
  },
});

/** The calls whose answer is the daemon's config. */
const configCalls = new Set(["getDaemonConfig", "patchDaemonConfig"]);

const terminalList = z.looseObject({
  terminals: z.array(z.looseObject({ workspaceId: z.nullish(z.string()) })),
});

/** Filter the daemon's answer before any terminal titles go to the tab. */
const visibleTerminals = resource({
  label: "paseo.server.visibleTerminals",
  depends: { link },
  factory: async ({ link }, { clock }) => {
    const visible = terminalVisibility(
      (id, server) => link.call("fetchWorkspace", [id, { timeout: 3000 }], server),
      () => clock.currentTimeMillis(),
    );
    return async (args: readonly unknown[], server?: string) => {
      const value = await link.call("listTerminals", args, server);
      const read = terminalList.safeParse(value);
      if (!read.success) return value;
      return { ...read.data, terminals: await visible(read.data.terminals, server) };
    };
  },
});

/** A call of the daemon's client for a tab: what the daemon gave, or why not. */
export const callOf = operation({
  label: "paseo.server.call",
  input: paseoApi["daemon.call"].input,
  depends: { link, hostRefusal, patchRefusal, configShown, dirRefusal, visibleTerminals, sentFiles, whyOf },
  run: async (
    { link, hostRefusal, patchRefusal, configShown, dirRefusal, visibleTerminals, sentFiles, whyOf },
    { input: { method, args, server } },
  ) => {
    if (!calls.has(method)) {
      return { kind: "failed", error: `Mission does not pass ${method} to Paseo` } as const;
    }

    // a host only by a connection that proves who answers (host-rule.ts); a provider's env only from the server; a
    // folder only inside its workspace, and that folder a workspace's of that daemon
    const refused =
      method === "addHost"
        ? hostRefusal.run({ input: args })
        : method === "patchDaemonConfig"
          ? patchRefusal.run({ input: args })
          : await dirRefusal.run({ input: { method, args, server } });
    if (refused !== "") return { kind: "failed", error: refused } as const;

    sentFiles.keep(method, args);
    const reply =
      method === "listTerminals" ? visibleTerminals(args, server) : link.call(method, args, server);
    return reply.then(
      // the daemon's config, its secrets hidden
      (value: unknown) =>
        ({
          kind: "done",
          value: configCalls.has(method) ? configShown.run({ input: value }) : value,
        }) as const,
      (failed: unknown) =>
        ({
          kind: "failed",
          error: whyOf.run({ input: failed }),
        }) as const,
    );
  },
});

const pageEvents = z.array(z.literal("agent.provider_subagents.update")).check(z.minLength(1));

/** A watch of the daemon's client for a tab: what it says, until the tab lets it go. */
export const observeOf = operation({
  label: "paseo.server.observe",
  input: paseoApi["daemon.observe"].input,
  depends: { link, channel },
  run: async ({ link, channel }, { input: { method, args, server } }) => {
    if (
      !watches.has(method) ||
      (method === "observeEvents" && !pageEvents.safeParse(args[0]).success)
    ) {
      channel.send({ kind: "error", error: `Mission does not pass ${method} to Paseo` });
      return;
    }

    const stop = link.observe(method, args, (seen) => channel.send(seen), server);
    if (!channel.closed.aborted) {
      await new Promise((done) => channel.closed.addEventListener("abort", done, { once: true }));
    }
    stop();
  },
});

/** Paseo on the server: the link to its daemon, the mirror of its agents, and the calls. */
export const paseoServer = capsule({
  label: "paseo.server",
  config: { url: daemonUrl.required, env: daemonEnv },
  exports: {
    send: sendOf,
    timeline: timelineOf,
    follow: followOf,
    permit: permitOf,
    call: callOf,
    observe: observeOf,
    termFollow: termFollowOf,
    termInput: termInputOf,
    hostRead: hostReadOf,
    hostAgents: hostAgentsOf,
    fileSend: fileSendOf,
    fileRead: fileReadOf,
    mirror,
    spaceMirror,
    farMirror,
    link,
  },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(mirror, { role: "worker", explain: "Mirrors the daemon's agents for the tabs" });
      await load(spaceMirror, {
        role: "worker",
        explain: "Mirrors the daemon's workspaces and their labels for the tabs",
      });
      await load(farMirror, { role: "worker", explain: "Mirrors the linked hosts' leads for the tabs" });
      return done;
    },
  },
});
