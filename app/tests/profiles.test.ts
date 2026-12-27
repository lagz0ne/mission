import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { link, paseoServer } from "@/paseo/bridge.server";
import { cli } from "@/paseo/profile-cli.server";
import { profilesRead } from "@/paseo/profiles.server";

import { fakeLink } from "./browser/paseo-side";

// Settings' profiles: Paseo's providers, each with whether its CLI is signed in, asked with that profile's env only.

/** Paseo's providers as it lists them. */
const listed = {
  entries: [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, source: "builtin" },
    { provider: "work", label: "Claude (work)", status: "ready", enabled: true, source: "custom" },
    { provider: "odd", status: "error", source: "custom" },
    { provider: "codex", label: "Codex", status: "ready", enabled: true, source: "builtin" },
    { provider: "codex-b", label: "Codex B", status: "ready", enabled: true, source: "custom" },
    {
      provider: "opencode",
      label: "OpenCode",
      status: "unavailable",
      enabled: false,
      source: "builtin",
    },
  ],
};

/** The providers' settings in the daemon's config. */
const config = {
  config: {
    providers: {
      claude: { env: { CLAUDE_CODE_OAUTH_TOKEN: "test-token" } },
      work: { extends: "claude", label: "Claude (work)", env: { CLAUDE_CONFIG_DIR: "/p/work" } },
      odd: { extends: "claude" },
      "codex-b": { extends: "codex", env: { CODEX_HOME: "/p/b" } },
    },
  },
};

/** What each CLI says, by the env it was given; each run kept as `<cli> <args> <env>`. */
function clis() {
  const ran: string[] = [];
  const run = async (
    name: string,
    args: readonly string[],
    env: Readonly<Record<string, string>>,
  ) => {
    ran.push(`${name} ${args.join(" ")} ${JSON.stringify(env)}`);
    if (name === "codex") {
      return env.CODEX_HOME
        ? { code: 1, out: "Not logged in" }
        : { code: 0, out: "Logged in using ChatGPT\n" };
    }
    if (env.CLAUDE_CODE_OAUTH_TOKEN) {
      return { code: 0, out: '{"loggedIn":true,"authMethod":"oauth_token"}' };
    }
    return env.CLAUDE_CONFIG_DIR
      ? { code: 1, out: '{"loggedIn":false}' }
      : { code: 1, out: "not json" };
  };
  return { ran, value: { run, exec: run, feed: run, where: async (name: string) => name } };
}

/** What the daemon says of each account's usage: Claude's windows, Codex's error; the others none. */
const usage = {
  providers: [
    {
      providerId: "claude",
      displayName: "Claude",
      status: "available",
      planLabel: "Max 20x",
      windows: [
        { id: "five_hour", label: "5-hour", usedPct: 56, resetsAt: "2026-12-16T09:10:00Z" },
        { id: "weekly", label: "Weekly", usedPct: null },
      ],
    },
    {
      providerId: "codex",
      displayName: "Codex",
      status: "error",
      planLabel: null,
      error: "Login rejected (HTTP 401). Run claude to refresh it. /private/place",
      windows: [],
    },
    {
      providerId: "codex-b",
      displayName: "Codex B",
      status: "unavailable",
      planLabel: null,
      windows: [],
    },
  ],
};

/** The hosts the daemon links to: one online, one offline (not asked), one turned off (not asked). */
const hosts = {
  hosts: [
    { serverId: "srv_box", label: "box", status: "online", enabled: true },
    { serverId: "srv_far", label: null, status: "offline", enabled: true },
    { serverId: "srv_off", label: "off", status: "online", enabled: false },
  ],
};

/** A linked host's usage: its own Claude account. */
const boxUsage = {
  providers: [
    {
      providerId: "claude",
      displayName: "Claude",
      status: "available",
      planLabel: "Max 5x",
      windows: [
        { id: "five_hour", label: "5-hour", usedPct: 12, resetsAt: "2026-12-16T11:00:00Z" },
      ],
    },
  ],
};

/** The daemon's answers by method (and host); `said` answers this daemon's listProviderUsage. */
const answers =
  (said: unknown = usage) =>
  async (method: string, _args?: readonly unknown[], server?: string) => {
    const agents = ["claude", "codex"].map((provider) => ({
      id: provider,
      provider,
      status: "idle",
    }));
    const id = Object(_args?.[0]).agentId;
    const byMethod: Record<string, unknown> = {
      getDaemonConfig: server === "srv_box" ? { config: {} } : config,
      fetchAgents: { entries: agents.map((agent) => ({ agent })), pageInfo: { nextCursor: null } },
      listAgentQueue: { items: [] },
      listUsageReports: {
        reports: [{ sourceId: id, report: usage.providers.find((one) => one.providerId === id) }],
      },
      fetchAgent: { agent: agents.find((one) => one.id === _args?.[0]) },
      getProvidersSnapshot: listed,
      listProviderUsage: server === "srv_box" ? boxUsage : said,
      listHosts: hosts,
    };
    return byMethod[method] ?? config;
  };

async function side(
  call: (method: string, args?: readonly unknown[], server?: string) => Promise<unknown>,
  env: Record<string, string> = {},
) {
  const fake = fakeLink([], false, { call });
  const made = clis();
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({ url: "ws://test/ws", env }),
    ],
    presets: [preset(link, async () => fake.link), preset(cli, async () => made.value)],
  }).ready;
  return { ran: made.ran, scope };
}

test("each profile with whether its CLI is signed in, asked with that profile's env alone", async () => {
  const { ran, scope } = await side(answers());
  const read = await scope.run(profilesRead, { input: {} });
  expect(read).toEqual({
    kind: "read",
    profiles: [
      {
        id: "claude",
        label: "Claude",
        base: "claude",
        custom: false,
        status: "ready",
        enabled: true,
        signedIn: "yes",
        how: "oauth_token",
        usage: {
          plan: "Max 20x",
          windows: [
            { id: "five_hour", label: "5-hour", usedPct: 56, resetsAt: "2026-12-16T09:10:00Z" },
            { id: "weekly", label: "Weekly", usedPct: null, resetsAt: "" },
          ],
          note: "",
        },
      },
      {
        id: "work",
        label: "Claude (work)",
        base: "claude",
        custom: true,
        status: "ready",
        enabled: true,
        signedIn: "no",
        how: "",
        usage: { plan: "", windows: [], note: "" },
      },
      {
        id: "odd",
        label: "odd",
        base: "claude",
        custom: true,
        status: "error",
        enabled: true,
        signedIn: "",
        how: "",
        usage: { plan: "", windows: [], note: "" },
      },
      {
        id: "codex",
        label: "Codex",
        base: "codex",
        custom: false,
        status: "ready",
        enabled: true,
        signedIn: "yes",
        how: "ChatGPT",
        usage: { plan: "", windows: [], note: "Sign in again" },
      },
      {
        id: "codex-b",
        label: "Codex B",
        base: "codex",
        custom: true,
        status: "ready",
        enabled: true,
        signedIn: "no",
        how: "",
        usage: { plan: "", windows: [], note: "No answer from its last check" },
      },
      {
        id: "opencode",
        label: "OpenCode",
        base: "opencode",
        custom: false,
        status: "unavailable",
        enabled: false,
        signedIn: "",
        how: "",
        usage: { plan: "", windows: [], note: "" },
      },
    ],
    // the linked host that is online and on: its own accounts, read through its route
    hosts: [
      {
        serverId: "srv_box",
        name: "box",
        accounts: [
          {
            id: "claude",
            plan: "Max 5x",
            windows: [
              { id: "five_hour", label: "5-hour", usedPct: 12, resetsAt: "2026-12-16T11:00:00Z" },
            ],
            note: "",
          },
        ],
        note: "",
      },
    ],
  });

  // each CLI got only its profile's env; a provider Mission has no check for ran none
  expect(ran.toSorted()).toEqual([
    'claude auth status --json {"CLAUDE_CODE_OAUTH_TOKEN":"test-token"}',
    'claude auth status --json {"CLAUDE_CONFIG_DIR":"/p/work"}',
    'codex login status {"CODEX_HOME":"/p/b"}',
    "codex login status {}",
  ]);

  await scope.close();
});

test("usage that the daemon cannot give, or gives in a shape Mission cannot read: each profile says why, and still shows", async () => {
  for (const [call, note] of [
    [
      async (method: string) => {
        if (method === "listProviderUsage") throw new Error("no usage here");
        return answers()(method);
      },
      "Could not read its usage: No answer from its last check",
    ],
    [
      answers({ odd: true }),
      "Could not read its usage: Paseo's usage list is not one Mission can read.",
    ],
  ] as const) {
    const { scope } = await side(call);
    const read = await scope.run(profilesRead, { input: {} });
    if (read.kind !== "read") throw new Error(`not read: ${read.error}`);
    expect(read.profiles.map((one) => [one.id, one.signedIn, one.usage])).toEqual(
      ["claude", "work", "odd", "codex", "codex-b", "opencode"].map((id) => [
        id,
        { claude: "yes", work: "no", odd: "", codex: "yes", "codex-b": "no", opencode: "" }[id],
        { plan: "", windows: [], note },
      ]),
    );
    await scope.close();
  }
});

test("a host whose usage cannot be read says why; a host list that cannot be read gives no hosts", async () => {
  const { scope } = await side(async (method, args, server) => {
    if (server === "srv_box") throw new Error("route down");
    return answers()(method, args, server);
  });
  const read = await scope.run(profilesRead, { input: {} });
  expect(read.kind === "read" ? read.hosts : read).toEqual([
    {
      serverId: "srv_box",
      name: "box",
      accounts: [],
      note: "Could not read its usage: No answer from its last check",
    },
  ]);
  await scope.close();

  const none = await side(async (method, args, server) => {
    if (method === "listHosts") throw new Error("no hosts here");
    return answers()(method, args, server);
  });
  const alone = await none.scope.run(profilesRead, { input: {} });
  expect(alone.kind === "read" ? alone.hosts : alone).toEqual([]);
  await none.scope.close();
});

test("a daemon that does not answer: the profiles say why", async () => {
  const { scope } = await side(async () => {
    throw new Error("Paseo is down");
  });
  expect(await scope.run(profilesRead, { input: {} })).toEqual({
    kind: "failed",
    error: "Could not read the accounts.",
  });
  await scope.close();
});

test("a CLI runs with a clean env: HOME, PATH and what the profile gives, nothing of the server's own", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const run = await scope.resolve(cli);

  const said = await run.exec("/bin/sh", ["-c", 'echo "$GIVEN|$CLAUDE_CODE_OAUTH_TOKEN|$LANG"'], {
    GIVEN: "mine",
  });
  expect(said).toEqual({ code: 0, out: "mine||C.UTF-8\n" });

  expect((await run.exec("/bin/sh", ["-c", "exit 3"], {})).code).toBe(1);

  await scope.close();
});

test("each account's last check rides on its usage: this server's from home, a host's by its serverId", async () => {
  const dir = mkdtempSync(join(tmpdir(), "checks-"));
  const file = join(dir, ".account-probes.json");
  writeFileSync(
    file,
    JSON.stringify({
      home: {
        read: [],
        beats: [],
        shown: [
          { id: "claude", host: "home", by: "usage", ok: true, why: "", at: 1 },
          {
            id: "work",
            host: "home",
            by: "heartbeat",
            ok: false,
            why: "Login rejected (HTTP 403). /private/place",
            at: 2,
          },
        ],
      },
      srv_box: {
        shown: [
          { id: "claude", host: "box", by: "heartbeat", ok: null, why: "/private/place", at: 3 },
        ],
      },
    }),
  );

  const { scope } = await side(answers(), { APP_LEDGER_DIR: dir });
  const read = await scope.run(profilesRead, { input: {} });
  if (read.kind !== "read") throw new Error("no read");

  expect(read.profiles.map((one) => [one.id, one.usage.check])).toEqual([
    ["claude", { ok: true, why: "", at: 1, by: "usage" }],
    ["work", { ok: false, why: "Sign in again", at: 2, by: "heartbeat" }],
    ["odd", undefined],
    ["codex", undefined],
    ["codex-b", undefined],
    ["opencode", undefined],
  ]);
  expect(read.hosts[0]?.accounts[0]?.check).toEqual({
    ok: null,
    why: "",
    at: 3,
    by: "heartbeat",
  });
  expect(read.hosts[0]?.checks?.claude?.why).toBe("");
  await scope.close();
});

test("the hosts section carries checks too; a checks file that does not read gives none", async () => {
  const dir = mkdtempSync(join(tmpdir(), "checks-"));
  const file = join(dir, ".account-probes.json");
  writeFileSync(
    file,
    JSON.stringify({
      srv_box: {
        shown: [
          {
            id: "claude",
            host: "box",
            by: "heartbeat",
            ok: false,
            why: "Failed to authenticate. API Error: 401 /private/place",
            at: 3,
          },
        ],
      },
    }),
  );

  const { scope } = await side(answers(), { APP_LEDGER_DIR: dir });
  const hostsOnly = await scope.run(profilesRead, { input: { section: "hosts" } });
  expect(hostsOnly.kind === "read" && hostsOnly.hosts[0]?.accounts[0]?.check?.by).toBe("heartbeat");

  expect(JSON.stringify(hostsOnly)).not.toContain("/private/");
  expect(hostsOnly).toMatchObject({ hosts: [{ checks: { claude: { why: "Sign in again" } } }] });

  writeFileSync(file, "not json");
  const again = await scope.run(profilesRead, { input: {} });
  expect(again.kind === "read" && again.profiles.some((one) => one.usage.check)).toBe(false);
  await scope.close();
});
