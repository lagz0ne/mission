import { createHash } from "node:crypto";

import { loadConfig } from "@repo/server/core/config.ts";
import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { configOf } from "@/board/page.server";

import {
  type AccountEntry,
  type KeptLogin,
  type Login,
  type LoginPlace,
  type LoginBook,
  type LoginRoom,
  type LoginStatus,
  type RoomMissed,
  UNPAID,
  unpaidWords,
} from "./account-contract";
import {
  type Probe,
  fullestOf,
  probeRoom,
  probesFile,
  probesMissed,
  probesRead,
  windowName,
} from "./account-probes.server";
import { accountReasons } from "./account-reasons.server";
import { accountInventory, isolatedLogin, pendingProfile, type Provider } from "./accounts.server";
import { link } from "./bridge.server";
import type { AccountCheck } from "./contract";
import { displayIdentity, localEmail } from "./one-identity.server";
import { daemonEnv, fsModule, jsonOf, ownDaemon, stateFile, textOf } from "./own.server";
import { type CheckedPlace, loginChecks } from "./profile-cli.server";
import { accountChecks, linkedSettings } from "./profiles.server";
import { targetName } from "./server-names";

// Accounts as logins (the human, 12-21: "Accounts lists each login once"): every server Mission sees, each profile on
// it named by who it signs in as, so one subscription on three servers is one row. A token or a key is named by a hash
// of it. Only the one-place option includes the sign-in label. Credentials never leave the server.

const windowSaid = z.object({
  id: z.nullish(z.string()),
  label: z.nullish(z.string()),
  usedPct: z.nullish(z.number()),
  remainingPct: z.nullish(z.number()),
  resetsAt: z.nullish(z.string()),
});

/** How full a window is: its used %, else 100 - its remaining %; null when it says neither. */
export const usedOf = operation({
  label: "paseo.accounts.book.used",
  run: (_, { input }: { input: z.infer<typeof windowSaid> }) => {
    const { usedPct, remainingPct } = input;
    if (typeof usedPct === "number") return usedPct;
    return typeof remainingPct === "number" ? 100 - remainingPct : null;
  },
});

/**
 * One of Paseo's usage reports (usage.list_reports), as far as a login needs it: its id ("<source>:<account key>"), its
 * windows, and when it was read. The optional account label identifies the sign-in in the preview.
 */
const reportSaid = z.object({
  id: z.string(),
  sourceId: z.string(),
  account: z.catch(z.optional(z.object({ label: z.optional(z.string()) })), undefined),
  fetchedAt: z.string(),
  successfulAt: z.optional(z.string()),
  refreshDeferred: z.optional(z.object({})),
  report: z.object({
    status: z.string(),
    observedAt: z.optional(z.string()),
    windows: z.optional(z.array(windowSaid)),
    // A renewable access token expiring says nothing about the login. Leave both
    // the sign and the row's action to the profile's CLI in that case.
    problem: z.optional(
      z.pipe(
        z.object({ kind: z.string(), refreshedBy: z.optional(z.string()) }),
        z.transform((one) => (one.kind === "expired" && one.refreshedBy ? undefined : one)),
      ),
    ),
  }),
  lastSuccessful: z.optional(
    z.object({
      fetchedAt: z.string(),
      report: z.object({ observedAt: z.optional(z.string()), windows: z.array(windowSaid) }),
    }),
  ),
});

type Report = z.infer<typeof reportSaid>;

const reportsSaid = z.object({ reports: z.array(reportSaid) });

/** What a Claude profile's own settings.json keeps in its env. */
const keptSaid = z.object({ env: z.optional(z.record(z.string(), z.string())) });

/** The daemon's own name and the hosts it links to, as listHosts gives them. */
export const directorySaid = z.object({
  self: z.optional(z.object({ serverId: z.string(), label: z.string() })),
  hosts: z.array(
    z.object({
      serverId: z.nullable(z.string()),
      label: z.nullable(z.string()),
      targetDescription: z.optional(targetName),
      status: z.string(),
      enabled: z.boolean(),
    }),
  ),
});

/** Each server has this long to answer, as Accounts waits for a host (profiles.server.ts). */
export const HOST_MS = 5_000;

/** The room a report gives: 100 - its most used window whose reset has not passed; none when there is no report. */
export const roomOf = operation({
  label: "paseo.accounts.book.room",
  depends: { usedOf, fullestOf, windowName },
  run: (
    { usedOf, fullestOf, windowName },
    { input }: { input: { report: Report | undefined; now: number; measured?: boolean } },
  ): LoginRoom => {
    const { report, now } = input;
    const none = {
      left: null,
      resetsAt: "",
      source: "none",
      at: new Date(now).toISOString(),
    } as const;
    if (!report) return none;

    // Preserve the last successful observation and its age even when the latest read failed.
    const failure = () => {
      if (!input.measured) return {};
      const problem = report.report.problem?.kind;
      if (problem === "expired" || problem === "rejected" || report.report.status === "error") {
        return { failed: { at: report.fetchedAt, why: problem ?? "error" } };
      }
      return {};
    };
    const failed = failure();
    // A deferred fetch may send an older available report again.
    const availableAt = () => {
      const observed = input.measured ? report.report.observedAt : undefined;
      return (
        observed ?? report.successfulAt ?? (report.refreshDeferred ? undefined : report.fetchedAt)
      );
    };
    const observation = () => {
      if (report.report.status === "available") {
        const at = availableAt();
        if (at) return { windows: report.report.windows ?? [], at };
      }
      const last = report.lastSuccessful;
      if (!last) return null;
      const at = () =>
        input.measured ? (last.report.observedAt ?? last.fetchedAt) : last.fetchedAt;
      return { windows: last.report.windows, at: at() };
    };
    const read = observation();
    if (!read) return { ...none, ...failed };

    // The original page estimates current room after a reset. The list shows the reading at its own time.
    const when = input.measured ? Date.parse(read.at) : now;
    const windows = read.windows.flatMap((one) => {
      const pct = usedOf.run({ input: one });
      const name = windowName.run({ input: one });
      return pct === null ? [] : [{ name, pct, resetsAt: one.resetsAt ?? "" }];
    });
    return {
      ...failed,
      ...fullestOf.run({ input: { windows, when, measured: input.measured } }),
      source: "usage",
      at: read.at,
    };
  },
});

/** A login's word from its room: out at the rolling's switchAt, low under 25 left; a token or a login Mission cannot
 *  name whose room is not known is not checked. */
export const roomWord = operation({
  label: "paseo.accounts.book.roomWord",
  run: (
    _,
    {
      input,
    }: { input: { kind: Login["kind"]; named: boolean; room: LoginRoom; switchAt: number } },
  ): LoginStatus => {
    const { kind, named, room, switchAt } = input;
    const { left } = room;
    if (left === null) return kind === "token" || !named ? "notchecked" : "ready";
    if (left <= 100 - switchAt) return "out";
    return left < 25 ? "low" : "ready";
  },
});

/** A login's one word: signed out on every place, off on every place, else its room's word. */
export const statusOf = operation({
  label: "paseo.accounts.book.status",
  depends: { roomWord },
  run: (
    { roomWord },
    {
      input,
    }: {
      input: {
        kind: Login["kind"];
        named: boolean;
        room: LoginRoom;
        places: LoginPlace[];
        switchAt: number;
      };
    },
  ): LoginStatus => {
    const { places, ...rest } = input;
    if (places.every((one) => one.signedIn === false)) return "signedout";
    if (places.every((one) => !one.enabled)) return "off";
    return roomWord.run({ input: rest });
  },
});

/** The used % at which the rolling calls an account out: the mission config's switchAt, 95 when it has none. */
export const switchAtOf = operation({
  label: "paseo.accounts.book.switchAt",
  depends: { configOf },
  run: ({ configOf }) => {
    const { file, home } = configOf.run();
    try {
      return loadConfig({ HOME: home }, file).rotation?.switchAt ?? 95;
    } catch {
      return 95;
    }
  },
});

/** "<prefix>:" and the first 12 hex of a secret's sha256: the same secret gives the same name, and never itself. */
export const printOf = operation({
  label: "paseo.accounts.book.print",
  run: (_, { input }: { input: { prefix: string; secret: string } }) =>
    `${input.prefix}:${createHash("sha256").update(input.secret).digest("hex").slice(0, 12)}`,
});

/** What codex login --with-api-key keeps in a profile's CODEX_HOME (auth.json): the key, among other things. */
const codexAuthSaid = z.object({ OPENAI_API_KEY: z.nullish(z.string()) });

/** The env a Claude profile keeps in its own folder's settings.json. */
export const keptClaude = operation({
  label: "paseo.accounts.book.kept.claude",
  depends: { textOf, jsonOf },
  run: async ({ textOf, jsonOf }, { input: folder }: { input: string }) => {
    const text = await textOf.run({ input: `${folder}/settings.json` });
    return keptSaid.safeParse(jsonOf.run({ input: text })).data?.env ?? {};
  },
});

/** The API key a Codex profile keeps in its own CODEX_HOME's auth.json, as Mission's key sign-in leaves it. */
export const keptCodex = operation({
  label: "paseo.accounts.book.kept.codex",
  depends: { textOf, jsonOf },
  run: async (
    { textOf, jsonOf },
    { input: folder }: { input: string },
  ): Promise<Record<string, string>> => {
    const text = await textOf.run({ input: `${folder}/auth.json` });
    const key = codexAuthSaid.safeParse(jsonOf.run({ input: text })).data?.OPENAI_API_KEY;
    return key ? { OPENAI_API_KEY: key } : {};
  },
});

/**
 * The secrets a profile on this server keeps in its own folder (Claude's settings.json, Codex's auth.json), as Mission's
 * token and key sign-in leave them; none on a host, where Mission cannot read its files.
 */
export const keptEnv = operation({
  label: "paseo.accounts.book.kept",
  depends: { keptClaude, keptCodex },
  run: async (
    { keptClaude, keptCodex },
    { input }: { input: { home: boolean; base: string; env: Record<string, string> } },
  ): Promise<Record<string, string>> => {
    const { home, base, env } = input;
    if (!home) return {};
    if (base === "claude" && env.CLAUDE_CONFIG_DIR) {
      return keptClaude.run({ input: env.CLAUDE_CONFIG_DIR });
    }
    if (base === "codex" && env.CODEX_HOME) return keptCodex.run({ input: env.CODEX_HOME });
    return {};
  },
});

/** The secret a profile signs in with by itself: a Claude token, else an API key; none for a subscription's login. */
export const secretOf = operation({
  label: "paseo.accounts.book.secret",
  run: (_, { input: env }: { input: Record<string, string | undefined> }) => {
    const token = env.CLAUDE_CODE_OAUTH_TOKEN;
    if (token) return { kind: "token", secret: token } as const;
    const key = env.ANTHROPIC_API_KEY || env.OPENAI_API_KEY || env.CODEX_API_KEY;
    return key
      ? ({ kind: "apikey", secret: key } as const)
      : ({ kind: "none", secret: "" } as const);
  },
});

/** Paseo's usage report for an agent's account on its provider's source; none with no agent or no answer. */
export const reportOf = operation({
  label: "paseo.accounts.book.report",
  depends: { link },
  run: async (
    { link },
    { input }: { input: { server: string; base: string; agent: string | undefined } },
  ): Promise<Report | undefined> => {
    if (!input.agent) return undefined;
    const said = reportsSaid.safeParse(
      await link
        .call("listUsageReports", [{ agentId: input.agent }], input.server)
        .catch(() => null),
    );
    return said.success ? said.data.reports.find((one) => one.sourceId === input.base) : undefined;
  },
});

/** The whole usage list waits this long, well inside its server's own wait (HOST_MS), so a hang drops no login. */
export const WHOLE_MS = 2_000;

/** Every usage report the server keeps, asked for no agent; null when Paseo does not answer, or not in time. */
export const wholeReports = operation({
  label: "paseo.accounts.book.whole",
  depends: { link },
  run: async (
    { link },
    {
      input: server,
      clock,
    }: {
      input: string;
      clock: { sleep: (ms: number, signal?: AbortSignal) => Promise<void> };
    },
  ): Promise<readonly Report[] | null> => {
    const stop = new AbortController();
    const late = clock.sleep(WHOLE_MS, stop.signal).then(
      () => null,
      () => null,
    );
    const answer = await Promise.race([
      link.call("listUsageReports", [{}], server).catch(() => null),
      late,
    ]);
    stop.abort();

    const said = reportsSaid.safeParse(answer);
    return said.success ? said.data.reports : null;
  },
});

/** The usage reports of one server in one read: an agent's own, and the whole list, each asked once for both books. */
type Asked = {
  report: (base: string, agent: string | undefined) => Promise<Report | undefined>;
  whole: () => Promise<readonly Report[] | null>;
};

/**
 * A usage reading proves sign-in. A refusal or an expiry without a refresher means signed out.
 * A failed fetch, a pending check or no quota leaves the answer unknown.
 */
export const signedOf = operation({
  label: "paseo.accounts.book.signed",
  run: (_, { input: report }: { input: Report }): boolean | null => {
    if (report.report.status === "available") return true;
    const kind = report.report.problem?.kind ?? "";
    return ["expired", "rejected"].includes(kind) ? false : null;
  },
});

/**
 * A subscription's login: Paseo's usage report for one of its agents names its account. A profile with no agent, or one
 * Paseo names only by a hash of where its login is kept (the same path on two servers is no one login), is a login of
 * its own on this server. With no report from a live agent (none open, or a profile Paseo reads none for, as one
 * that extends its harness), the server's whole list gives one only for the login this profile had: never another's.
 */
export const subscriptionOf = operation({
  label: "paseo.accounts.book.subscription",
  depends: { printOf, signedOf },
  run: async (
    { printOf, signedOf },
    {
      input,
    }: {
      input: {
        server: string;
        entry: AccountEntry;
        agent: string | undefined;
        saved: string;
        asked: Asked;
      };
    },
  ) => {
    const { server, entry, agent, saved, asked } = input;
    const own = `${server}/${entry.id}`;
    const report = await asked.report(entry.base, agent);

    // no report now: the key a live agent's report gave it before (its room only from that login's own report), else a
    // login of its own here; a server whose list has no report of the harness at all says so
    if (!report) {
      const all = await asked.whole();
      const kept = all?.find(
        (one) =>
          one.sourceId === entry.base &&
          printOf.run({ input: { prefix: "sub", secret: one.id } }) === saved,
      );
      return {
        key: saved || own,
        kind: "subscription",
        named: saved !== "",
        live: false,
        report: kept,
        // the whole list's report proves the login's room, not that this profile's own sign-in still works
        signedIn: null,
        usage: all?.some((one) => one.sourceId === entry.base) === false ? "none" : "read",
      } as const;
    }

    const named = !/^[0-9a-f]{64}$/.test(report.id.slice(report.sourceId.length + 1));
    return {
      key: named ? printOf.run({ input: { prefix: "sub", secret: report.id } }) : own,
      kind: "subscription",
      named,
      live: named,
      report,
      signedIn: signedOf.run({ input: report }),
      usage: "read",
    } as const;
  },
});

/**
 * Who one profile signs in as. A token or an API key in its env (or, on this server, in its folder's settings.json) is
 * its own login, named by a hash of it; else it is a subscription's login.
 */
export const loginOf = operation({
  label: "paseo.accounts.book.who",
  depends: { keptEnv, secretOf, subscriptionOf, printOf, localEmail, app: daemonEnv },
  run: async (
    { keptEnv, secretOf, subscriptionOf, printOf, localEmail, app },
    {
      input,
    }: {
      input: {
        server: string;
        home: boolean;
        management?: boolean;
        entry: AccountEntry;
        set: Provider | undefined;
        agent: string | undefined;
        /** the sub: key a live agent's report gave this profile before; "" when none */
        saved: string;
        asked: Asked;
      };
    },
  ) => {
    const { server, home, entry, set, agent, saved, asked } = input;
    const env = set?.env ?? {};
    const kept = await keptEnv.run({ input: { home, base: entry.base, env } });
    const secret = secretOf.run({ input: { ...kept, ...env } });
    const local = home && !input.management && app.APP_ONE_PLACE === "1";
    const subscription = async () => {
      const sub = await subscriptionOf.run({ input: { server, entry, agent, saved, asked } });
      if (!local) return sub;
      const folder = entry.base === "claude" ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME;
      const email = await localEmail.run({
        input: { base: entry.base, custom: entry.id !== entry.base, folder },
      });
      if (!email) return sub;

      const matches = (one: Report) =>
        one.sourceId === entry.base &&
        one.account?.label?.trim().toLowerCase() === email.toLowerCase();
      if (sub.report && matches(sub.report)) return { ...sub, email };

      // Never borrow a previous sign-in's usage after a profile changes hands. The logins seen still keep the key
      // the switch-off book gives (seenKey), so the history stays the same with the switch on.
      const list = await asked.whole();
      const report = list
        ?.filter(matches)
        .sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt))[0];
      return {
        ...sub,
        key: server + "/" + entry.id,
        seenKey: sub.key,
        report,
        email,
        signedIn: null,
      };
    };
    if (secret.kind === "none") return subscription();

    const prefix = secret.kind === "token" ? "tok" : "key";
    return {
      key: printOf.run({ input: { prefix, secret: secret.secret } }),
      kind: secret.kind,
      named: true,
      live: false,
      report: undefined,
      signedIn: null,
      usage: "read",
    } as const;
  },
});

/** The old provider usage list can name a whole tool after its built-in profile.
 * Heartbeats and checks naming a custom profile identify the profile directly. */
export const profileCheck = operation({
  label: "paseo.accounts.book.profileCheck",
  depends: { accountReasons },
  run: (
    { accountReasons },
    {
      input: { rows, row, check },
    }: {
      input: { rows: Placed[]; row: Placed; check: AccountCheck | undefined };
    },
  ): { check?: AccountCheck; recheck?: boolean } => {
    if (!check) return {};
    if (row.kind !== "subscription") return { check };
    const { server, provider: id } = row.place;
    const sibling = (one: Placed) =>
      one.place.server === server && one.harness === id && one.place.provider !== id;
    // A rate limit, a failed fetch or an interrupted heartbeat proves nothing about sign-in.
    if (check.ok === false && !accountReasons.rejected(check.why)) return {};
    if (check.by !== "usage") return { check };
    if (rows.some(sibling)) return {};

    // The controller can still see usage for an old chat. Ask the program
    // again at the usual pace, without sending a conflicting check to the page.
    const conflict = () => check.ok && row.cliRefused;
    const newer = () => check.at > Date.parse(row.place.signedAt ?? "");
    return conflict() ? { recheck: newer() } : { check };
  },
});

/**
 * Each login's places with their last check, from the controller's file (accountChecks): "home" holds this server's,
 * a host's are by its serverId.
 */
const withChecks = operation({
  label: "paseo.accounts.book.checks",
  depends: { profileCheck },
  run: (
    { profileCheck },
    {
      input: { placed, home, checks },
    }: {
      input: {
        placed: Placed[];
        home: string;
        checks: Record<string, Record<string, AccountCheck>>;
      };
    },
  ): Placed[] =>
    placed.map((one) => {
      const { place, kind } = one;
      const raw = checks[place.server === home ? "home" : place.server]?.[place.provider];
      // Only Claude and Codex have known usage and refusal signals. A successful
      // heartbeat still proves that another tool actually ran.
      const supported = ["claude", "codex"].includes(one.harness);
      if (raw && !supported && (raw.by === "usage" || raw.ok === false)) return one;
      const { check } = profileCheck.run({ input: { rows: placed, row: one, check: raw } });
      if (!check) return one;

      // Resolve the sign before grouping. A row, its status and its actions must
      // all use the same answer. A plan ending is not a request to sign in.
      const sign = () => {
        if (place.pendingSignIn || kind !== "subscription" || typeof check.ok !== "boolean") {
          return place;
        }
        if (!check.ok && unpaidWords.test(check.why)) return place;
        if (Date.parse(place.signedAt ?? "") >= check.at) return place;

        const { unchecked: _unchecked, ...rest } = place;
        return { ...rest, signedIn: check.ok, signedAt: new Date(check.at).toISOString() };
      };
      return { ...one, place: { ...sign(), check } };
    }),
});

/** A count of the server reads in this process: the tie-breaker of two reads in the same millisecond. */
export const seenTick = resource({
  label: "paseo.accounts.book.seenTick",
  factory: () => {
    let count = 0;
    return { next: () => ++count };
  },
});

type Inventory = Awaited<ReturnType<typeof accountInventory.run>>;

/** What one server answered in one read, before its profiles become rows. */
type ServerFacts = Pick<Inventory, "book" | "config" | "agents"> & {
  home: boolean;
  name: string;
  seenAt: string;
  seenSeq: number;
  saved: Record<string, string>;
  asked: Asked;
  pending: Map<string, CheckedPlace>;
};

/** Whether a place is signed in, and when its usage report said so. */
const signedPlace = operation({
  label: "paseo.accounts.book.signedPlace",
  run: (
    _,
    {
      input: { signedIn, report },
    }: { input: { signedIn: boolean | null; report?: Report | undefined } },
  ): Pick<LoginPlace, "signedIn" | "signedAt"> =>
    signedIn === null || !report ? { signedIn } : { signedIn, signedAt: report.fetchedAt },
});

/** One profile of a server, as a place of the login it signs in as, for one of the two books. */
const placedOf = operation({
  label: "paseo.accounts.book.placed",
  depends: {
    loginOf,
    printOf,
    roomOf,
    displayIdentity,
    isolatedLogin,
    pendingProfile,
    signed: signedPlace,
    env: daemonEnv,
  },
  run: async (
    { loginOf, printOf, roomOf, displayIdentity, isolatedLogin, pendingProfile, signed, env },
    {
      input: { facts, entry, management },
      clock,
    }: {
      input: { facts: ServerFacts; entry: AccountEntry; management: boolean };
      clock: { currentTimeMillis: () => number };
    },
  ) => {
    const { book, config, agents, home, saved, asked, seenAt, seenSeq } = facts;
    const on = agents.filter((one) => one.provider === entry.id);
    // a closed agent is gone from Paseo's memory ("Unknown agent"): only an open one is asked
    const open = on.filter((one) => one.status !== "closed");
    const agent = () => open.find((one) => one.labels?.role === "lead") ?? open.at(0);
    const pending = () => pendingProfile.run({ input: config.providers?.[entry.id] });
    const waiting = pending();
    if (waiting) {
      const key = book.server + "/" + entry.id;
      return {
        key,
        seenKey: key,
        kind: "subscription" as const,
        named: false,
        live: false,
        seenAt,
        seenSeq,
        harness: entry.base,
        name: waiting,
        room: roomOf.run({
          input: { report: undefined, now: clock.currentTimeMillis(), measured: false },
        }),
        agents: on,
        place: {
          server: book.server,
          serverName: facts.name,
          provider: entry.id,
          profileLabel: waiting,
          enabled: false,
          signedIn: null,
          pendingSignIn: true,
          leads: entry.leads.length,
          chats: on.length,
        },
      };
    }
    const account = () => {
      const own = entry.base === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
      const envOf = config.providers?.[entry.id]?.env;
      const folder = envOf?.[own];
      const server = home ? undefined : book.server;
      return { profile: { id: entry.id, base: entry.base, folder, server }, envOf };
    };
    const { profile, envOf } = account();
    // A profile id may be reused after removal. A new private folder
    // never inherits an unmarked login from an older version of the app.
    const privateFolder = () =>
      /(?:^|[/\\])\.mission-profile-[^/\\]*[/\\]*$/.test(profile.folder ?? "");
    const scope = () =>
      (!home || privateFolder()) && profile.folder
        ? printOf.run({ input: { prefix: "folder", secret: profile.folder } })
        : "";
    const folderMark = scope();
    const remembered = () => {
      const key = `${book.server}/${entry.id}/`;
      return saved[key + folderMark] ?? (privateFolder() ? "" : (saved[key] ?? ""));
    };
    const who = await loginOf.run({
      input: {
        server: book.server,
        home,
        management,
        entry,
        set: config.providers?.[entry.id],
        agent: agent()?.id,
        saved: remembered(),
        asked,
      },
    });

    // the room is judged when its usage report came back, so a window that reset meanwhile is not counted
    const now = clock.currentTimeMillis();
    const measured = env.APP_ONE_PLACE === "1" && !management;
    const { report } = who;
    const sign = signed.run({ input: who });
    const identity = () => {
      if (!measured) return {};
      const profile =
        config.providers?.[entry.id]?.label?.trim() ||
        (entry.label !== entry.id ? entry.label : "");
      const label = () => {
        if ("email" in who) return who.email;
        return report?.account?.label;
      };
      return displayIdentity.run({ input: { base: entry.base, profile, label: label() } });
    };

    const place: LoginPlace = {
      server: book.server,
      serverName: facts.name,
      provider: entry.id,
      enabled: entry.enabled,
      ...sign,
      leads: entry.leads.length,
      ...identity(),
      chats: on.filter((one) => one.labels?.role !== "lead").length,
      ...(who.usage === "none" ? { usage: "none" as const } : {}),
    };
    const isolated = () => {
      if (!["claude", "codex"].includes(entry.base)) return false;
      if (entry.id !== entry.base && !profile.folder) return false;
      return isolatedLogin.run({ input: { base: entry.base, env: envOf } });
    };
    const eligible = () => measured && who.kind === "subscription" && isolated();
    const label = () => report && (report.account?.label ?? "").trim().toLowerCase();
    const consider = () => {
      if (!eligible()) return;
      const local = "email" in who ? who.email : undefined;

      facts.pending.set(entry.id, { ...profile, reported: label(), local });
      if (!home && sign.signedIn === null) place.unchecked = true;
    };
    consider();
    const bound = () => (folderMark && who.kind === "subscription" ? { folderMark } : {});
    const name = () => (measured ? place.signInLabel || place.profileLabel || "" : entry.label);
    return {
      key: who.key,
      seenKey: "seenKey" in who ? who.seenKey : who.key,
      named: who.named,
      live: who.live,
      ...bound(),
      kind: who.kind,
      seenAt,
      seenSeq,
      harness: entry.base,
      name: name(),
      room: roomOf.run({ input: { report, now, measured } }),
      // Joined to login evidence on the server only. Never send agent records with the account list.
      agents: on,
      place,
    };
  },
});

export type Placed = Awaited<ReturnType<typeof placedOf.run>> & { cliRefused?: boolean };

/** One server's profiles as rows of each book: `list`, what Accounts shows; `managed`, what its pages act on. */
export type ServerRead = {
  server: string;
  name: string;
  /** why it shows none; "" when read */
  note: string;
  /** when its read started, and its place in the order of reads of this process */
  at: string;
  seq: number;
  list: Placed[];
  managed: Placed[];
  /** Only for this read. Never part of the book on disk or the wire. */
  pending?: Reading[];
};

type Reading = { profile: CheckedPlace; index: number; list: Placed; managed: Placed };

/** Apply the same answer to both books, before the first frame and when a
 * question returns. Always start with the original report from this read. */
export const applyOwner = operation({
  label: "paseo.accounts.book.owner",
  depends: { loginChecks, roomOf },
  run: (
    { loginChecks, roomOf },
    {
      input: { read, reading, checking },
      clock,
    }: {
      input: { read: ServerRead; reading: Reading; checking?: boolean };
      clock: { currentTimeMillis: () => number };
    },
  ) => {
    const { profile, index, list, managed } = reading;
    const check = loginChecks.get(profile);
    const email = check?.email ?? profile.local;
    // A first question can still name someone else. If it cannot, a cold
    // start can use Paseo's report. A known change needs a newer report.
    const first = () => !check && !email && !!profile.reported?.includes("@");
    const mismatch = () => {
      if (check?.email) return profile.reported !== check.email.toLowerCase();
      if (check?.changedAt === undefined) return checking && first();
      return !(list.room.source === "usage" && Date.parse(list.room.at) > check.changedAt);
    };
    const different = mismatch();
    const due = () => (check ? !check.recent : first());
    profile.recheck = due() || (different && profile.reported !== undefined);

    const status = (place: LoginPlace) => {
      if (check && (check.recent || !check.ok)) {
        place.signedIn = check.ok;
        place.signedAt = new Date(check.at).toISOString();
        delete place.unchecked;
      } else if (different) {
        place.signedIn = null;
        delete place.signedAt;
        if (profile.server) place.unchecked = true;
      }
    };
    const cliRefused = check?.ok === false;
    const apply = (row: Placed, overview: boolean): Placed => {
      const place = { ...row.place };
      status(place);
      if (overview && (different || email)) place.signInLabel = email;
      const name = overview ? place.signInLabel || place.profileLabel || "" : row.name;

      const updated = { ...row, name, place, cliRefused };
      if (!different) return updated;
      // No stale key in either book or the next read's saved matches.
      return {
        ...updated,
        key: read.server + "/" + profile.id,
        seenKey: "",
        named: false,
        live: true,
        room: roomOf.run({ input: { report: undefined, now: clock.currentTimeMillis() } }),
      };
    };
    read.list[index] = apply(list, true);
    read.managed[index] = apply(managed, false);
  },
});

const noServer = "Paseo did not say which server it is.";

/** Each profile of one server (this daemon's when no server is given), in both books from one read of it. */
export const serverLogins = operation({
  label: "paseo.accounts.book.server",
  depends: {
    accountInventory,
    linkedSettings,
    placedOf,
    reportOf,
    wholeReports,
    seenTick,
    env: daemonEnv,
  },
  run: async (
    { accountInventory, linkedSettings, placedOf, reportOf, wholeReports, seenTick, env },
    {
      input,
      clock,
    }: {
      input: { server?: string; name: string; saved: Record<string, string> };
      clock: { currentTimeMillis: () => number };
    },
  ): Promise<ServerRead> => {
    // when this server was read: taken before the read starts, with its place in this server's order of reads
    const seenAt = new Date(clock.currentTimeMillis()).toISOString();
    const seenSeq = seenTick.next();
    const { name, saved } = input;

    const { book, config, agents } = await accountInventory.run({
      input: input.server === undefined ? {} : { server: input.server },
    });
    if (!book.server) throw new Error(noServer);
    if (input.server) linkedSettings.keep(input.server, name, config.providers ?? {});

    // each agent's report once, though both books ask; the whole list too, and only when a profile has no report
    const reports = new Map<string, Promise<Report | undefined>>();
    let all: Promise<readonly Report[] | null> | undefined;
    const asked: Asked = {
      report: (base, agent) => {
        const key = base + "\n" + (agent ?? "");
        const one =
          reports.get(key) ?? reportOf.run({ input: { server: book.server, base, agent } });
        reports.set(key, one);
        return one;
      },
      whole: () => (all ??= wholeReports.run({ input: book.server })),
    };

    const home = input.server === undefined;
    const pending = new Map<string, CheckedPlace>();
    const facts = { book, config, agents, home, name, seenAt, seenSeq, saved, asked, pending };
    const rows = (management: boolean) =>
      Promise.all(
        book.entries.map((entry) => placedOf.run({ input: { facts, entry, management } })),
      );

    // the two books differ only with the one-place page on
    const managed = rows(true);
    const list = env.APP_ONE_PLACE === "1" ? rows(false) : managed;
    const both = await Promise.all([list, managed]);
    const read: ServerRead = {
      server: book.server,
      name,
      note: "",
      at: seenAt,
      seq: seenSeq,
      list: both[0],
      managed: both[1],
    };
    read.pending = read.list.flatMap((list, index) => {
      const profile = pending.get(list.place.provider);
      const row = read.managed[index];
      if (!profile || !row) return [];

      return [{ profile, index, list, managed: row }];
    });
    return read;
  },
});

export type Target = { server: string | undefined; id: string; name: string };

/** The servers to read: this daemon, then each host it links to that is on and online. */
export const targetsOf = operation({
  label: "paseo.accounts.book.targets",
  run: (_, { input }: { input: unknown }): Target[] => {
    const listed = directorySaid.safeParse(input);
    const self = (listed.success ? listed.data.self : undefined) ?? { serverId: "", label: "" };
    const hosts = listed.success ? listed.data.hosts : [];
    return [
      { server: undefined, id: self.serverId, name: self.label || "This server" },
      ...hosts.flatMap((one) =>
        one.serverId !== null &&
        one.serverId !== self.serverId &&
        one.enabled &&
        one.status === "online"
          ? [{ server: one.serverId, id: one.serverId, name: one.label || "Linked server" }]
          : [],
      ),
    ];
  },
});

/**
 * One server's logins, or why it shows none: it failed, or did not answer in HOST_MS. `later`: the read of one that did
 * not, as it runs on (null when it fails).
 */
export const timedLogins = operation({
  label: "paseo.accounts.book.timed",
  depends: { serverLogins },
  run: async (
    { serverLogins },
    {
      input: { id, server, name, saved },
      clock,
    }: {
      input: Target & { saved: Record<string, string> };
      clock: {
        sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
        currentTimeMillis: () => number;
      };
    },
  ): Promise<{ read: ServerRead; later?: Promise<ServerRead | null> }> => {
    const none = {
      server: id,
      name,
      at: new Date(clock.currentTimeMillis()).toISOString(),
      seq: 0,
      list: [],
      managed: [],
    };
    const stop = new AbortController();
    const late = clock.sleep(HOST_MS, stop.signal).then(
      () => "late" as const,
      () => "late" as const,
    );

    const reading = serverLogins.run({ input: { server, name, saved } });
    const got = await Promise.race([
      reading.catch((failed: unknown) => ({
        ...none,
        note:
          failed instanceof Error && failed.message === noServer
            ? noServer
            : "Could not read accounts on this server.",
      })),
      late,
    ]);
    stop.abort();

    if (got !== "late") return { read: got };
    return {
      read: { ...none, note: `no answer in ${HOST_MS / 1000} s` },
      later: reading.catch(() => null),
    };
  },
});

/**
 * The places as logins: one for each key, its places in the order read, its room the freshest any place read; a token
 * login's room is its last probe's, when it has one.
 */
export const mergeLogins = operation({
  label: "paseo.accounts.book.merge",
  depends: { statusOf, printOf },
  run: (
    { statusOf, printOf },
    {
      input,
    }: {
      input: {
        placed: Placed[];
        switchAt: number;
        probes?: Record<string, LoginRoom>;
        measured?: boolean;
      };
    },
  ): Login[] => {
    const groups = new Map<string, { first: Placed; all: Placed[] }>();
    const identities = new Map<string, string>();
    if (input.measured) {
      for (const one of input.placed) {
        const name = one.place.signInLabel;
        if (name) identities.set(one.key, JSON.stringify([one.harness, name.toLowerCase()]));
      }
    }
    for (const one of input.placed) {
      const identity = identities.get(one.key) ?? one.key;
      const group = groups.get(identity);
      if (group) group.all.push(one);
      else groups.set(identity, { first: one, all: [one] });
    }

    return [...groups.values()].map(({ first, all }) => {
      const key = first.key;
      // a server that did not answer says nothing of how it stands now, unless none of its servers did
      const now = all.filter((one) => !one.place.old);
      const said = now.length ? now : all;
      const probed = first.kind === "token" ? input.probes?.[key] : undefined;
      const roomIn = (some: Placed[]) => {
        if (probed) return probed;
        // A later refusal belongs to its place. Neither it nor its cached balance
        // can displace a reading from a subscription that still works.
        const working = some.filter((one) => one.place.signedIn === true);
        const [live] = working;
        if (
          first.kind === "subscription" &&
          live &&
          some.some((one) => one.place.signedIn === false)
        ) {
          return (
            working
              .map((one) => one.room)
              .filter((room) => room.left !== null)
              .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
              .at(0) ?? live.room
          );
        }

        return (
          some
            .map((one) => one.room)
            .filter((one) => one.source !== "none" || one.failed)
            .sort((a, b) =>
              input.measured
                ? (Date.parse(b.failed?.at ?? b.at) || 0) - (Date.parse(a.failed?.at ?? a.at) || 0)
                : b.at.localeCompare(a.at),
            )
            .at(0) ?? first.room
        );
      };

      const { kind, named } = first;
      return {
        key,
        harness: first.harness,
        kind,
        name: first.name,
        status: statusOf.run({
          input: {
            kind,
            named,
            room: roomIn(said),
            places: said.map((one) => one.place),
            switchAt: input.switchAt,
          },
        }),
        // the last number of the account, also when only a server that did not answer had it
        room: roomIn(all),
        // A displayed login may combine places with different keys. Bind each to its own owner.
        places: all.map(({ place, kind, key }) =>
          input.measured && kind === "subscription"
            ? { ...place, moveMark: printOf.run({ input: { prefix: "move", secret: key } }) }
            : place,
        ),
      };
    });
  },
});

/**
 * One profile's login as a read last saw it, and when that read was: the hashed sub: key a live agent's usage report
 * gave it, or "" when it signed in another way (a token, a key) and its old key must not come back. Never an id or a
 * label.
 */
const seenSaid = z.object({
  folderMark: z.optional(z.string()),
  server: z.string(),
  provider: z.string(),
  key: z.string().check(z.regex(/^((sub|tok|key):[0-9a-f]{12})?$/)),
  at: z.string(),
  /** the read's place in this server's order, for two reads in the same millisecond; 0 in a file from before */
  seq: z.catch(z.number(), 0),
  /** the login Replace token put on this linked server, and when; a read that shows another one says so */
  set: z.optional(
    z.object({ key: z.string().check(z.regex(/^tok:[0-9a-f]{12}$/)), at: z.string() }),
  ),
});

export type Seen = z.infer<typeof seenSaid>;

const seenFileSaid = z.object({ seen: z.array(seenSaid) });

/**
 * The file of the logins seen: APP_STATE_DIR's account-logins.json, else the user's data folder's
 * mission/account-logins.json; "" with no home to put it in (then nothing is kept).
 */
export const seenFile = operation({
  label: "paseo.accounts.book.seenFile",
  depends: { stateFile },
  run: ({ stateFile }) => stateFile.run({ input: "account-logins.json" }),
});

/** The logins seen before; none when the file is not there or does not read. */
export const seenRead = operation({
  label: "paseo.accounts.book.seenRead",
  depends: { textOf, jsonOf },
  run: async ({ textOf, jsonOf }, { input: path }: { input: string }): Promise<Seen[]> => {
    if (!path) return [];
    const read = seenFileSaid.safeParse(jsonOf.run({ input: await textOf.run({ input: path }) }));
    return read.success ? read.data.seen : [];
  },
});

/** The logins seen, as the queue reads them before it writes: none when there is no file yet; a read that fails throws. */
export const seenLoad = operation({
  label: "paseo.accounts.book.seenLoad",
  depends: { fs: fsModule, jsonOf },
  run: async ({ fs, jsonOf }, { input: path }: { input: string }) => {
    const text = await fs
      .readFile(path, "utf8")
      .catch((error: unknown) =>
        error instanceof Error && "code" in error && error.code === "ENOENT" ? "" : undefined,
      );
    if (text === undefined) return { kind: "failed" } as const;

    // a file that is not the logins seen is no keys to lose: it is replaced
    const read = seenFileSaid.safeParse(jsonOf.run({ input: text }));
    return { kind: "read", seen: read.success ? read.data.seen : [] } as const;
  },
});

/**
 * One profile's row after a read, or a change Mission made: the newer of the two. A read says nothing of the login that
 * was set there, so that stays; a change says it, or that there is none now.
 */
const seenOne = operation({
  label: "paseo.accounts.book.seenOne",
  run: (_, { input: { was, one } }: { input: { was: Seen | undefined; one: Seen } }): Seen => {
    if (!was) return one;
    const newer = was.at < one.at || (was.at === one.at && was.seq <= one.seq);
    if (!newer) return was;

    return "set" in one || !was.set ? one : { ...one, set: was.set };
  },
});

/**
 * The logins seen next: for each profile, the newest of what the file has and what reads saw (an older read that ends
 * late never undoes a newer one); null when nothing changes.
 */
export const seenNext = operation({
  label: "paseo.accounts.book.seenNext",
  depends: { seenOne },
  run: ({ seenOne }, { input }: { input: { before: Seen[]; now: Seen[] } }) => {
    const { before, now } = input;
    const next = new Map(before.map((one) => [`${one.server}/${one.provider}`, one]));
    for (const one of now) {
      const key = `${one.server}/${one.provider}`;
      next.set(key, seenOne.run({ input: { was: next.get(key), one } }));
    }

    const seen = [...next.values()];
    const mark = (one: Seen) =>
      `${one.server}/${one.provider}/${one.key}/${one.at}/${one.seq}/${one.folderMark ?? ""}`;
    const was = new Set(before.map(mark));
    const changed = seen.length !== before.length || seen.map(mark).some((key) => !was.has(key));
    return changed ? seen : null;
  },
});

/** One file write at a time in this server, so two reads never lose each other's keys. */
export const seenQueue = resource({
  label: "paseo.accounts.book.seenQueue",
  factory: () => {
    let tail: Promise<unknown> = Promise.resolve();
    return {
      run: <T>(work: () => Promise<T>): Promise<T> => {
        const next = tail.then(work, work);
        tail = next.catch(() => undefined);
        return next;
      },
    };
  },
});

/**
 * Keeps the logins seen: in the queue, it reads the file again, merges, and replaces it whole (a temp file, 0600, in a
 * 0700 folder, then a rename; a temp file that fails is removed). A file that is there but does not read is left as it
 * is. The book never fails on this: "" when kept, else why not (the first error).
 */
export const seenWrite = operation({
  label: "paseo.accounts.book.seenWrite",
  depends: { fs: fsModule, seenQueue, seenLoad, seenNext },
  run: (
    { fs, seenQueue, seenLoad, seenNext },
    { input, random }: { input: { path: string; now: Seen[] }; random: { uuid: () => string } },
  ): Promise<string> => {
    const { path, now } = input;
    if (!path) return Promise.resolve("");

    const keep = async () => {
      const loaded = await seenLoad.run({ input: path });
      if (loaded.kind === "failed") {
        return "Could not read saved logins. They were left unchanged.";
      }

      const seen = seenNext.run({ input: { before: loaded.seen, now } });
      if (!seen) return "";

      const temp = `${path}.${random.uuid()}.tmp`;
      await fs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true, mode: 0o700 });
      try {
        await fs.writeFile(temp, `${JSON.stringify({ seen }, null, 2)}\n`, { mode: 0o600 });
        await fs.rename(temp, path);
      } catch (failed) {
        await fs.rm(temp, { force: true }).catch(() => undefined);
        throw failed;
      }
      return "";
    };
    return seenQueue.run(keep).catch(() => "Could not save the latest logins.");
  },
});

/** How long a login that went keeps its last number: its longest window, 7 days, is over then. */
const KEPT_MS = 7 * 24 * 60 * 60_000;

/** A refused sign-in, as a probe says it: it keeps its own words. */
const refusedProbe = /^request failed: status (401|403)$/;

/**
 * The servers of one read: each one's name by its id, the ones that answered, and the linked ones that did not. listed:
 * the list of linked servers was read; else any of them may hold a login.
 */
export const serversOf = operation({
  label: "paseo.accounts.book.servers",
  run: (
    _,
    {
      input: { read, directory },
    }: {
      input: {
        read: readonly { server: string; name: string; note: string }[];
        directory: z.infer<typeof directorySaid> | undefined;
      };
    },
  ) => {
    const hosts = (directory?.hosts ?? []).flatMap(({ serverId, label, enabled }) =>
      serverId === null ? [] : [{ server: serverId, name: label || "Linked server", enabled }],
    );
    const names = new Map([...hosts, ...read].map((one) => [one.server, one.name]));

    const answered = new Set(read.filter((one) => one.note === "").map((one) => one.server));
    const asked = [...read, ...hosts.filter((one) => one.enabled)].map((one) => one.server);
    const silent = new Set(asked.filter((one) => !answered.has(one)));
    return { names, answered, silent, listed: directory !== undefined };
  },
});

type Servers = ReturnType<typeof serversOf.run>;

/**
 * Why no server shows a token now. The servers that had it last and did not answer; else any server that did not
 * answer (the token may be there: Mission does not say it is nowhere), also when the list of them did not come; else
 * it is on no machine.
 */
export const missedWhy = operation({
  label: "paseo.accounts.book.missed",
  run: (
    _,
    { input: { had, servers } }: { input: { had: readonly string[]; servers: Servers } },
  ): RoomMissed => {
    const { names, answered, silent, listed } = servers;
    const known = [...new Set(had)].filter((one) => names.has(one) && !answered.has(one));
    const out = (known.length ? known : [...silent]).map((one) => names.get(one) ?? one);
    if (!out.length && !listed) out.push("The linked servers");
    return out.length ? { kind: "silent", servers: out.join(", ") } : { kind: "nowhere" };
  },
});

/** A token login by the name of the profile it was on: "Claude on <server>" for Claude's own; none known: its hash. */
export const keptName = operation({
  label: "paseo.accounts.book.kept.name",
  run: (
    _,
    {
      input: { key, on, names },
    }: { input: { key: string; on: Partial<NonNullable<Probe["on"]>>; names: Servers["names"] } },
  ) => {
    const name = on.name ?? on.provider;
    if (!name) return `Claude (${key.slice(4, 8)}…)`;
    if (name.toLowerCase() !== "claude") return name;
    return "Claude on " + (names.get(on.server ?? "") ?? on.server);
  },
});

/** Its last number, with why there is no new one; a refused login keeps the words it has. */
const keptRoom = operation({
  label: "paseo.accounts.book.kept.room",
  depends: { probeRoom },
  run: (
    { probeRoom },
    { input: { probe, now, missed } }: { input: { probe: Probe; now: number; missed: RoomMissed } },
  ) => {
    const room = probeRoom.run({ input: { probe, now, measured: true } });
    return refusedProbe.test(room.failed?.why ?? "") ? room : { ...room, missed };
  },
});

/**
 * The token logins with a number that no server shows now: each with its last number, its time, and why. One on no
 * machine that nothing names is left out.
 */
export const keptLogins = operation({
  label: "paseo.accounts.book.gone",
  depends: { keptRoom, missedWhy, keptName },
  run: (
    { keptRoom, missedWhy, keptName },
    {
      input: { probes, shown, seen, servers, now },
    }: {
      input: {
        probes: readonly Probe[];
        /** the keys of the logins the servers show now */
        shown: ReadonlySet<string>;
        seen: readonly Seen[];
        servers: Servers;
        now: number;
      };
    },
  ): KeptLogin[] =>
    probes
      .filter((one) => !one.removed && !shown.has(one.key) && now - Date.parse(one.at) < KEPT_MS)
      .flatMap((probe) => {
        const { key } = probe;
        const places = seen.filter((one) => one.key === key);
        const on = probe.on ?? places[0] ?? {};
        const had = [...(probe.on ? [probe.on] : []), ...places].map((one) => one.server);

        const missed = missedWhy.run({ input: { had, servers } });
        // on no machine and with no name, it tells the human nothing
        if (missed.kind === "nowhere" && !had.length) return [];

        const room = keptRoom.run({ input: { probe, now, missed } });
        const name = keptName.run({ input: { key, on, names: servers.names } });
        return [{ key, name, room }];
      }),
});

/**
 * The places read now, each marked when its server shows another login than the one Replace token put there (something
 * on that server wrote it back). Said for as long as a login's longest window.
 */
const withOther = operation({
  label: "paseo.accounts.book.other",
  run: (
    _,
    {
      input: { placed, seen, now },
    }: { input: { placed: Placed[]; seen: readonly Seen[]; now: number } },
  ): Placed[] =>
    placed.map((one) => {
      const { server, provider } = one.place;
      const set = seen.find((was) => was.server === server && was.provider === provider)?.set;
      if (!set || set.key === one.seenKey || now - Date.parse(set.at) > KEPT_MS) return one;

      return { ...one, place: { ...one.place, other: true } };
    }),
});

/** Token logins the servers show, though the last pass of the probes could not read any of their servers: it says so. */
const withMissed = operation({
  label: "paseo.accounts.book.unread",
  depends: { probesMissed },
  run: ({ probesMissed }, { input: logins }: { input: Login[] }): Login[] =>
    logins.map((login) => {
      const { room, places } = login;
      if (room.source !== "probe" || room.failed) return login;

      const on = places.filter((one) => one.enabled);
      const missed = (one: LoginPlace) => (probesMissed.get(one.server) ?? 0) > Date.parse(room.at);
      if (!on.length || !on.every(missed)) return login;

      const servers = [...new Set(on.map((one) => one.serverName))].join(", ");
      return { ...login, room: { ...room, missed: { kind: "silent", servers } } };
    }),
});

/** Logins only a server that did not answer has: the number stays, with why there is no new one. */
const withSilent = operation({
  label: "paseo.accounts.book.silent",
  run: (
    _,
    {
      input: { logins, silent },
    }: { input: { logins: Login[]; silent: ReadonlyMap<string, string> } },
  ): Login[] =>
    logins.map((login) => {
      const { room, places } = login;
      if (room.failed || !places.every((one) => silent.has(one.server))) return login;

      const servers = [...new Set(places.map((one) => silent.get(one.server)))].join(", ");
      return { ...login, room: { ...room, missed: { kind: "silent", servers } } };
    }),
});

/** The token logins with a number that went from every answer: with why, apart from the logins one can act on. */
const goneFrom = operation({
  label: "paseo.accounts.book.gone",
  depends: { keptLogins, serversOf },
  run: (
    { keptLogins, serversOf },
    {
      input: { from, probes, placed, now },
    }: {
      input: { from: BookFrom; probes: readonly Probe[]; placed: readonly Placed[]; now: number };
    },
  ): readonly KeptLogin[] => {
    const shown = new Set(placed.map((one) => one.key));
    if (from.kept) return from.kept.filter((one) => !shown.has(one.key));

    const read = from.servers.map(({ server, name, note }) => ({ server, name, note }));
    const servers = serversOf.run({ input: { read, directory: from.directory } });
    return keptLogins.run({ input: { probes, shown, seen: from.before, servers, now } });
  },
});

/** The rows of the servers, for the list or for Harnesses; one from an earlier read says when it was. */
const rowsIn = operation({
  label: "paseo.accounts.book.rows",
  run: (
    _,
    { input: { servers, management } }: { input: Pick<BookFrom, "servers" | "management"> },
  ) =>
    servers.flatMap(({ read, old }) => {
      const own = (management ? read?.managed : read?.list) ?? [];
      return old ? own.map((one) => ({ ...one, place: { ...one.place, old: one.seenAt } })) : own;
    }),
});

/** The logins a list shows: all in Harnesses' list; in the measured one each but a subscription that no server signs in with, and that says no usage. */
const signedIn = operation({
  label: "paseo.accounts.book.listed",
  run: (_, { input: { logins, measured } }: { input: { logins: Login[]; measured: boolean } }) =>
    logins.filter(
      (one) =>
        !measured ||
        one.kind !== "subscription" ||
        one.room.source === "usage" ||
        one.places.some(
          (place) =>
            place.pendingSignIn ||
            place.signInLabel ||
            place.signedIn !== null ||
            place.check?.ok ||
            // A remembered key may cover a different owner now. Its quiet places stay in More.
            (place.unchecked && one.key === place.server + "/" + place.provider),
        ),
    ),
});

/** A server in a book: its rows as it answered this read, or (`old`) as it did before; none: it never did. */
export type ServerRows = {
  server: string;
  name: string;
  /** why this read has no answer of it; "" when it has, or may still have */
  note: string;
  /** this read still waits for it */
  reading: boolean;
  old: boolean;
  read: ServerRead | undefined;
};

/** When a heartbeat last worked on a login, and when one last said that its plan ended; 0: never. */
const beatsOf = operation({
  label: "paseo.accounts.book.beats.last",
  run: (_, { input: places }: { input: readonly LoginPlace[] }) => {
    const beats = places.flatMap(({ check }) => (check?.by === "heartbeat" ? [check] : []));
    const worked = beats.filter((one) => one.ok);
    const unpaid = beats.filter((one) => one.ok === false && unpaidWords.test(one.why));
    return {
      worked: Math.max(0, ...worked.map((one) => one.at)),
      unpaid: Math.max(0, ...unpaid.map((one) => one.at)),
    };
  },
});

/** A place without a heartbeat there that says the plan ended. */
const unsaidOf = operation({
  label: "paseo.accounts.book.beats.unsaid",
  run: (_, { input }: { input: LoginPlace }): LoginPlace => {
    const { check, ...place } = input;
    const ended = check?.by === "heartbeat" && check.ok === false && unpaidWords.test(check.why);
    return ended ? place : input;
  },
});

/**
 * Heartbeats follow the profile. Ignore an ended plan from before this token was put there.
 * Without a recorded replacement, wait for the token's first probe as before.
 */
const withFresh = operation({
  label: "paseo.accounts.book.beats.fresh",
  depends: { unsaid: unsaidOf },
  run: (
    { unsaid },
    { input: { logins, seen } }: { input: { logins: Login[]; seen: readonly Seen[] } },
  ): Login[] =>
    logins.map((login) => {
      const { kind, room } = login;
      if (kind !== "token") return login;
      const unread = room.source === "none" && !room.failed;

      const places = login.places.map((place) => {
        const { server, provider, check } = place;
        if (!check) return place;

        const set = seen.find((one) => one.server === server && one.provider === provider)?.set;
        const at = set?.key === login.key ? Date.parse(set.at) : NaN;
        const drop = Number.isFinite(at) ? check.at < at : unread;
        return drop ? unsaid.run({ input: place }) : place;
      });
      return { ...login, places };
    }),
});

/** When a token's own probes last read it, and when one was last refused, with its status; 0: never. */
const probesOf = operation({
  label: "paseo.accounts.book.beats.probed",
  run: (_, { input: { source, at, failed } }: { input: LoginRoom }) => {
    const status = refusedProbe.exec(failed?.why ?? "")?.[1];
    return {
      read: source === "probe" ? Date.parse(at) : 0,
      refused: status && failed ? Date.parse(failed.at) : 0,
      revoked: status === "401",
    };
  },
});

/**
 * What the last heartbeats say of each login, over what a probe said before them. One that says the plan ended: the
 * login says so, with no number, as there is no room to use; a good heartbeat, a good probe or a 401 after it ends that.
 * A good heartbeat also ends an older refused probe, which is asked again only a day later.
 */
const withBeats = operation({
  label: "paseo.accounts.book.beats",
  depends: { beatsOf, probesOf },
  run: ({ beatsOf, probesOf }, { input: logins }: { input: Login[] }): Login[] =>
    logins.map((login) => {
      const { worked, unpaid } = beatsOf.run({ input: login.places });
      const { read, refused, revoked } = probesOf.run({ input: login.room });
      if (unpaid > Math.max(worked, read, revoked ? refused : 0)) {
        const at = new Date(unpaid).toISOString();
        const { source } = login.room;
        return {
          ...login,
          status: login.status === "off" ? "off" : "unpaid",
          room: { left: null, resetsAt: "", source, at, failed: { why: UNPAID, at } },
        };
      }

      const { failed: _failed, ...room } = login.room;
      return refused && worked > refused ? { ...login, room } : login;
    }),
});

/** What a book is made from. */
export type BookFrom = {
  management: boolean;
  /** this server's own id; "" while it is not known */
  home: string;
  servers: ServerRows[];
  /** the logins seen before this read */
  before: Seen[];
  directory: z.infer<typeof directorySaid> | undefined;
  /** the token logins that went, as the last whole read had them; null: this read is whole, and says it */
  kept: readonly KeptLogin[] | null;
  note: string;
};

/**
 * Accounts as logins, from what each server said: one row for each login with its servers. While servers are still
 * read, the ones that answered are in it, and the others as they were before.
 */
export const bookOf = operation({
  label: "paseo.accounts.book.make",
  depends: {
    mergeLogins,
    switchAtOf,
    probesFile,
    probesRead,
    probeRoom,
    goneFrom,
    withMissed,
    withOther,
    withSilent,
    accountChecks,
    accountReasons,
    withChecks,
    withBeats,
    withFresh,
    rowsIn,
    signedIn,
    link,
    own: ownDaemon,
    env: daemonEnv,
  },
  run: async (
    d,
    { input: from, clock }: { input: BookFrom; clock: { currentTimeMillis: () => number } },
  ): Promise<LoginBook> => {
    const { management, home, servers } = from;
    const measured = d.env.APP_ONE_PLACE === "1" && !management;
    const [probed, checks] = await Promise.all([
      d.probesRead.run({ input: d.probesFile.run() }),
      d.accountChecks.run().catch(() => ({})),
    ]);

    const at = clock.currentTimeMillis();
    const rows = d.rowsIn.run({ input: { servers, management } });
    const placed = d.withOther.run({ input: { placed: rows, seen: from.before, now: at } });

    // each token login's last probe (account-probe.server.ts), as its room
    const probes = Object.fromEntries(
      probed.map((probe) => [probe.key, d.probeRoom.run({ input: { probe, now: at, measured } })]),
    );
    const merged = d.mergeLogins.run({
      input: {
        placed: d.withChecks.run({ input: { placed, home, checks } }),
        switchAt: d.switchAtOf.run(),
        probes,
        measured,
      },
    });

    const silent = new Map(servers.filter((one) => one.note).map((one) => [one.server, one.name]));
    const beaten = d.withBeats.run({
      input: d.withFresh.run({ input: { logins: merged, seen: from.before } }),
    });
    const checked = d.withMissed.run({ input: beaten });
    const logins = d.withSilent.run({ input: { logins: checked, silent } });

    const gone = d.goneFrom.run({ input: { from, probes: probed, placed, now: at } });
    const reading = servers.filter((one) => one.reading).map((one) => one.server);
    // Of the two local connections, either can be Mission's own. A matching label proves nothing.
    const mission = d.own ? d.link.localId?.() : d.link.besideId?.();
    return {
      kind: "read",
      home,
      ...(servers.some((one) => one.server === mission) ? { mission } : {}),
      logins: d.signedIn.run({ input: { logins, measured } }).map((login) => ({
        ...login,
        places: login.places.map((place) =>
          place.check ? { ...place, check: d.accountReasons.check(place.check) } : place,
        ),
      })),
      ...(gone.length ? { kept: [...gone] } : {}),
      servers: servers.map(({ server, name, note }) => {
        const targetDescription = from.directory?.hosts.find(
          (one) => one.serverId === server,
        )?.targetDescription;
        return { server, name, note, ...(targetDescription ? { targetDescription } : {}) };
      }),
      ...(reading.length ? { reading } : {}),
      note: from.note,
    };
  },
});
