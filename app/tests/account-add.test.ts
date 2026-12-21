import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { afterAll, expect, test } from "vite-plus/test";

import { accountAdd, claudeTokenOff, freeId } from "@/paseo/account-add.server";
import type { AccountAdd } from "@/paseo/account-contract";
import { link, paseoServer } from "@/paseo/bridge.server";
import { daemonEnv } from "@/paseo/own.server";
import { cli } from "@/paseo/profile-cli.server";
import { osModule } from "@/paseo/profiles.server";

import { fakeLink } from "./browser/paseo-side";

// Accounts > Add an account on the server: a profile with its name on each server picked; a token runs on one server,
// so one whose fingerprint is on another server stops the add, or moves (taken off there first). Every token here is
// fake, and no answer or error may hold it.

const root = mkdtempSync(`${tmpdir()}/account-add-`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TOKEN = "tok-test-1-abcdefgh";

type Set = { extends?: string; label?: string; enabled?: boolean; env?: Record<string, string> };

/** Paseo's merge of a config patch: objects merge, the rest is replaced. */
function merged(was: Record<string, unknown>, patch: Record<string, unknown>) {
  const next: Record<string, unknown> = { ...was };
  for (const [key, value] of Object.entries(patch)) {
    const old = next[key];
    next[key] =
      typeof old === "object" && old !== null && typeof value === "object" && value !== null
        ? merged(Object.fromEntries(Object.entries(old)), Object.fromEntries(Object.entries(value)))
        : value;
  }
  return next;
}

/**
 * Two servers: this one ("home") and a linked one ("lab"), each with its providers and its agents; each patch kept as
 * `<server> <patch>`. `broken` lists the servers whose config does not read; `deaf` those whose patch is not kept.
 */
async function servers(start: Record<string, Record<string, Set>>) {
  const providers = start;
  const agents: Record<
    string,
    { id: string; provider: string; labels?: Record<string, string> }[]
  > = { home: [], lab: [] };
  const patched: string[] = [];
  const broken = new Set<string>();
  const deaf = new Set<string>();
  const fed: string[] = [];
  const failPatch = { now: "" };

  /** Each call of the daemon by its method: what server `at` answers. */
  const answers: Record<string, (at: string, args: readonly unknown[]) => unknown> = {
    listHosts: () => ({
      self: { serverId: "home", label: "Home" },
      hosts: [{ serverId: "lab", label: "lab", status: "online", enabled: true }],
    }),
    getLastServerInfoMessage: (at) => ({ serverId: at }),
    getDaemonConfig: (at) => {
      if (broken.has(at)) throw new Error("lab is down");
      return { config: { providers: providers[at] ?? {} } };
    },
    patchDaemonConfig: (at, args) => {
      if (failPatch.now) throw new Error(failPatch.now);
      patched.push(`${at} ${JSON.stringify(args[0])}`);
      if (deaf.has(at)) return {};

      const patch = Object.fromEntries(Object.entries(Object(args[0]).providers ?? {}));
      const next = merged(providers[at] ?? {}, patch);
      providers[at] = Object.fromEntries(
        Object.entries(next).map(([id, set]) => [id, Object(set)]),
      );
      return {};
    },
    fetchAgents: (at) => ({
      entries: (agents[at] ?? []).map((agent) => ({ agent })),
      pageInfo: { nextCursor: null },
    }),
  };
  const fake = fakeLink([], false, {
    call: async (method, args, server) => (answers[method] ?? (() => null))(server ?? "home", args),
  });

  const run = async () => ({ code: 0, out: "" });
  const feed = async (
    name: string,
    words: readonly string[],
    env: Readonly<Record<string, string>>,
    text: string,
  ) => {
    fed.push(
      `${name} ${words.join(" ")} ${Object.keys(env).join(",")} ${text === TOKEN ? "the key" : "?"}`,
    );
    return { code: 0, out: "" };
  };
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [
      preset(link, async () => fake.link),
      preset(osModule, async () => ({ platform: () => "linux" as const })),
      preset(cli, async () => ({ run, exec: run, feed, where: async (name: string) => name })),
    ],
  }).ready;

  const config = `${root}/config.json`;
  writeFileSync(config, JSON.stringify({ profilesHome: "~/profiles" }));
  const env = daemonEnv({ HOME: root, MISSION_CONFIG: config });
  const add = (ask: AccountAdd) => scope.run(accountAdd, { input: ask, tags: [env] });
  return { providers, agents, patched, broken, deaf, fed, failPatch, add, scope };
}

test("a subscription is added on each server picked, with its name; an id taken there gets a number", async () => {
  const made = await servers({ home: {}, lab: { "claude-research": { extends: "claude" } } });
  try {
    const answer = await made.add({
      harness: "claude",
      kind: "subscription",
      servers: ["home", "lab"],
      name: " Research ",
    });
    const folder = (id: string) => `${root}/profiles/${id}`;
    expect(answer).toEqual({
      kind: "added",
      servers: [
        { server: "home", name: "Home", id: "claude-research", state: "added", why: "" },
        { server: "lab", name: "lab", id: "claude-research-2", state: "added", why: "" },
      ],
    });
    expect(made.providers.home?.["claude-research"]).toEqual({
      extends: "claude",
      label: "Research",
      env: { CLAUDE_CONFIG_DIR: folder("claude-research") },
    });
    expect(statSync(folder("claude-research")).mode & 0o777).toBe(0o700);
    expect(made.providers.lab?.["claude-research-2"]).toEqual({
      extends: "claude",
      label: "Research",
      env: { CLAUDE_CONFIG_DIR: folder("claude-research-2") },
    });

    // a server that does not keep it says so; the others still add
    made.deaf.add("lab");
    const codex = await made.add({
      harness: "codex",
      kind: "subscription",
      servers: ["home", "lab"],
      name: "Pro",
    });
    expect(codex).toEqual({
      kind: "added",
      servers: [
        { server: "home", name: "Home", id: "codex-pro", state: "added", why: "" },
        {
          server: "lab",
          name: "lab",
          id: "codex-pro",
          state: "failed",
          why: "Paseo did not keep the profile",
        },
      ],
    });
    expect(made.providers.home?.["codex-pro"]?.env).toEqual({ CODEX_HOME: folder("codex-pro") });

    // a server whose config does not read: that server fails, with why
    made.broken.add("lab");
    expect(
      await made.add({ harness: "claude", kind: "subscription", servers: ["lab"], name: "x" }),
    ).toEqual({
      kind: "added",
      servers: [{ server: "lab", name: "lab", id: "", state: "failed", why: "lab is down" }],
    });
  } finally {
    await made.scope.close();
  }
});

test("a token and a key: kept in the profile's folder here, in its env on a linked server; never in an answer", async () => {
  const made = await servers({ home: {}, lab: {} });
  try {
    const here = await made.add({
      harness: "claude",
      kind: "token",
      servers: ["home"],
      name: "longterm",
      secret: `  ${TOKEN}  `,
    });
    expect(here).toEqual({
      kind: "added",
      servers: [{ server: "home", name: "Home", id: "claude-longterm", state: "added", why: "" }],
    });
    const file = `${root}/profiles/claude-longterm/settings.json`;
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN },
    });
    expect(made.patched.join("\n")).not.toContain(TOKEN);

    const key = "key-test-1-abcdefgh";
    expect(
      await made.add({
        harness: "claude",
        kind: "apikey",
        servers: ["lab"],
        name: "console",
        secret: key,
      }),
    ).toEqual({
      kind: "added",
      servers: [{ server: "lab", name: "lab", id: "claude-console", state: "added", why: "" }],
    });
    expect(made.providers.lab?.["claude-console"]?.env).toEqual({ ANTHROPIC_API_KEY: key });

    // a Codex key here goes to codex login, on its stdin
    expect(
      await made.add({
        harness: "codex",
        kind: "apikey",
        servers: ["home"],
        name: "gpt",
        secret: TOKEN,
      }),
    ).toMatchObject({ kind: "added", servers: [{ id: "codex-gpt", state: "added" }] });
    expect(made.fed).toEqual(["codex login --with-api-key CODEX_HOME the key"]);
  } finally {
    await made.scope.close();
  }
});

test("a token on another server stops the add and writes nothing; one here already is refused", async () => {
  const made = await servers({
    home: {},
    lab: {
      "claude-old": { extends: "claude", label: "old", env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } },
    },
  });
  try {
    const ask: AccountAdd = {
      harness: "claude",
      kind: "token",
      servers: ["home"],
      name: "again",
      secret: TOKEN,
    };
    const answer = await made.add(ask);
    expect(answer).toEqual({ kind: "elsewhere", server: "lab", provider: "claude-old" });
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
    expect(made.patched).toEqual([]);

    expect(await made.add({ ...ask, servers: ["lab"] })).toEqual({
      kind: "refused",
      why: "This token already runs on lab as old.",
    });

    // a server Mission cannot read could hold it: nothing is saved
    made.broken.add("lab");
    expect(await made.add(ask)).toEqual({
      kind: "refused",
      why: "Could not check lab for this token: lab is down. A token runs on one server.",
    });
    expect(made.patched).toEqual([]);
  } finally {
    await made.scope.close();
  }
});

test("Move it here: refused while a lead runs on it there; else taken off there, then saved here", async () => {
  const made = await servers({
    home: {},
    lab: {
      "claude-old": {
        extends: "claude",
        label: "old",
        env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, KEEP: "1" },
      },
    },
  });
  try {
    made.agents.lab = [{ id: "lead-1", provider: "claude-old", labels: { role: "lead" } }];
    const ask: AccountAdd = {
      harness: "claude",
      kind: "token",
      servers: ["home"],
      name: "moved",
      secret: TOKEN,
      move: true,
    };
    expect(await made.add(ask)).toEqual({
      kind: "refused",
      why: "1 lead runs on it on lab. Move them to another account on lab first (its server row: Turn off moves them), then move the token.",
    });
    expect(made.patched).toEqual([]);

    made.agents.lab = [];
    const answer = await made.add(ask);
    expect(answer).toEqual({
      kind: "added",
      servers: [{ server: "home", name: "Home", id: "claude-moved", state: "added", why: "" }],
    });
    // off on lab first: its token emptied (every other env key kept), the profile off; then saved here
    expect(made.providers.lab?.["claude-old"]).toEqual({
      extends: "claude",
      label: "old",
      enabled: false,
      env: { CLAUDE_CODE_OAUTH_TOKEN: "", KEEP: "1" },
    });
    expect(made.patched[0]?.startsWith("lab ")).toBe(true);
    expect(made.patched.at(-1)?.startsWith("home ")).toBe(true);
    expect(JSON.stringify(answer)).not.toContain(TOKEN);

    // a server that does not take it off: the token stays there, and nothing is saved here
    made.providers.home = {};
    made.providers.lab = {
      "claude-old": { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } },
    };
    made.deaf.add("lab");
    const before = made.patched.length;
    expect(await made.add({ ...ask, name: "twice" })).toEqual({
      kind: "refused",
      why: "The token is still on lab; nothing was saved here.",
    });
    expect(made.patched.slice(before).every((one) => one.startsWith("lab "))).toBe(true);

    // a write that fails: why, and never the token, even when Paseo's error holds it
    made.failPatch.now = `bad value ${TOKEN}`;
    const failed = await made.add({ ...ask, name: "thrice" });
    expect(failed).toEqual({ kind: "failed", error: "bad value •••" });
  } finally {
    await made.scope.close();
  }
});

test("Move it here from this server: the token leaves the profile's folder (the rest stays) and the profile goes off", async () => {
  const folder = `${root}/profiles/claude-here`;
  mkdirSync(folder, { recursive: true });

  const file = `${folder}/settings.json`;
  writeFileSync(
    file,
    JSON.stringify({ model: "x", env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, KEEP: "1" } }),
  );

  const made = await servers({
    home: {
      "claude-here": { extends: "claude", label: "here", env: { CLAUDE_CONFIG_DIR: folder } },
    },
    lab: {},
  });
  try {
    const answer = await made.add({
      harness: "claude",
      kind: "token",
      servers: ["lab"],
      name: "there",
      secret: TOKEN,
      move: true,
    });
    expect(answer).toEqual({
      kind: "added",
      servers: [{ server: "lab", name: "lab", id: "claude-there", state: "added", why: "" }],
    });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ model: "x", env: { KEEP: "1" } });
    expect(made.providers.home?.["claude-here"]?.enabled).toBe(false);

    // a folder with no token in it: nothing to take off, the file stays as it is
    expect(await made.scope.run(claudeTokenOff, { input: folder })).toBe("kept");
  } finally {
    await made.scope.close();
  }
});

test("each ask that cannot be added says why, and writes nothing", async () => {
  const made = await servers({ home: {}, lab: {} });
  try {
    const sub: AccountAdd = {
      harness: "claude",
      kind: "subscription",
      servers: ["home"],
      name: "ok",
    };
    const token: AccountAdd = { ...sub, kind: "token", secret: TOKEN };
    const said = async (ask: AccountAdd) => {
      const answer = await made.add(ask);
      return answer.kind === "refused" ? answer.why : answer.kind;
    };
    expect(await said({ ...sub, name: " !! " })).toBe("A name needs a letter or a digit.");
    expect(await said({ ...token, harness: "codex" })).toBe(
      "Codex has no long-term token: add its subscription or an API key.",
    );
    expect(await said({ ...token, servers: ["home", "lab"] })).toBe("A token runs on one server.");
    expect(await said({ ...token, secret: "short" })).toBe(
      "A token or a key is one word of 8 signs or more.",
    );
    expect(await said({ ...sub, servers: ["gone"] })).toBe("gone is not online now.");
    expect(await said({ ...token, harness: "codex", kind: "apikey", servers: ["lab"] })).toBe(
      "Codex keeps its key in its own folder; Mission writes it there only on this server.",
    );
    expect(made.patched).toEqual([]);

    // the id of a profile: the next number free on that server
    expect(
      made.scope.run(freeId, {
        input: { base: "claude-a", taken: ["claude-a", "claude-a-2"] },
      }),
    ).toBe("claude-a-3");
  } finally {
    await made.scope.close();
  }
});
