import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { AccountCheck } from "./contract";

export type Defaults = { modeId?: string; model?: string; thinkingOptionId?: string };

export type AccountEntry = Defaults & {
  hasProfile?: boolean;
  id: string;
  label: string;
  base: string;
  enabled: boolean;
  status: string;
  leads: { id: string; name: string; background: boolean }[];
  models: {
    id: string;
    label?: string;
    aliases?: string[];
    isSelectable?: boolean;
    thinkingOptions?: { id: string }[];
  }[];
  /** the modes its agents can run in (Paseo's word: plan, auto, ...) */
  defaultModeId?: string | null;
  modes?: { id: string; label?: string; isUnattended?: boolean }[];
  /** Providers sharing a credential folder are distinct routes to the same login. */
  shared: string[];
};

export type ModelAccount = { id: string; label: string; ready: boolean; main: boolean };
/** One model, with each account that serves it (Engines > Models). */
export type ModelRow = { id: string; label: string; accounts: ModelAccount[] };

/** Engines > Defaults: what the mission config says a new lead runs on, and its rolling (mission/account-auto-rotation). */
export type EnginesRead =
  | {
      kind: "read";
      lead: { provider: string; model: string };
      mode: string;
      thinking: string;
      /** the context window of a lead, in tokens */
      ctxMax: number;
      /** the doer cap (config doerModes, or the command line's default): the modes a doer may run in */
      doerProvider?: string;
      doerMode?: string;
      doerModes: readonly string[];
      /** the providers the config keeps for doers only (its doerOnly): no lead, rolling or fallback account */
      doerOnly?: readonly string[];
      /** rolling, as the mission tools judge it (src/mission/accounts.ts): each account in the config's order with its
       *  room (100 - its most used live window; null: not known), out and why; the used % at which one is out; and the
       *  account a new lead starts on now. null: no rolling. */
      rotation: {
        switchAt: number;
        /** accounts outside the rolling a lead goes to when every rolling account is out, on their own defaults */
        fallback: string[];
        rooms: { id: string; out: boolean; room: number | null; back: string; why: string }[];
        next: { account: string | null; why: string };
      } | null;
    }
  /** `wrong`: the file reads, but names a provider for work it may not do; the error says which */
  | { kind: "failed"; error: string; wrong?: true };

const account = z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/));

/** What a change of Engines > Defaults writes, as the page read it: a file that says other words now changed since. */
const enginesWords = z.object({
  lead: z.object({ provider: z.string(), model: z.string() }),
  mode: z.string(),
  thinking: z.string(),
  rotation: z.nullable(
    z.object({
      accounts: z.array(z.string()),
      switchAt: z.number(),
      fallback: z.array(z.string()),
    }),
  ),
});

export type EnginesWords = z.infer<typeof enginesWords>;

/** Engines > Defaults, changed: what a new lead runs on, and its rolling (null: off). */
export const enginesChange = z.object({
  lead: z.object({ provider: account, model: z.string() }),
  mode: z.string().check(z.minLength(1)),
  thinking: z.string().check(z.minLength(1)),
  rotation: z.nullable(
    z.object({
      accounts: z.array(account),
      switchAt: z.number().check(z.gte(1), z.lte(100)),
      /** left out: the file's fallback stays as it is */
      fallback: z.optional(z.array(account)),
    }),
  ),
  /** what the page read before it made the change; refused when the file says other words now */
  was: z.optional(enginesWords),
});

export type EnginesChange = z.infer<typeof enginesChange>;

/** A change names only the one answer the person saw and changed. Null means absent. */
export const strategyChange = z.object({
  key: z.enum(["fallback", "running", "recover"]),
  was: z.nullable(z.string()),
  value: z.string(),
});

export type StrategyChange = z.infer<typeof strategyChange>;

export type StrategyBook = {
  current: Partial<Record<StrategyChange["key"], string>>;
  offered: Record<StrategyChange["key"], string[]>;
};

/** When a harness's sessions compact (Claude Code's env, on its base provider). */
export type HarnessCompact = {
  /** CLAUDE_CODE_AUTO_COMPACT_WINDOW: the tokens a session counts as its window; null: Claude Code's own */
  window: number | null;
  /** CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: the % of that window at which it compacts; null: Claude Code's own */
  pct: number | null;
  /** DISABLE_AUTO_COMPACT is set: it never compacts by itself */
  off: boolean;
};

/** The env keys Claude Code reads for auto compact: Mission writes them on a provider, and they hold no login. */
export const COMPACT_KEYS = {
  window: "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
  pct: "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE",
  off: "DISABLE_AUTO_COMPACT",
} as const;

/** One harness on one server: what its base provider says there. */
export type HarnessServer = {
  server: string;
  name: string;
  /** this server: the one the tab talks to */
  home: boolean;
  /** kept from an earlier read: this server did not answer the last one (set by the tab, never by the server) */
  stale?: boolean;
  /** each provider id on this harness there: the base and each profile (a profile id may be another harness elsewhere) */
  providers: string[];
  permissions?: {
    provider: string;
    defaultModeId?: string | null;
    modes: NonNullable<AccountEntry["modes"]>;
    saved?: string;
  }[];
  /** the base provider is on there */
  on: boolean;
  /** the accounts of this harness there: on, and able to run */
  accounts: { id: string; label: string }[];
  /**
   * on and able to run, but its login cannot be checked by a read (a linked server's CLI with no login env and no
   * usage): counted in use, and checked again before a turn off
   */
  unknown: { id: string; label: string }[];
  pins: string[];
  models?: Harness["models"];
  start?: { values: Record<string, string>; hidden: boolean };
  compact: HarnessCompact;
};

/**
 * The servers that hold a harness: an account there, or a login a read could not check. A harness is in use when one
 * does. The one rule for it: the server's read (harness.server.ts) and the tab's kept rows (harness.ts) both use it.
 */
export const heldServers = operation({
  label: "harness.held",
  run: (_, { input: servers }: { input: readonly HarnessServer[] }) =>
    servers.filter((at) => at.accounts.length + at.unknown.length > 0),
});

/**
 * Engines > Harnesses: one harness (Paseo's base provider: claude, codex, ...) as all servers have it. Pins and
 * compact are this server's, else the first server's that has the harness.
 */
export type Harness = {
  id: string;
  label: string;
  /** it has an account on some server, or a provider whose login cannot be checked */
  inUse: boolean;
  /** the models pinned, in order; the first one is the default */
  pins: string[];
  compact: HarnessCompact;
  /** Mission can set its auto compact: only Claude Code reads it from its env */
  compacts: boolean;
  /** each model once, with its whole window (null: not said) */
  models: { id: string; label: string; max: number | null }[];
  servers: HarnessServer[];
};

export type HarnessRead =
  | { kind: "read"; harnesses: Harness[]; offline: { server: string; name: string }[] }
  | { kind: "failed"; error: string };

const harnessId = z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/));

/** A change to one harness, written on each server that has it. */
export const harnessChange = z.discriminatedUnion("kind", [
  /** the models pinned, in order: the first is the default */
  z.object({
    kind: z.literal("pins"),
    server: z.optional(z.string().check(z.minLength(1))),
    harness: harnessId,
    pins: z.array(z.string().check(z.minLength(1))).check(z.maxLength(50)),
  }),
  z.object({
    kind: z.literal("args"),
    harness: harnessId,
    server: z.string().check(z.minLength(1)),
    extraArgs: z.record(z.string(), z.nullable(z.string())),
  }),
  z.object({
    kind: z.literal("compact"),
    harness: harnessId,
    off: z.boolean(),
    /** null: Claude Code's own (a key set before stays: Paseo cannot take one out of the env) */
    window: z.nullable(z.int().check(z.gte(10_000), z.lte(10_000_000))),
    pct: z.nullable(z.int().check(z.gte(1), z.lte(100))),
  }),
  z.object({ kind: z.literal("on"), harness: harnessId, on: z.boolean() }),
]);

export type HarnessChange = z.infer<typeof harnessChange>;

/** What a change did on one server. */
export type HarnessSaid = {
  server: string;
  name: string;
  state: "set" | "failed" | "offline";
  why: string;
};

export type HarnessSaved =
  | { kind: "saved"; servers: HarnessSaid[] }
  | { kind: "refused"; why: string };

/** changed: the file says other words than the page read (another program or tab wrote it), so read them again. */
export type EnginesSaved = { kind: "saved" } | { kind: "refused"; why: string; changed?: true };

export type AccountBook = { server: string; entries: AccountEntry[]; models?: ModelRow[] };
const id = z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/));
const target = { server: id, id };

export const accountRequest = z.discriminatedUnion("action", [
  z.object({ ...target, action: z.literal("enable") }),
  z.object({ ...target, action: z.literal("check") }),
  z.object({
    ...target,
    action: z.literal("disable"),
    replacement: z.string(),
    leads: z.array(z.string()),
  }),
  z.object({
    ...target,
    action: z.literal("defaults"),
    hadProfile: z.boolean(),
    mode: z.optional(z.string().check(z.minLength(1))),
    wasMode: z.optional(z.string()),
    model: z.string(),
    thinking: z.string(),
  }),
]);

export type AccountRequest = z.infer<typeof accountRequest>;
export type AccountResult = { ok: boolean; message: string };

export const PRIVATE_LOGIN = "Mission account authorization";

export const pairing = z.object({
  id,
  attempt: z.string(),
  server: z.optional(z.string().check(z.minLength(1))),
  action: z.enum(["start", "poll", "resume", "draft", "finish", "check", "share", "cancel"]),
  value: z.optional(z.string().check(z.maxLength(4096))),
  revision: z.optional(z.number()),
});

export type Pairing = {
  email?: string;
  draft?: string;
  revision?: number;
  phase: "waiting" | "finished" | "failed" | "unconfirmed";
  message: string;
  attempt?: string;
  sharing?: string;
  url?: string;
  code?: string;
};

/** One login's word in Accounts: the first that holds, in this order. */
export type LoginStatus = "unpaid" | "signedout" | "off" | "out" | "low" | "notchecked" | "ready";

/** What Claude Code's own error says when the plan has ended or a payment is due: a new sign-in does not help there. */
export const unpaidWords = /^\s*Claude Code can.t use your Claude subscription/;

/** That, short: why its room failed, and its word. */
export const UNPAID = "Plan ended or unpaid";

/** One limit of a login: its name ("5 hours", "Week"), the room left in it then, and when it resets ("" when not said). */
export type RoomWindow = { name: string; left: number; resetsAt: string };

/**
 * How much room a login has: 100 - its most used live window (null: not known), when that window resets ("" when not
 * said), where it was read (Paseo's usage report, a probe, or none), and when.
 */
export type LoginRoom = {
  left: number | null;
  resetsAt: string;
  source: "usage" | "probe" | "none";
  at: string;
  /** the name of the limit `left` and `resetsAt` are of, when it has one */
  of?: string;
  /** each limit the reading gave, as it was then */
  windows?: RoomWindow[];
  /** a token login whose last probe failed: why (a status code, never the token), and when; the room is the last good one.
   *  UNPAID: a heartbeat said it, of any login; it has no number then */
  failed?: { why: string; at: string };
  /** a token login with no new number, though no probe was refused: why; the room is the last good one */
  missed?: RoomMissed;
};

/** Why a token login has no new number: its servers (their names) did not answer, or no machine holds its token now. */
export type RoomMissed = { kind: "silent"; servers: string } | { kind: "nowhere" };

/** A token login no server shows now, with its last number. No login of the list: nothing can move or remove it. */
export type KeptLogin = { key: string; name: string; room: LoginRoom };

/** One token login to probe now: the server it is on and its profile there. */
export const probeAsk = z.object({ server: z.string().check(z.minLength(1)), provider: id });

/** A probe by hand: the login's new room, or why there is none (not a token, token not readable, request failed). */
export type ProbeAnswer = { kind: "probed"; room: LoginRoom } | { kind: "refused"; why: string };

/** One server a login is on: the profile there, and the work on it. */
export type LoginPlace = {
  server: string;
  serverName: string;
  /** the profile id on that server */
  provider: string;
  enabled: boolean;
  /** false: Paseo says its sign-in expired or was refused; null: Mission cannot tell */
  signedIn: boolean | null;
  /** A linked CLI can check this subscription on request. */
  unchecked?: boolean;
  pendingSignIn?: boolean;
  /** when Paseo's usage read said so; left out when signedIn is null */
  signedAt?: string;
  /** mission leads on it */
  leads: number;
  /** other agents on it */
  chats: number;
  /** Only the one-place option receives the login and profile display labels. */
  signInLabel?: string;
  profileLabel?: string;
  /** The owner of this place when the account menu was drawn. */
  moveMark?: string;
  /** its last check by the controller (a usage read or a heartbeat chat), when it has made one */
  check?: AccountCheck;
  /** "none": Paseo on that server gives no usage report of this harness at all, so its room cannot read there */
  usage?: "none";
  /** Replace token put another login there than the one that server shows now */
  other?: boolean;
  /** this row is from an earlier read of that server, at this time: it has not answered the last one */
  old?: string;
};

/**
 * One login, once, however many servers it is on (the human, 12-21). Its key never holds a secret: a subscription's is
 * a hash of Paseo's account key, a token's or an API key's a hash of it ("tok:", "key:", 12 hex), and a login Mission
 * cannot name is "<server>/<provider>".
 */
export type Login = {
  key: string;
  /** the provider it is built on: claude, codex, ... */
  harness: string;
  kind: "subscription" | "token" | "apikey";
  /** the profile label of its first place */
  name: string;
  status: LoginStatus;
  room: LoginRoom;
  places: LoginPlace[];
};

/** Accounts as one list of logins; `servers` has each server read, with why it shows none ("" when read). */
export type LoginBook = {
  kind: "read";
  /** this server's own id: the servers have no set order; "" while no read has said it */
  home: string;
  /** Mission's own Paseo, only when the connection has confirmed its server id. */
  mission?: string;
  logins: Login[];
  /** The token logins that went from every server's answer, each with why; left out when there is none. */
  kept?: KeptLogin[];
  servers: { server: string; name: string; note: string; targetDescription?: string }[];
  /** the servers (ids) this read still waits for: their rows are the ones they had before, or none yet */
  reading?: string[];
  /** why the logins seen could not be kept for next time ("" when kept); the book still shows */
  note: string;
};

/** The logins as they come: the book so far, again after each server's answer; `done` with the last one. */
export type LoginsFrame = { book: LoginBook; done: boolean };

/** The logins as a tab reads them: the book, or why not (the connection was lost). */
export type LoginsRead = LoginBook | { kind: "failed"; error: string };

/**
 * Add an account (Accounts > Add an account): its harness, kind, servers (ids, as the book names them) and name; a token
 * or a key is pasted (never echoed back, never kept but on its server). move: the token runs on another server; take it
 * off there first, then save it here.
 */
export const accountAdd = z.object({
  requestId: z.optional(z.uuidv4()),
  sameRules: z.optional(z.boolean()),
  harness: z.enum(["claude", "codex"]),
  kind: z.enum(["subscription", "token", "apikey"]),
  servers: z.array(z.string().check(z.minLength(1))).check(z.minLength(1), z.maxLength(20)),
  name: z.string().check(z.maxLength(80)),
  secret: z.optional(z.string().check(z.maxLength(4096))),
  move: z.optional(z.boolean()),
});

export type AccountAdd = z.infer<typeof accountAdd>;

/** What adding did on one server: the profile made there (its id), or why not. */
export type AccountAddedOn = {
  server: string;
  name: string;
  id: string;
  state: "added" | "failed" | "unknown";
  why: string;
  /** unknown, a token: its fingerprint ("tok:", 12 hex; never the token), so Check again knows it by its login */
  key?: string;
};

/**
 * An account added (each server's word), or why not: the token runs on another server (its name, and the profile there:
 * a token runs on one server), a refusal (leads: the server row whose leads must move first), or a failure. No answer
 * holds the token or the key. adrift: a move took the token off its server (from) but could not save it here; the
 * dialog still holds it, to try again here or put it back there. A server whose write was not confirmed is "unknown":
 * nothing more is written for it until a read says (from: the server a move took the token off).
 */
export type AccountAdded =
  | { kind: "added"; servers: AccountAddedOn[]; from?: { server: string; name: string } }
  | { kind: "elsewhere"; server: string; provider: string }
  | { kind: "refused"; why: string; leads?: { server: string; provider: string } }
  | { kind: "failed"; error: string }
  | { kind: "adrift"; why: string; from: { server: string; name: string } };
