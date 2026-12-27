import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { link, paseoServer } from "@/paseo/bridge.server";
import { cli } from "@/paseo/profile-cli.server";
import { profileToken } from "@/paseo/profiles.server";

import { fakeLink } from "./browser/paseo-side";

// Settings keeps a profile's long-term token in that profile's folder: Claude's in its settings.json env (0600), Codex's
// by codex login on stdin. Never in Paseo's config, never on a command line, never in an answer.

/** A server whose daemon has a Claude and a Codex profile in `dir`; codex answers a key with `said`. */
async function server(dir: string, said: { code: number; out: string }) {
  const fed: string[] = [];
  const down = { now: false };
  const providers = {
    claude: { env: { CLAUDE_CODE_OAUTH_TOKEN: "test-token" } },
    "claude-work": { extends: "claude", env: { CLAUDE_CONFIG_DIR: dir } },
    "codex-gpt": { extends: "codex", env: { CODEX_HOME: dir } },
  };
  const fake = fakeLink([], false, {
    call: async () => {
      if (down.now) throw new Error("Paseo is down");
      return { config: { providers } };
    },
  });

  const run = async () => ({ code: 0, out: "" });
  const feed = async (
    name: string,
    args: readonly string[],
    env: Readonly<Record<string, string>>,
    text: string,
  ) => {
    fed.push(`${name} ${args.join(" ")} ${JSON.stringify(env)} ${text}`);
    return { ...said };
  };
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [
      preset(link, async () => fake.link),
      preset(cli, async () => ({ run, exec: run, feed, where: async (name: string) => name })),
    ],
  }).ready;

  const save = (id: string, token: string) => scope.run(profileToken, { input: { id, token } });
  return { fed, down, save, scope };
}

test("a Claude token goes in its folder's settings, 0600, beside what was there; a Codex key goes to codex login", async () => {
  const dir = mkdtempSync(join(tmpdir(), "profile-token-"));
  const file = join(dir, "settings.json");
  const said = { code: 0, out: "Successfully logged in" };
  const { fed, save, scope } = await server(dir, said);

  // a new profile: the file is made, only its owner reads it
  expect(await save("claude-work", "  sk-ant-oat01-test-only  ")).toEqual({ kind: "saved" });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
    env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-test-only" },
  });
  expect(statSync(file).mode & 0o777).toBe(0o600);

  // settings already there: they stay, and a file others could read is closed
  writeFileSync(file, JSON.stringify({ model: "opus", env: { A: "1" } }), { mode: 0o644 });
  expect(await save("claude-work", "sk-ant-oat01-second")).toEqual({ kind: "saved" });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
    model: "opus",
    env: { A: "1", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-second" },
  });
  expect(statSync(file).mode & 0o777).toBe(0o600);

  // an API-key account: Replace key keeps it an API key, not a token beside the old key
  writeFileSync(file, JSON.stringify({ env: { ANTHROPIC_API_KEY: "key-test-old" } }));
  expect(await save("claude-work", "key-test-new-1")).toEqual({ kind: "saved" });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
    env: { ANTHROPIC_API_KEY: "key-test-new-1" },
  });

  expect(await save("codex-gpt", "sk-test-only-key")).toEqual({ kind: "saved" });
  expect(fed).toEqual([`codex login --with-api-key {"CODEX_HOME":"${dir}"} sk-test-only-key`]);

  // codex does not take it: why, with the key never in it
  said.code = 1;
  said.out = "Invalid key sk-test-only-key\n";
  expect(await save("codex-gpt", "sk-test-only-key")).toEqual({
    kind: "failed",
    error: "codex did not take the key.",
  });

  said.out = "";
  expect(await save("codex-gpt", "sk-test-only-key")).toEqual({
    kind: "failed",
    error: "codex did not take the key.",
  });

  await scope.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a short token, a provider Mission cannot sign in, one with no folder, a settings file it cannot read, no daemon: each says why", async () => {
  const dir = mkdtempSync(join(tmpdir(), "profile-token-"));
  const file = join(dir, "settings.json");
  const { down, save, scope } = await server(dir, { code: 0, out: "" });

  const short = { kind: "refused", why: "A token is one word of 8 signs or more." };
  expect(await save("claude-work", "abc")).toEqual(short);
  expect(await save("claude-work", "two words here")).toEqual(short);

  expect(await save("gemini", "sk-long-enough")).toEqual({
    kind: "refused",
    why: "Mission signs in Claude and Codex profiles; gemini is on gemini.",
  });

  // Paseo's own Claude keeps its sign-in where claude does: Mission leaves that alone
  expect(await save("claude", "sk-long-enough")).toEqual({
    kind: "refused",
    why: "claude keeps its sign-in where its CLI does; add a profile to keep a token in a folder of its own.",
  });

  writeFileSync(file, "{oops");
  expect(await save("claude-work", "sk-long-enough")).toEqual({
    kind: "refused",
    why: "Could not read Claude settings. Nothing was changed.",
  });
  expect(readFileSync(file, "utf8")).toBe("{oops");

  down.now = true;
  expect(await save("claude-work", "sk-long-enough")).toEqual({
    kind: "failed",
    error: "Paseo is down",
  });

  await scope.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a read fault cannot turn existing Claude settings into an empty file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "profile-token-"));
  const file = join(dir, "settings.json");
  const { save, scope } = await server(dir, { code: 0, out: "" });
  writeFileSync(file, '{"model":"keep"}', { mode: 0o000 });
  try {
    const answer = await save("claude-work", "fake-key-for-test");
    chmodSync(file, 0o600);
    expect(answer.kind).toBe("refused");
    expect(JSON.stringify(answer)).not.toContain(dir);
    expect(readFileSync(file, "utf8")).toBe('{"model":"keep"}');
  } finally {
    await scope.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
