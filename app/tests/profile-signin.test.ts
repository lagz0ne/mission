import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { link, paseoServer } from "@/paseo/bridge.server";
import { daemonEnv } from "@/paseo/own.server";
import { cli } from "@/paseo/profile-cli.server";
import { profileSignIn } from "@/paseo/profiles.server";

import { loginWorkspace } from "./browser/login-workspace";
import { fakeLink } from "./browser/paseo-side";

// Settings signs a profile in: a terminal on the daemon runs the CLI's own login, with that profile's folder as the
// CLI's home; only that variable goes on the line, never a token.

const config = {
  config: {
    providers: {
      claude: { env: { CLAUDE_CODE_OAUTH_TOKEN: "test-token" } },
      "claude-work": { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/p/w", OTHER: "x" } },
      "codex-gpt": { extends: "codex", env: { CODEX_HOME: "/p/g" } },
    },
  },
};

/** A server whose daemon answers createTerminal with `made`; each call kept as `<method> <args>`. */
async function server(made: () => unknown, workspace = loginWorkspace) {
  const asked: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method, args = [], host) => {
      if (method === "getLastServerInfoMessage") return { serverId: host };
      asked.push(`${method} ${JSON.stringify(args)}`);
      return method === "getDaemonConfig" ? config : (workspace(method, args, host) ?? made());
    },
  });

  const run = async () => ({ code: 0, out: "" });
  const scope = await createScope({
    tags: [daemonEnv({ HOME: "/h" })],
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [
      preset(link, async () => fake.link),
      preset(cli, async () => ({
        run,
        exec: run,
        feed: run,
        where: async (name: string) => `/bin/${name}`,
      })),
    ],
  }).ready;

  const signIn = (id: string, how: "login" | "token" = "login", server?: string) =>
    scope.run(profileSignIn, { input: { id, how, server } });
  return { asked, signIn, scope };
}

test("a profile signs in in a terminal: its CLI's login, with its own folder and nothing else", async () => {
  const { asked, signIn, scope } = await server(() => ({ terminal: { id: "t7" }, error: null }));

  expect(await signIn("claude-work")).toEqual({ kind: "opened", terminal: "t7" });
  const folder = JSON.parse(
    asked.find((call) => call.startsWith("createWorkspace "))?.slice("createWorkspace ".length) ??
      "[]",
  )[0]?.source.path;
  expect(folder).toMatch(/^\/scratch\/\.mission-login-[a-f0-9-]+$/);
  // the terminal leaves this file when the login worked (account-reload.server.ts)
  const line = () => asked.findLast((call) => call.startsWith("createTerminal "));
  expect(line()?.replace(/signed-in-[a-f0-9-]+/, "signed-in")).toBe(
    'createTerminal ["' +
      folder +
      '","Sign in: claude-work",null,{"workspaceId":"login-home","command":"/bin/sh","args":["-c","env -i HOME=\\"$HOME\\" PATH=\\"$PATH\\" LANG=C.UTF-8 \\"$@\\" && : > \\"$0\\"","signed-in","CLAUDE_CONFIG_DIR=/p/w","/bin/claude","auth","login"]}]',
  );

  // Codex by a device code; Paseo's own Claude in its usual home, its token never on the line
  expect(await signIn("codex-gpt")).toEqual({ kind: "opened", terminal: "t7" });
  expect(line()).toContain('"CODEX_HOME=/p/g","/bin/codex","login","--device-auth"]');

  expect(await signIn("claude")).toEqual({ kind: "opened", terminal: "t7" });
  expect(line()).toContain('"/bin/claude","auth","login"]');

  // a long-term token for Claude: its setup-token, with the profile's own folder
  expect(await signIn("claude-work", "token")).toEqual({ kind: "opened", terminal: "t7" });
  expect(line()).toContain('"CLAUDE_CONFIG_DIR=/p/w","/bin/claude","setup-token"]');

  expect(asked.filter((call) => call.startsWith("createWorkspace "))).toHaveLength(1);
  expect(await signIn("claude-work", "login", "box")).toEqual({ kind: "opened", terminal: "t7" });
  expect(line()).toContain('"workspaceId":"login-box"');
  await scope.close();
});

test("a provider Mission cannot sign in, no terminal, or no daemon: each says why", async () => {
  const said = { made: (): unknown => ({ terminal: null, error: "no pty" }) };
  const { signIn, scope } = await server(() => said.made());

  expect(await signIn("gemini")).toEqual({
    kind: "refused",
    why: "Mission signs in Claude and Codex profiles; gemini is on gemini.",
  });

  expect(await signIn("codex-gpt", "token")).toEqual({
    kind: "refused",
    why: "Codex takes an API key: paste it in its row.",
  });

  expect(await signIn("claude-work")).toEqual({ kind: "failed", error: "no pty" });

  said.made = () => ({});
  expect(await signIn("claude-work")).toEqual({ kind: "failed", error: "Paseo made no terminal." });

  said.made = () => {
    throw new Error("Paseo is down");
  };
  expect(await signIn("claude-work")).toEqual({ kind: "failed", error: "Paseo is down" });

  await scope.close();
});

test("a mismatched workspace never gets the login command and the next attempt starts fresh", async () => {
  let wrong = true;
  const { asked, signIn, scope } = await server(
    () => ({ terminal: { id: "good" } }),
    (method, args, host) =>
      wrong && method === "createWorkspace"
        ? { workspace: { id: "wrong", workspaceDirectory: "/project" }, error: null }
        : loginWorkspace(method, args, host),
  );
  try {
    expect(await signIn("claude-work")).toEqual({
      kind: "failed",
      error: "Paseo did not open the sign-in workspace.",
    });
    expect(asked.some((call) => call.startsWith("createTerminal "))).toBe(false);
    wrong = false;
    expect(await signIn("claude-work")).toEqual({ kind: "opened", terminal: "good" });
    expect(asked.filter((call) => call.startsWith("createProjectDirectory "))).toHaveLength(2);
  } finally {
    await scope.close();
  }
});
