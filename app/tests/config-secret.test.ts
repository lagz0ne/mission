import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { callOf, hiddenValue, link, paseoServer } from "@/paseo/bridge.server";

import { fakeLink } from "./browser/paseo-side";

// Paseo keeps a provider's env in its config in plain text, a Claude token among it (CLAUDE_CODE_OAUTH_TOKEN), and
// getDaemonConfig gives it to any client. A tab, or a plugin in it, sees the names only; it cannot write an env back.

const secret = "sk-ant-oat01-not-a-real-token";

/** The server's side on a daemon that answers config calls with `config`; each call it gets is kept. */
async function side(config: unknown) {
  const asked: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      asked.push(`${method} ${JSON.stringify(args)}`);
      return method === "listHosts" ? { hosts: [{ env: { A: secret } }] } : config;
    },
  });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [preset(link, async () => fake.link)],
  }).ready;
  const call = (method: string, args: unknown[] = [], server?: string) =>
    scope.run(callOf, { input: { method, args, server } });
  return { asked, call, close: () => scope.close() };
}

test("a provider's env reaches a tab by its names, the values hidden; the rest as it is", async () => {
  const { call, close } = await side({
    requestId: "r",
    config: {
      providers: {
        claude: {
          label: "Claude",
          env: { CLAUDE_CODE_OAUTH_TOKEN: secret, CLAUDE_CONFIG_DIR: "/p/c" },
        },
        codex: { enabled: false },
      },
      tailscale: { enabled: false },
    },
  });

  const read = await call("getDaemonConfig");
  expect(read).toEqual({
    kind: "done",
    value: {
      requestId: "r",
      config: {
        providers: {
          claude: {
            label: "Claude",
            env: { CLAUDE_CODE_OAUTH_TOKEN: hiddenValue, CLAUDE_CONFIG_DIR: hiddenValue },
          },
          codex: { enabled: false, env: {} },
        },
        tailscale: { enabled: false },
      },
    },
  });
  expect(JSON.stringify(read)).not.toContain(secret);

  // another call's answer is not a config: as the daemon gave it
  expect(await call("listHosts")).toEqual({
    kind: "done",
    value: { hosts: [{ env: { A: secret } }] },
  });

  await close();
});

test("a config with no providers, or an answer that is no config, goes as it is", async () => {
  const none = await side({ requestId: "r", config: { tailscale: { enabled: true } } });
  expect(await none.call("getDaemonConfig")).toEqual({
    kind: "done",
    value: { requestId: "r", config: { tailscale: { enabled: true } } },
  });
  await none.close();

  const odd = await side(null);
  expect(await odd.call("getDaemonConfig")).toEqual({ kind: "done", value: null });
  await odd.close();
});

test("a tab cannot change an env, but it can change a label and gets a filtered answer", async () => {
  const { asked, call, close } = await side({
    requestId: "r",
    config: { providers: { claude: { label: "Mine", env: { CLAUDE_CODE_OAUTH_TOKEN: secret } } } },
  });
  expect(
    await call("patchDaemonConfig", [
      { providers: { claude: { env: { CLAUDE_CODE_OAUTH_TOKEN: hiddenValue } } } },
    ]),
  ).toEqual({
    kind: "failed",
    error: "Mission does not let a tab write a provider's env: its secrets stay on the server",
  });
  expect(asked).toEqual([]);

  const patched = await call("patchDaemonConfig", [{ providers: { claude: { label: "Mine" } } }]);
  expect(patched).toEqual({
    kind: "done",
    value: {
      requestId: "r",
      config: {
        providers: { claude: { label: "Mine", env: { CLAUDE_CODE_OAUTH_TOKEN: hiddenValue } } },
      },
    },
  });
  expect(await call("patchDaemonConfig", [{ agentProfiles: [] }])).toMatchObject({
    kind: "failed",
  });
  expect(asked).toEqual(['patchDaemonConfig [{"providers":{"claude":{"label":"Mine"}}}]']);
  await close();
});

test("both config answers hide start argument values while the daemon keeps the originals", async () => {
  const extraArgs = {
    settings: { env: { A: secret } },
    flag: null,
    count: 5,
    list: [secret],
    text: secret,
    quiet: false,
  };
  const options = { model: "fast", extraArgs };
  const config = {
    providers: { claude: { options }, work: { params: options, options: { other: true } } },
  };
  const { call, asked, close } = await side({ config });
  try {
    const masked = {
      model: "fast",
      extraArgs: Object.fromEntries(Object.keys(extraArgs).map((name) => [name, hiddenValue])),
    };
    const patch = { providers: { work: { options: { other: true }, params: { model: "fast" } } } };
    for (const answer of [
      await call("getDaemonConfig"),
      await call("patchDaemonConfig", [patch]),
    ]) {
      expect(answer).toMatchObject({
        kind: "done",
        value: {
          config: {
            providers: {
              claude: { options: masked },
              work: { params: masked, options: { other: true } },
            },
          },
        },
      });
      expect(JSON.stringify(answer)).not.toContain(secret);
    }
    expect(asked).toEqual(["getDaemonConfig []", "patchDaemonConfig " + JSON.stringify([patch])]);
    expect(config.providers.claude.options.extraArgs.settings.env.A).toBe(secret);
  } finally {
    await close();
  }
});

test.each(["options", "params"])(
  "a tab cannot patch %s.extraArgs through the daemon",
  async (key) => {
    const { call, asked, close } = await side({});
    try {
      for (const extraArgs of [{ settings: hiddenValue }, { flag: null }, [], null, "odd"]) {
        const providers = { claude: { [key]: { extraArgs } } };
        expect(await call("patchDaemonConfig", [{ providers }])).toEqual({
          kind: "failed",
          error: "Change start arguments in Harnesses.",
        });
      }
      expect(asked).toEqual([]);
    } finally {
      await close();
    }
  },
);

test("a malformed patch cannot replace a provider or its arguments", async () => {
  const { call, asked, close } = await side({});
  try {
    for (const odd of [null, [], "odd"]) {
      for (const patch of [
        odd,
        { providers: odd },
        { providers: { work: odd } },
        { providers: { work: { options: odd } } },
        { providers: { work: { params: odd } } },
      ]) {
        expect(await call("patchDaemonConfig", [patch])).toMatchObject({ kind: "failed" });
      }
    }
    expect(asked).toEqual([]);
  } finally {
    await close();
  }
});

test("one malformed value cannot expose other providers' arguments", async () => {
  const { call, close } = await side({
    config: {
      providers: {
        work: { env: { name: null }, params: { extraArgs: [secret] } },
        claude: { options: { extraArgs: { settings: secret } } },
      },
    },
  });
  try {
    const answer = await call("getDaemonConfig");
    expect(JSON.stringify(answer)).not.toContain(secret);
    expect(answer).toMatchObject({
      kind: "done",
      value: {
        config: { providers: { claude: { options: { extraArgs: { settings: hiddenValue } } } } },
      },
    });
  } finally {
    await close();
  }
});

test.each([undefined, "far"])(
  "both replies show only the five agent profile fields on %s",
  async (server) => {
    const shown = {
      id: "mission-work",
      provider: "work",
      model: "chosen",
      modeId: "plan",
      thinkingOptionId: "high",
    };
    const saved = {
      ...shown,
      name: "Work",
      notes: secret,
      systemPrompt: secret,
      options: { extraArgs: { settings: { nested: [secret, null] } } },
      featureValues: { extraArgs: { flag: false, items: [secret] } },
    };
    const broken = { ...saved, model: { text: secret } };
    const cases = [
      { agentProfiles: [saved, broken, null, secret], expected: [shown] },
      { agentProfiles: [broken], expected: [] },
      { agentProfiles: { saved }, expected: undefined },
      { agentProfiles: null, expected: undefined },
      { agentProfiles: secret, expected: undefined },
    ];

    for (const { agentProfiles, expected } of cases) {
      const { call, close } = await side({ config: { agentProfiles, pluginsEnabled: true } });
      try {
        for (const answer of [
          await call("getDaemonConfig", [], server),
          await call("patchDaemonConfig", [{ pluginsEnabled: true }], server),
        ]) {
          expect(answer).toStrictEqual({
            kind: "done",
            value: {
              config: { pluginsEnabled: true, ...(expected ? { agentProfiles: expected } : {}) },
            },
          });
          expect(JSON.stringify(answer)).not.toContain(secret);
        }
      } finally {
        await close();
      }
    }
  },
);

test.each([undefined, "far"])(
  "a tab cannot replace agent profiles on %s even in a mixed patch",
  async (server) => {
    const { call, asked, close } = await side({});
    try {
      for (const agentProfiles of [
        [],
        null,
        {},
        "odd",
        [{ id: "work", provider: "work", options: { extraArgs: { settings: hiddenValue } } }],
      ]) {
        const patch = { providers: { work: { label: "Mine" } }, agentProfiles };
        expect(await call("patchDaemonConfig", [patch], server)).toMatchObject({ kind: "failed" });
      }
      expect(asked).toEqual([]);
    } finally {
      await close();
    }
  },
);

test("a malformed config envelope cannot return the raw reply", async () => {
  const { call, close } = await side({
    config: [{ agentProfiles: [{ options: { extraArgs: { settings: secret } } }] }],
  });
  try {
    expect(await call("getDaemonConfig")).toEqual({ kind: "done", value: null });
    expect(await call("patchDaemonConfig", [{}])).toEqual({ kind: "done", value: null });
  } finally {
    await close();
  }
});
