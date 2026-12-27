import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { capsule, channel, createScope, isEventFor } from "@tinkered/core";
import { makeTestClock, memory, preset } from "@tinkered/core/testing";
import { expect, onTestFinished, test } from "vite-plus/test";

import { missionPage } from "@/board/page.server";
import { seenWrite } from "@/paseo/account-book.server";
import type { Login, LoginBook, LoginsFrame } from "@/paseo/account-contract";
import { accountBook, accountFollow } from "@/paseo/account-live.server";
import { keepLogins, loginFixes, loginBook, loginsWait, readLogins } from "@/paseo/account-logins";
import { accountLogin } from "@/paseo/accounts.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import { readUses } from "@/paseo/mission-uses";
import { missionUses } from "@/paseo/mission-uses.server";
import { accountRows } from "@/paseo/one-read";
import { daemonEnv, fsModule } from "@/paseo/own.server";
import { cli } from "@/paseo/profile-cli.server";
import { readProfiles } from "@/paseo/profiles";
import { profileOf } from "@/paseo/profiles.server";

import { fakeLink, joined, loginsNow, serverSide, tabSide } from "./browser/paseo-side";

// Accounts as logins: each server's profiles, named by who they sign in as, one row for each login with its servers.
// Every secret, key and label here is fake.

const now = Date.parse("2026-12-21T12:00:00Z");

/** A usage report of Paseo's for one Claude account, `used` % into its session window; its label stays private on the original pages. */
function report(account: string, used: number, status: "available" | "expired" = "available") {
  return {
    id: `claude:${account}`,
    account: { label: "Label-test-1" },
    fetchedAt: "2026-12-21T11:00:00Z",
    sourceId: "claude",
    sourceLabel: "Claude",
    report:
      status === "available"
        ? {
            status,
            windows: [
              {
                id: "five_hour",
                label: "Session",
                usedPct: used,
                resetsAt: "2026-12-21T15:00:00Z",
              },
              // a window whose reset has passed counts as empty
              { id: "old", label: "Old", usedPct: 99, resetsAt: "2026-12-01T00:00:00Z" },
            ],
          }
        : {
            status: "unavailable",
            problem: { kind: "expired", expiresAt: "2026-12-20T00:00:00Z" },
          },
  };
}

type Server = {
  entries: { provider: string; label?: string; enabled?: boolean }[];
  providers: Record<string, { extends?: string; enabled?: boolean; env?: Record<string, string> }>;
  agents: { id: string; provider: string; labels?: Record<string, string>; status?: string }[];
  /** each agent's usage reports; "throw": Paseo fails the call */
  reports: Record<string, unknown[] | "throw">;
  /** the reports asked for no agent (the whole list); "throw": Paseo fails the call; "hang": it never answers */
  whole?: unknown[] | "throw" | "hang";
  hang?: boolean;
  /** each call waits for this first */
  gate?: Promise<void> | undefined;
  nameless?: boolean;
};

const hex = (secret: string) => createHash("sha256").update(secret).digest("hex").slice(0, 12);

/** A daemon with linked hosts: `world` has each server by id; this daemon is "home". */
async function side(
  build: (root: string) => Record<string, Server>,
  hosts: unknown[],
  preview = false,
  more: Record<string, string> = {},
  checked = false,
) {
  const root = mkdtempSync(`${tmpdir()}/book-`);
  const world = build(root);
  // a server that hangs answers when the test ends, so the scope can close
  const hung = new Set<() => void>();
  writeFileSync(
    `${root}/config.json`,
    JSON.stringify({ rotation: { accounts: ["claude"], switchAt: 80 } }),
  );
  // a Claude profile that keeps its token in its own folder's settings.json, as Mission's token sign-in does
  mkdirSync(`${root}/kept`);
  writeFileSync(
    `${root}/kept/settings.json`,
    JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-2" } }),
  );

  const calls: string[] = [];
  const asks: string[] = [];
  /** what the list of servers waits for */
  const listed: { gate?: Promise<void> } = {};
  const call = async (method: string, args: readonly unknown[] = [], server?: string) => {
    calls.push(`${server ?? "home"} ${method}`);
    if (method === "listHosts") {
      await listed.gate;
      return { self: { serverId: "home", label: "Home" }, hosts };
    }
    const id = server ?? "home";
    const one = world[id];
    if (!one) throw new Error(`no server ${id}`);
    if (one.hang) return new Promise((done) => hung.add(() => done(null)));
    await one.gate;

    const answers: Record<string, () => unknown> = {
      getLastServerInfoMessage: () => (one.nameless ? {} : { serverId: id }),
      getProvidersSnapshot: () => ({
        entries: one.entries.map((entry) => ({ status: "ready", models: [], ...entry })),
      }),
      getDaemonConfig: () => ({ config: { providers: one.providers } }),
      fetchAgents: () => ({
        entries: one.agents.map((agent) => ({ agent })),
        pageInfo: { nextCursor: null },
      }),
      listUsageReports: () => {
        const asked: unknown = Object(args[0]).agentId;
        const agent = String(asked);
        asks.push(`${id} ${agent}`);

        const reports = asked === undefined ? (one.whole ?? []) : (one.reports[agent] ?? []);
        if (reports === "hang") return new Promise((done) => hung.add(() => done(null)));
        if (reports === "throw") throw new Error("Unknown agent");
        return { requestId: "r1", reports };
      },
    };
    const answer = answers[method];
    if (!answer) throw new Error(`no ${method} in this test`);
    return answer();
  };

  const clock = makeTestClock({ now });
  const status = {
    asked: [] as string[],
    wait: Promise.resolve(),
    remote: 0,
    reply: "yes" as "yes" | "",
    custom: undefined as string | undefined,
    claude: checked ? '{"loggedIn":true}' : "",
    codex: "",
  };
  const fake = fakeLink([], false, { call });
  const scope = await createScope({
    clock,
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({
        url: "ws://test/ws",
        env: {
          ...(preview ? { APP_ONE_PLACE: "1", APP_STATE_DIR: root, HOME: root } : {}),
          ...more,
        },
      }),
      missionPage({
        env: { HOME: root, MISSION_CONFIG: `${root}/config.json` },
        ledgers: `${root}/ledgers`,
        host: hostOf({ backend: disk }),
      }),
    ],
    presets: [
      preset(link, async () => fake.link),
      preset(cli, async () => ({
        where: async (name: string) => name,
        feed: async () => {
          throw Error("Unexpected input");
        },
        exec: async () => {
          throw Error("Unexpected exec");
        },
        run: async (
          name: "claude" | "codex",
          args: readonly string[],
          env: Readonly<Record<string, string>>,
        ) => {
          status.asked.push([name, ...args].join(" "));
          await status.wait;
          const out = env.CLAUDE_CONFIG_DIR ? (status.custom ?? status[name]) : status[name];
          return { code: out.startsWith("Logged in") ? 0 : 1, out };
        },
      })),
      preset(accountLogin, async () => {
        status.remote++;
        await status.wait;
        return status.reply;
      }),
    ],
  }).ready;
  return {
    scope,
    clock,
    status,
    root,
    /** each call the daemon got: "<server> <method>" */
    calls,
    listed,
    /** each usage read: "<server> <agent id>", "undefined" for the whole list */
    asks,
    /** how many calls hang now */
    hung: () => hung.size,
    close: async () => {
      for (const release of hung) release();
      await scope.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const online = (serverId: string, label: string | null = serverId) => ({
  serverId,
  label,
  status: "online",
  enabled: true,
});

/** Home and two hosts: one Claude subscription on home and box A, and each other kind of login. */
function world(root: string): { home: Server; srv_a: Server; srv_none: Server } {
  return {
    home: {
      entries: [
        { provider: "claude", label: "Claude" },
        { provider: "idle", label: "Idle" },
        { provider: "kept", label: "Kept" },
        { provider: "spent", label: "Spent" },
      ],
      providers: {
        idle: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/idle" } },
        kept: { extends: "claude", env: { CLAUDE_CONFIG_DIR: `${root}/kept` } },
        spent: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/spent" } },
      },
      agents: [
        { id: "l1", provider: "claude", labels: { role: "lead", project: "demo", mission: "fix" } },
        { id: "c0", provider: "claude" },
        { id: "s1", provider: "spent" },
      ],
      reports: { l1: [report("acct-1.org-1", 10)], s1: [report("acct-3.org-1", 85)] },
    },
    srv_a: {
      entries: [
        { provider: "claude", label: "Claude on A" },
        { provider: "work", label: "Work" },
        { provider: "low", label: "Low" },
        { provider: "gone", label: "Gone" },
        { provider: "spare", label: "Spare" },
        { provider: "broken", label: "Broken" },
        { provider: "tok", label: "Token" },
        { provider: "off", label: "Off", enabled: false },
        { provider: "codex", label: "Codex key" },
      ],
      providers: {
        work: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/w" } },
        low: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/l" } },
        gone: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/g" } },
        spare: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/s" } },
        broken: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/b" } },
        tok: { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-1" } },
        off: { extends: "claude", enabled: false, env: { CLAUDE_CONFIG_DIR: "/o" } },
        codex: { env: { OPENAI_API_KEY: "key-test-1" } },
      },
      agents: [
        { id: "c1", provider: "claude" },
        { id: "c2", provider: "claude" },
        { id: "w1", provider: "work", labels: { role: "lead" } },
        { id: "low1", provider: "low" },
        { id: "g1", provider: "gone" },
        { id: "sp1", provider: "spare" },
        { id: "b1", provider: "broken" },
      ],
      reports: {
        c1: [report("acct-1.org-1", 30)],
        w1: [report("acct-2.org-1", 40)],
        low1: [report("acct-4.org-1", 78)],
        g1: [report("acct-5.org-1", 0, "expired")],
        // Paseo names a login it cannot ask by a hash of where it is kept
        sp1: [report("a".repeat(64), 10)],
        b1: "throw",
      },
    },
    srv_none: {
      entries: [{ provider: "claude" }],
      providers: {},
      agents: [],
      reports: {},
      nameless: true,
    },
  };
}

const named = (logins: readonly Login[], name: string) => logins.find((one) => one.name === name);

test("one Claude subscription on two servers is one row with two places; two logins on one server stay two rows", async () => {
  const made = await side(world, [
    online("srv_a", "Box A"),
    online("srv_none"),
    { ...online("srv_far"), status: "offline" },
  ]);
  try {
    const read = await made.scope.run(accountBook, { input: {} });
    expect(read.kind).toBe("read");

    const shared = read.logins.filter((one) =>
      one.places.some((place) => place.provider === "claude"),
    );
    expect(shared).toEqual([
      {
        key: `sub:${hex("claude:acct-1.org-1")}`,
        harness: "claude",
        kind: "subscription",
        name: "Claude",
        status: "ready",
        // the freshest read: both read at the same time, so the first place's
        room: {
          left: 90,
          resetsAt: "2026-12-21T15:00:00Z",
          source: "usage",
          at: "2026-12-21T11:00:00Z",
        },
        places: [
          {
            server: "home",
            serverName: "Home",
            provider: "claude",
            enabled: true,
            signedIn: true,
            signedAt: "2026-12-21T11:00:00Z",
            leads: 1,
            chats: 1,
          },
          {
            server: "srv_a",
            serverName: "Box A",
            provider: "claude",
            enabled: true,
            signedIn: true,
            signedAt: "2026-12-21T11:00:00Z",
            leads: 0,
            chats: 2,
          },
        ],
      },
    ]);
    expect(named(read.logins, "Work")?.key).toBe(`sub:${hex("claude:acct-2.org-1")}`);
    expect(named(read.logins, "Work")?.places.map((one) => one.leads)).toEqual([1]);

    // a login Mission cannot name is one row for each place
    expect(named(read.logins, "Spare")?.key).toBe("srv_a/spare");
    expect(named(read.logins, "Broken")?.key).toBe("srv_a/broken");
    expect(named(read.logins, "Idle")?.key).toBe("home/idle");

    // the server that does not say who it is shows none, and says why; the offline one is not read
    expect(read.servers).toEqual([
      { server: "home", name: "Home", note: "" },
      { server: "srv_a", name: "Box A", note: "" },
      { server: "srv_none", name: "srv_none", note: "Paseo did not say which server it is." },
    ]);
  } finally {
    await made.close();
  }
});

test("a token or a key is named by a hash of it, and no secret or account label reaches the answer", async () => {
  const made = await side(world, [online("srv_a", "Box A")]);
  try {
    const read = await made.scope.run(accountBook, { input: {} });
    expect(read.kind).toBe("read");

    expect(named(read.logins, "Token")).toMatchObject({
      key: `tok:${hex("tok-test-1")}`,
      kind: "token",
      status: "notchecked",
      room: { left: null, source: "none", at: "2026-12-21T12:00:00.000Z" },
    });
    // this server's profile keeps its token in its folder's settings.json
    expect(named(read.logins, "Kept")).toMatchObject({
      key: `tok:${hex("tok-test-2")}`,
      kind: "token",
    });
    expect(named(read.logins, "Codex key")).toMatchObject({
      key: `key:${hex("key-test-1")}`,
      kind: "apikey",
      harness: "codex",
      status: "ready",
    });

    const text = JSON.stringify(read);
    for (const secret of ["tok-test-1", "tok-test-2", "key-test-1", "Label-test-1", "acct-1"]) {
      expect(text).not.toContain(secret);
    }
  } finally {
    await made.close();
  }
});

test("each server row carries its account's last check: this server's from home, a host's by its serverId", async () => {
  const made = await side(world, [online("srv_a", "Box A")]);
  try {
    mkdirSync(`${made.root}/ledgers`, { recursive: true });
    writeFileSync(
      `${made.root}/ledgers/.account-probes.json`,
      JSON.stringify({
        home: {
          shown: [
            { id: "claude", host: "home", by: "usage", ok: true, why: "", at: 1 },
            { id: "spent", host: "home", by: "usage", ok: true, why: "", at: 1 },
          ],
        },
        srv_a: {
          shown: [
            { id: "work", host: "a", by: "heartbeat", ok: false, why: "Invalid API key", at: 2 },
          ],
        },
      }),
    );
    const read = await made.scope.run(accountBook, {
      input: {},
      tags: [daemonEnv({ APP_LEDGER_DIR: `${made.root}/ledgers` })],
    });
    if (read.kind !== "read") throw new Error("no read");

    const places = read.logins.flatMap((one) => one.places);
    const at = (server: string, provider: string) =>
      places.find((one) => one.server === server && one.provider === provider)?.check;
    // Only the custom id identifies one of the four Claude profiles here.
    expect(at("home", "claude")).toBeUndefined();
    expect(at("home", "spent")).toEqual({ ok: true, why: "", at: 1, by: "usage" });
    // the same profile id on a host has its own check, or none
    expect(at("srv_a", "claude")).toBeUndefined();
    expect(at("srv_a", "work")).toEqual({
      ok: false,
      why: "Invalid API key",
      at: 2,
      by: "heartbeat",
    });
  } finally {
    await made.close();
  }
});

test("each login has one word: ready, low, out, signed out, off, not checked", async () => {
  const made = await side(world, [online("srv_a", "Box A")]);
  try {
    const read = await made.scope.run(accountBook, { input: {} });
    expect(read.kind).toBe("read");

    const words = Object.fromEntries(read.logins.map((one) => [one.name, one.status]));
    expect(words).toEqual({
      Claude: "ready",
      Idle: "notchecked",
      Kept: "notchecked",
      // 15 left is out at the config's switchAt of 80
      Spent: "out",
      Work: "ready",
      // 22 left: under 25, not yet out
      Low: "low",
      Gone: "signedout",
      Spare: "ready",
      Broken: "notchecked",
      Token: "notchecked",
      Off: "off",
      "Codex key": "ready",
    });
    expect(named(read.logins, "Spent")?.room.left).toBe(15);
    expect(named(read.logins, "Gone")?.places.map((one) => one.signedIn)).toEqual([false]);
  } finally {
    await made.close();
  }
});

test("a host that does not answer in time shows none and says so; the other servers still show", async () => {
  const made = await side(() => {
    // no folder to read on any server: all but the slow host settle in the same tick
    const one = (agent: string): Server => ({
      entries: [{ provider: "claude", label: "Claude" }],
      providers: {},
      agents: [{ id: agent, provider: "claude" }],
      reports: { [agent]: [report("acct-1.org-1", 10)] },
    });
    return { home: one("l1"), srv_a: one("c1"), srv_slow: { ...one("x1"), hang: true } };
  }, [online("srv_a", "Box A"), online("srv_slow", null)]);
  try {
    // the slow host's wait starts before its first call; once that call hangs and the rest is done, its time runs out
    const reading = made.scope.run(accountBook, { input: {} });
    while (made.hung() === 0) await new Promise((tick) => setTimeout(tick, 10));
    await new Promise((tick) => setTimeout(tick, 10));
    made.clock.advance(5_000);
    const read = await reading;
    expect(read.kind).toBe("read");

    expect(read.servers).toEqual([
      { server: "home", name: "Home", note: "" },
      { server: "srv_a", name: "Box A", note: "" },
      { server: "srv_slow", name: "srv_slow", note: "no answer in 5 s" },
    ]);
    expect(read.logins.flatMap((one) => one.places.map((place) => place.server))).not.toContain(
      "srv_slow",
    );
    expect(named(read.logins, "Claude")?.places).toHaveLength(2);
  } finally {
    await made.close();
  }
});

test("a whole usage list that hangs has its own short wait: the server's logins still show, their room not known", async () => {
  const made = await side(
    () => ({
      home: {
        entries: [
          { provider: "claude", label: "Claude" },
          { provider: "idle", label: "Idle" },
        ],
        providers: { idle: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/idle" } } },
        agents: [{ id: "l1", provider: "claude" }],
        reports: { l1: [report("acct-1.org-1", 10)] },
        whole: "hang",
      },
    }),
    [],
  );
  try {
    const reading = made.scope.run(accountBook, { input: {} });
    while (made.hung() === 0) await new Promise((tick) => setTimeout(tick, 10));
    await new Promise((tick) => setTimeout(tick, 10));
    // the whole list's own wait (2 s) runs out well before the server's (5 s)
    made.clock.advance(2_000);
    const read = await reading;

    expect(read.servers).toEqual([{ server: "home", name: "Home", note: "" }]);
    expect(
      read.logins.map((one) => [
        one.name,
        one.room.left,
        one.places.map((place) => place.usage ?? "read"),
      ]),
    ).toEqual([
      ["Claude", 90, ["read"]],
      ["Idle", null, ["read"]],
    ]);
  } finally {
    await made.close();
  }
});

test("a tab reads the logins through the server, and says so when the connection is lost", async () => {
  const first = () => exits({ file: process.env.TINKER_EXITS });
  const live = await joined(fakeLink([]).link, { first, capsules: [] });

  // a tab whose server has gone: its call never reaches one
  const side = serverSide(fakeLink([]).link);
  const gone = await createScope({
    capsules: [first(), ...side.capsules, memory.server({ services: side.services })],
    presets: side.presets,
  }).ready;
  const lost = await createScope({
    capsules: [first(), memory.client({ peer: gone }), ...tabSide()],
  }).ready;
  await gone.close();

  try {
    const read = { kind: "read", home: "home", logins: [], servers: [], note: "" };
    expect(await live.run(readLogins, { input: {} })).toEqual(read);
    expect(live.resolve(loginBook)).toEqual(read);

    const failed = { kind: "failed", error: "Connection lost. Refresh to try again." };
    expect(await lost.run(readLogins, { input: {} })).toEqual(failed);
    expect(lost.resolve(loginBook)).toEqual(failed);
    const input = { project: "market", mission: "orders" };
    expect(await lost.run(readUses, { input })).toEqual({
      project: "market",
      missions: [],
      tools: [],
      unreachable: [],
      error: "Couldn’t read this mission.",
    });
  } finally {
    await live.close();
    await lost.close();
  }
});

test("a profile with no live agent keeps the key a live agent gave it, so it still merges; a new live key wins", async () => {
  const one = (agent: string, account: string): Server => ({
    entries: [{ provider: "claude", label: "Claude" }],
    providers: {},
    agents: agent ? [{ id: agent, provider: "claude" }] : [],
    reports: agent ? { [agent]: [report(account, 10)] } : {},
  });
  let servers: Record<string, Server> = {};
  const made = await side(() => {
    servers = { home: one("l1", "acct-1.org-1"), srv_a: one("c1", "acct-1.org-1") };
    return servers;
  }, [online("srv_a", "Box A")]);
  const file = `${made.root}/state/account-logins.json`;
  const read = () =>
    made.scope.run(accountBook, {
      input: {},
      tags: [daemonEnv({ APP_STATE_DIR: `${made.root}/state` })],
    });
  const keys = async () =>
    (await read()).logins.map((login) => [login.key, login.places.map((place) => place.server)]);
  const first = `sub:${hex("claude:acct-1.org-1")}`;

  try {
    expect(await keys()).toEqual([[first, ["home", "srv_a"]]]);

    // box A's agent is gone: its profile is still the same login
    servers.srv_a = one("", "");
    expect(await keys()).toEqual([[first, ["home", "srv_a"]]]);

    // a live agent on box A now signs in as another account: its key replaces the one kept
    servers.srv_a = one("c9", "acct-9.org-1");
    const next = `sub:${hex("claude:acct-9.org-1")}`;
    expect(await keys()).toEqual([
      [first, ["home"]],
      [next, ["srv_a"]],
    ]);

    const text = readFileSync(file, "utf8");
    expect(JSON.parse(text).seen).toEqual([
      { server: "home", provider: "claude", key: first, at: "2026-12-21T12:00:00.000Z", seq: 5 },
      { server: "srv_a", provider: "claude", key: next, at: "2026-12-21T12:00:00.000Z", seq: 6 },
    ]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    for (const secret of ["acct-", "org-", "Label-test-1", "tok-test"]) {
      expect(text).not.toContain(secret);
    }
  } finally {
    await made.close();
  }
});

test("a closed agent is not asked; a profile whose agent reads no report takes the whole list's only for its own login; a source Paseo does not give says so", async () => {
  const lt = (
    agents: Server["agents"],
    reports: Server["reports"],
    whole?: Server["whole"],
  ): Server => ({
    entries: [
      { provider: "claude", label: "Claude" },
      { provider: "longterm", label: "Long" },
    ],
    providers: { longterm: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/lt" } } },
    agents,
    reports,
    whole,
  });
  const servers: Record<string, Server> = {};
  servers.home = lt(
    [
      { id: "l1", provider: "claude" },
      { id: "t1", provider: "longterm" },
    ],
    { l1: [report("acct-1.org-1", 10)], t1: [report("acct-2.org-1", 10)] },
  );
  const made = await side(() => servers, []);
  const read = () =>
    made.scope.run(accountBook, {
      input: {},
      tags: [daemonEnv({ APP_STATE_DIR: `${made.root}/state` })],
    });
  const seen = async () =>
    (await read()).logins.map((login) => [
      login.key,
      login.status,
      login.room.left,
      login.places.map((place) => place.usage ?? "read"),
    ]);
  const one = `sub:${hex("claude:acct-1.org-1")}`;
  const two = `sub:${hex("claude:acct-2.org-1")}`;

  try {
    // live agents name both logins; the whole list is not asked
    expect(await seen()).toEqual([
      [one, "ready", 90, ["read"]],
      [two, "ready", 90, ["read"]],
    ]);
    expect(made.asks).toEqual(["home l1", "home t1"]);

    // l1 is closed (Paseo forgets it) and t1 reads none: the whole list holds only login one's report, so the
    // long-term profile keeps its own key, its room not known; it never shows login one's room
    servers.home = lt(
      [
        { id: "l1", provider: "claude", status: "closed" },
        { id: "t1", provider: "longterm", status: "idle" },
      ],
      { l1: "throw", t1: [] },
      [report("acct-1.org-1", 20)],
    );
    made.asks.length = 0;
    const { agents: agentsNow, reports: reportsNow } = servers.home;
    expect(await seen()).toEqual([
      [one, "ready", 80, ["read"]],
      [two, "ready", null, ["read"]],
    ]);
    // the closed agent is not asked; the whole list is read once for the server
    expect(made.asks.toSorted()).toEqual(["home t1", "home undefined"]);

    // the whole list now has login two's report too: the long-term profile reads its own
    servers.home = lt(agentsNow, reportsNow, [
      report("acct-2.org-1", 50),
      report("acct-1.org-1", 20),
    ]);
    expect(await seen()).toEqual([
      [one, "ready", 80, ["read"]],
      [two, "ready", 50, ["read"]],
    ]);

    // Paseo gives no Claude usage here at all: each place says so
    servers.home = lt(agentsNow, reportsNow, []);
    expect(await seen()).toEqual([
      [one, "ready", null, ["none"]],
      [two, "ready", null, ["none"]],
    ]);

    // a whole list that fails proves nothing: not "none"
    servers.home = lt(agentsNow, reportsNow, "throw");
    expect(await seen()).toEqual([
      [one, "ready", null, ["read"]],
      [two, "ready", null, ["read"]],
    ]);
  } finally {
    await made.close();
  }
});

test("a Codex key kept in CODEX_HOME is its login; a report that proves nothing leaves sign-in unknown; remaining % counts; agents are read once", async () => {
  const entry = (status: string, extra: object = {}) => ({
    id: "claude:acct-7.org-1",
    fetchedAt: "2026-12-21T11:00:00Z",
    sourceId: "claude",
    report: { status, ...extra },
  });
  const made = await side((root) => {
    // two Codex profiles that signed in with the same key through Mission (codex login --with-api-key)
    for (const folder of ["cx1", "cx2"]) {
      mkdirSync(`${root}/${folder}`);
      writeFileSync(
        `${root}/${folder}/auth.json`,
        JSON.stringify({ OPENAI_API_KEY: "key-test-2" }),
      );
    }
    return {
      home: {
        entries: [
          { provider: "cx1", label: "Codex one" },
          { provider: "cx2", label: "Codex two" },
          { provider: "err", label: "Failed fetch" },
          { provider: "wait", label: "Not fetched" },
          { provider: "full", label: "Full" },
        ],
        providers: {
          cx1: { extends: "codex", env: { CODEX_HOME: `${root}/cx1` } },
          cx2: { extends: "codex", env: { CODEX_HOME: `${root}/cx2` } },
          err: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/e" } },
          wait: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/n" } },
          full: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/f" } },
        },
        agents: [
          { id: "e1", provider: "err" },
          { id: "n1", provider: "wait" },
          { id: "f1", provider: "full", labels: { role: "lead" } },
        ],
        reports: {
          e1: [entry("error", { error: "network down" })],
          n1: [{ ...entry("not_fetched"), id: "claude:acct-8.org-1" }],
          f1: [
            {
              ...entry("available"),
              id: "claude:acct-6.org-1",
              report: {
                status: "available",
                windows: [
                  {
                    id: "weekly",
                    label: "Weekly",
                    remainingPct: 0,
                    resetsAt: "2026-12-25T00:00:00Z",
                  },
                ],
              },
            },
          ],
        },
      },
    };
  }, []);
  try {
    const read = await made.scope.run(accountBook, { input: {} });
    expect(read.kind).toBe("read");

    expect(named(read.logins, "Codex one")).toMatchObject({
      key: `key:${hex("key-test-2")}`,
      kind: "apikey",
      places: [{ provider: "cx1" }, { provider: "cx2" }],
    });
    expect(named(read.logins, "Codex two")).toBeUndefined();
    expect(JSON.stringify(read)).not.toContain("key-test-2");

    expect(named(read.logins, "Failed fetch")?.places.map((one) => one.signedIn)).toEqual([null]);
    expect(named(read.logins, "Not fetched")?.places.map((one) => one.signedIn)).toEqual([null]);

    // a window that says only "0 % remaining" leaves 0 room: out
    expect(named(read.logins, "Full")).toMatchObject({
      status: "out",
      room: { left: 0, resetsAt: "2026-12-25T00:00:00Z", source: "usage" },
      places: [{ signedIn: true, leads: 1, chats: 0 }],
    });

    // one read of the agents gives the leads, the chats and the agents to ask Paseo about
    expect(made.calls.filter((one) => one === "home fetchAgents")).toHaveLength(1);
  } finally {
    await made.close();
  }
});

/** The old agent still reports Bea on both servers. Ann now owns the profile here. */
async function handedOver(quiet = false) {
  const live = (): Server => ({
    entries: [{ provider: "claude", label: "Claude" }],
    providers: {},
    agents: [{ id: "a", provider: "claude" }],
    reports: { a: [{ ...report("acct-1.org-1", 10), account: { label: "bea@example.com" } }] },
  });
  const away = live();
  const made = await side(
    (root) => {
      writeFileSync(
        root + "/.claude.json",
        JSON.stringify({ oauthAccount: { emailAddress: "ann@example.com" } }),
      );
      return { home: live(), srv_a: away };
    },
    [online("srv_a", "Box A")],
    true,
  );
  onTestFinished(made.close);

  if (quiet) {
    // The linked profile keeps its last management key even after the agent is closed.
    await made.scope.run(accountBook, { input: { management: true } });
    away.agents = [];
  }

  const list = await made.scope.run(accountBook, { input: {} });
  const managed = await made.scope.run(accountBook, { input: { management: true } });
  expect(managed.logins).toHaveLength(1);
  expect(managed.logins[0]?.places.map((one) => one.server)).toEqual(["home", "srv_a"]);

  const rows = made.scope.resolve(accountRows);
  return { rows, list, logins: managed.logins };
}

test("a handover splits a single management key into two pages with only their own places", async () => {
  const { rows, list, logins } = await handedOver();
  expect(list.logins.map((one) => one.name)).toEqual(["ann@example.com", "bea@example.com"]);
  for (const row of list.logins) {
    const { members, combined } = rows.membersOf(logins, row.key, row);
    expect(combined).toBe(true);
    expect(members.flatMap((one) => one.places.map((place) => place.server))).toEqual([
      row.places[0]!.server,
    ]);
  }
  expect(rows.others(logins, list)).toEqual([]);
});

test("after a handover More opens the quiet place missing from the new owner's page", async () => {
  const { rows, list, logins } = await handedOver(true);
  expect(list.logins.map((one) => one.name)).toEqual(["ann@example.com"]);
  const others = rows.others(logins, list);
  expect(others).toHaveLength(1);
  expect(others[0]?.places.map((one) => one.server)).toEqual(["srv_a"]);

  const { members: opened, combined } = rows.membersOf(logins, others[0]!.key);
  expect(combined).toBe(true);
  expect(opened.flatMap((one) => one.places.map((place) => place.server))).toEqual(["srv_a"]);
});

test("with APP_ONE_PLACE on, account reads keep the logins seen exactly as with it off, and ask Paseo nothing more", async () => {
  // home's subscription is signed in as the local email (same), or its live agent reads another account (handed)
  const build =
    (label: string) =>
    (root: string): Record<string, Server> => {
      writeFileSync(
        root + "/.claude.json",
        JSON.stringify({ oauthAccount: { emailAddress: "ann@example.com" } }),
      );
      const live = (agent: string): Server => ({
        entries: [
          { provider: "claude", label: "Claude" },
          { provider: "kept", label: "Kept" },
        ],
        providers: { kept: { extends: "claude", env: { CLAUDE_CONFIG_DIR: root + "/kept" } } },
        agents: [{ id: agent, provider: "claude" }],
        reports: { [agent]: [{ ...report("acct-1.org-1", 10), account: { label } }] },
      });
      return { home: live("l1"), srv_a: live("c1") };
    };
  const run = async (label: string, on: boolean) => {
    const made = await side(build(label), [online("srv_a", "Box A")]);
    const env = {
      ...(on ? { APP_ONE_PLACE: "1" } : {}),
      APP_STATE_DIR: made.root + "/state",
      HOME: made.root,
    };
    const read = (input: { management?: boolean }) =>
      made.scope.run(accountBook, { input, tags: [daemonEnv(env)] });
    const seen = () =>
      JSON.parse(readFileSync(made.root + "/state/account-logins.json", "utf8")).seen;
    try {
      const overview = await read({});
      const first = seen();
      await read({ management: true });
      const managed = seen();
      return { first, managed, note: overview.note, asks: [...made.asks], calls: [...made.calls] };
    } finally {
      await made.close();
    }
  };

  for (const label of ["ann@example.com", "bea@example.com"]) {
    const off = await run(label, false);
    const on = await run(label, true);

    expect(off.first.length).toBe(3);
    expect(on.first).toEqual(off.first);
    expect(on.managed).toEqual(off.managed);
    expect(on.note).toBe(off.note);
    // the same email: the history costs no read the switch-off book does not make
    if (label === "ann@example.com") {
      expect(on.asks).toEqual(off.asks);
      expect(on.calls).toEqual(off.calls);
    }
  }
});

test("keeping the logins seen is best-effort, one write at a time, and forgets a key once the profile signs in another way", async () => {
  const one = (agent: string, env: Record<string, string> = {}): Server => ({
    entries: [{ provider: "claude", label: "Claude" }],
    providers: { claude: { env } },
    agents: agent ? [{ id: agent, provider: "claude" }] : [],
    reports: agent ? { [agent]: [report("acct-1.org-1", 10)] } : {},
  });
  let servers: Record<string, Server> = {};
  const made = await side(() => {
    servers = { home: one("l1"), srv_a: one("c1") };
    return servers;
  }, [online("srv_a", "Box A")]);
  const dir = `${made.root}/state`;
  const file = `${dir}/account-logins.json`;
  const read = (state = dir) =>
    made.scope.run(accountBook, { input: {}, tags: [daemonEnv({ APP_STATE_DIR: state })] });
  const kept = () =>
    JSON.parse(readFileSync(file, "utf8"))
      .seen.flatMap((seen: { server: string; key: string }) =>
        seen.key.startsWith("sub:") ? [seen.server] : [],
      )
      .sort();
  const tokens = () =>
    JSON.parse(readFileSync(file, "utf8")).seen.flatMap((seen: { server: string; key: string }) =>
      seen.key.startsWith("tok:") ? [seen.server] : [],
    );

  try {
    // a folder that cannot be made (a file is in its way): the logins still show, with why they were not kept
    writeFileSync(`${made.root}/blocked`, "");
    const blocked = await read(`${made.root}/blocked/state`);
    expect(blocked.logins.map((login) => login.places.length)).toEqual([2]);
    expect(blocked.note).toMatch(/^Could not read the logins seen, so they stay as they were: /);

    // two reads at once: both keys are kept, and no temp file is left
    expect((await Promise.all([read(), read()])).map((book) => book.note)).toEqual(["", ""]);
    expect(kept()).toEqual(["home", "srv_a"]);
    const at = "2026-12-21T12:00:00.000Z";
    const key = (server: string) => ({
      server,
      provider: "p",
      key: "sub:aaaaaaaaaaaa",
      at,
      seq: 0,
    });
    const writes = ["x1", "x2", "x3"].map((server) =>
      made.scope.run(seenWrite, { input: { path: file, now: [key(server)] } }),
    );
    expect(await Promise.all(writes)).toEqual(["", "", ""]);
    expect(kept()).toEqual(["home", "srv_a", "x1", "x2", "x3"]);
    expect(readdirSync(dir).sort()).toEqual(["account-book.json", "account-logins.json"]);

    // box A's profile signs in with a token now: its old key goes, so it does not come back when the token does; the
    // token's fingerprint is kept in its place, for the token guard while box A is offline
    servers.srv_a = one("", { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-3" });
    expect((await read()).note).toBe("");
    expect(kept()).toEqual(["home", "x1", "x2", "x3"]);
    expect(tokens()).toEqual(["srv_a"]);
    servers.srv_a = one("");
    const after = await read();
    expect(after.logins.map((login) => login.key)).toEqual([
      `sub:${hex("claude:acct-1.org-1")}`,
      "srv_a/claude",
    ]);
  } finally {
    await made.close();
  }
});

test("a file that is there but does not read is never replaced; a failed write leaves no temp file; an older read never undoes a newer one", async () => {
  const root = mkdtempSync(`${tmpdir()}/seen-`);
  const file = `${root}/account-logins.json`;
  const odd = { unread: false, unwritten: false };
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS })],
    presets: [
      preset(fsModule, async () => ({
        ...fsp,
        readFile: async (...args: unknown[]) => {
          if (odd.unread) throw new Error("EACCES (test)");
          return Reflect.apply(fsp.readFile, fsp, args);
        },
        // a full disk: part of the file is written, then the write fails
        writeFile: async (...args: unknown[]) => {
          if (!odd.unwritten) return Reflect.apply(fsp.writeFile, fsp, args);
          await fsp.writeFile(String(args[0]), '{"se');
          throw new Error("ENOSPC (test)");
        },
      })),
    ],
  }).ready;
  const seen = (key: string, at: string, seq = 0) => ({
    server: "s1",
    provider: "p",
    key,
    at,
    seq,
  });
  const keep = (...now: ReturnType<typeof seen>[]) =>
    scope.run(seenWrite, { input: { path: file, now } });
  const kept = () => JSON.parse(readFileSync(file, "utf8")).seen;

  try {
    const a = "sub:aaaaaaaaaaaa";
    expect(await keep(seen(a, "2026-12-21T10:00:00.000Z"))).toBe("");

    // the file is there but cannot be read: it stays as it was, and the note says why
    odd.unread = true;
    expect(await keep(seen("sub:bbbbbbbbbbbb", "2026-12-21T11:00:00.000Z"))).toBe(
      "Could not read the logins seen, so they stay as they were: EACCES (test)",
    );
    expect(kept()).toEqual([seen(a, "2026-12-21T10:00:00.000Z")]);
    odd.unread = false;

    // the write fails half way: the first error is the note, the temp file is gone, the file is as it was
    odd.unwritten = true;
    expect(await keep(seen("sub:bbbbbbbbbbbb", "2026-12-21T11:00:00.000Z"))).toBe(
      "Could not keep the logins seen: ENOSPC (test)",
    );
    expect(readdirSync(root)).toEqual(["account-logins.json"]);
    expect(kept()).toEqual([seen(a, "2026-12-21T10:00:00.000Z")]);
    odd.unwritten = false;

    // a newer read saw the profile sign in another way; an older read that ends after it does not bring the key back
    expect(await keep(seen("", "2026-12-21T12:00:00.000Z"))).toBe("");
    expect(await keep(seen(a, "2026-12-21T11:30:00.000Z"))).toBe("");
    expect(kept()).toEqual([seen("", "2026-12-21T12:00:00.000Z")]);

    // two reads in the same millisecond end in reverse order: the later read (higher seq) still wins
    const same = "2026-12-21T13:00:00.000Z";
    expect(await keep(seen(a, same, 8))).toBe("");
    expect(await keep(seen("", same, 7))).toBe("");
    expect(kept()).toEqual([seen(a, same, 8)]);

    // the same login read again keeps its newer seq: a read between the two that ends last does not win
    const tie = "2026-12-21T14:00:00.000Z";
    expect(await keep(seen(a, tie, 1))).toBe("");
    expect(await keep(seen(a, tie, 3))).toBe("");
    expect(await keep(seen("", tie, 2))).toBe("");
    expect(kept()).toEqual([seen(a, tie, 3)]);
  } finally {
    await scope.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a login read that ends after a newer one is not kept: the newest read wins", async () => {
  const first = () => exits({ file: process.env.TINKER_EXITS });
  const live = await joined(fakeLink([]).link, { first, capsules: [] });
  const old: LoginBook = { kind: "read", home: "home", logins: [], servers: [], note: "old" };
  const fresh: LoginBook = { kind: "read", home: "home", logins: [], servers: [], note: "" };

  let release: () => void = () => undefined;
  try {
    loginsNow.reads = 0;
    loginsNow.book = old;
    loginsNow.wait = () => new Promise<void>((done) => (release = () => done()));
    const late = live.run(readLogins, { input: {} });
    while (loginsNow.reads === 0) await new Promise((tick) => setTimeout(tick, 5));

    loginsNow.book = fresh;
    loginsNow.wait = async () => undefined;
    expect(await live.run(readLogins, { input: {} })).toEqual(fresh);
    release();
    // the late one still answers its caller, but the book keeps the newer read
    expect(await late).toEqual(old);
    expect(live.resolve(loginBook)).toEqual(fresh);
  } finally {
    loginsNow.wait = async () => undefined;
    loginsNow.reads = 0;
    await live.close();
  }
});

test("a login read whose keeping fails does not leave the menu waiting", async () => {
  const first = () => exits({ file: process.env.TINKER_EXITS });
  const breaks = { now: true };
  const breaker = capsule({
    label: "test.keep.breaks",
    govern: { keep: keepLogins },
    hooks: {
      run: (event) => {
        if (breaks.now && isEventFor(event, keepLogins)) throw new Error("cannot keep");
        return event.next();
      },
    },
  });
  const live = await joined(fakeLink([]).link, { first, capsules: [breaker] });
  const book: LoginBook = { kind: "read", home: "home", logins: [], servers: [], note: "kept" };

  try {
    loginsNow.book = book;
    await expect(live.run(readLogins, { input: {} })).rejects.toThrow("cannot keep");
    expect(live.resolve(loginsWait)).toBe("none");

    breaks.now = false;
    expect(await live.run(readLogins, { input: {} })).toEqual(book);
    expect(live.resolve(loginBook)).toEqual(book);
  } finally {
    loginsNow.reads = 0;
    await live.close();
  }
});

test("opening the overview can neither cancel nor replace an in-flight management read", async () => {
  const first = () => exits({ file: process.env.TINKER_EXITS });
  const live = await joined(fakeLink([]).link, { first, capsules: [] });
  const setup: LoginBook = { kind: "read", home: "home", logins: [], servers: [], note: "setup" };
  const overview: LoginBook = { ...setup, note: "overview" };
  const waiting = Promise.withResolvers<void>();

  try {
    loginsNow.reads = 0;
    loginsNow.book = setup;
    loginsNow.wait = () => waiting.promise;
    const pending = live.run(readLogins, { input: {} });
    while (loginsNow.reads === 0) await new Promise((tick) => setTimeout(tick, 5));

    loginsNow.wait = async () => undefined;
    loginsNow.book = overview;
    expect(await live.run(readLogins, { input: { overview: true } })).toEqual(overview);

    waiting.resolve();
    await pending;
    expect(live.resolve(loginBook)).toEqual(setup);
  } finally {
    waiting.resolve();
    loginsNow.wait = async () => undefined;
    loginsNow.reads = 0;
    await live.close();
  }
});

test("one refresh reads the logins once: a profile read reads them, a fresh one reads them alone", async () => {
  const first = () => exits({ file: process.env.TINKER_EXITS });
  const answers: Record<string, unknown> = {
    getProvidersSnapshot: { entries: [] },
    getDaemonConfig: { config: {} },
    listProviderUsage: { providers: [] },
    listHosts: { hosts: [] },
    getLastServerInfoMessage: { serverId: "home" },
    fetchAgents: { entries: [], pageInfo: { nextCursor: null } },
  };
  const fake = fakeLink([], false, { call: async (method) => answers[method] ?? null });
  const live = await joined(fake.link, { first, capsules: [] });
  loginsNow.book = { kind: "read", home: "home", logins: [], servers: [], note: "" };
  loginsNow.reads = 0;

  try {
    // two reads at once (the tab shows while a page warms it): the second joins the first
    const both = await Promise.all([
      live.run(readProfiles, { input: { automatic: true } }),
      live.run(readProfiles, { input: { automatic: true } }),
    ]);
    expect(both).toEqual([
      { kind: "read", count: 0 },
      { kind: "read", count: 0 },
    ]);
    expect(loginsNow.reads).toBe(1);

    // the profiles are fresh: the tab shows again and reads the logins alone, once
    expect(await live.run(readProfiles, { input: { automatic: true } })).toEqual({
      kind: "read",
      count: 0,
    });
    expect(loginsNow.reads).toBe(2);
  } finally {
    loginsNow.reads = 0;
    await live.close();
  }
});

test("a short answer is asked for again while the profiles still read; a read that runs is not asked twice", async () => {
  const first = () => exits({ file: process.env.TINKER_EXITS });
  const slow = Promise.withResolvers<void>();
  const answers: Record<string, unknown> = {
    getDaemonConfig: { config: {} },
    listProviderUsage: { providers: [] },
    listHosts: { hosts: [] },
    getLastServerInfoMessage: { serverId: "home" },
    fetchAgents: { entries: [], pageInfo: { nextCursor: null } },
  };
  const call = async (method: string) => {
    if (method !== "getProvidersSnapshot") return answers[method] ?? null;
    await slow.promise;
    return { entries: [] };
  };
  const live = await joined(fakeLink([], false, { call }).link, { first, capsules: [] });

  const book: LoginBook = { kind: "read", home: "home", logins: [], servers: [], note: "" };
  // one server did not answer in time: its logins are not in this one
  const short = { ...book, servers: [{ server: "lab", name: "Lab", note: "no answer in 5 s" }] };
  const ask = () => live.run(readProfiles, { input: { automatic: true } });
  const kept = () => live.resolve(loginBook);
  let release: () => void = () => undefined;
  loginsNow.book = short;
  loginsNow.reads = 0;

  try {
    const one = ask();
    await expect.poll(kept).toEqual(short);
    // the profiles still read: the next ask joins them, and reads the logins that were not there
    loginsNow.book = book;
    const two = ask();
    await expect.poll(kept).toEqual(book);
    expect(loginsNow.reads).toBe(2);

    // the logins are all there: another ask reads nothing
    const three = ask();
    slow.resolve();
    await Promise.all([one, two, three]);
    expect(loginsNow.reads).toBe(2);

    // the profiles are fresh, two asks quickly after each other: the second leaves the first one's read alone
    loginsNow.wait = () => new Promise<void>((done) => (release = done));
    const both = [ask(), ask()];
    await expect.poll(() => loginsNow.reads).toBe(3);
    release();
    await Promise.all(both);
    expect(loginsNow.reads).toBe(3);
  } finally {
    slow.resolve();
    release();
    loginsNow.wait = async () => undefined;
    loginsNow.reads = 0;
    await live.close();
  }
});

const studioKey = "tok:" + hex("tok-test-2");

function sample(root: string, state: string): Record<string, Server> {
  const email = "ann@example.com";
  const old = state === "old";
  const shared = state === "shared";
  const readAt = old ? "2026-12-19T12:00:00Z" : "2026-12-21T11:48:00Z";
  const observed = {
    ...report("personal", 37),
    account: { label: email },
    fetchedAt: "2026-12-21T11:59:00Z",
    report: {
      status: "available",
      observedAt: readAt,
      windows: [
        { remainingPct: 63, resetsAt: old ? "2026-12-19T16:00:00Z" : "2026-12-21T16:00:00Z" },
        { usedPct: 12, resetsAt: "2026-12-25T13:00:00Z" },
      ],
    },
  };
  mkdirSync(root + "/.codex");
  const claim = Buffer.from(JSON.stringify({ email })).toString("base64url");
  writeFileSync(
    root + "/.codex/auth.json",
    JSON.stringify({ tokens: { id_token: "fake." + claim + ".fixture" } }),
  );
  writeFileSync(root + "/.claude.json", JSON.stringify({ oauthAccount: { emailAddress: email } }));

  const code = {
    ...observed,
    sourceId: "codex",
    id: "codex:personal",
    report: { status: "available", windows: [{ usedPct: 53 }] },
  };
  const home: Server = {
    entries: [
      { provider: "claude" },
      { provider: "codex" },
      { provider: "kept", label: "Studio" },
      { provider: "empty", label: "Empty" },
    ],
    providers: {
      kept: { extends: "claude", env: { CLAUDE_CONFIG_DIR: root + "/kept" } },
      empty: { extends: "claude" },
    },
    agents: [],
    reports: {},
    whole: [observed, code],
  };

  const refused = { failed: 403, revoked: 401, first: 403 }[state];
  const failure = refused
    ? { why: "request failed: status " + refused, at: "2026-12-21T11:59:00Z" }
    : null;
  const at = old ? readAt : "2026-12-21T11:52:00Z";
  const windows = [
    { id: "week", status: "ok", usedPct: 7, resetsAt: "" },
    { id: "day", status: "ok", usedPct: 19, resetsAt: old ? "2026-12-20T10:00:00Z" : "" },
  ];
  if (state !== "unknown") {
    writeFileSync(
      root + "/account-probes.json",
      JSON.stringify({
        // "first": its first probe was refused, so it never gave a number
        probes: [
          {
            key: studioKey,
            at,
            windows: windows.filter(() => state !== "first"),
            failed: failure,
          },
        ],
      }),
    );
  }

  if (shared) {
    home.entries.push({ provider: "extra" });
    home.providers.extra = { extends: "claude", env: { CLAUDE_CONFIG_DIR: root } };
  }
  const host: Server = {
    entries: [{ provider: "claude" }, { provider: "other", label: "Remote" }],
    providers: { other: { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-2" } } },
    agents: [{ id: "lead", provider: "claude" }],
    reports: { lead: [{ ...report("a".repeat(64), 72), account: { label: "ANN@example.com" } }] },
  };
  return { home, host };
}

for (const state of ["normal", "old", "unknown", "shared", "failed"]) {
  test("read-only sign-ins and room on the list — " + state, async () => {
    const made = await side(
      (root) => sample(root, state),
      state === "shared" ? [online("host")] : [],
      true,
    );
    try {
      const read = await made.scope.run(accountBook, { input: {} });
      expect(read.logins.map((one) => one.name)).toEqual([
        "ann@example.com",
        "ann@example.com",
        "Studio",
      ]);
      expect(JSON.stringify(read)).not.toMatch(/tok-test|fake\.|Empty|personal|id_token/);
      // the logins seen are kept as with the switch off, and hold no email, label or secret
      expect(readFileSync(made.root + "/account-logins.json", "utf8")).not.toMatch(
        /@example|ann|tok-test|personal|Label-test|Studio/i,
      );

      expect(read.logins).toMatchObject([
        {
          room: { left: 63, at: state === "old" ? "2026-12-19T12:00:00Z" : "2026-12-21T11:48:00Z" },
        },
        { room: { left: 47 } },
        { room: { left: state === "unknown" ? null : 81 } },
      ]);
      expect(read.logins.map((one) => one.places.length)).toEqual(
        state === "shared" ? [3, 1, 2] : [1, 1, 1],
      );
      expect(Boolean(read.logins[2]?.room.failed)).toBe(state === "failed");

      expect(
        made.calls.every((call) =>
          / (listHosts|getLastServerInfoMessage|getProvidersSnapshot|getDaemonConfig|fetchAgents|listUsageReports)$/.test(
            call,
          ),
        ),
      ).toBe(true);
    } finally {
      await made.close();
    }
  });
}

// what Claude Code says when the plan ended (the repo's test/fixtures/claude-login-words.txt)
const ended =
  "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)";

/** The token "Studio" (last probe 11:59: refused with 403, last number 81 from 11:52) and Ann's subscription, each with its last heartbeat. */
async function beaten(
  state: string,
  checks: { id: string; ok: boolean; why: string; at: string; by?: string }[],
  replacement?: { at: string; provider?: string; server?: string; key?: string },
) {
  const labels = { project: "market", mission: "orders", role: "lead" };
  const build = (root: string) => {
    const made = sample(root, state);
    made.home?.agents.push({ id: "lead", provider: "kept", labels });
    return made;
  };
  const made = await side(build, [], true);
  try {
    mkdirSync(`${made.root}/ledgers`, { recursive: true });
    const shown = checks.map((one) => ({ by: "heartbeat", ...one, at: Date.parse(one.at) }));
    writeFileSync(`${made.root}/ledgers/.account-probes.json`, JSON.stringify({ home: { shown } }));

    if (replacement) {
      const { at, server = "home", provider = "kept", key = studioKey } = replacement;
      const seen = [{ server, provider, key, at, seq: 0, set: { key, at } }];
      writeFileSync(made.root + "/account-logins.json", JSON.stringify({ seen }));
    }

    const env = { APP_ONE_PLACE: "1", APP_STATE_DIR: made.root, HOME: made.root };
    const tags = [daemonEnv({ ...env, APP_LEDGER_DIR: `${made.root}/ledgers` })];
    const list = await made.scope.run(accountBook, { input: {}, tags });
    const pages = await made.scope.run(accountBook, { input: { management: true }, tags });
    const uses = await made.scope.run(missionUses, { input: { project: "market" }, tags });
    return { list, pages, lead: uses.missions[0]?.agents[0] };
  } finally {
    await made.close();
  }
}

test("a heartbeat that says the plan ended: the login says so, with no number and no room for work, in the list and on its page", async () => {
  const { list, pages, lead } = await beaten("failed", [
    { id: "kept", ok: false, why: ended, at: "2026-12-21T11:57:00Z" },
    { id: "claude", ok: false, why: ended, at: "2026-12-21T11:58:00Z" },
  ]);
  for (const one of [list.logins[2]!, list.logins[0]!, named(pages.logins, "Studio")!]) {
    expect(one.status).toBe("unpaid");
    expect(one.room).toMatchObject({ left: null, failed: { why: "Plan ended or unpaid" } });
    expect(one.room.windows).toBeUndefined();
  }
  expect(list.logins[2]?.room.failed?.at).toBe("2026-12-21T11:57:00.000Z");
  // the mission whose lead works on it says it too
  expect(lead).toMatchObject({ login: "Studio", room: { left: null, failed: true, unpaid: true } });
});

test("only its own words say that a plan ended, and what is newer ends it", async () => {
  const why = "request failed: status 403";
  const beat = (ok: boolean, at: string, said = ended) => ({
    id: "kept",
    ok,
    why: ok ? "" : said,
    at: `2026-12-21T${at}:00Z`,
  });
  const cases = [
    // a 403 with other words, or with none, asks for a sign-in as before
    ["other words", "failed", [beat(false, "11:58", "Invalid API key")], why],
    ["no heartbeat", "failed", [], why],
    ["a usage read's words", "failed", [{ ...beat(false, "11:58"), by: "usage" }], why],
    // the token was refused as such after the heartbeat
    ["a newer 401", "revoked", [beat(false, "11:58")], "request failed: status 401"],
    ["an older 401", "revoked", [beat(false, "12:00")], "Plan ended or unpaid"],
    // a number read after the heartbeat: it was paid
    ["a newer probe", "normal", [beat(false, "11:50")], undefined],
    ["an older probe", "normal", [beat(false, "11:55")], "Plan ended or unpaid"],
    // a good heartbeat after the refused probe ends the refusal, though the next probe is a day off
    ["a newer good heartbeat", "failed", [beat(true, "12:00")], undefined],
    ["an older good heartbeat", "failed", [beat(true, "11:58")], why],
  ] as const;
  for (const [name, state, checks, failed] of cases) {
    const { list, pages } = await beaten(state, [...checks]);
    for (const one of [list.logins[2], named(pages.logins, "Studio")]) {
      expect([name, one?.room.failed?.why]).toEqual([name, failed]);
      expect([name, one?.room.left === null]).toEqual([name, failed === "Plan ended or unpaid"]);
    }
  }
});

test("a token that no probe has read yet does not take the ended plan of the profile's last heartbeat", async () => {
  const checks = [
    { id: "kept", ok: false, why: ended, at: "2026-12-21T11:58:00Z" },
    { id: "claude", ok: false, why: ended, at: "2026-12-21T11:58:00Z" },
  ];
  const { list, pages, lead } = await beaten("unknown", checks);
  for (const one of [list.logins[2], named(pages.logins, "Studio")]) {
    expect(one).toMatchObject({ kind: "token", status: "notchecked", room: { source: "none" } });
    expect(one?.room.failed).toBeUndefined();
    expect(one?.places[0]?.check).toBeUndefined();
  }
  expect(lead?.room).not.toMatchObject({ unpaid: true });

  // a subscription there still says it, and so does a token whose first probe was refused
  expect(list.logins[0]?.status).toBe("unpaid");
  const first = await beaten("first", checks);
  expect(first.list.logins[2]).toMatchObject({
    status: "unpaid",
    room: { left: null, failed: { why: "Plan ended or unpaid" } },
  });
});

for (const [state, time, unpaid] of [
  ["first", "11:56", false],
  ["unknown", "11:58", true],
  ["unknown", "11:57", true],
] as const) {
  test(
    "a replacement at 11:57 dates the ended plan at " + time + " with probe " + state,
    async () => {
      const beat = { id: "kept", ok: false, why: ended, at: "2026-12-21T" + time + ":00Z" };
      const { list, pages, lead } = await beaten(state, [beat], { at: "2026-12-21T11:57:00Z" });
      const logins = [list.logins[2], named(pages.logins, "Studio")];
      const why = unpaid ? "Plan ended or unpaid" : "request failed: status 403";
      const word = unpaid ? ended : undefined;

      expect(logins.map((login) => login?.status === "unpaid")).toEqual([unpaid, unpaid]);
      expect(logins.map((login) => login?.places[0]?.check?.why)).toEqual([word, word]);
      expect(logins.map((login) => login?.room.failed?.why)).toEqual([why, why]);
      expect(Boolean(lead?.room?.unpaid)).toBe(unpaid);
    },
  );
}

test("a replacement of another profile, server or token leaves the first-probe rule alone", async () => {
  const beat = { id: "kept", ok: false, why: ended, at: "2026-12-21T11:58:00Z" };
  for (const other of [
    { provider: "other" },
    { server: "other" },
    { key: "tok:" + hex("other") },
  ]) {
    const { list } = await beaten("unknown", [beat], { at: "2026-12-21T11:57:00Z", ...other });
    expect(list.logins[2]?.status).toBe("notchecked");
  }
});

test("a login says each limit Paseo or a probe gave, with its reset, and which one its number is of", async () => {
  const session = {
    id: "five_hour",
    label: "Session",
    usedPct: 50,
    resetsAt: "2026-12-21T15:00:00Z",
  };
  const week = { id: "weekly", label: "Weekly", usedPct: 28, resetsAt: "2026-12-24T12:00:00Z" };
  const model = { ...week, id: "weekly_model_opus", label: "Weekly · Opus", usedPct: 61 };
  const made = await side(
    (root) => {
      const { home, host } = sample(root, "normal");
      if (!home || !host) throw Error("incomplete fixture");
      const claude = report("personal", 0);
      const at = { fetchedAt: "2026-12-21T11:48:00Z", account: { label: "ann@example.com" } };
      const said = (windows: unknown[]) => ({ report: { status: "available", windows } });

      home.whole = [
        { ...claude, ...at, ...said([session, week, model, { ...week, id: "bad", usedPct: 900 }]) },
        {
          ...claude,
          ...at,
          ...said([
            { ...session, label: "5-hour", usedPct: 12 },
            { ...week, label: "Code review · Weekly", usedPct: 4, resetsAt: null },
          ]),
          sourceId: "codex",
          id: "codex:personal",
        },
      ];
      writeFileSync(
        root + "/account-probes.json",
        JSON.stringify({
          probes: [
            {
              key: "tok:" + hex("tok-test-2"),
              at: "2026-12-21T11:52:00Z",
              windows: [
                { id: "5h", status: "allowed", usedPct: 10, resetsAt: session.resetsAt },
                { id: "7d", status: "rejected", usedPct: null, resetsAt: week.resetsAt },
              ],
              failed: null,
            },
          ],
        }),
      );
      return { home, host };
    },
    [],
    true,
  );
  try {
    const { logins } = await made.scope.run(accountBook, { input: {} });
    expect(logins.map((one) => one.room)).toMatchObject([
      {
        left: 39,
        resetsAt: week.resetsAt,
        of: "Week · Opus",
        windows: [
          { name: "5 hours", left: 50, resetsAt: session.resetsAt },
          { name: "Week", left: 72, resetsAt: week.resetsAt },
          { name: "Week · Opus", left: 39, resetsAt: week.resetsAt },
        ],
      },
      {
        left: 88,
        of: "5 hours",
        windows: [
          { name: "5 hours", left: 88, resetsAt: session.resetsAt },
          { name: "Code review · Week", left: 96, resetsAt: "" },
        ],
      },
      {
        left: 0,
        of: "Week",
        windows: [
          { name: "5 hours", left: 90, resetsAt: session.resetsAt },
          { name: "Week", left: 0, resetsAt: week.resetsAt },
        ],
      },
    ]);
    expect(logins[0]?.room.windows).toHaveLength(3);
  } finally {
    await made.close();
  }
});

test("mission uses only its labelled agents, a project groups missions across hosts without mistaking local gh for a project login", async () => {
  const made = await side(
    (root) => {
      const { home, host } = sample(root, "shared");
      if (!home || !host) throw Error("incomplete fixture");
      const labels = { project: "market", mission: "orders", role: "lead" };

      home.agents.push(
        { id: "lead", provider: "claude", labels },
        { id: "old", provider: "kept", labels, status: "closed" },
        { id: "other", provider: "kept", labels: { ...labels, mission: "stock" } },
        { id: "chat", provider: "claude" },
      );
      // A linked daemon can mirror the home lead. Count that lead once.
      host.agents = [
        { id: "lead", provider: "claude", labels: { ...labels, role: "doer" } },
        { id: "lead", provider: "claude", labels },
      ];
      return { home, host };
    },
    [online("host"), { ...online("away", "Away"), status: "offline" }],
    true,
  );
  try {
    writeFileSync(
      made.root + "/config.json",
      JSON.stringify({
        workTools: {
          market: [
            { name: "gh", account: "orchard", check: "never-run" },
            { name: "Bun", check: "private-check" },
          ],
        },
      }),
    );
    const input = { project: "market" };
    const got = await made.scope.run(missionUses, { input: { ...input, mission: "orders" } });
    expect(got.missions).toMatchObject([
      {
        mission: "orders",
        agents: [
          {
            role: "lead",
            server: "home",
            service: "claude",
            login: "ann@example.com",
            room: { left: 63 },
          },
          { role: "doer", server: "host", service: "claude", login: "ann@example.com" },
        ],
      },
    ]);
    expect(got.unreachable).toEqual(["Away"]);
    expect(got.tools).toEqual([{ name: "gh", account: "orchard" }, { name: "Bun" }]);
    expect(JSON.stringify(got)).not.toMatch(/never-run|private-check|@ann|tok-test/);

    const project = await made.scope.run(missionUses, { input });
    expect(project.missions.map((row) => row.mission)).toEqual(["orders", "stock"]);
    expect(project.missions[1]?.agents[0]?.login).toBe("Studio");
    expect(
      made.calls.every((call) =>
        / (listHosts|getLastServerInfoMessage|getProvidersSnapshot|getDaemonConfig|fetchAgents|listUsageReports)$/.test(
          call,
        ),
      ),
    ).toBe(true);
    // the logins seen are kept as with the switch off, and hold no email, label or secret
    expect(readFileSync(made.root + "/account-logins.json", "utf8")).not.toMatch(
      /@example|ann|tok-test|personal|Label-test|Studio/i,
    );
  } finally {
    await made.close();
  }
});

test("mission inventory is off by default and makes no call", async () => {
  const made = await side(world, []);
  try {
    const got = await made.scope.run(missionUses, { input: { project: "market" } });
    expect(got.error).toBeTruthy();
    expect(made.calls).toEqual([]);
  } finally {
    await made.close();
  }
});

test("a profile label alone is neither a login nor an assignment, but remains available for setup", async () => {
  const made = await side(
    (root) => {
      const world = sample(root, "unknown");
      if (!world.home) throw Error("missing home");
      world.home.agents.push({
        id: "new",
        provider: "empty",
        labels: { project: "Market", mission: "Orders", role: "lead" },
      });
      return world;
    },
    [],
    true,
  );
  try {
    const read = await made.scope.run(accountBook, { input: {} });
    expect(read.logins.some((row) => row.places.some((place) => place.provider === "empty"))).toBe(
      false,
    );

    const setup = await made.scope.run(accountBook, { input: { management: true } });
    expect(setup.logins.some((row) => row.places.some((place) => place.provider === "empty"))).toBe(
      true,
    );

    const uses = await made.scope.run(missionUses, {
      input: { project: "Market", mission: "Orders" },
    });
    expect(uses.missions[0]?.agents[0]?.login).toBeNull();
    expect(uses.missions[0]?.agents[0]?.room).toBeNull();
    // the logins seen are kept as with the switch off, and hold no email, label or secret
    expect(readFileSync(made.root + "/account-logins.json", "utf8")).not.toMatch(
      /@example|ann|tok-test|personal|Label-test|Studio/i,
    );
  } finally {
    await made.close();
  }
});

/** One Claude login on each server, each another account; the world stays in the test's hand. */
function apart() {
  const one = (agent: string, used = 10): Server => ({
    entries: [{ provider: "claude", label: "Claude" }],
    providers: {},
    agents: [{ id: agent, provider: "claude" }],
    reports: { [agent]: [report("acct-" + agent + ".org-1", used)] },
  });

  const servers: Record<"home" | "srv_a" | "srv_b", Server> = {
    home: one("l1"),
    srv_a: one("a1"),
    srv_b: one("b1"),
  };
  const hosts = [online("srv_a", "Box A"), online("srv_b", "Box B")];
  const state = mkdtempSync(tmpdir() + "/state-");
  onTestFinished(() => rmSync(state, { recursive: true, force: true }));

  /** a start of the app server, on the folder it keeps its files in */
  const start = () =>
    side(() => servers, hosts, false, { APP_STATE_DIR: state, APP_LEDGER_DIR: state });
  return { one, servers, hosts, state, start };
}

/** A gate a server's calls wait at. */
const gated = () => Promise.withResolvers<void>();

const turn = () => new Promise((done) => setTimeout(done, 10));

/** The frames of a read, as a tab gets them; each with its rows as "<server>[ old] <left>". */
function follow(made: Awaited<ReturnType<typeof side>>, input = {}) {
  const frames: LoginsFrame[] = [];
  const left = new AbortController();

  const tags = [
    channel({ send: (frame: LoginsFrame) => void frames.push(frame), closed: left.signal }),
  ];
  const end = made.scope.run(accountFollow, { input, tags });

  const rows = (at = -1) =>
    frames.at(at)?.book.logins.map((one) => {
      const place = one.places[0];
      return [place?.server, place?.old ? "old" : "", one.room.left].filter(Boolean).join(" ");
    });
  const book = (at = -1) => {
    const frame = frames.at(at);
    if (!frame) throw new Error("no frame came");
    return frame.book;
  };
  return { frames, end, rows, book, leave: () => left.abort() };
}

test("the first look shows this server's accounts as soon as it answered; each linked one adds its own when it does", async () => {
  const { servers, start } = apart();
  const [a, b] = [gated(), gated()];
  servers.srv_a.gate = a.promise;
  servers.srv_b.gate = b.promise;

  const made = await start();
  try {
    const seen = follow(made);
    while (!seen.frames.length) await turn();
    expect(seen.rows()).toEqual(["home 90"]);
    expect(seen.frames[0]?.done).toBe(false);
    expect(seen.book(0).reading).toEqual(["srv_a", "srv_b"]);
    expect(seen.book(0).servers.map((one) => one.note)).toEqual(["", "", ""]);

    b.resolve();
    while (seen.frames.length < 2) await turn();
    expect(seen.rows()).toEqual(["home 90", "srv_b 90"]);
    a.resolve();
    await seen.end;
    // in the servers' order, not in the order they answered
    expect(seen.rows()).toEqual(["home 90", "srv_a 90", "srv_b 90"]);
    expect(seen.frames.at(-1)?.done).toBe(true);
    expect(seen.book().reading).toBeUndefined();
  } finally {
    await made.close();
  }
});

test("a second look shows the whole list at once; a silent server's rows stay, with their time and why", async () => {
  const { one, servers, hosts, start } = apart();
  const made = await start();
  try {
    await follow(made).end;

    // box A never answers now, and this server has a new number; box B is gone from Paseo's list of online ones
    servers.srv_a.hang = true;
    servers.home = one("l1", 60);
    hosts[1] = { ...online("srv_b", "Box B"), status: "offline" };
    const gate = gated();
    servers.home.gate = gate.promise;
    const seen = follow(made);
    while (!seen.frames.length) await turn();
    expect(seen.rows()).toEqual(["home old 90", "srv_a old 90", "srv_b old 90"]);
    // while they are read, nothing says they did not answer
    expect(seen.book(0).logins.map((login) => login.room.missed)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);

    gate.resolve();
    while (seen.rows()?.[0] !== "home 40") await turn();
    made.clock.advance(5_000);
    await seen.end;
    expect(seen.rows()).toEqual(["home 40", "srv_a old 90", "srv_b old 90"]);

    const { logins, servers: said } = seen.book();
    expect(logins.map((login) => login.room.missed)).toEqual([
      undefined,
      { kind: "silent", servers: "Box A" },
      { kind: "silent", servers: "Box B" },
    ]);
    expect(logins[1]?.places[0]?.old).toBe("2026-12-21T12:00:00.000Z");
    expect(said).toEqual([
      { server: "home", name: "Home", note: "" },
      { server: "srv_a", name: "Box A", note: "no answer in 5 s" },
      { server: "srv_b", name: "Box B", note: "offline" },
    ]);
  } finally {
    await made.close();
  }
});

test("this server is known by its id, also when a linked server answered first and nothing was kept", async () => {
  const { servers, state, start } = apart();
  const gate = gated();
  servers.home.gate = gate.promise;
  const check = { id: "claude", host: "home", by: "usage", ok: true, why: "", at: 1 };
  writeFileSync(state + "/.account-probes.json", JSON.stringify({ home: { shown: [check] } }));

  const made = await start();
  /** the servers with a check of this server's file on their row */
  const checked = (book: LoginBook) =>
    book.logins.flatMap(({ places }) => places.flatMap((one) => (one.check ? [one.server] : [])));
  try {
    // the linked ones answer first
    const first = follow(made);
    while (first.rows()?.length !== 2) await turn();
    expect(checked(first.book())).toEqual([]);
    gate.resolve();
    await first.end;

    // and the next look shows the list before Paseo said which servers there are
    const list = gated();
    made.listed.gate = list.promise;
    const next = follow(made);
    while (!next.frames.length) await turn();
    list.resolve();
    await next.end;
    const books = [...first.frames.slice(-1), ...next.frames].map((one) => one.book);
    expect(books.length).toBeGreaterThan(2);
    expect(books.map(checked)).toEqual(books.map(() => ["home"]));
    expect(books.map((book) => book.home)).toEqual(books.map(() => "home"));
    for (const { servers: said } of books) {
      expect(said.map((one) => one.server)).toEqual(["home", "srv_a", "srv_b"]);
    }
  } finally {
    gate.resolve();
    await made.close();
  }
});

test("an action's read has only what the servers say now, never the rows from before", async () => {
  const { servers, start } = apart();
  const made = await start();
  try {
    await follow(made).end;
    servers.srv_a.hang = true;

    const reading = made.scope.run(accountBook, { input: { management: true } });
    while (!made.hung()) await turn();
    await turn();
    made.clock.advance(5_000);
    const { logins, servers: said } = await reading;
    expect(logins.flatMap((login) => login.places.map((place) => place.server))).toEqual([
      "home",
      "srv_b",
    ]);
    expect(said.map((one) => one.note)).toEqual(["", "no answer in 5 s", ""]);
  } finally {
    await made.close();
  }
});

test("how an account stands goes by the servers that answered; its number stays while the one that had it is silent", async () => {
  const { one, servers, start } = apart();
  // one account on this server and box A
  servers.srv_a = one("l1");
  const made = await start();
  try {
    await follow(made).end;

    // it is off here now, and nothing here reads its number; box A had it on, and is silent
    servers.home = {
      ...one("l1"),
      entries: [{ provider: "claude", label: "Claude", enabled: false }],
    };
    servers.srv_a.hang = true;
    const seen = follow(made);
    while (!made.hung()) await turn();
    await turn();
    made.clock.advance(5_000);
    await seen.end;
    const [login] = seen.book().logins;
    expect(login?.places.map((at) => [at.server, Boolean(at.old), at.enabled])).toEqual([
      ["home", false, false],
      ["srv_a", true, true],
    ]);
    expect(login?.status).toBe("off");
    expect(login?.room.left).toBe(90);
  } finally {
    await made.close();
  }
});

test("a server turned off, or taken off, goes from the list; one whose late answer comes shows it at the next look", async () => {
  const { one, servers, hosts, start } = apart();
  const made = await start();
  try {
    await follow(made).end;

    hosts[1] = { ...online("srv_b", "Box B"), enabled: false };
    const late = gated();
    servers.srv_a = { ...one("a1", 70), gate: late.promise };
    const seen = follow(made);
    while (seen.rows()?.[0] !== "home 90") await turn();
    made.clock.advance(5_000);
    await seen.end;
    expect(seen.rows()).toEqual(["home 90", "srv_a old 90"]);

    late.resolve();
    await turn();
    await turn();
    servers.srv_a.hang = true;
    const next = follow(made);
    while (!next.frames.length) await turn();
    expect(next.rows()?.[1]).toBe("srv_a old 30");
    while (next.rows()?.[0] !== "home 90") await turn();
    made.clock.advance(5_000);
    await next.end;
  } finally {
    await made.close();
  }
});

test("the list is there at once after a restart, from a file only its owner reads, with no token in it", async () => {
  const { servers, state, start } = apart();
  servers.srv_b = {
    ...servers.srv_b,
    providers: { claude: { env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-9" } } },
  };
  const made = await start();
  const file = state + "/account-book.json";
  try {
    await follow(made).end;
    const text = readFileSync(file, "utf8");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(text).not.toMatch(/tok-test-9|CLAUDE_CONFIG_DIR|"agents"|Label-test-1/);
    expect(JSON.parse(text).servers.map((one: { server: string }) => one.server)).toEqual([
      "home",
      "srv_a",
      "srv_b",
    ]);

    // another start: the same folder, and no server answers yet
    const gate = gated();
    for (const one of Object.values(servers)) one.gate = gate.promise;
    const next = await start();
    try {
      const seen = follow(next);
      while (!seen.frames.length) await turn();
      expect(seen.rows()).toEqual(["home old 90", "srv_a old 90", "srv_b old"]);
      expect(seen.book(0).reading).toEqual(["home", "srv_a", "srv_b"]);

      gate.resolve();
      await seen.end;
      expect(seen.rows()).toEqual(["home 90", "srv_a 90", "srv_b"]);
    } finally {
      await next.close();
    }

    // a file from another version is no list
    writeFileSync(file, JSON.stringify({ servers: [{ server: "home" }], gone: [] }));
    const bare = await start();
    try {
      const seen = follow(bare);
      await seen.end;
      expect(seen.rows()).toEqual(["home 90", "srv_a 90", "srv_b"]);
      expect(seen.book(0).logins.some((one) => one.places[0]?.old)).toBe(false);
    } finally {
      await bare.close();
    }
  } finally {
    await made.close();
  }
});

test("a kept list says each limit again after a restart; one from before limits were kept still shows", async () => {
  const { servers, hosts, state } = apart();
  const start = () =>
    side(() => servers, hosts, false, {
      APP_STATE_DIR: state,
      APP_LEDGER_DIR: state,
      APP_ONE_PLACE: "1",
    });
  const file = state + "/account-book.json";
  const first = await start();
  await follow(first).end;
  await first.close();

  /** the first list of a new start, before any server answers */
  const opened = async () => {
    const gate = gated();
    for (const one of Object.values(servers)) one.gate = gate.promise;
    const made = await start();
    const seen = follow(made);
    while (!seen.frames.length) await turn();

    const room = seen.book(0).logins[0]?.room;
    gate.resolve();
    await seen.end;
    await made.close();
    return room;
  };
  expect(await opened()).toMatchObject({
    left: 90,
    of: "5 hours",
    windows: [
      { name: "5 hours", left: 90, resetsAt: "2026-12-21T15:00:00Z" },
      { name: "Old", left: 1, resetsAt: "2026-12-01T00:00:00Z" },
    ],
  });

  const old = JSON.parse(readFileSync(file, "utf8"), (key, value) =>
    key === "of" || key === "windows" ? undefined : value,
  );
  writeFileSync(file, JSON.stringify(old));
  const before = await opened();
  expect(before).toMatchObject({ left: 90, resetsAt: "2026-12-21T15:00:00Z" });
  expect(before?.windows).toBeUndefined();
});

test("a kept list with a time ahead of the clock holds back no fresh answer, and is not written back", async () => {
  const { one, servers, state, start } = apart();
  const file = state + "/account-book.json";
  const made = await start();
  try {
    await follow(made).end;
  } finally {
    await made.close();
  }

  // the clock ran a year ahead when the list was kept
  const text = readFileSync(file, "utf8");
  expect(text).toContain("2026-12-21T");
  writeFileSync(file, text.replaceAll("2026-12-21T", "2027-12-21T"));
  servers.home = one("l1", 60);
  servers.srv_a = one("a1", 70);
  servers.srv_b.hang = true;

  const next = await start();
  try {
    for (const input of [{}, { fresh: true }]) {
      const seen = follow(next, input);
      while (seen.rows()?.[1] !== "srv_a 30") await turn();
      next.clock.advance(5_000);
      await seen.end;
      // the one that did not answer has no row: how old its row is, is not known
      expect(seen.rows()).toEqual(["home 40", "srv_a 30"]);
    }
    const kept = readFileSync(file, "utf8");
    expect(JSON.parse(kept).servers.map((read: { at: string }) => read.at.slice(0, 4))).toEqual([
      "2026",
      "2026",
    ]);
  } finally {
    await next.close();
  }
});

test("two pages that look at the same time share one read; a read after a change is a new one", async () => {
  const { servers, start } = apart();
  const gate = gated();
  servers.srv_a.gate = gate.promise;

  const made = await start();
  const reads = () => made.calls.filter((one) => one === "home getDaemonConfig").length;
  try {
    const list = follow(made);
    while (!list.frames.length) await turn();
    const page = follow(made, { management: true });
    while (!page.frames.length) await turn();
    expect(reads()).toBe(1);
    // one agent's usage is asked once for both books
    expect(made.asks).toEqual(["home l1", "srv_b b1"]);

    // the first one leaves: the read goes on for the other
    list.leave();
    const fresh = follow(made, { fresh: true });
    while (reads() < 2) await turn();
    gate.resolve();
    await Promise.all([list.end, page.end, fresh.end]);
    expect(list.frames.at(-1)?.done).toBe(false);
    expect(page.rows()).toEqual(["home 90", "srv_a 90", "srv_b 90"]);
    expect(fresh.rows()).toEqual(["home 90", "srv_a 90", "srv_b 90"]);
    expect(reads()).toBe(2);
  } finally {
    await made.close();
  }
});

test("a verified profile with an email but no usage is signed in, without inventing room", async () => {
  const made = await side(
    (root) => {
      writeFileSync(
        root + "/.claude.json",
        JSON.stringify({ oauthAccount: { emailAddress: "ann@example.com" } }),
      );
      return {
        home: {
          entries: [{ provider: "claude" }],
          providers: {},
          agents: [],
          reports: {},
          whole: [],
        },
      };
    },
    [],
    true,
    {},
    true,
  );
  onTestFinished(made.close);

  const read = async () => (await made.scope.run(accountBook, { input: {} })).logins[0]?.places[0];
  expect(await read()).toMatchObject({
    signInLabel: "ann@example.com",
    signedIn: null,
    usage: "none",
  });
  const profile = await made.scope.run(profileOf, {
    input: {
      entry: { provider: "claude", source: "builtin", status: "ready", models: [], modes: [] },
      set: undefined,
    },
  });
  expect(profile.signedIn).toBe("yes");
  expect(await read()).toMatchObject({
    signInLabel: "ann@example.com",
    signedIn: true,
    usage: "none",
  });
});

test("a fresh overview alone verifies idle subscriptions off rotation without delaying the list", async () => {
  const made = await side(
    (root) => {
      writeFileSync(
        root + "/.claude.json",
        JSON.stringify({ oauthAccount: { emailAddress: "ann@example.com" } }),
      );
      return {
        home: {
          entries: [{ provider: "claude" }, { provider: "codex" }],
          providers: {},
          agents: [],
          reports: {},
          whole: [],
        },
      };
    },
    [],
    true,
  );
  onTestFinished(made.close);
  writeFileSync(made.root + "/config.json", JSON.stringify({ rotation: { accounts: [] } }));
  const gate = gated();
  const { status } = made;
  status.wait = gate.promise;
  status.claude = '{"loggedIn":true}';
  status.codex = "Logged in using ChatGPT";
  const seen = follow(made);
  const signs = (book: LoginBook) =>
    Object.fromEntries(
      book.logins.flatMap((one) => one.places.map((p) => [p.provider, p.signedIn])),
    );
  try {
    await expect.poll(() => signs(seen.book())).toMatchObject({ claude: null });
    expect(seen.frames.at(-1)?.done).toBe(false);
  } finally {
    gate.resolve();
    await seen.end;
  }
  expect(signs(seen.book())).toEqual({ claude: true, codex: true });
  const read = async () => {
    const again = follow(made, { fresh: true });
    await again.end;
    return signs(again.book());
  };
  expect(await read()).toEqual({ claude: true, codex: true });
  expect(status.asked.sort()).toEqual(["claude auth status --json", "codex login status"]);

  made.clock.advance(16 * 60_000);
  status.codex = "Not logged in";
  expect(await read()).toEqual({ claude: true, codex: false });
  expect(await read()).toEqual({ claude: true, codex: false });
  expect(status.asked).toHaveLength(4);

  made.clock.advance(16 * 60_000);
  status.claude = "";
  expect(await read()).toMatchObject({ claude: null });
  await read();
  expect(status.asked).toHaveLength(6);
});

test("a linked subscription with no reading offers a check without starting a remote CLI on open", async () => {
  const made = await side(
    () => ({
      home: { entries: [], providers: {}, agents: [], reports: {} },
      away: { entries: [{ provider: "codex" }], providers: {}, agents: [], reports: {} },
    }),
    [online("away")],
    true,
  );
  onTestFinished(made.close);

  const seen = follow(made);
  await seen.end;
  expect(made.status.remote).toBe(0);
  expect(seen.book().logins[0]?.places[0]).toMatchObject({ signedIn: null, unchecked: true });

  const checked = follow(made, { fresh: true, check: { server: "away", provider: "codex" } });
  await checked.end;
  expect(made.status.remote).toBe(1);
  expect(checked.book().logins[0]?.places[0]?.signedIn).toBe(true);
});

test("two simultaneous overview reads share the CLI when the controller has no verdict", async () => {
  const state = mkdtempSync(tmpdir() + "/book-check-");
  onTestFinished(() => rmSync(state, { recursive: true, force: true }));
  const check = { id: "claude", by: "usage", ok: null, why: "", at: now };
  writeFileSync(
    state + "/.account-probes.json",
    JSON.stringify({ home: { shown: [check, { ...check, id: "codex", ok: true }] } }),
  );

  const made = await side(
    () => ({
      home: {
        entries: [{ provider: "claude" }, { provider: "codex" }],
        providers: {},
        agents: [],
        reports: {},
      },
    }),
    [],
    true,
    { APP_LEDGER_DIR: state },
  );
  onTestFinished(made.close);
  made.status.claude = '{"loggedIn":true}';
  const gate = gated();
  made.status.wait = gate.promise;

  const first = follow(made);
  const other = follow(made, { fresh: true });
  try {
    await expect.poll(() => first.frames.length && other.frames.length).toBeGreaterThan(0);
    await expect.poll(() => made.status.asked).toEqual(["claude auth status --json"]);
  } finally {
    gate.resolve();
    await Promise.all([first.end, other.end]);
  }
  expect(made.status.asked).toHaveLength(1);
  expect(other.book().logins.find((row) => row.harness === "claude")?.places[0]?.signedIn).toBe(
    true,
  );
});

for (const ok of [true, false]) {
  test(
    "the newest definite login answer controls the row and its action, controller says " + ok,
    async () => {
      const made = await side(
        () => ({
          home: { entries: [{ provider: "claude" }], providers: {}, agents: [], reports: {} },
        }),
        [],
        true,
      );
      onTestFinished(made.close);
      made.status.claude = JSON.stringify({ loggedIn: !ok });
      const first = follow(made);
      await first.end;
      expect(first.book().logins[0]?.places[0]?.signedIn).toBe(!ok);

      const live = await joined(fakeLink([]).link, {
        first: () => exits({ file: process.env.TINKER_EXITS }),
        capsules: [],
      });
      onTestFinished(async () => {
        await live.close();
      });
      const tags = [
        daemonEnv({
          APP_ONE_PLACE: "1",
          APP_STATE_DIR: made.root,
          HOME: made.root,
          APP_LEDGER_DIR: made.root,
        }),
      ];
      const verify = async (at: number, answer: boolean | null, want: boolean) => {
        const check = { id: "claude", by: "usage", ok: answer, why: answer ? "" : "expired", at };
        writeFileSync(
          made.root + "/.account-probes.json",
          JSON.stringify({ home: { shown: [check] } }),
        );
        for (const management of [false, true]) {
          const book = await made.scope.run(accountBook, { input: { management }, tags });
          const login = book.logins[0]!;
          expect(login.places[0]?.signedIn).toBe(want);
          expect(login.status === "signedout").toBe(!want);

          live.run(keepLogins, { input: book });
          expect(live.resolve(loginFixes).some((one) => one.fix.kind === "signin")).toBe(!want);
        }
      };
      made.clock.advance(1000);
      await verify(now - 100, ok, !ok);
      await verify(now + 100, null, !ok);
      await verify(now + 100, ok, ok);
    },
  );
}

test("a second explicit linked Check retries a failed answer and shares an outstanding one", async () => {
  const made = await side(
    () => ({
      home: { entries: [], providers: {}, agents: [], reports: {} },
      away: { entries: [{ provider: "codex" }], providers: {}, agents: [], reports: {} },
    }),
    [online("away")],
    true,
  );
  onTestFinished(made.close);
  const check = () => follow(made, { fresh: true, check: { server: "away", provider: "codex" } });
  made.status.reply = "";
  await check().end;
  expect(made.status.remote).toBe(1);

  const gate = gated();
  made.status.wait = gate.promise;
  made.status.reply = "yes";
  const left = check();
  const right = check();
  try {
    await expect.poll(() => left.frames.length && right.frames.length).toBeGreaterThan(0);
    await expect.poll(() => made.status.remote).toBe(2);
  } finally {
    gate.resolve();
    await Promise.all([left.end, right.end]);
  }
  expect(made.status.remote).toBe(2);
  expect(right.book().logins[0]?.places[0]?.signedIn).toBe(true);
});

/** Only one of two Claude profiles is signed in. The old usage list can call either one "claude". */
async function twoProfiles(first: boolean) {
  const state = mkdtempSync(tmpdir() + "/book-pair-");
  onTestFinished(() => rmSync(state, { recursive: true, force: true }));
  const made = await side(
    (root) => ({
      home: {
        entries: [{ provider: "claude" }, { provider: "work" }],
        providers: { work: { extends: "claude", env: { CLAUDE_CONFIG_DIR: root + "/work" } } },
        agents: [],
        reports: {},
      },
    }),
    [],
    true,
    { APP_LEDGER_DIR: state },
  );
  onTestFinished(made.close);
  made.status.claude = JSON.stringify({ loggedIn: first });
  made.status.custom = JSON.stringify({ loggedIn: !first });

  const read = async () => {
    const seen = follow(made, { fresh: true });
    await seen.end;
    return seen.book();
  };
  const check = (id: string, why: string, by = "usage") => {
    made.clock.advance(1000);
    const shown = [{ id, by, ok: !why, why, at: made.clock.currentTimeMillis() }];
    writeFileSync(state + "/.account-probes.json", JSON.stringify({ home: { shown } }));
  };
  const signs = (book: LoginBook) =>
    Object.fromEntries(
      book.logins.flatMap((one) => one.places.map((place) => [place.provider, place.signedIn])),
    );
  const verify = async () => {
    const expected = { claude: first, work: !first };
    const book = await read();
    expect(signs(book)).toEqual(expected);
    const managed = await made.scope.run(accountBook, { input: { management: true } });
    expect(signs(managed)).toEqual(expected);

    const out = book.logins.filter((one) => one.status === "signedout");
    expect(out.map((one) => one.places[0]?.provider)).toEqual([first ? "work" : "claude"]);
  };
  return { read, check, verify, signs };
}

for (const first of [true, false]) {
  test("tool-wide usage cannot replace a profile's answer, first signed in " + first, async () => {
    const pair = await twoProfiles(first);
    await pair.verify();
    pair.check("claude", first ? "expired" : "");
    await pair.verify();

    // A heartbeat really did run on the named profile.
    pair.check("claude", first ? "login refused" : "", "heartbeat");
    expect(pair.signs(await pair.read())).toEqual({ claude: !first, work: !first });
  });

  test("tool-wide usage leaves the first CLI check free, first signed in " + first, async () => {
    const pair = await twoProfiles(first);
    pair.check("claude", first ? "expired" : "");
    await pair.verify();
  });

  for (const why of ["HTTP 429", "fetch failed"]) {
    test("transient check keeps both profiles, " + why + ", first signed in " + first, async () => {
      const pair = await twoProfiles(first);
      await pair.verify();
      pair.check(first ? "claude" : "work", why, "heartbeat");
      await pair.verify();

      pair.check("work", why);
      await pair.verify();

      // An explicit usage refusal names exactly the custom profile.
      pair.check("work", "expired");
      expect(pair.signs(await pair.read())).toEqual({ claude: first, work: false });
    });
  }
}
