import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { callOf, hiddenValue, link, paseoServer } from "@/paseo/bridge.server";
import { daemonCall } from "@/paseo/contract";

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
  const call = (method: string, args: unknown[] = []) =>
    scope.run(callOf, { input: { method, args } });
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

test("a tab's patch that writes a provider's env is refused before the daemon; any other patch goes, its answer hidden", async () => {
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
  // a patch of no providers at all goes too
  expect(await call("patchDaemonConfig", ["odd"])).toMatchObject({ kind: "done" });
  expect(asked).toEqual([
    'patchDaemonConfig [{"providers":{"claude":{"label":"Mine"}}}]',
    'patchDaemonConfig ["odd"]',
  ]);
  await close();
});

test("a tab cannot patch start arguments outside Harnesses", () => {
  for (const key of ["options", "params"]) {
    const parsed = daemonCall.safeParse({
      method: "patchDaemonConfig",
      args: [
        {
          providers: { claude: { [key]: { extraArgs: { "dangerously-skip-permissions": null } } } },
        },
      ],
    });
    expect(parsed.success).toBe(false);
  }
});
