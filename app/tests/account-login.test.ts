import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { accountLogin } from "@/paseo/accounts.server";
import { link, paseoServer } from "@/paseo/bridge.server";

import { fakeLink } from "./browser/paseo-side";

// A login on a linked server ("lab"): a profile that Accounts > Add an account wrote there holds its token or key in
// its env, with no folder. It can take work (codex on the ship review: every move to one failed). Every value is fake.

test("a linked server's token or key profile holds a login; an emptied one, or one with more env, is not known", async () => {
  const fake = fakeLink([], false, {
    call: async (method) => (method === "getLastServerInfoMessage" ? { serverId: "home" } : null),
  });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [preset(link, async () => fake.link)],
  }).ready;
  const login = (id: string, base: string, env: Record<string, string>) =>
    scope.run(accountLogin, { input: { server: "lab", entry: { id, base }, set: { env } } });

  try {
    expect(await login("max", "claude", { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-1" })).toBe("yes");
    expect(await login("keys", "claude", { ANTHROPIC_API_KEY: "key-test-1" })).toBe("yes");
    expect(
      await login("max", "claude", {
        CLAUDE_CODE_OAUTH_TOKEN: "tok-test-1",
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000",
      }),
    ).toBe("yes");

    // a token taken off (emptied), two credentials, another key beside it, or a harness Add does not write there
    expect(await login("max", "claude", { CLAUDE_CODE_OAUTH_TOKEN: "" })).toBe("");
    expect(
      await login("max", "claude", {
        CLAUDE_CODE_OAUTH_TOKEN: "tok-test-1",
        ANTHROPIC_API_KEY: "key-test-1",
      }),
    ).toBe("");
    expect(
      await login("max", "claude", {
        CLAUDE_CODE_OAUTH_TOKEN: "tok-test-1",
        ANTHROPIC_BASE_URL: "http://test",
      }),
    ).toBe("");
    expect(await login("gpt", "codex", { OPENAI_API_KEY: "key-test-1" })).toBe("");
  } finally {
    await scope.close();
  }
});
