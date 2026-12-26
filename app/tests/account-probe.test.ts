import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { missionPage } from "@/board/page.server";
import { accountBook } from "@/paseo/account-live.server";
import {
  accountProbe,
  accountProbes,
  PROBE_EVERY,
  probeFetch,
  probeRound,
  probesDue,
  probesLive,
  probeSchedule,
} from "@/paseo/account-probe.server";
import { forgetLogin, type Probe, probeKeep, probeNext } from "@/paseo/account-probes.server";
import { link, paseoServer } from "@/paseo/bridge.server";

import { fakeLink } from "./browser/paseo-side";

// A token account's room, from a probe: the anthropic-ratelimit-unified-* headers of a 1-token request. The network is
// a fake; every token here is fake, and none may reach an answer, a file or an error.

const now = Date.parse("2026-12-21T12:00:00Z");
const hex = (secret: string) => createHash("sha256").update(secret).digest("hex").slice(0, 12);
const resetsIn = (hours: number) => Math.round((now + hours * 3_600_000) / 1000);

/** The headers Anthropic sends with an answer: the 5 h and 7 d windows, as fractions of 1, resets in Unix seconds. */
function unified(five: number, week: number) {
  return {
    "anthropic-ratelimit-unified-status": "allowed",
    "anthropic-ratelimit-unified-5h-utilization": String(five),
    "anthropic-ratelimit-unified-5h-reset": String(resetsIn(3)),
    "anthropic-ratelimit-unified-5h-status": "allowed",
    "anthropic-ratelimit-unified-7d-utilization": String(week),
    "anthropic-ratelimit-unified-7d-reset": String(resetsIn(48)),
    "anthropic-ratelimit-unified-7d-status": "allowed",
  };
}

type Reply = { status: number; headers: Record<string, string> } | "throw";

/** This daemon ("home") and one host: token, subscription and key profiles; the mission config rolls on four. */
async function side() {
  const root = mkdtempSync(`${tmpdir()}/probe-`);
  writeFileSync(
    `${root}/config.json`,
    JSON.stringify({
      rotation: {
        accounts: ["tokA", "sub", "tokB", "kept", "twin", "tokH", "twinH"],
        switchAt: 80,
      },
    }),
  );
  mkdirSync(`${root}/kept`);
  writeFileSync(
    `${root}/kept/settings.json`,
    JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-kept" } }),
  );

  const servers: Record<
    string,
    { entries: string[]; providers: Record<string, unknown> } | "throw"
  > = {
    home: {
      entries: ["tokA", "sub", "tokB", "kept", "twin", "tokC", "codex"],
      providers: {
        tokA: { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-a" } },
        sub: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/sub" } },
        tokB: { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-b" } },
        kept: { extends: "claude", env: { CLAUDE_CONFIG_DIR: `${root}/kept` } },
        // the same token as tokA: one login, probed once
        twin: { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-a" } },
        // a token outside the rolling: also probed by the schedule
        tokC: { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-c" } },
        codex: { extends: "codex", env: { OPENAI_API_KEY: "key-test-1" } },
      },
    },
    srv_a: {
      entries: ["far", "tokH", "twinH"],
      providers: {
        far: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/far" } },
        tokH: { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-h" } },
        // home's tokA token on a host too: one login, probed once across servers
        twinH: { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-a" } },
      },
    },
    srv_down: "throw",
  };

  // each call the daemon got ("<server> <method>"), and the servers whose daemon config hangs until the test ends
  const calls: string[] = [];
  const slow = new Set<string>();
  // the servers whose daemon config comes back in a shape Mission cannot read
  const garbled = new Set<string>();
  const hung = new Set<() => void>();
  const held = (method: string, server: string) =>
    method === "getDaemonConfig" && slow.has(server)
      ? new Promise((done) => hung.add(() => done(null)))
      : null;
  const box = { serverId: "srv_a", label: "Box A", status: "online", enabled: true };
  // the link's list of hosts, failing while a test says so
  const listed = { fails: false };
  const directory = { self: { serverId: "home", label: "Home" }, hosts: [box] };
  // the answers that come before the server's own: the host list, and a config that does not read
  const before = (method: string, server: string) => {
    if (method === "listHosts" && listed.fails) throw new Error("the line dropped");
    if (method === "listHosts") return directory;
    if (method === "getDaemonConfig" && garbled.has(server)) return { config: "not a config" };
    return null;
  };
  const call = async (method: string, _args: readonly unknown[] = [], server = "home") => {
    calls.push(`${server} ${method}`);
    const early = held(method, server) ?? before(method, server);
    if (early) return early;

    const one = servers[server];
    if (!one || one === "throw") throw new Error("Unknown host");

    const answers: Record<string, () => unknown> = {
      getLastServerInfoMessage: () => ({ serverId: server }),
      getProvidersSnapshot: () => ({
        entries: one.entries.map((provider) => ({
          provider,
          label: provider,
          status: "ready",
          models: [],
        })),
      }),
      getDaemonConfig: () => ({ config: { providers: one.providers } }),
      fetchAgents: () => ({ entries: [], pageInfo: { nextCursor: null } }),
      listUsageReports: () => ({ requestId: "r1", reports: [] }),
    };
    const answer = answers[method];
    if (!answer) throw new Error(`no ${method} in this test`);
    return answer();
  };

  // the network: each token's reply, and each request made (its token, url, body)
  const replies: Record<string, Reply> = {};
  // a token's request that waits for the test to let it answer
  const holds: Record<string, Promise<void>> = {};
  const sent: { token: string; url: string; body: string; headers: Record<string, string> }[] = [];
  const send = async (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string },
  ) => {
    const token = (init.headers.authorization ?? "").replace(/^Bearer /, "");
    sent.push({ token, url, body: init.body, headers: init.headers });
    await holds[token];

    const reply = replies[token] ?? { status: 200, headers: unified(0.2, 0.1) };
    if (reply === "throw") throw new Error(`fetch failed for ${token}`);

    const headers = new Headers(reply.headers);
    return { status: reply.status, headers };
  };

  const state = `${root}/state`;
  const clock = makeTestClock({ now });
  const fake = fakeLink([], false, { call });
  const scope = await createScope({
    clock,
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({ url: "ws://test/ws", env: { APP_STATE_DIR: state } }),
      missionPage({
        env: { HOME: root, MISSION_CONFIG: `${root}/config.json` },
        ledgers: `${root}/ledgers`,
        host: hostOf({ backend: disk }),
      }),
    ],
    presets: [preset(link, async () => fake.link), preset(probeFetch, () => send)],
  }).ready;

  return {
    scope,
    clock,
    root,
    /** the fake daemon link and network, for a second scope on the same world */
    presets: [preset(link, async () => fake.link), preset(probeFetch, () => send)],
    servers,
    replies,
    holds,
    sent,
    calls,
    slow,
    garbled,
    /** the host, as this daemon lists it */
    box,
    listed,
    file: `${state}/account-probes.json`,
    probe: (server: string, provider: string) =>
      scope.run(accountProbe, { input: { server, provider } }),
    book: () => scope.run(accountBook, { input: {} }),
    close: async () => {
      for (const release of hung) release();
      await scope.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("a probe sends the smallest request with the token and reads the headers into a room", async () => {
  const made = await side();
  try {
    made.replies["tok-test-a"] = { status: 200, headers: unified(0.42, 0.61) };
    expect(await made.probe("home", "tokA")).toEqual({
      kind: "probed",
      room: {
        left: 39,
        resetsAt: new Date(resetsIn(48) * 1000).toISOString(),
        source: "probe",
        at: "2026-12-21T12:00:00.000Z",
      },
    });

    const [one] = made.sent;
    expect(one?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(one?.headers).toMatchObject({
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "oauth-2025-04-20",
    });
    expect(JSON.parse(one?.body ?? "{}")).toMatchObject({
      model: "claude-haiku-4-5",
      max_tokens: 1,
    });

    // remaining in place of utilization; a refused request (429) with a full window: no room
    made.replies["tok-test-b"] = {
      status: 429,
      headers: {
        "anthropic-ratelimit-unified-5h-remaining": "0.25",
        "anthropic-ratelimit-unified-5h-reset": new Date(now + 3_600_000).toISOString(),
        "anthropic-ratelimit-unified-7d-status": "rejected",
        "anthropic-ratelimit-unified-7d-reset": String(resetsIn(24)),
      },
    };
    expect(await made.probe("home", "tokB")).toEqual({
      kind: "probed",
      room: {
        left: 0,
        resetsAt: new Date(resetsIn(24) * 1000).toISOString(),
        source: "probe",
        at: "2026-12-21T12:00:00.000Z",
      },
    });

    // the token kept in the profile folder's settings.json, on this server
    expect(await made.probe("home", "kept")).toMatchObject({ kind: "probed", room: { left: 80 } });
    expect(made.sent.map((one) => one.token)).toEqual([
      "tok-test-a",
      "tok-test-b",
      "tok-test-kept",
    ]);
  } finally {
    await made.close();
  }
});

test("a probe's room shows in Accounts with source probe and its time, so its age shows", async () => {
  const made = await side();
  try {
    made.replies["tok-test-a"] = { status: 200, headers: unified(0.78, 0.3) };
    expect((await made.probe("home", "tokA")).kind).toBe("probed");
    made.clock.advance(4 * 60_000);

    const book = await made.book();
    const login = book.logins.find((one) => one.key === `tok:${hex("tok-test-a")}`);
    expect(login).toMatchObject({
      kind: "token",
      status: "low",
      room: { left: 22, source: "probe", at: "2026-12-21T12:00:00.000Z" },
    });
    expect(login?.places.map((one) => one.provider)).toEqual(["tokA", "twin", "twinH"]);

    // a token no probe has read stays not checked
    expect(book.logins.find((one) => one.key === `tok:${hex("tok-test-c")}`)).toMatchObject({
      status: "notchecked",
      room: { left: null, source: "none" },
    });
  } finally {
    await made.close();
  }
});

test("the schedule probes all enabled token logins, once a token, every 30 minutes", async () => {
  const made = await side();
  try {
    // tokB was probed 10 minutes ago: not due yet
    expect((await made.probe("home", "tokB")).kind).toBe("probed");
    made.clock.advance(10 * 60_000);
    made.sent.length = 0;

    // every server Mission reads, each with its own daemon config; home's tokA token on box A is not probed twice
    expect(await made.scope.run(probesDue, {})).toMatchObject([
      { server: "home", provider: "tokA" },
      { server: "home", provider: "kept" },
      { server: "home", provider: "tokC" },
      { server: "srv_a", provider: "tokH" },
    ]);
    const round = await made.scope.run(probeRound, {});
    expect(round.map((one) => [one.server, one.provider, one.answer.kind])).toEqual([
      ["home", "tokA", "probed"],
      ["home", "kept", "probed"],
      ["home", "tokC", "probed"],
      ["srv_a", "tokH", "probed"],
    ]);
    expect(made.sent.map((one) => one.token)).toEqual([
      "tok-test-a",
      "tok-test-kept",
      "tok-test-c",
      "tok-test-h",
    ]);

    // 21 minutes on, tokB is due; the two just probed are not
    made.clock.advance(21 * 60_000);
    expect(await made.scope.run(probesDue, {})).toMatchObject([
      { server: "home", provider: "tokB" },
    ]);
    made.clock.advance(PROBE_EVERY);
    expect((await made.scope.run(probesDue, {})).map((one) => one.provider)).toEqual([
      "tokA",
      "tokB",
      "kept",
      "tokC",
      "tokH",
    ]);
  } finally {
    await made.close();
  }
});

test("without rotation every listed, enabled token is due once, including linked logins", async () => {
  const made = await side();
  try {
    writeFileSync(`${made.root}/config.json`, "{}");
    const home = made.servers.home;
    if (!home || home === "throw") throw new Error("missing fixture");

    home.providers.hidden = {
      extends: "claude",
      env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-hidden" },
    };
    home.providers.off = {
      extends: "claude",
      enabled: false,
      env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-off" },
    };
    home.entries.push("off");

    const due = await made.scope.run(probesDue, {});
    expect(due.map((one) => [one.server, one.provider])).toEqual([
      ["home", "tokA"],
      ["home", "tokB"],
      ["home", "kept"],
      ["home", "tokC"],
      ["srv_a", "tokH"],
    ]);
  } finally {
    await made.close();
  }
});

test("401 and 403 wait a day except for a replacement token or Probe now", async () => {
  const made = await side();
  try {
    const due = async () => (await made.scope.run(probesDue, {})).map((one) => one.provider);
    made.replies["tok-test-b"] = { status: 401, headers: {} };
    made.replies["tok-test-h"] = { status: 403, headers: {} };
    made.replies["tok-test-c"] = { status: 503, headers: {} };

    await made.scope.run(probeRound, {});
    made.clock.advance(PROBE_EVERY);
    expect(await due()).toEqual(["tokA", "kept", "tokC"]);

    // The same cooldown survives a restart with only the saved attempts.
    made.scope.resolve(probesLive).tried.clear();
    expect(await due()).toEqual(["tokA", "kept", "tokC"]);

    const home = made.servers.home;
    if (!home || home === "throw") throw new Error("missing fixture");
    home.providers.tokB = {
      extends: "claude",
      env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-replaced" },
    };
    expect(await due()).toContain("tokB");

    made.clock.advance(24 * 3600_000 - PROBE_EVERY - 1);
    expect(await due()).not.toContain("tokH");
    made.clock.advance(1);
    expect(await due()).toContain("tokH");

    await made.probe("srv_a", "tokH");
    delete made.replies["tok-test-h"];
    expect((await made.probe("srv_a", "tokH")).kind).toBe("probed");
    made.clock.advance(PROBE_EVERY);
    expect(await due()).toContain("tokH");
  } finally {
    await made.close();
  }
});

test.each([
  ["production", "1", true],
  ["production", "", false],
  ["test", "1", false],
] as const)("automatic probes in %s with APP_TOKEN_PROBES=%s", async (mode, flag, scheduled) => {
  const made = await side();
  const probes = accountProbes();
  const scope = await createScope({
    clock: made.clock,
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({
        url: "ws://test/ws",
        env: { NODE_ENV: mode, APP_TOKEN_PROBES: flag, APP_STATE_DIR: `${made.root}/state` },
      }),
      missionPage({
        env: { HOME: made.root, MISSION_CONFIG: `${made.root}/config.json` },
        ledgers: `${made.root}/ledgers`,
        host: hostOf({ backend: disk }),
      }),
      probes,
    ],
    presets: made.presets,
  }).ready;
  try {
    expect(made.sent).toEqual([]);
    made.clock.advance(5 * 60_000);
    if (!scheduled) {
      expect(scope.resolve(probeSchedule).every).toBe(0);
      expect(made.sent).toEqual([]);
      return;
    }
    await expect
      .poll(() => made.sent.map((one) => one.token))
      .toEqual(["tok-test-a", "tok-test-b", "tok-test-kept", "tok-test-c", "tok-test-h"]);
    expect(await scope.run(accountProbe, { input: { server: "home", provider: "sub" } })).toEqual({
      kind: "refused",
      why: "not a token",
    });
  } finally {
    await scope.close();
    await made.close();
  }
});

/** A token login's key, as the book and the files name it. */
const keyOf = (token: string) => `tok:${hex(token)}`;

/** The two windows of the probes in these tests, at 30 % and 10 %. */
const last = {
  left: 70,
  resetsAt: new Date(resetsIn(3) * 1000).toISOString(),
  source: "probe",
  at: "2026-12-21T12:00:00.000Z",
};

/** the same with each limit, as the list has it */
const shown = {
  ...last,
  of: "5 hours",
  windows: [
    { name: "5 hours", left: 70, resetsAt: new Date(resetsIn(3) * 1000).toISOString() },
    { name: "Week", left: 90, resetsAt: new Date(resetsIn(48) * 1000).toISOString() },
  ],
};

test("a server that does not answer: its login keeps its last number and time, and names the server", async () => {
  const made = await side();
  try {
    made.replies["tok-test-h"] = { status: 200, headers: unified(0.3, 0.1) };
    expect((await made.probe("srv_a", "tokH")).kind).toBe("probed");
    expect((await made.book()).kept).toBeUndefined();

    const up = made.servers.srv_a;
    if (!up) throw new Error("missing fixture");
    made.servers.srv_a = "throw";
    made.clock.advance(40 * 60_000);
    const silent = { kind: "silent", servers: "Box A" };
    const kept = [{ key: keyOf("tok-test-h"), name: "tokH", room: { ...shown, missed: silent } }];
    let book = await made.book();
    expect(book.kept).toEqual(kept);
    // it is no login of the list: no move, pause or remove can take it
    expect(book.logins.some((one) => one.key === keyOf("tok-test-h"))).toBe(false);

    // the same when the link says the host is offline, so nothing asks it
    made.box.status = "offline";
    expect((await made.book()).kept).toEqual(kept);

    // it answers again: a login of the list, with no reason
    made.box.status = "online";
    made.servers.srv_a = up;
    book = await made.book();
    expect(book.kept).toBeUndefined();
    expect(book.logins.find((one) => one.key === keyOf("tok-test-h"))?.room).toEqual(last);
  } finally {
    await made.close();
  }
});

test("the link's list of hosts fails: Mission does not say that a token is on no machine", async () => {
  const made = await side();
  try {
    made.replies["tok-test-h"] = { status: 200, headers: unified(0.3, 0.1) };
    await made.probe("srv_a", "tokH");
    await made.book();

    // one failed read: no host is known now, so none answered that it has no such token
    made.listed.fails = true;
    const kept = async () => (await made.book()).kept;
    const silent = { kind: "silent", servers: "The linked servers" };
    const login = { key: keyOf("tok-test-h"), name: "tokH", room: { ...shown, missed: silent } };
    expect(await kept()).toEqual([login]);

    made.listed.fails = false;
    expect(await kept()).toBeUndefined();
  } finally {
    await made.close();
  }
});

test("a token on no machine now: its login keeps its last number and says so, for a week", async () => {
  const made = await side();
  try {
    made.replies["tok-test-b"] = { status: 200, headers: unified(0.3, 0.1) };
    expect((await made.probe("home", "tokB")).kind).toBe("probed");
    await made.book();

    // another token took its place in the config
    const home = made.servers.home;
    if (!home || home === "throw") throw new Error("missing fixture");
    home.providers.tokB = { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-new" } };
    made.clock.advance(40 * 60_000);
    const key = keyOf("tok-test-b");
    const kept = [{ key, name: "tokB", room: { ...shown, missed: { kind: "nowhere" } } }];
    const book = await made.book();
    expect(book.kept).toEqual(kept);
    expect(JSON.stringify(book) + readFileSync(made.file, "utf8")).not.toContain("tok-test-");

    // a probe from before this release did not keep where: with no name, on no machine, it says nothing and is left out
    const { probes } = JSON.parse(readFileSync(made.file, "utf8"));
    writeFileSync(
      made.file,
      JSON.stringify({ probes: probes.map((one: Probe) => ({ ...one, on: undefined })) }),
    );
    expect((await made.book()).kept).toBeUndefined();

    // a server that did not answer may hold it: Mission does not say that no machine has it; its short hash names it
    made.box.status = "offline";
    const [silent] = (await made.book()).kept ?? [];
    expect(silent?.name).toBe(`Claude (${key.slice(4, 8)}…)`);
    expect(silent?.room.missed).toEqual({ kind: "silent", servers: "Box A" });
    made.box.status = "online";

    // its longest window is over: the number says nothing more
    made.clock.advance(7 * 24 * 3600_000);
    expect((await made.book()).kept).toBeUndefined();
  } finally {
    await made.close();
  }
});

test("a refused login keeps its words when its token goes; one Mission took off does not come back", async () => {
  const made = await side();
  try {
    await made.probe("home", "tokB");
    await made.probe("home", "tokC");
    made.replies["tok-test-b"] = { status: 403, headers: {} };
    await made.probe("home", "tokB");
    await made.book();

    const home = made.servers.home;
    if (!home || home === "throw") throw new Error("missing fixture");
    delete home.providers.tokB;
    delete home.providers.tokC;
    home.entries = home.entries.filter((one) => one !== "tokB" && one !== "tokC");
    await made.scope.run(forgetLogin, { input: { server: "home", provider: "tokC" } });

    const { kept } = await made.book();
    expect(kept?.map((one) => one.name)).toEqual(["tokB"]);
    expect(kept?.[0]?.room).toMatchObject({ failed: { why: "request failed: status 403" } });
    expect(kept?.[0]?.room.missed).toBeUndefined();
  } finally {
    await made.close();
  }
});

test("a server the schedule could not read: its login says so until a pass reads it", async () => {
  const made = await side();
  try {
    made.replies["tok-test-h"] = { status: 200, headers: unified(0.3, 0.1) };
    await made.probe("srv_a", "tokH");
    const room = async () =>
      (await made.book()).logins.find((one) => one.key === keyOf("tok-test-h"))?.room;

    made.clock.advance(PROBE_EVERY);
    made.garbled.add("srv_a");
    await made.scope.run(probeRound, {});
    made.garbled.clear();
    expect(await room()).toEqual({ ...last, missed: { kind: "silent", servers: "Box A" } });

    await made.scope.run(probeRound, {});
    expect((await room())?.missed).toBeUndefined();
  } finally {
    await made.close();
  }
});

test("a failed probe keeps the last room and says why; a token never reaches an answer, a file or an error", async () => {
  const made = await side();
  try {
    made.replies["tok-test-a"] = { status: 200, headers: unified(0.3, 0.1) };
    expect((await made.probe("home", "tokA")).kind).toBe("probed");
    made.clock.advance(30 * 60_000);

    made.replies["tok-test-a"] = { status: 401, headers: {} };
    expect(await made.probe("home", "tokA")).toEqual({
      kind: "refused",
      why: "request failed: status 401",
    });
    let book = await made.book();
    const key = `tok:${hex("tok-test-a")}`;
    expect(book.logins.find((one) => one.key === key)?.room).toEqual({
      left: 70,
      resetsAt: new Date(resetsIn(3) * 1000).toISOString(),
      source: "probe",
      at: "2026-12-21T12:00:00.000Z",
      failed: { why: "request failed: status 401", at: "2026-12-21T12:30:00.000Z" },
    });

    // the network fails: its error text (with the token in it) is not passed on
    made.replies["tok-test-c"] = "throw";
    const down = await made.probe("home", "tokC");
    expect(down).toEqual({ kind: "refused", why: "request failed: no answer" });
    book = await made.book();
    expect(book.logins.find((one) => one.key === `tok:${hex("tok-test-c")}`)?.room).toMatchObject({
      left: null,
      source: "none",
      failed: { why: "request failed: no answer" },
    });

    // a good probe again clears the failure
    made.replies["tok-test-a"] = { status: 200, headers: unified(0.5, 0.1) };
    expect(await made.probe("home", "tokA")).toMatchObject({ kind: "probed", room: { left: 50 } });
    expect((await made.book()).logins.find((one) => one.key === key)?.room.failed).toBeUndefined();

    const text = readFileSync(made.file, "utf8");
    for (const seen of [text, JSON.stringify(book), JSON.stringify(down)]) {
      expect(seen).not.toContain("tok-test");
    }
    expect(JSON.parse(text).probes.map((one: { key: string }) => one.key)).toEqual([
      `tok:${hex("tok-test-c")}`,
      key,
    ]);
  } finally {
    await made.close();
  }
});

test("a probe by hand is refused, with why, for a login that is not a token or whose token cannot be read", async () => {
  const made = await side();
  try {
    expect(await made.probe("home", "sub")).toEqual({ kind: "refused", why: "not a token" });
    expect(await made.probe("home", "codex")).toEqual({ kind: "refused", why: "not a token" });
    // a host's Claude profile keeps its login in a folder Mission cannot read
    expect(await made.probe("srv_a", "far")).toEqual({
      kind: "refused",
      why: "token not readable on that server",
    });
    expect(await made.probe("srv_down", "tokA")).toEqual({
      kind: "refused",
      why: "token not readable on that server",
    });
    // a host's token in its daemon config is read there
    expect(await made.probe("srv_a", "tokH")).toMatchObject({ kind: "probed" });
    expect(made.sent.map((one) => one.token)).toEqual(["tok-test-h"]);

    // a daemon config Mission cannot read says so; it does not call the login not a token
    made.garbled.add("home");
    expect(await made.probe("home", "tokA")).toEqual({
      kind: "refused",
      why: "token not readable on that server",
    });
    made.garbled.delete("home");

    // an answer with no usage headers: the limiter did not run
    made.replies["tok-test-a"] = { status: 200, headers: {} };
    expect(await made.probe("home", "tokA")).toEqual({
      kind: "refused",
      why: "request failed: status 200",
    });
  } finally {
    await made.close();
  }
});

test("keeping a probe never fails: a file that does not read is left as it is, and says why", async () => {
  const made = await side();
  try {
    // the path is a folder: it cannot be read as a file
    mkdirSync(made.file, { recursive: true });
    const said = await made.scope.run(probeKeep, {
      input: {
        path: made.file,
        key: `tok:${hex("tok-test-a")}`,
        at: "2026-12-21T12:00:00.000Z",
        outcome: { kind: "failed", why: "request failed: status 500" },
      },
    });
    expect(said).toMatch(/^Could not read the probes, so they stay as they were: /);
    expect(
      await made.scope.run(probeKeep, {
        input: {
          path: "",
          key: `tok:${hex("tok-test-a")}`,
          at: "",
          outcome: { kind: "failed", why: "x" },
        },
      }),
    ).toBe("");
    // the probe still answers; its outcome is not kept
    expect(await made.probe("home", "tokA")).toMatchObject({ kind: "probed", room: { left: 80 } });
  } finally {
    await made.close();
  }
});

test("an answer with no figure (no utilization, remaining or rejected window) keeps the last good probe", async () => {
  const made = await side();
  try {
    made.replies["tok-test-a"] = { status: 200, headers: unified(0.3, 0.1) };
    expect((await made.probe("home", "tokA")).kind).toBe("probed");
    made.clock.advance(60_000);

    made.replies["tok-test-a"] = {
      status: 200,
      headers: {
        "anthropic-ratelimit-unified-5h-status": "allowed",
        "anthropic-ratelimit-unified-5h-reset": String(resetsIn(2)),
      },
    };
    expect(await made.probe("home", "tokA")).toEqual({
      kind: "refused",
      why: "request failed: status 200",
    });
    const room = (await made.book()).logins.find(
      (one) => one.key === `tok:${hex("tok-test-a")}`,
    )?.room;
    expect(room).toMatchObject({
      left: 70,
      at: "2026-12-21T12:00:00.000Z",
      failed: { why: "request failed: status 200", at: "2026-12-21T12:01:00.000Z" },
    });
  } finally {
    await made.close();
  }
});

test("one probe in flight for a login: a second ask joins it; an older probe ending last never wins", async () => {
  const made = await side();
  try {
    let open = () => {};
    made.holds["tok-test-a"] = new Promise<void>((done) => {
      open = done;
    });
    const first = made.probe("home", "tokA");
    await expect.poll(() => made.sent.length).toBe(1);
    made.clock.advance(60_000);
    // the same token through another profile is the same login
    const second = made.probe("home", "twin");
    await expect.poll(() => made.sent.length).toBe(1);
    open();
    const [one, two] = await Promise.all([first, second]);
    expect(one).toMatchObject({
      kind: "probed",
      room: { left: 80, at: "2026-12-21T12:00:00.000Z" },
    });
    expect(two).toEqual(one);
    expect(made.sent.map((sent) => sent.token)).toEqual(["tok-test-a"]);

    // a newer probe is kept; an older one that ends after it does not replace it
    const key = `tok:${hex("tok-test-a")}`;
    const windows = [{ id: "5h", usedPct: 99, resetsAt: "", status: "allowed" }];
    expect(
      await made.scope.run(probeKeep, {
        input: {
          path: made.file,
          key,
          at: "2026-12-21T11:00:00.000Z",
          outcome: { kind: "read", windows },
        },
      }),
    ).toBe("");
    const kept = JSON.parse(readFileSync(made.file, "utf8")).probes;
    expect(kept.map((probe: { at: string }) => probe.at)).toEqual(["2026-12-21T12:00:00.000Z"]);
  } finally {
    await made.close();
  }
});

test("a probes file that cannot be kept: the schedule still waits 30 minutes after a try", async () => {
  const made = await side();
  try {
    // the state folder is a file: nothing can be kept there
    writeFileSync(`${made.root}/state`, "not a folder");
    expect(await made.probe("home", "tokB")).toMatchObject({ kind: "probed", room: { left: 80 } });

    made.clock.advance(10 * 60_000);
    expect((await made.scope.run(probesDue, {})).map((one) => one.provider)).toEqual([
      "tokA",
      "kept",
      "tokC",
      "tokH",
    ]);

    made.clock.advance(20 * 60_000);
    expect((await made.scope.run(probesDue, {})).map((one) => one.provider)).toContain("tokB");
  } finally {
    await made.close();
  }
});

test("a round of the schedule reads each server's daemon config once, and leaves out a host that is slow", async () => {
  const made = await side();
  try {
    const round = await made.scope.run(probeRound, {});
    expect(round.map((one) => [one.server, one.provider, one.answer.kind])).toEqual([
      ["home", "tokA", "probed"],
      ["home", "tokB", "probed"],
      ["home", "kept", "probed"],
      ["home", "tokC", "probed"],
      ["srv_a", "tokH", "probed"],
    ]);
    // the whole round: one listHosts and one config read for each server, none again for each probe
    expect(made.calls.filter((one) => /listHosts|getDaemonConfig/.test(one))).toEqual([
      "home listHosts",
      "home getDaemonConfig",
      "srv_a getDaemonConfig",
    ]);
    expect(JSON.stringify(round)).not.toContain("tok-test");

    // box A does not answer: after HOST_MS the round goes on with this server's logins
    made.clock.advance(PROBE_EVERY);
    made.slow.add("srv_a");
    made.sent.length = 0;
    const late = made.scope.run(probeRound, {});
    await expect
      .poll(() => made.calls.filter((one) => one === "srv_a getDaemonConfig").length)
      .toBe(2);
    made.clock.advance(5_000);
    expect((await late).map((one) => [one.server, one.provider])).toEqual([
      ["home", "tokA"],
      ["home", "tokB"],
      ["home", "kept"],
      ["home", "tokC"],
    ]);
    expect(made.sent.map((one) => one.token)).toEqual([
      "tok-test-a",
      "tok-test-b",
      "tok-test-kept",
      "tok-test-c",
    ]);

    // "Probe now" on the slow host waits HOST_MS too, then says why
    const now = made.probe("srv_a", "tokH");
    await expect
      .poll(() => made.calls.filter((one) => one === "srv_a getDaemonConfig").length)
      .toBe(3);
    made.clock.advance(5_000);
    expect(await now).toEqual({ kind: "refused", why: "token not readable on that server" });
  } finally {
    await made.close();
  }
});

test("the probes file keeps the newest outcome of each kind: late ones never undo newer ones", async () => {
  const made = await side();
  try {
    const key = `tok:${hex("tok-test-a")}`;
    const windows = [{ id: "5h", usedPct: 10, resetsAt: "", status: "allowed" }];
    const at = (minute: number) => `2026-12-21T12:0${minute}:00.000Z`;
    const next = (
      before: Probe[],
      minute: number,
      outcome: { kind: "read"; windows: typeof windows } | { kind: "failed"; why: string },
    ) => made.scope.run(probeNext, { input: { before, key, at: at(minute), outcome } });
    const failed = { kind: "failed", why: "request failed: status 500" } as const;
    const read = { kind: "read", windows } as const;

    // good at :1, failed at :3; a good read that started at :2 ends last: the newer failure stays
    const good = await next([], 1, read);
    const broke = await next(good, 3, failed);
    expect(await next(broke, 2, read)).toEqual([
      { key, at: at(2), windows, failed: { why: failed.why, at: at(3) } },
    ]);
    // a good read after the failure clears it
    expect(await next(broke, 4, read)).toEqual([{ key, at: at(4), windows, failed: null }]);
    // a failure that started before a newer one, or before a newer good read, changes nothing
    expect(await next(broke, 2, { kind: "failed", why: "request failed: no answer" })).toEqual(
      broke,
    );
    expect(await next(good, 0, failed)).toEqual(good);
  } finally {
    await made.close();
  }
});

test("a restart after dispatch keeps the scheduled wait even if the answer was lost", async () => {
  const made = await side();
  let release = () => {};
  made.holds["tok-test-a"] = new Promise<void>((done) => {
    release = done;
  });
  const first = made.scope.run(probeRound, {});
  try {
    await expect.poll(() => made.sent.length).toBe(1);
    // A fresh server has only the file as it stood when the old one sent the request.
    delete made.holds["tok-test-a"];
    made.clock.advance(5 * 60_000);
    const restarted = await createScope({
      clock: made.clock,
      capsules: [
        exits({ file: process.env.TINKER_EXITS }),
        paseoServer({ url: "ws://test/ws", env: { APP_STATE_DIR: made.root + "/state" } }),
      ],
      presets: made.presets,
    }).ready;
    try {
      const round = await restarted.run(probeRound, {});
      expect(round.some((one) => one.provider === "tokA")).toBe(false);
      expect(made.sent.filter((one) => one.token === "tok-test-a").length).toBe(1);

      // The original round drains after the replacement has probed the rest.
      release();
      await first;
      expect(made.sent).toHaveLength(5);
      made.clock.advance(PROBE_EVERY - 5 * 60_000);
      expect((await restarted.run(probesDue, {})).map((one) => one.provider)).toEqual(["tokA"]);
    } finally {
      await restarted.close();
    }
  } finally {
    release();
    await first;
    await made.close();
  }
});

test("a queued scheduled probe respects a manual refusal received during the round", async () => {
  const made = await side();
  let release = () => {};
  made.holds["tok-test-a"] = new Promise<void>((done) => {
    release = done;
  });

  made.replies["tok-test-b"] = { status: 401, headers: {} };
  const round = made.scope.run(probeRound, {});
  try {
    await expect.poll(() => made.sent.length).toBe(1);
    expect((await made.probe("home", "tokB")).kind).toBe("refused");

    release();
    await round;
    expect(made.sent.filter((one) => one.token === "tok-test-b").length).toBe(1);
  } finally {
    release();
    await round;
    await made.close();
  }
});

test("an automatic request needs a durable attempt, a manual one can still run", async () => {
  const made = await side();
  try {
    writeFileSync(made.root + "/state", "not a folder");
    const round = await made.scope.run(probeRound, {});
    expect(round[0]?.answer).toEqual({
      kind: "refused",
      why: "Could not save the scheduled attempt",
    });
    expect(made.sent.length).toBe(0);

    expect((await made.probe("home", "tokA")).kind).toBe("probed");
    expect(made.sent.length).toBe(1);
  } finally {
    await made.close();
  }
});
