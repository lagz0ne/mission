import { createHash } from "node:crypto";

import { loadConfig } from "@repo/server/core/config.ts";
import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { configOf } from "@/board/page.server";

import type {
  AccountEntry,
  KeptLogin,
  Login,
  LoginPlace,
  LoginBook,
  LoginRoom,
  LoginStatus,
  RoomMissed,
} from "./account-contract";
import {
  type Probe,
  probeRoom,
  probesFile,
  probesMissed,
  probesRead,
} from "./account-probes.server";
import { accountInventory, type Provider } from "./accounts.server";
import { link } from "./bridge.server";
import { type AccountCheck, paseoApi } from "./contract";
import { displayIdentity, githubLogins, localEmail } from "./one-identity.server";
import { daemonEnv, fsModule, jsonOf, textOf } from "./own.server";
import { accountChecks } from "./profiles.server";

// Accounts as logins (the human, 12-21: "Accounts lists each login once"): every server Mission sees, each profile on
// it named by who it signs in as, so one subscription on three servers is one row. A token or a key is named by a hash
// of it. Only the one-place option includes the sign-in label. Credentials never leave the server.

const windowSaid = z.object({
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
  report: z.object({
    status: z.string(),
    observedAt: z.optional(z.string()),
    windows: z.optional(z.array(windowSaid)),
    problem: z.optional(z.object({ kind: z.string() })),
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
  depends: { usedOf },
  run: (
    { usedOf },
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
    const observation = () => {
      if (report.report.status === "available") {
        const observed = input.measured ? report.report.observedAt : undefined;
        return {
          windows: report.report.windows ?? [],
          at: observed ?? report.successfulAt ?? report.fetchedAt,
        };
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
    const skip = (pct: number, live: boolean) => input.measured && (!live || pct < 0 || pct > 100);
    const used = read.windows.flatMap((one) => {
      const pct = usedOf.run({ input: one });
      if (pct === null) return [];
      const live = !one.resetsAt || Date.parse(one.resetsAt) > when;
      if (skip(pct, live)) return [];
      return [{ pct: live ? pct : 0, resetsAt: live ? (one.resetsAt ?? "") : "" }];
    });
    const most = used.reduce<{ pct: number; resetsAt: string } | null>(
      (top, one) => (top === null || one.pct > top.pct ? one : top),
      null,
    );
    if (!most) return { ...failed, left: null, resetsAt: "", source: "usage", at: read.at };
    return {
      ...failed,
      left: Math.max(0, Math.min(100, 100 - most.pct)),
      resetsAt: most.resetsAt,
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

/**
 * Whether a report proves its login is signed in: yes when it read usage, no when Paseo says the login expired or was
 * refused; null for anything else (a failed fetch, one not fetched yet, no quota).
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
  depends: { reportOf, printOf, signedOf },
  run: async (
    { reportOf, printOf, signedOf },
    {
      input,
    }: {
      input: {
        server: string;
        entry: AccountEntry;
        agent: string | undefined;
        saved: string;
        /** the server's whole list of reports, read once for all its profiles */
        whole: () => Promise<readonly Report[] | null>;
      };
    },
  ) => {
    const { server, entry, agent, saved } = input;
    const own = `${server}/${entry.id}`;
    const report = await reportOf.run({ input: { server, base: entry.base, agent } });

    // no report now: the key a live agent's report gave it before (its room only from that login's own report), else a
    // login of its own here; a server whose list has no report of the harness at all says so
    if (!report) {
      const all = await input.whole();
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
        whole: () => Promise<readonly Report[] | null>;
      };
    },
  ) => {
    const { server, home, entry, set, agent, saved, whole } = input;
    const env = set?.env ?? {};
    const kept = await keptEnv.run({ input: { home, base: entry.base, env } });
    const secret = secretOf.run({ input: { ...kept, ...env } });
    const local = home && !input.management && app.APP_ONE_PLACE === "1";
    const subscription = async () => {
      const sub = await subscriptionOf.run({ input: { server, entry, agent, saved, whole } });
      if (!local) return sub;
      const folder = entry.base === "claude" ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME;
      const email = await localEmail.run({
        input: { base: entry.base, custom: entry.id !== entry.base, folder },
      });
      if (!email) return sub;

      const matches = (one: Report) =>
        one.sourceId === entry.base &&
        one.account?.label?.trim().toLowerCase() === email.toLowerCase();
      const current = (one: Report) => matches(one) || (!one.account?.label && agent);
      if (sub.report && current(sub.report)) return { ...sub, email };

      // Never borrow a previous sign-in's usage after a profile changes hands. The logins seen still keep the key
      // the switch-off book gives (seenKey), so the history stays the same with the switch on.
      const list = await whole();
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

/**
 * Each login's places with their last check, from the controller's file (accountChecks): "home" holds this server's,
 * a host's are by its serverId.
 */
const withChecks = operation({
  label: "paseo.accounts.book.checks",
  run: (
    _,
    {
      input: { logins, home, checks },
    }: {
      input: {
        logins: Login[];
        home: string;
        checks: Record<string, Record<string, AccountCheck>>;
      };
    },
  ): Login[] =>
    logins.map((login) => ({
      ...login,
      places: login.places.map((place) => {
        const check = checks[place.server === home ? "home" : place.server]?.[place.provider];
        return check ? { ...place, check } : place;
      }),
    })),
});

/** A count of the server reads in this process: the tie-breaker of two reads in the same millisecond. */
export const seenTick = resource({
  label: "paseo.accounts.book.seenTick",
  factory: () => {
    let count = 0;
    return { next: () => ++count };
  },
});

/** Each profile of one server (this daemon's when no server is given), as a place of the login it signs in as. */
export const serverLogins = operation({
  label: "paseo.accounts.book.server",
  depends: {
    accountInventory,
    loginOf,
    roomOf,
    seenTick,
    wholeReports,
    displayIdentity,
    env: daemonEnv,
  },
  run: async (
    { accountInventory, loginOf, roomOf, seenTick, wholeReports, displayIdentity, env },
    {
      input,
      clock,
    }: {
      input: { server?: string; name: string; management?: boolean; saved: Record<string, string> };
      clock: { currentTimeMillis: () => number };
    },
  ) => {
    // when this server was read: taken before the read starts, with its place in this server's order of reads
    const seenAt = new Date(clock.currentTimeMillis()).toISOString();
    const seq = seenTick.next();

    const { book, config, agents } = await accountInventory.run({
      input: input.server === undefined ? {} : { server: input.server },
    });
    if (!book.server) throw new Error("Paseo did not say which server it is.");

    // the whole list of usage reports: read once, and only when a profile has no report of its own
    let all: Promise<readonly Report[] | null> | undefined;
    const whole = () => (all ??= wholeReports.run({ input: book.server }));

    return Promise.all(
      book.entries.map(async (entry) => {
        const on = agents.filter((one) => one.provider === entry.id);
        // a closed agent is gone from Paseo's memory ("Unknown agent"): only an open one is asked
        const open = on.filter((one) => one.status !== "closed");
        const agent = open.find((one) => one.labels?.role === "lead") ?? open.at(0);
        const who = await loginOf.run({
          input: {
            server: book.server,
            home: input.server === undefined,
            management: input.management,
            entry,
            set: config.providers?.[entry.id],
            agent: agent?.id,
            saved: input.saved[`${book.server}/${entry.id}`] ?? "",
            whole,
          },
        });

        // the room is judged when its usage report came back, so a window that reset meanwhile is not counted
        const now = clock.currentTimeMillis();
        const measured = env.APP_ONE_PLACE === "1" && !input.management;
        const identity = () => {
          if (!measured) return {};
          const profile =
            config.providers?.[entry.id]?.label?.trim() ||
            (entry.label !== entry.id ? entry.label : "");
          const label = () => ("email" in who ? who.email : who.report?.account?.label);
          return displayIdentity.run({ input: { base: entry.base, profile, label: label() } });
        };

        const place: LoginPlace = {
          server: book.server,
          serverName: input.name,
          provider: entry.id,
          enabled: entry.enabled,
          signedIn: who.signedIn,
          leads: entry.leads.length,
          ...identity(),
          chats: on.filter((one) => one.labels?.role !== "lead").length,
          ...(who.usage === "none" ? { usage: "none" as const } : {}),
        };
        const name = () => (measured ? place.signInLabel || place.profileLabel || "" : entry.label);
        return {
          key: who.key,
          // the key the logins seen keep: the same as with APP_ONE_PLACE off
          seenKey: "seenKey" in who ? who.seenKey : who.key,
          kind: who.kind,
          named: who.named,
          live: who.live,
          seenAt,
          seenSeq: seq,
          harness: entry.base,
          name: name(),
          room: roomOf.run({ input: { report: who.report, now, measured } }),
          // Joined to login evidence on the server only. Never send agent records with the account list.
          agents: on,
          place,
        };
      }),
    );
  },
});

type Placed = Awaited<ReturnType<typeof serverLogins.run>>[number];

type Target = { management?: boolean; server: string | undefined; id: string; name: string };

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
          ? [{ server: one.serverId, id: one.serverId, name: one.label || one.serverId }]
          : [],
      ),
    ];
  },
});

/** One server's logins, or why it shows none: it failed, or did not answer in HOST_MS. */
export const timedLogins = operation({
  label: "paseo.accounts.book.timed",
  depends: { serverLogins },
  run: async (
    { serverLogins },
    {
      input: target,
      clock,
    }: {
      input: Target & { saved: Record<string, string> };
      clock: { sleep: (ms: number, signal?: AbortSignal) => Promise<void> };
    },
  ) => {
    const stop = new AbortController();
    const late = clock.sleep(HOST_MS, stop.signal).then(
      () => `no answer in ${HOST_MS / 1000} s`,
      () => "",
    );

    const { server, name, saved } = target;
    const got = await Promise.race([
      serverLogins
        .run({ input: { server, name, saved, management: target.management } })
        .catch((failed: unknown) => (failed instanceof Error ? failed.message : String(failed))),
      late,
    ]);
    stop.abort();

    if (typeof got === "string") return { server: target.id, name, note: got, placed: [] };
    return { server: got.at(0)?.place.server ?? target.id, name, note: "", placed: got };
  },
});

/**
 * The places as logins: one for each key, its places in the order read, its room the freshest any place read; a token
 * login's room is its last probe's, when it has one.
 */
export const mergeLogins = operation({
  label: "paseo.accounts.book.merge",
  depends: { statusOf },
  run: (
    { statusOf },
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
      const probed = first.kind === "token" ? input.probes?.[key] : undefined;
      const room =
        probed ??
        all
          .map((one) => one.room)
          .filter((one) => one.source !== "none" || one.failed)
          .sort((a, b) =>
            input.measured
              ? (Date.parse(b.failed?.at ?? b.at) || 0) - (Date.parse(a.failed?.at ?? a.at) || 0)
              : b.at.localeCompare(a.at),
          )
          .at(0) ??
        first.room;

      const places = all.map((one) => one.place);
      const { kind, named } = first;
      return {
        key,
        harness: first.harness,
        kind,
        name: first.name,
        status: statusOf.run({ input: { kind, named, room, places, switchAt: input.switchAt } }),
        room,
        places,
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

type Seen = z.infer<typeof seenSaid>;

const seenFileSaid = z.object({ seen: z.array(seenSaid) });

/**
 * The file of the logins seen: APP_STATE_DIR's account-logins.json, else the user's data folder's
 * mission/account-logins.json; "" with no home to put it in (then nothing is kept).
 */
export const seenFile = operation({
  label: "paseo.accounts.book.seenFile",
  depends: { env: daemonEnv },
  run: ({ env }) => {
    if (env.APP_STATE_DIR) return `${env.APP_STATE_DIR}/account-logins.json`;
    const data = env.XDG_DATA_HOME || (env.HOME ? `${env.HOME}/.local/share` : "");
    return data ? `${data}/mission/account-logins.json` : "";
  },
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
    const text = await fs.readFile(path, "utf8").then(
      (read) => ({ read, error: "" }),
      (failed: unknown) => ({
        read: "",
        error:
          failed instanceof Error && "code" in failed && failed.code === "ENOENT"
            ? ""
            : String(failed instanceof Error ? failed.message : failed),
      }),
    );
    if (text.error) return { kind: "failed", error: text.error } as const;

    // a file that is not the logins seen is no keys to lose: it is replaced
    const read = seenFileSaid.safeParse(jsonOf.run({ input: text.read }));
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
    const was = new Set(
      before.map((one) => `${one.server}/${one.provider}/${one.key}/${one.at}/${one.seq}`),
    );
    const changed =
      seen.length !== before.length ||
      seen.some((one) => !was.has(`${one.server}/${one.provider}/${one.key}/${one.at}/${one.seq}`));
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
        return `Could not read the logins seen, so they stay as they were: ${loaded.error}`;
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
    return seenQueue
      .run(keep)
      .catch(
        (failed: unknown) =>
          `Could not keep the logins seen: ${failed instanceof Error ? failed.message : String(failed)}`,
      );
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
      serverId === null ? [] : [{ server: serverId, name: label || serverId, enabled }],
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

/**
 * Accounts as logins: this daemon's profiles and each online linked host's, one row for each login with its servers.
 * A server that fails or does not answer in time shows none, and says why; the others still show. A profile with no
 * live agent now takes the key a live agent's report gave it before, so it still merges across servers.
 */
export const accountScan = operation({
  label: "paseo.accounts.scan",
  input: paseoApi["accounts.book"].input,
  depends: {
    link,
    targetsOf,
    timedLogins,
    mergeLogins,
    switchAtOf,
    seenFile,
    seenRead,
    seenWrite,
    probesFile,
    probesRead,
    probeRoom,
    serversOf,
    keptLogins,
    withMissed,
    withOther,
    accountChecks,
    withChecks,
    githubLogins,
    env: daemonEnv,
  },
  run: async (
    {
      link,
      targetsOf,
      timedLogins,
      mergeLogins,
      switchAtOf,
      seenFile,
      seenRead,
      seenWrite,
      probesFile,
      probesRead,
      probeRoom,
      serversOf,
      keptLogins,
      withMissed,
      withOther,
      accountChecks,
      withChecks,
      githubLogins,
      env,
    },
    { clock, input },
  ) => {
    const path = seenFile.run();
    const before = await seenRead.run({ input: path });
    const saved = Object.fromEntries(
      // a subscription's key only: a token's or a key's is kept for the token guard (account-add.server.ts)
      before.flatMap((one) =>
        one.key.startsWith("sub:") ? [[`${one.server}/${one.provider}`, one.key]] : [],
      ),
    );

    const directory = await link.call("listHosts", []).catch(() => null);
    const targets = targetsOf.run({ input: directory });
    const read = await Promise.all(
      targets.map((target) =>
        timedLogins.run({ input: { ...target, saved, management: input.management } }),
      ),
    );
    const at = clock.currentTimeMillis();
    const placed = withOther.run({
      input: { placed: read.flatMap((one) => one.placed), seen: before, now: at },
    });

    // each with the time its server was read; a token or a key is kept by its fingerprint, so the token guard knows
    // where it runs while that server is offline (account-add.server.ts)
    const now = placed.flatMap((one) => {
      const { server, provider } = one.place;
      const when = { at: one.seenAt, seq: one.seenSeq };
      return one.live || one.kind !== "subscription"
        ? [{ server, provider, key: one.seenKey, ...when }]
        : [];
    });
    const measured = env.APP_ONE_PLACE === "1" && !input.management;
    const note = await seenWrite.run({ input: { path, now } });

    // each token login's last probe (account-probe.server.ts), as its room
    const probed = await probesRead.run({ input: probesFile.run() });
    const probes = Object.fromEntries(
      probed.map((probe) => [probe.key, probeRoom.run({ input: { probe, now: at, measured } })]),
    );

    const merged = mergeLogins.run({
      input: { placed, switchAt: switchAtOf.run(), probes, measured },
    });
    const home = targets.find((one) => one.server === undefined)?.id ?? "";
    const checks = await accountChecks.run().catch(() => ({}));
    const logins = withMissed.run({
      input: withChecks.run({ input: { logins: merged, home, checks } }),
    });

    // the token logins with a number that went from every answer: with why, apart from the logins one can act on
    const linked = directorySaid.safeParse(directory).data;
    const kept = keptLogins.run({
      input: {
        probes: probed,
        shown: new Set(placed.map((one) => one.key)),
        seen: before,
        servers: serversOf.run({ input: { read, directory: linked } }),
        now: at,
      },
    });
    const book: LoginBook = {
      kind: "read",
      logins: measured
        ? logins.filter(
            (one) =>
              one.kind !== "subscription" ||
              one.room.source === "usage" ||
              one.places.some(
                (place) => place.signInLabel || place.signedIn !== null || place.check?.ok,
              ),
          )
        : logins,
      ...(kept.length ? { kept } : {}),
      ...(measured ? { github: await githubLogins.run() } : {}),
      servers: read.map((one) => ({ server: one.server, name: one.name, note: one.note })),
      note,
    };
    return { book, placed, directory: linked };
  },
});

export const accountBook = operation({
  label: "paseo.accounts.book",
  input: paseoApi["accounts.book"].input,
  depends: { accountScan },
  run: async ({ accountScan }, { input }): Promise<LoginBook> =>
    (await accountScan.run({ input })).book,
});
