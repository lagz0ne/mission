import { createHash } from "node:crypto";

import { loadConfig } from "@repo/server/core/config.ts";
import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { configOf } from "@/board/page.server";

import type {
  AccountEntry,
  Login,
  LoginPlace,
  LoginBook,
  LoginRoom,
  LoginStatus,
} from "./account-contract";
import { accountInventory, liveAgents, type Provider } from "./accounts.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { jsonOf, textOf } from "./own.server";

// Accounts as logins (the human, 12-21: "Accounts lists each login once"): every server Mission sees, each profile on
// it named by who it signs in as, so one subscription on three servers is one row. A token or a key is named by a hash
// of it: the secret stays on the server, and no account label or email from Paseo's usage reports leaves it.

const windowSaid = z.object({ usedPct: z.nullish(z.number()), resetsAt: z.nullish(z.string()) });

/**
 * One of Paseo's usage reports (usage.list_reports), as far as a login needs it: its id ("<source>:<account key>"), its
 * windows, and when it was read. The account's label (an email) is not read.
 */
const reportSaid = z.object({
  id: z.string(),
  sourceId: z.string(),
  fetchedAt: z.string(),
  successfulAt: z.optional(z.string()),
  report: z.object({
    status: z.string(),
    windows: z.optional(z.array(windowSaid)),
    problem: z.optional(z.object({ kind: z.string() })),
  }),
  lastSuccessful: z.optional(
    z.object({ fetchedAt: z.string(), report: z.object({ windows: z.array(windowSaid) }) }),
  ),
});

type Report = z.infer<typeof reportSaid>;

const reportsSaid = z.object({ reports: z.array(reportSaid) });

/** What a Claude profile's own settings.json keeps in its env. */
const keptSaid = z.object({ env: z.optional(z.record(z.string(), z.string())) });

/** The daemon's own name and the hosts it links to, as listHosts gives them. */
const directorySaid = z.object({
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
const HOST_MS = 5_000;

/** The room a report gives: 100 - its most used window whose reset has not passed; none when there is no report. */
export const roomOf = operation({
  label: "paseo.accounts.book.room",
  run: (_, { input }: { input: { report: Report | undefined; now: number } }): LoginRoom => {
    const { report, now } = input;
    const none = {
      left: null,
      resetsAt: "",
      source: "none",
      at: new Date(now).toISOString(),
    } as const;
    if (!report) return none;

    const read =
      report.report.status === "available"
        ? { windows: report.report.windows ?? [], at: report.successfulAt ?? report.fetchedAt }
        : report.lastSuccessful
          ? { windows: report.lastSuccessful.report.windows, at: report.lastSuccessful.fetchedAt }
          : null;
    if (!read) return none;

    // a window whose reset has passed is empty, as the rolling keeper counts it
    const used = read.windows.flatMap((one) => {
      const pct = one.usedPct ?? null;
      if (pct === null) return [];
      const live = !one.resetsAt || Date.parse(one.resetsAt) > now;
      return [{ pct: live ? pct : 0, resetsAt: live ? (one.resetsAt ?? "") : "" }];
    });
    const most = used.reduce<{ pct: number; resetsAt: string } | null>(
      (top, one) => (top === null || one.pct > top.pct ? one : top),
      null,
    );
    if (!most) return { left: null, resetsAt: "", source: "usage", at: read.at };
    return {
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

/** The env a Claude profile on this server keeps in its own folder's settings.json; none on a host or for Codex. */
export const keptEnv = operation({
  label: "paseo.accounts.book.kept",
  depends: { textOf, jsonOf },
  run: async (
    { textOf, jsonOf },
    { input }: { input: { home: boolean; base: string; folder: string } },
  ): Promise<Record<string, string>> => {
    if (!input.home || input.base !== "claude" || !input.folder) return {};
    const text = await textOf.run({ input: `${input.folder}/settings.json` });
    return keptSaid.safeParse(jsonOf.run({ input: text })).data?.env ?? {};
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

/**
 * A subscription's login: Paseo's usage report for one of its agents names its account. A profile with no agent, or one
 * Paseo names only by a hash of where its login is kept (the same path on two servers is no one login), is a login of
 * its own on this server.
 */
export const subscriptionOf = operation({
  label: "paseo.accounts.book.subscription",
  depends: { reportOf, printOf },
  run: async (
    { reportOf, printOf },
    { input }: { input: { server: string; entry: AccountEntry; agent: string | undefined } },
  ) => {
    const { server, entry, agent } = input;
    const own = `${server}/${entry.id}`;
    const report = await reportOf.run({ input: { server, base: entry.base, agent } });
    if (!report) {
      return { key: own, kind: "subscription", named: false, report, signedIn: null } as const;
    }

    const named = !/^[0-9a-f]{64}$/.test(report.id.slice(report.sourceId.length + 1));
    const problem = report.report.problem?.kind ?? "";
    return {
      key: named ? printOf.run({ input: { prefix: "sub", secret: report.id } }) : own,
      kind: "subscription",
      named,
      report,
      signedIn: !["expired", "rejected"].includes(problem),
    } as const;
  },
});

/**
 * Who one profile signs in as. A token or an API key in its env (or, on this server, in its folder's settings.json) is
 * its own login, named by a hash of it; else it is a subscription's login.
 */
export const loginOf = operation({
  label: "paseo.accounts.book.who",
  depends: { keptEnv, secretOf, subscriptionOf, printOf },
  run: async (
    { keptEnv, secretOf, subscriptionOf, printOf },
    {
      input,
    }: {
      input: {
        server: string;
        home: boolean;
        entry: AccountEntry;
        set: Provider | undefined;
        agent: string | undefined;
      };
    },
  ) => {
    const { server, home, entry, set, agent } = input;
    const env = set?.env ?? {};
    const folder = env.CLAUDE_CONFIG_DIR ?? "";
    const kept = await keptEnv.run({ input: { home, base: entry.base, folder } });
    const secret = secretOf.run({ input: { ...kept, ...env } });
    if (secret.kind === "none") return subscriptionOf.run({ input: { server, entry, agent } });

    const prefix = secret.kind === "token" ? "tok" : "key";
    return {
      key: printOf.run({ input: { prefix, secret: secret.secret } }),
      kind: secret.kind,
      named: true,
      report: undefined,
      signedIn: null,
    } as const;
  },
});

/** Each profile of one server (this daemon's when no server is given), as a place of the login it signs in as. */
export const serverLogins = operation({
  label: "paseo.accounts.book.server",
  depends: { accountInventory, liveAgents, loginOf, roomOf },
  run: async (
    { accountInventory, liveAgents, loginOf, roomOf },
    {
      input,
      clock,
    }: { input: { server?: string; name: string }; clock: { currentTimeMillis: () => number } },
  ) => {
    const { book, config } = await accountInventory.run({
      input: input.server === undefined ? {} : { server: input.server },
    });
    if (!book.server) throw new Error("Paseo did not say which server it is.");

    const agents = await liveAgents.run({ input: book.server });
    const now = clock.currentTimeMillis();
    return Promise.all(
      book.entries.map(async (entry) => {
        const on = agents.filter((one) => one.provider === entry.id);
        const agent = on.find((one) => one.labels?.role === "lead") ?? on.at(0);
        const who = await loginOf.run({
          input: {
            server: book.server,
            home: input.server === undefined,
            entry,
            set: config.providers?.[entry.id],
            agent: agent?.id,
          },
        });
        const place: LoginPlace = {
          server: book.server,
          serverName: input.name,
          provider: entry.id,
          enabled: entry.enabled,
          signedIn: who.signedIn,
          leads: entry.leads.length,
          chats: on.filter((one) => one.labels?.role !== "lead").length,
        };
        return {
          key: who.key,
          kind: who.kind,
          named: who.named,
          harness: entry.base,
          name: entry.label,
          room: roomOf.run({ input: { report: who.report, now } }),
          place,
        };
      }),
    );
  },
});

type Placed = Awaited<ReturnType<typeof serverLogins.run>>[number];

type Target = { server: string | undefined; id: string; name: string };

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
    }: { input: Target; clock: { sleep: (ms: number, signal?: AbortSignal) => Promise<void> } },
  ) => {
    const stop = new AbortController();
    const late = clock.sleep(HOST_MS, stop.signal).then(
      () => `no answer in ${HOST_MS / 1000} s`,
      () => "",
    );

    const { server, name } = target;
    const got = await Promise.race([
      serverLogins
        .run({ input: server === undefined ? { name } : { server, name } })
        .catch((failed: unknown) => (failed instanceof Error ? failed.message : String(failed))),
      late,
    ]);
    stop.abort();

    if (typeof got === "string") return { server: target.id, name, note: got, placed: [] };
    return { server: got.at(0)?.place.server ?? target.id, name, note: "", placed: got };
  },
});

/** The places as logins: one for each key, its places in the order read, its room the freshest any place read. */
export const mergeLogins = operation({
  label: "paseo.accounts.book.merge",
  depends: { statusOf },
  run: ({ statusOf }, { input }: { input: { placed: Placed[]; switchAt: number } }): Login[] => {
    const groups = new Map<string, { first: Placed; all: Placed[] }>();
    for (const one of input.placed) {
      const group = groups.get(one.key);
      if (group) group.all.push(one);
      else groups.set(one.key, { first: one, all: [one] });
    }

    return [...groups].map(([key, { first, all }]) => {
      const room =
        all
          .map((one) => one.room)
          .filter((one) => one.source !== "none")
          .sort((a, b) => b.at.localeCompare(a.at))
          .at(0) ?? first.room;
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
 * Accounts as logins: this daemon's profiles and each online linked host's, one row for each login with its servers.
 * A server that fails or does not answer in time shows none, and says why; the others still show.
 */
export const accountBook = operation({
  label: "paseo.accounts.book",
  input: paseoApi["accounts.book"].input,
  depends: { link, targetsOf, timedLogins, mergeLogins, switchAtOf },
  run: async ({ link, targetsOf, timedLogins, mergeLogins, switchAtOf }): Promise<LoginBook> => {
    const targets = targetsOf.run({ input: await link.call("listHosts", []).catch(() => null) });
    const read = await Promise.all(targets.map((target) => timedLogins.run({ input: target })));
    const logins = mergeLogins.run({
      input: { placed: read.flatMap((one) => one.placed), switchAt: switchAtOf.run() },
    });
    return {
      kind: "read",
      logins,
      servers: read.map(({ server, name, note }) => ({ server, name, note })),
    };
  },
});
