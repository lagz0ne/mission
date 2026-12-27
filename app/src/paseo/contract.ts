import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { data, remoteData, rpc } from "@tinkered/core";
import { z } from "zod/mini";

import {
  pairing,
  type Pairing,
  accountRequest,
  type AccountBook,
  type AccountResult,
  type EnginesRead,
  enginesChange,
  strategyChange,
  type StrategyBook,
  type EnginesSaved,
  type LoginsFrame,
  type LoginsRead,
  accountAdd,
  type AccountAdded,
  probeAsk,
  type ProbeAnswer,
  harnessChange,
  type HarnessRead,
  type HarnessSaved,
} from "./account-contract";
import { moveAsk, workAsk, type AccountMoved, type WorkRead } from "./account-move-contract";
import { reloadAsk, type OldRead, type Reloaded } from "./account-reload-contract";
import {
  archiveAsk,
  retireAsk,
  type AccountArchived,
  type AccountRetired,
} from "./account-retire-contract";
import { cloudAsk, type CloudBook } from "./cloudflare-contract";
import type { TimelineMessage, TimelinePage } from "./daemon";
import { farDoers, farLeads, farReach } from "./far";
import { fileSend } from "./file-contract";
import {
  githubAsk,
  type GithubFrame,
  githubJobAsk,
  type GithubJobFrame,
  githubRemoveAsk,
  githubSignAsk,
  type GithubStarted,
  type GithubUses,
} from "./github-contract";
import { moveRequest, type MoveReply } from "./move-contract";
import { roleChange, type RoleBook } from "./roles-contract";
import { updates } from "./updates";

export type MissionUses = {
  project: string;
  missions: {
    mission: string;
    agents: {
      role: "lead" | "doer";
      id: string;
      server: string;
      serverName: string;
      service: string;
      login: string | null;
      model: string | null;
      running: boolean;
      room: {
        left: number | null;
        at: string;
        failed: boolean;
        /** it failed as its plan ended or a payment is due */
        unpaid?: true;
        resetsAt?: string;
        of?: string;
      } | null;
    }[];
  }[];
  tools: { name: string; account?: string }[];
  unreachable: string[];
  error: string;
};

// Paseo through Mission's server: the server holds the one daemon connection; a tab reads what it
// mirrors and calls what it needs. No daemon client in the page for these.

/** Paseo keeps a chat send's client id even when it batches the text with another agent's. */
export const humanMessagePrefix = "mission-human-";

/**
 * The id a tab gives the message it sends: the prefix, then a random UUID made in the tab. The chat matches the
 * message to its line by it, and the daemon takes a retry with the same id once. Mission's server takes no other shape.
 */
export const humanMessageId = z
  .string()
  .check(z.regex(/^mission-human-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/));

/** A permission an agent waits on: a tool to allow, a plan to approve, a question to answer, a mode to enter. */
export type Permit = Awaited<
  ReturnType<DaemonClient["fetchAgents"]>
>["entries"][number]["agent"]["pendingPermissions"][number];

/** The human's answer to a permission: allow (with an action, or the answers to a question) or deny. */
export type PermitAnswer = Parameters<DaemonClient["respondToPermission"]>[2];

/** A feature of the agent's provider: a toggle, or a choice among options. */
export type Feature = NonNullable<
  Awaited<ReturnType<DaemonClient["fetchAgents"]>>["entries"][number]["agent"]["features"]
>[number];

/** An agent in the list: what a row and the chat's bar show, and what a slash command is told. */
export type Agent = {
  /** Only the checked reporter marker is exposed. Other agent metadata stays on the server. */
  reporter?: "pending" | "verified" | "invalid" | "archived";
  id: string;
  title: string;
  status: string;
  provider: string;
  project: string;
  workspaceId: string;
  cwd: string;
  model: string | null;
  /** Its mode now, and the modes its provider offers. */
  mode?: string | null;
  modes?: readonly { id: string; label: string; description?: string }[] | null;
  /** How hard it thinks: one of its model's thinking options. */
  thinking?: string | null;
  /** Its provider's features, as it runs them now. */
  features?: readonly Feature[];
  createdAt: string;
  updatedAt: string;
  attention: boolean;
  /** Its labels: a mission's lead has `role: lead`, `project` and `mission`. */
  labels: Readonly<Record<string, string>>;
  /** The permissions it waits on, oldest first. */
  asks: readonly Permit[];
  /** The terminal it waits on the human in (mission term), from its metadata: there the human types. */
  terminal?: { id: string; workspace: string; name: string } | null;
  /** How full its context is, in tokens, when its provider says. */
  context?: { used: number; max: number } | null;
  /** Its provider's own figures for the session (tokens, cache, cost), as the provider words them. */
  metrics?: readonly { label: string; value: string; tone?: string }[];
  /** When its turn now began, while it works. */
  turnSince?: string | null;
  /** How many of its jobs run in the background. */
  background?: number;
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

/** A workspace: a folder agents work in (a checkout or a worktree), its git state, and the labels on it. */
export type Workspace = {
  archiving?: boolean;
  id: string;
  project: string;
  /** Its name in Paseo; a mission's lead names it `m: <project>/<slug>`. */
  name: string;
  /** `local_checkout`, `checkout`, `worktree` or `directory`. */
  kind: string;
  dir: string;
  branch: string | null;
  /** As Paseo sums up its agents: `running`, `attention`, `idle` and so on. */
  status: string;
  /** It has changes not committed. */
  dirty: boolean;
  additions: number;
  deletions: number;
  /** Its pull request, when it has one. */
  pr: { number: number | null; title: string; url: string; state: string } | null;
  /** The names of its labels; `labels` has their colours. */
  labels: readonly string[];
  /** The mission whose lead works here (`<project>/<slug>`), from the workspace's metadata. */
  mission: string | null;
  updatedAt: string;
};

/** The daemon's workspaces, one member each, kept by the server as the daemon says. */
export const workspaces = data({
  label: "paseo.live.workspaces",
  mode: "keyed",
  key: (one: Workspace) => ({ id: one.id }),
});

/** A workspace label: its name and one of Paseo's ten colours. */
export type Label = { name: string; color: string };

/** Every workspace label Paseo has, one member each. */
export const labels = data({
  label: "paseo.live.labels",
  mode: "keyed",
  key: (one: Label) => ({ name: one.name }),
});

/** Whether the server reaches the daemon: `unknown` until it tries, then `on` or `out`. */
export const daemonReach = data<"unknown" | "on" | "out">({
  label: "paseo.live.reach",
  initial: "unknown",
});

/** A chat reads this many of its newest items when it opens; a page brings as many (src/first.server.ts). */
export const firstItems = 80;

/**
 * Paseo, live: its agents, its workspaces and their labels, whether it is in reach, and the linked hosts' leads and doers,
 * served to each tab that reads them.
 */
export const paseoLive = remoteData({
  updates,
  agents,
  reach: daemonReach,
  workspaces,
  labels,
  farLeads,
  farDoers,
  farReach,
});

/** A message to an agent: sent, or why not. */
export const sent = z.union([
  z.object({ kind: z.literal("sent") }),
  z.object({ kind: z.literal("failed"), error: z.string() }),
]);

// A tab edits start arguments only through harness.set, including on older providers using params.
const withoutArgs = z.optional(z.object({ extraArgs: z.optional(z.never()) }));

const plainPatch = z.object({
  providers: z.optional(
    z.record(z.string(), z.object({ options: withoutArgs, params: withoutArgs })),
  ),
});

/** A daemon call by its client's method name, with its arguments as the page gave them. */
export const daemonCall = z
  .object({
    method: z.string(),
    args: z.array(z.unknown()),
    // a call to a host's daemon, through its route; none: this daemon
    server: z.optional(z.string()),
  })
  .check(
    z.refine(
      ({ method, args }) =>
        method !== "patchDaemonConfig" ||
        typeof args[0] !== "object" ||
        plainPatch.safeParse(args[0]).success,
      "Change start arguments in Harnesses.",
    ),
  );

/** A daemon call's answer: what the daemon gave, or its error. The server makes it; the wire has no schema here. */
export type Called = { kind: "done"; value: unknown } | { kind: "failed"; error: string };

/** A daemon message to a watch, as its client gives it to an observer. */
export type Update = Parameters<
  Parameters<ReturnType<DaemonClient["observeAgents"]>["subscribe"]>[0]["update"]
>[0];

/** What a daemon watch says, in order: its first state, each change, a binary frame (base64), its error. */
export type Observed =
  | { kind: "snapshot"; value: unknown }
  | { kind: "update"; message: Update }
  | { kind: "binary"; data: string }
  | { kind: "error"; error: string };

/** What a host added to the daemon has, read through the daemon (routed, `hosts.client`): its workspaces and agents. */
/** A host's agents as they change, while a page of that host shows: all of them, one changed, one gone, or out of reach. */
export type HostSeen =
  | { kind: "all"; agents: readonly Agent[] }
  | { kind: "agent"; agent: Agent }
  | { kind: "gone"; id: string }
  | { kind: "out" };

/** A workspace's file to show: its text, or why not (a picture or other bytes, too large, not read). */
export type FileRead =
  | { kind: "text"; text: string; size: number }
  | { kind: "bytes"; mime: string; size: number }
  | { kind: "large"; size: number }
  | { kind: "failed"; error: string };

/**
 * A provider profile as Settings lists it: one of Paseo's providers, or one built on another (its own label and env),
 * whether it runs here, and whether its CLI is signed in with that profile's settings ("": Mission cannot tell).
 */
export type Profile = {
  id: string;
  label: string;
  /** The provider it is built on (claude, codex); its own id when it is one of Paseo's own. */
  base: string;
  custom: boolean;
  /** As Paseo says: ready, loading, error, unavailable. */
  status: string;
  enabled: boolean;
  signedIn: "yes" | "no" | "";
  /** How, in the CLI's words: oauth_token, claude.ai, ChatGPT, an API key. */
  how: string;
  /** How much of its plan the account has used, as the daemon reports it. */
  usage: AccountUsage;
};

/** One usage window of an account, as Paseo reports it: how full it is, and when it empties ("" when Paseo does not say). */
export type UsageWindow = { id: string; label: string; usedPct: number | null; resetsAt: string };

/**
 * An account's last check (eng-probe; the repo's server/probe.ts and server/heartbeat.ts): ok, not ok with the words of
 * its failure, or not known yet (it waits on a heartbeat); by: what checked it (its usage read, or a heartbeat chat);
 * at: when (ms).
 */
export type AccountCheck = {
  ok: boolean | null;
  why: string;
  at: number;
  by: "usage" | "heartbeat";
};

/** An account's usage: its plan and its windows; `note` says why there is none ("" when Paseo reported it); `check`:
 *  its last check, when the controller has made one. */
export type AccountUsage = {
  plan: string;
  windows: readonly UsageWindow[];
  note: string;
  check?: AccountCheck;
};

/**
 * The accounts of a host the daemon links to, with their usage: a lead that runs there uses that host's accounts, not
 * this daemon's. `note` says why there is none ("" when read).
 */
export type HostUsage = {
  book?: AccountBook;
  name: string;
  serverId: string;
  accounts: readonly ({ id: string } & AccountUsage)[];
  /** each account's last check by id, also of an account with no usage here */
  checks?: Record<string, AccountCheck>;
  note: string;
};

export type ProfilesRead =
  | { kind: "read"; profiles: readonly Profile[]; book?: AccountBook; hosts: readonly HostUsage[] }
  | { kind: "failed"; error: string };

/** A profile's sign-in: the terminal it runs in; or why not. */
export type ProfileSigning =
  | { kind: "opened"; terminal: string }
  | { kind: "refused"; why: string }
  | { kind: "failed"; error: string };

/** A profile's long-term token kept in its folder; or why not. The answer never holds the token. */
export type ProfileTokenSaved =
  | { kind: "saved" }
  | { kind: "refused"; why: string }
  | { kind: "failed"; error: string };

export type HostRead =
  | { kind: "read"; workspaces: readonly Workspace[]; agents: readonly Agent[] }
  | { kind: "failed"; error: string };

/**
 * What a terminal's stream says, in order: the replay of its screen (its size first, then its bytes, then `ready`), each
 * output after, and its end (`error`: the watch failed, as when the terminal is gone; null: the terminal exited). The
 * bytes go as base64: a chunk may end inside a character.
 */
export type TermSeen =
  | { kind: "begin"; rows: number | null; cols: number | null }
  | { kind: "data"; data: string }
  | { kind: "ready" }
  | { kind: "end"; error: string | null };

/** What a tab sends a terminal: keys as text, or its new size. */
export const termInput = z.union([
  z.object({ type: z.literal("input"), data: z.string() }),
  z.object({
    type: z.literal("resize"),
    rows: z.number(),
    cols: z.number(),
    intent: z.optional(z.enum(["claim", "update"])),
  }),
]);

/** Keys or a new size, as a terminal takes them. */
export type TermInput = z.infer<typeof termInput>;

/** Only the safe sentences for missing or unknown items. An empty list means ready. */
export type ReadyReply = string[] | "unsupported" | "unanswered";

/**
 * Paseo's calls through the server: a message to an agent, the newest page of its timeline, and its
 * timeline as it streams; and for plugins, any call of Paseo's client, and any watch, by name.
 * The daemon's own messages pass as they are; the daemon checked them.
 */
export const paseoApi = rpc({
  "agent.send": {
    input: z.object({
      agent: z.string(),
      text: z.string().check(z.minLength(1)),
      server: z.optional(z.string()),
      /** the tab's id for the message (humanMessageId); none: the server marks a peer-looking text itself */
      id: z.optional(humanMessageId),
    }),
    output: sent,
  },
  /** a file for an agent's next message, to the Paseo that holds the agent (file-contract.ts) */
  "file.send": fileSend,
  "agent.timeline": {
    input: z.object({
      agent: z.string(),
      limit: z.number(),
      after: z.optional(z.object({ epoch: z.string(), seq: z.number() })),
      before: z.optional(z.object({ epoch: z.string(), seq: z.number() })),
      server: z.optional(z.string()),
    }),
    output: z.custom<TimelinePage>(),
  },
  "agent.follow": {
    input: z.object({ agent: z.string(), server: z.optional(z.string()) }),
    output: z.custom<TimelineMessage>(),
    mode: "stream" as const,
  },
  "agent.permit": {
    input: z.object({
      agent: z.string(),
      request: z.string(),
      answer: z.custom<PermitAnswer>(),
      server: z.optional(z.string()),
    }),
    output: sent,
  },
  "daemon.call": { input: daemonCall, output: z.custom<Called>() },
  "terminal.follow": {
    input: z.object({
      terminal: z.string(),
      server: z.optional(z.string()),
      view: z.optional(
        z.object({
          id: z.string(),
          rows: z.int().check(z.positive()),
          cols: z.int().check(z.positive()),
        }),
      ),
    }),
    output: z.custom<TermSeen>(),
    mode: "stream" as const,
  },
  "terminal.input": {
    input: z.object({
      terminal: z.string(),
      message: termInput,
      viewer: z.optional(z.string()),
      server: z.optional(z.string()),
    }),
    output: sent,
  },
  "host.agents": {
    input: z.object({ server: z.string() }),
    output: z.custom<HostSeen>(),
    mode: "stream" as const,
  },
  "file.read": {
    input: z.object({ dir: z.string(), path: z.string(), server: z.optional(z.string()) }),
    output: z.custom<FileRead>(),
  },
  "host.read": { input: z.object({ server: z.string() }), output: z.custom<HostRead>() },
  "profiles.usage": {
    input: z.object({ server: z.optional(z.string()), fresh: z.optional(z.boolean()) }),
    output: z.custom<
      { kind: "read"; byId: Record<string, AccountUsage> } | { kind: "failed"; error: string }
    >(),
  },
  "profiles.pair": { input: pairing, output: z.custom<Pairing>() },
  "profiles.change": { input: accountRequest, output: z.custom<AccountResult>() },
  "profiles.read": {
    input: z.object({ section: z.optional(z.enum(["home", "hosts"])) }),
    output: z.custom<ProfilesRead>(),
  },
  "engines.read": { input: z.object({}), output: z.custom<EnginesRead>() },
  "roles.read": { input: z.object({}), output: z.custom<RoleBook | null>() },
  "roles.set": { input: roleChange, output: z.custom<EnginesSaved>() },
  "strategy.read": { input: z.object({}), output: z.custom<StrategyBook | null>() },
  "ready.read": {
    input: z.strictObject({ project: z.string(), host: z.string() }),
    output: z.custom<ReadyReply>(),
  },
  "move.read": { input: moveRequest, output: z.custom<MoveReply>() },
  "strategy.set": { input: strategyChange, output: z.custom<EnginesSaved>() },
  "engines.set": { input: enginesChange, output: z.custom<EnginesSaved>() },
  "accounts.cloudflare": { input: cloudAsk, output: z.custom<CloudBook>() },
  "accounts.book": {
    input: z.object({ management: z.optional(z.boolean()) }),
    output: z.custom<LoginsRead>(),
  },
  /** the same, as each server answers: at once with what was read before; `fresh` reads every server again */
  "accounts.follow": {
    input: z.object({
      management: z.optional(z.boolean()),
      fresh: z.optional(z.boolean()),
      check: z.optional(z.object({ server: z.string(), provider: z.string() })),
    }),
    output: z.custom<LoginsFrame>(),
    mode: "stream" as const,
  },
  /** the GitHub logins as they come: at once as they were, then after each machine's check */
  "accounts.github": {
    input: githubAsk,
    output: z.custom<GithubFrame>(),
    mode: "stream" as const,
  },
  /** who pushes as whom on each machine, as each one answers */
  "accounts.github.uses": {
    input: z.object({}),
    output: z.custom<GithubUses>(),
    mode: "stream" as const,
  },
  "accounts.github.signin": { input: githubSignAsk, output: z.custom<GithubStarted>() },
  "accounts.github.remove": { input: githubRemoveAsk, output: z.custom<GithubStarted>() },
  /** a sign-in or a remove, until it is over */
  "accounts.github.job": {
    input: githubJobAsk,
    output: z.custom<GithubJobFrame>(),
    mode: "stream" as const,
  },
  "accounts.github.stop": { input: githubJobAsk, output: z.object({ stopped: z.boolean() }) },
  "accounts.probe": { input: probeAsk, output: z.custom<ProbeAnswer>() },
  "accounts.add": { input: accountAdd, output: z.custom<AccountAdded>() },
  "accounts.work": { input: workAsk, output: z.custom<WorkRead>() },
  "missions.uses": {
    input: z.object({
      project: z.string().check(z.minLength(1)),
      mission: z.optional(z.string().check(z.minLength(1))),
    }),
    output: z.custom<MissionUses>(),
  },
  "accounts.move": { input: moveAsk, output: z.custom<AccountMoved>() },
  "accounts.archive": { input: archiveAsk, output: z.custom<AccountArchived>() },
  "accounts.retire": { input: retireAsk, output: z.custom<AccountRetired>() },
  "accounts.old": { input: z.object({}), output: z.custom<OldRead>() },
  "accounts.reload": { input: reloadAsk, output: z.custom<Reloaded>() },
  "updates.check": { input: z.object({}), output: z.boolean() },
  "harness.read": { input: z.object({}), output: z.custom<HarnessRead>() },
  "harness.set": { input: harnessChange, output: z.custom<HarnessSaved>() },
  "profiles.signin": {
    input: z.object({
      id: z.string(),
      server: z.optional(z.string()),
      how: z.optional(z.enum(["login", "token"])),
    }),
    output: z.custom<ProfileSigning>(),
  },
  "profiles.token": {
    /** server: the linked server the profile is on; none: this one */
    input: z.object({ id: z.string(), token: z.string(), server: z.optional(z.string()) }),
    output: z.custom<ProfileTokenSaved>(),
  },
  "daemon.observe": { input: daemonCall, output: z.custom<Observed>(), mode: "stream" as const },
  "scratch.make": { input: z.object({}), output: z.custom<ScratchMade>() },
});

/** A scratch chat's new folder (src/chats/scratch.server.ts), or why there is none. */
export type ScratchMade = { kind: "made"; cwd: string } | { kind: "failed"; error: string };
