import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { link, paseoServer } from "@/paseo/bridge.server";
import { compactRead, compactSet } from "@/paseo/compact.server";

import { fakeLink } from "./browser/paseo-side";

// Engines > Auto compacting: each Claude account's window and % from its env in Paseo's provider settings; a change
// writes only those two keys, as Paseo merges env by key.

const snapshot = {
  entries: [
    {
      provider: "claude",
      status: "ready",
      enabled: true,
      models: [{ id: "opus", label: "Opus", contextWindowMaxTokens: 1_000_000 }],
    },
    { provider: "work", status: "ready", enabled: true, models: [{ id: "opus" }] },
    { provider: "codex", status: "ready", enabled: true, models: [{ id: "gpt" }] },
    { provider: "off", status: "ready", enabled: false, models: [] },
  ],
};

/** A server on a daemon whose config the test holds: patches merge into it by key, as Paseo's do. */
async function server(env: Record<string, string>, keeps = true) {
  const providers: Record<
    string,
    { extends?: string; label?: string; env?: Record<string, string> }
  > = {
    work: { extends: "claude", label: "Work", env: { CLAUDE_CONFIG_DIR: "/c", ...env } },
    off: { extends: "claude" },
  };
  const config = { providers };
  const patches: unknown[] = [];

  const call = async (method: string, args: unknown[]) => {
    if (method === "getProvidersSnapshot") return snapshot;
    if (method === "getDaemonConfig") return { config };
    if (method !== "patchDaemonConfig") return null;

    patches.push(args[0]);
    // a daemon that does not keep it: the read back shows the change is not there
    const patch = keeps ? (Object(args[0]).providers ?? {}) : {};
    for (const [id, one] of Object.entries<{ env: Record<string, string> }>(patch)) {
      const was = config.providers[id] ?? {};
      config.providers[id] = { ...was, env: { ...was.env, ...one.env } };
    }
    return { config };
  };

  const fake = fakeLink([], false, { call });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [preset(link, async () => fake.link)],
  }).ready;
  return { scope, config, patches };
}

test("each Claude account that is on, with its window and %; codex and an account that is off are not there", async () => {
  const { scope } = await server({
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000",
    CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "80",
  });

  try {
    expect(await scope.run(compactRead, { input: {} })).toEqual({
      kind: "read",
      rows: [
        {
          id: "claude",
          label: "claude",
          window: null,
          pct: null,
          off: false,
          models: [{ id: "opus", label: "Opus", max: 1_000_000 }],
        },
        {
          id: "work",
          label: "Work",
          window: 400_000,
          pct: 80,
          off: false,
          models: [{ id: "opus", label: "opus", max: null }],
        },
      ],
    });
  } finally {
    await scope.close();
  }
});

test("a change writes the two keys only, the rest of the env stays, and the answer says so", async () => {
  const { scope, config, patches } = await server({});

  try {
    expect(
      await scope.run(compactSet, { input: { id: "work", window: 300_000, pct: 70 } }),
    ).toEqual({ kind: "saved" });
    expect(patches).toEqual([
      {
        providers: {
          work: {
            env: {
              CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000",
              CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "70",
            },
          },
        },
      },
    ]);
    expect(config.providers.work?.env).toEqual({
      CLAUDE_CONFIG_DIR: "/c",
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000",
      CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "70",
    });

    const refused = await scope.run(compactSet, {
      input: { id: "codex", window: 300_000, pct: 70 },
    });
    expect(refused).toEqual({ kind: "refused", why: "codex is no Claude account that is on here" });
    expect(patches).toHaveLength(1);
  } finally {
    await scope.close();
  }
});

test("an account that never compacts by itself, or a daemon that does not keep the change, is never called set", async () => {
  const off = await server({ DISABLE_AUTO_COMPACT: "1" });
  const lost = await server({}, false);

  try {
    const input = { id: "work", window: 300_000, pct: 70 };
    expect(await off.scope.run(compactSet, { input })).toEqual({
      kind: "refused",
      why: "work has DISABLE_AUTO_COMPACT: it never compacts by itself",
    });
    expect(off.patches).toEqual([]);
    expect(await lost.scope.run(compactSet, { input })).toEqual({
      kind: "refused",
      why: "Paseo did not keep the change for work",
    });
  } finally {
    await off.scope.close();
    await lost.scope.close();
  }
});

test("a daemon that does not answer: the read fails and says why, and a change is refused with it", async () => {
  const fake = fakeLink([], false, {
    call: async () => {
      throw new Error("daemon gone");
    },
  });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [preset(link, async () => fake.link)],
  }).ready;

  try {
    expect(await scope.run(compactRead, { input: {} })).toEqual({
      kind: "failed",
      error: "daemon gone",
    });
    const input = { id: "work", window: 300_000, pct: 70 };
    expect(await scope.run(compactSet, { input })).toEqual({ kind: "refused", why: "daemon gone" });
  } finally {
    await scope.close();
  }
});
