import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { test, expect } from "vite-plus/test";

import type { AccountRequest } from "@/paseo/account-contract";
import { accountInventory, accountChange } from "@/paseo/accounts.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import { pairAccount, loginProcess, loginPrompt } from "@/paseo/pairing.server";
import { cli, signedIn } from "@/paseo/profile-cli.server";

import { loginWorkspace } from "./browser/login-workspace";
import { fakeLink } from "./browser/paseo-side";

async function fixture() {
  const calls: { method: string; args: readonly unknown[]; server?: string }[] = [];
  const entry = {
    id: "lead",
    provider: "a",
    background: true,
    model: "current",
    currentModeId: "auto",
    thinkingOptionId: "high",
    labels: { role: "lead", project: "demo", mission: "fix" },
  };
  const config = {
    providers: {
      a: { extends: "codex", enabled: true, env: { CODEX_HOME: "/a" } },
      b: { extends: "codex", env: { CODEX_HOME: "/b" } },
    },
    agentProfiles: [{ id: "other", provider: "b", name: "Unrelated", model: "old" }],
  };
  const state = {
    wrong: false,
    full: false,
    pending: false,
    login: "LOGIN_YES",
    exit: 0,
    logged: true,
  };

  const fake = fakeLink([], false, {
    call: async (method, args = [], server) => {
      calls.push({ method, args, server });
      const reads: Record<string, () => unknown> = {
        getLastServerInfoMessage: () => ({ serverId: state.wrong ? "wrong" : (server ?? "home") }),
        getDaemonConfig: () => structuredClone({ config }),
        getProvidersSnapshot: () => ({
          entries: ["a", "b"].map((provider) => ({
            provider,
            status: "ready",
            source: "custom",
            models: [{ id: "new", thinkingOptions: [{ id: "high" }] }],
          })),
        }),
        listProviderUsage: () => ({
          providers: [
            { providerId: "b", status: "available", windows: [{ usedPct: state.full ? 100 : 30 }] },
          ],
        }),
        createProjectDirectory: () => loginWorkspace(method, args, server),
        createWorkspace: () => loginWorkspace(method, args, server),
        createTerminal: () => ({ terminal: { id: "temp" } }),
        captureTerminal: () => ({ lines: [state.login] }),
        killTerminal: () => ({}),
        switchAgentProvider: () => {
          if (!state.pending) entry.provider = "b";
          return {};
        },
      };
      if (reads[method]) return reads[method]();

      switch (method) {
        case "fetchAgents": {
          expect(args[0]).toMatchObject({ filter: { includeBackground: true } });
          return JSON.stringify(args[0]).includes("cursor")
            ? { entries: [{ agent: { ...entry } }], pageInfo: { nextCursor: null } }
            : {
                entries: [
                  { agent: { ...entry, id: "archived", archivedAt: "yesterday" } },
                  { agent: { ...entry, id: "chat", labels: {} } },
                ],
                pageInfo: { nextCursor: "next" },
              };
        }
        case "patchDaemonConfig": {
          const patch = JSON.parse(JSON.stringify(args[0]));
          if (patch.providers) config.providers.a.enabled = patch.providers.a.enabled;
          if (patch.agentProfiles) config.agentProfiles = patch.agentProfiles;
          return { config };
        }
        default:
          throw new Error("Unexpected call " + method);
      }
    },
  });
  const run = async () =>
    state.logged
      ? { code: 0, out: "Logged in using API key: secret-suffix" }
      : { code: 1, out: "unavailable" };
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [
      preset(link, async () => fake.link),
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
      preset(
        loginProcess,
        async () => async (base: string, folder: string, _own: string, job: { exit?: number }) => {
          expect(base).toBe("codex");
          expect(folder).toBe("/b");
          job.exit = state.exit;
        },
      ),
    ],
  }).ready;
  return {
    scope,
    state,
    config,
    calls,
    entry,
    change: (input: AccountRequest) => scope.run(accountChange, { input }),
  };
}

const disable = {
  action: "disable",
  id: "a",
  server: "away",
  replacement: "b",
  leads: ["lead"],
} as const;

test("a remote lead on page two moves in place and only its host is changed, then enabled again", async () => {
  const { scope, change, calls, entry, config } = await fixture();
  try {
    const { book } = await scope.run(accountInventory, { input: { server: "away" } });
    expect(book.entries[0]?.leads).toEqual([{ id: "lead", name: "demo/fix", background: true }]);
    expect(JSON.stringify(book)).not.toContain("CODEX_HOME");

    expect((await change({ ...disable, leads: ["lead"] })).ok).toBe(true);
    expect(entry.provider).toBe("b");
    expect(config.providers.a.enabled).toBe(false);

    expect(calls.filter((one) => one.method === "switchAgentProvider")).toMatchObject([
      {
        server: "away",
        args: [
          "lead",
          {
            provider: "b",
            model: "current",
            modeId: "auto",
            thinkingOptionId: "high",
            activeTurnBehavior: "queue",
          },
        ],
      },
    ]);
    expect(
      calls
        .filter((one) => one.method !== "getLastServerInfoMessage")
        .every((one) => one.server === "away"),
    ).toBe(true);
    expect(calls.find((one) => one.method === "killTerminal")?.args).toEqual(["temp"]);

    expect(calls.find((one) => one.method === "patchDaemonConfig")?.args).toEqual([
      { providers: { a: { enabled: false } } },
    ]);
    expect((await change({ action: "enable", id: "a", server: "away" })).ok).toBe(true);
    expect(entry.provider).toBe("b");
  } finally {
    await scope.close();
  }
});

test("wrong host, stale plan, alias, full quota, failed login and unverified queued moves never disable", async () => {
  const { scope, change, state, config, calls } = await fixture();
  const move = () => change({ ...disable, leads: ["lead"] });
  try {
    state.wrong = true;
    expect((await move()).ok).toBe(false);

    state.wrong = false;
    expect((await change({ ...disable, leads: [] })).ok).toBe(false);
    config.providers.b.env.CODEX_HOME = "/a";

    expect((await move()).ok).toBe(false);
    config.providers.b.env.CODEX_HOME = "/b";
    state.full = true;

    expect((await move()).ok).toBe(false);
    state.full = false;
    state.login = "LOGIN_NO";

    expect((await move()).ok).toBe(false);
    expect(calls.some((one) => one.method === "switchAgentProvider")).toBe(false);
    state.login = "LOGIN_YES";

    state.pending = true;
    expect((await move()).ok).toBe(false);
    expect(calls.some((one) => one.method === "patchDaemonConfig")).toBe(false);
  } finally {
    await scope.close();
  }
}, 15000);

test("defaults are host-specific and leave unrelated profiles intact", async () => {
  const { scope, change, config } = await fixture();
  const request = {
    server: "home",
    action: "defaults",
    model: "new",
    thinking: "high",
    id: "b",
  } as const;
  try {
    expect((await change({ ...request, model: "unknown" })).ok).toBe(false);
    expect((await change(request)).ok).toBe(true);

    expect(config.agentProfiles).toMatchObject([
      { id: "other", model: "old" },
      { id: "mission-b", model: "new", thinkingOptionId: "high" },
    ]);
    expect((await change({ ...request, model: "", thinking: "" })).ok).toBe(true);
    expect(config.agentProfiles).toHaveLength(1);

    expect((await change({ server: "home", action: "check", id: "b" })).ok).toBe(true);
  } finally {
    await scope.close();
  }
});

test("a successful login process alone cannot verify a profile, and prompts never return raw output", async () => {
  const { scope, state } = await fixture();
  const start = () => scope.run(pairAccount, { input: { action: "start", id: "b", attempt: "" } });
  const poll = (attempt: string) =>
    scope.run(pairAccount, { input: { action: "poll", id: "b", attempt } });
  try {
    const prompt = (text: string, base = "claude") =>
      scope.run(loginPrompt, { input: { base, text } });
    expect(prompt("https://claude.ai.evil.invalid/oauth/authorize?state=1")).toBeUndefined();
    const url =
      "https://claude.ai/oauth/authorize?state=ab&response_type=code&code_challenge=cd";

    expect(prompt("\x1b]8;;" + url)).toBeUndefined();
    expect(prompt("\x1b]8;;" + url + "\x07short\x1b]8;;\x07")).toEqual({ url });
    expect(prompt("Open " + url + "\nprivate")).toEqual({ url });
    expect(prompt(url + "&access_token=sensitive")).toBeUndefined();
    expect(prompt("https://auth.openai.com/codex/device\nABCD-1234\nsecret", "codex")).toEqual({
      url: "https://auth.openai.com/codex/device",
      code: "ABCD-1234",
    });

    expect(await scope.run(signedIn, { input: { base: "codex", env: {} } })).toEqual({
      signedIn: "yes",
      how: "API key",
    });
    state.logged = false;
    expect((await poll((await start()).attempt ?? "")).phase).toBe("failed");

    state.logged = true;
    expect((await poll((await start()).attempt ?? "")).phase).toBe("finished");
    const attempt = (await start()).attempt ?? "";

    expect(
      (await scope.run(pairAccount, { input: { id: "a", action: "poll", attempt } })).phase,
    ).toBe("failed");
    await scope.run(pairAccount, { input: { id: "b", action: "cancel", attempt } });
    expect((await poll(attempt)).phase).toBe("failed");
  } finally {
    await scope.close();
  }
});

test("each account lists its harness's pins first, in pin order: its own pins, else its base's", async () => {
  const model = (id: string) => ({ id, thinkingOptions: [] });
  const fake = fakeLink([], false, {
    call: async (method) => {
      const reads: Record<string, unknown> = {
        getLastServerInfoMessage: { serverId: "home" },
        getProvidersSnapshot: {
          entries: ["claude", "work"].map((provider) => ({
            provider,
            status: "ready",
            models: ["m1", "m2", "m3"].map(model),
          })),
        },
        getDaemonConfig: {
          config: {
            providers: { claude: { shownModels: ["m3", "m1"] }, work: { extends: "claude" } },
          },
        },
        fetchAgents: { entries: [], pageInfo: { nextCursor: null } },
      };
      return reads[method];
    },
  });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [preset(link, async () => fake.link)],
  }).ready;

  try {
    const { book } = await scope.run(accountInventory, { input: {} });
    expect(book.entries.map((one) => [one.id, one.models.map((model) => model.id)])).toEqual([
      ["claude", ["m3", "m1", "m2"]],
      ["work", ["m3", "m1", "m2"]],
    ]);
  } finally {
    await scope.close();
  }
});

test("a second tap returns the same sign-in, scoped to its server", async () => {
  const { scope, state } = await fixture();
  const start = (server?: string) =>
    scope.run(pairAccount, { input: { action: "start", id: "b", attempt: "", server } });
  try {
    const first = await start();
    expect(first.attempt).toBeTruthy();
    expect(await start()).toEqual(first);
    expect((await start("away")).attempt).not.toBe(first.attempt);

    state.wrong = true;
    expect((await start("elsewhere")).phase).toBe("failed");
  } finally {
    await scope.close();
  }
});

test("a late draft cannot take the outcome from the tab or expose it to a different server", async () => {
  const { scope } = await fixture();
  try {
    const id = "b";
    const start = await scope.run(pairAccount, { input: { id, action: "start", attempt: "" } });
    const attempt = start.attempt ?? "";
    const ask = (server?: string) =>
      scope.run(pairAccount, { input: { id, action: "poll", attempt, server } });
    expect((await ask("away")).phase).toBe("failed");

    await scope.run(pairAccount, {
      input: { id, action: "draft", attempt, value: "ignored", revision: 1 },
    });
    expect((await ask()).phase).toBe("finished");
    expect((await ask()).phase).toBe("finished");
  } finally {
    await scope.close();
  }
});
