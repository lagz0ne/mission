import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  symlinkSync,
  utimesSync,
  readdirSync,
  realpathSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { promisify } from "node:util";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { afterAll, expect, test, vi } from "vite-plus/test";

import {
  accountAdd,
  claudeTokenOff,
  freeId,
  tokenPlaces,
  tokenReplace,
} from "@/paseo/account-add.server";
import { printOf, serverLogins } from "@/paseo/account-book.server";
import type { AccountAdd } from "@/paseo/account-contract";
import { accountRetire, wipeFolder } from "@/paseo/account-retire.server";
import { accountLogin, accountChange } from "@/paseo/accounts.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import { daemonEnv } from "@/paseo/own.server";
import { loginProcess, pairAccount } from "@/paseo/pairing.server";
import { cli } from "@/paseo/profile-cli.server";
import { linkedSettings, osModule, profileToken } from "@/paseo/profiles.server";
import { sameRules } from "@/paseo/same-rules.server";

import { fakeLink } from "./browser/paseo-side";

// Accounts > Add an account on the server: a profile with its name on each server picked; a token runs on one server,
// so one whose fingerprint is on another server (or was, on a server offline now) stops the add, or moves (saved here
// first, then taken off there). Every token here is fake, and no answer or error may hold it.

const root = mkdtempSync(`${tmpdir()}/account-add-`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TOKEN = "tok-test-1-abcdefgh";

type Set = {
  additionalModels?: unknown[];
  extends?: string;
  label?: string;
  enabled?: boolean;
  env?: Record<string, string>;
};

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

/** The file of the logins seen, as the book keeps it under this test's HOME. */
const seenPath = (home: string) => `${home}/.local/share/mission/account-logins.json`;

/**
 * Two servers: this one ("home") and a linked one ("lab"), each with its providers and its agents; each patch kept as
 * `<server> <patch>`; "far" is linked but offline. `broken` lists the servers whose config does not read; `deaf` those
 * whose patch is not kept; `wrong` those whose route another server answers; `failOn` says why a patch throws.
 */
async function servers(start: Record<string, Record<string, Set>>, beside?: string) {
  const home = mkdtempSync(`${root}/home-`);
  const providers = start;
  const agents: Record<
    string,
    { id: string; provider: string; labels?: Record<string, string> }[]
  > = { home: [], lab: [] };
  const patched: string[] = [];
  const broken = new Set<string>();
  const deaf = new Set<string>();
  const wrong = new Set<string>();
  /** servers that keep a profile but drop its env (its token) */
  const strip = new Set<string>();
  /** servers whose patch is kept, then the line drops (the call throws) */
  const late = new Set<string>();
  /** servers whose config stops reading after their next patch */
  const fade = new Set<string>();
  const fed: string[] = [];
  const fail = { on: (_at: string, _patch: string) => "" };

  /** Each call of the daemon by its method: what server `at` answers. */
  const answers: Record<string, (at: string, args: readonly unknown[]) => unknown> = {
    listHosts: () => ({
      self: { serverId: "home", label: "Home" },
      hosts: [
        { serverId: "lab", label: "lab", status: "online", enabled: true },
        { serverId: "far", label: "far", status: "offline", enabled: true },
      ],
    }),
    getLastServerInfoMessage: (at) => ({ serverId: wrong.has(at) ? "other" : at }),
    getDaemonConfig: (at) => {
      if (broken.has(at)) throw new Error(`${at} is down`);
      return { config: { providers: providers[at] ?? {} } };
    },
    patchDaemonConfig: (at, args) => {
      const why = fail.on(at, JSON.stringify(args[0]));
      if (why) throw new Error(why);
      patched.push(`${at} ${JSON.stringify(args[0])}`);
      if (fade.has(at)) broken.add(at);
      if (deaf.has(at)) return {};

      const patch = Object.fromEntries(Object.entries(Object(args[0]).providers ?? {}));
      const next = merged(providers[at] ?? {}, patch);
      const removed = () => Object(args[0]).removeProviders ?? [];
      for (const id of removed()) delete next[id];
      providers[at] = Object.fromEntries(
        Object.entries(next).map(([id, set]) => [
          id,
          strip.has(at) && id in patch ? { ...Object(set), env: {} } : Object(set),
        ]),
      );
      if (late.has(at)) throw new Error("the line dropped");
      return {};
    },
    fetchAgents: (at) => ({
      entries: (agents[at] ?? []).map((agent) => ({ agent })),
      pageInfo: { nextCursor: null },
    }),
  };
  const fake = fakeLink([], false, {
    besideId: () => beside,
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
    return { code: text === TOKEN ? 0 : 1, out: "" };
  };
  const status = { signed: false, script: false, path: "/usr/bin:/bin" };
  const exec = async (name: string, args: readonly string[]) => {
    if (name !== "/bin/sh" || !status.script) return run();
    return {
      code: 0,
      out: (
        await promisify(execFile)(name, args, {
          encoding: "utf8",
          env: { HOME: home, PATH: status.path },
        })
      ).stdout,
    };
  };
  const flow = { starts: 0, finish: (_code: number) => {}, answer: "yes" as "yes" | "no" };
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [
      preset(link, async () => fake.link),
      preset(
        loginProcess,
        async () =>
          async (
            _base: string,
            _folder: string,
            _key: string,
            job: { end: (code: number) => void },
          ) => {
            flow.starts++;
            flow.finish = job.end;
          },
      ),
      preset(accountLogin, async () => flow.answer),
      preset(osModule, async () => ({ platform: () => "linux" as const })),
      preset(cli, async () => ({
        run: async () => ({ code: 0, out: JSON.stringify({ loggedIn: status.signed }) }),
        exec,
        feed,
        where: async (name: string) => name,
      })),
    ],
  }).ready;

  const config = `${home}/config.json`;
  writeFileSync(config, JSON.stringify({ profilesHome: "~/profiles" }));
  const env = daemonEnv({ HOME: home, MISSION_CONFIG: config });
  const add = (ask: AccountAdd) => scope.run(accountAdd, { input: ask, tags: [env] });
  const seen = (): {
    server: string;
    provider: string;
    key: string;
    at: string;
    set?: { key: string; at: string };
  }[] => JSON.parse(readFileSync(seenPath(home), "utf8")).seen;
  const print = scope.run(printOf, { input: { prefix: "tok", secret: TOKEN } });
  const folder = (id: string) => `${home}/profiles/${id}`;
  return {
    home,
    env,
    status,
    flow,
    answers,
    providers,
    agents,
    patched,
    broken,
    deaf,
    wrong,
    strip,
    late,
    fade,
    fed,
    fail,
    add,
    seen,
    print,
    folder,
    scope,
  };
}

test("a subscription is added on this server with its name; an id taken gets a number", async () => {
  const made = await servers({ home: { "claude-research": { extends: "claude" } }, lab: {} });
  try {
    const answer = await made.add({
      harness: "claude",
      kind: "subscription",
      servers: ["home"],
      name: " Research ",
    });
    expect(answer).toEqual({
      kind: "added",
      servers: [{ server: "home", name: "Home", id: "claude-research-2", state: "added", why: "" }],
    });
    expect(made.providers.home?.["claude-research-2"]).toEqual({
      extends: "claude",
      label: "Research · Not signed in yet",
      enabled: false,
      env: {
        CLAUDE_CONFIG_DIR: expect.stringContaining(made.folder(".mission-profile-")),
        ...blanks,
      },
    });
    expect(
      statSync(made.providers.home!["claude-research-2"]!.env!.CLAUDE_CONFIG_DIR!).mode & 0o777,
    ).toBe(0o700);

    // a server that does not keep it says so
    made.deaf.add("home");
    expect(
      await made.add({ harness: "codex", kind: "subscription", servers: ["home"], name: "Pro" }),
    ).toEqual({
      kind: "added",
      servers: [
        {
          server: "home",
          name: "Home",
          id: "codex-pro",
          state: "failed",
          why: "Paseo did not keep the profile",
        },
      ],
    });
    // the read proves the profile is not there: its new folder goes
    expect(existsSync(made.folder("codex-pro"))).toBe(false);
  } finally {
    await made.scope.close();
  }
});

test("a write that threw is not a failure until a read says: kept is added, not read is unknown; the folder stays", async () => {
  const made = await servers({ home: {}, lab: {} });
  try {
    // Paseo kept it, then the line dropped: the read back finds it
    made.late.add("home");
    expect(
      await made.add({
        harness: "claude",
        kind: "token",
        servers: ["home"],
        name: "kept",
        secret: TOKEN,
      }),
    ).toEqual({
      kind: "added",
      servers: [{ server: "home", name: "Home", id: "claude-kept", state: "added", why: "" }],
    });
    expect(existsSync(made.folder("claude-kept"))).toBe(true);
    made.late.delete("home");

    // the write threw and the read back fails too: not known, and the folder (its token) stays for the profile
    made.late.add("home");
    made.fade.add("home");
    expect(
      await made.add({ harness: "claude", kind: "subscription", servers: ["home"], name: "dim" }),
    ).toEqual({
      kind: "added",
      servers: [
        {
          server: "home",
          name: "Home",
          id: "claude-dim",
          state: "unknown",
          why: "Not sure it arrived on Home.",
        },
      ],
    });
    expect(existsSync(made.providers.home!["claude-dim"]!.env!.CLAUDE_CONFIG_DIR!)).toBe(true);
  } finally {
    await made.scope.close();
  }
});

test("a token whose file here cannot be read back is unknown, with its fingerprint, not a failure", async () => {
  const made = await servers({ home: {}, lab: {} });
  try {
    // the token is written to its folder first; then that file cannot be read
    made.fail.on = (at) => {
      if (at === "home") chmodSync(`${made.folder("claude-hidden")}/settings.json`, 0o000);
      return "";
    };
    expect(
      await made.add({
        harness: "claude",
        kind: "token",
        servers: ["home"],
        name: "hidden",
        secret: TOKEN,
      }),
    ).toEqual({
      kind: "added",
      servers: [
        {
          server: "home",
          name: "Home",
          id: "claude-hidden",
          state: "unknown",
          why: "Not sure it arrived on Home.",
          key: made.print,
        },
      ],
    });
    expect(existsSync(made.folder("claude-hidden"))).toBe(true);
    chmodSync(`${made.folder("claude-hidden")}/settings.json`, 0o600);
  } finally {
    await made.scope.close();
  }
});

test("a token and a key: kept in the profile's folder here (before Paseo shows it), in its env on a linked server", async () => {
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
    const file = `${made.folder("claude-longterm")}/settings.json`;
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN },
    });
    expect(made.patched.join("\n")).not.toContain(TOKEN);
    // where it runs is kept, for the guard while this server is offline
    expect(made.seen()).toHaveLength(1);
    const [added] = made.seen();
    expect(added).toMatchObject({
      server: "home",
      provider: "claude-longterm",
      key: made.print,
      set: { key: made.print, at: added?.at },
    });
    expect(Date.parse(added!.at)).toBeGreaterThan(0);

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

    // lab keeps the profile but drops its key: the read back says it is not the key written
    made.strip.add("lab");
    expect(
      await made.add({
        harness: "claude",
        kind: "apikey",
        servers: ["lab"],
        name: "dropped",
        secret: key,
      }),
    ).toEqual({
      kind: "added",
      servers: [
        {
          server: "lab",
          name: "lab",
          id: "claude-dropped",
          state: "failed",
          why: "Paseo did not keep the profile",
        },
      ],
    });
    made.strip.clear();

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

    // a key codex does not take: not added, and Paseo never shows the profile
    expect(
      await made.add({
        harness: "codex",
        kind: "apikey",
        servers: ["home"],
        name: "bad",
        secret: "key-test-bad-abcdefgh",
      }),
    ).toMatchObject({
      kind: "added",
      servers: [{ id: "codex-bad", state: "failed", why: "codex did not take the key." }],
    });
    expect(made.providers.home?.["codex-bad"]).toBeUndefined();
    expect(existsSync(made.folder("codex-bad"))).toBe(false);

    // a server whose config does not read: that server fails, with why
    made.broken.add("lab");
    expect(
      await made.add({
        harness: "claude",
        kind: "apikey",
        servers: ["lab"],
        name: "x",
        secret: key,
      }),
    ).toEqual({
      kind: "added",
      servers: [{ server: "lab", name: "lab", id: "", state: "failed", why: "lab is down" }],
    });
  } finally {
    await made.scope.close();
  }
});

test("a token on another server stops the add and writes nothing; here already, on a server offline, or not read: refused", async () => {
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

    // another server answers on lab's route: not read, and nothing is sent there
    made.broken.clear();
    made.wrong.add("lab");
    expect(await made.add(ask)).toEqual({
      kind: "refused",
      why: "Could not check lab for this token: another server answered on its route. A token runs on one server.",
    });
    expect(made.patched).toEqual([]);

    // a server offline now that ran it when it was last read
    made.wrong.clear();
    made.providers.lab = {};
    mkdirSync(`${made.home}/.local/share/mission`, { recursive: true });
    writeFileSync(
      seenPath(made.home),
      JSON.stringify({
        seen: [
          { server: "far", provider: "claude-x", key: made.print, at: "2026-12-01T00:00:00Z" },
        ],
      }),
    );
    expect(await made.add(ask)).toEqual({
      kind: "refused",
      why: "This token runs on far, offline now. A token runs on one server.",
    });
    expect(made.patched).toEqual([]);
  } finally {
    await made.scope.close();
  }
});

test("two adds of one token at once: the second waits for the first, then sees it", async () => {
  const made = await servers({ home: {}, lab: {} });
  try {
    const ask: AccountAdd = {
      harness: "claude",
      kind: "token",
      servers: ["home"],
      name: "one",
      secret: TOKEN,
    };
    const [first, second] = await Promise.all([
      made.add(ask),
      made.add({ ...ask, servers: ["lab"], name: "two" }),
    ]);
    expect(first).toMatchObject({ kind: "added", servers: [{ id: "claude-one", state: "added" }] });
    expect(second).toEqual({ kind: "elsewhere", server: "Home", provider: "claude-one" });
    expect(made.providers.lab).toEqual({});
  } finally {
    await made.scope.close();
  }
});

test("Move it here: refused while a lead runs on it there; else saved here first, then taken off there", async () => {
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
      why: "1 lead runs on it on lab. Move them to another account there first (Move leads first opens its server row: Turn off moves them), then move the token.",
      leads: { server: "lab", provider: "claude-old" },
    });
    expect(made.patched).toEqual([]);

    // a chat on it, with no lead: it would be left with no login, so it is refused too
    made.agents.lab = [
      { id: "chat-1", provider: "claude-old" },
      { id: "chat-2", provider: "claude-old" },
      { id: "chat-3", provider: "claude-other" },
    ];
    expect(await made.add(ask)).toEqual({
      kind: "refused",
      why: "2 chats run on it on lab. Move them to another account there first (Move leads first opens its server row: Turn off moves them), then move the token.",
      leads: { server: "lab", provider: "claude-old" },
    });
    expect(made.patched).toEqual([]);

    made.agents.lab = [];
    const answer = await made.add(ask);
    expect(answer).toEqual({
      kind: "added",
      servers: [{ server: "home", name: "Home", id: "claude-moved", state: "added", why: "" }],
    });
    // saved here and read back first; then off on lab: its token emptied (every other env key kept), the profile off
    expect(made.patched.map((one) => one.split(" ")[0])).toEqual(["lab", "home"]);
    expect(made.providers.lab?.["claude-old"]).toEqual({
      extends: "claude",
      label: "old",
      enabled: false,
      env: { CLAUDE_CODE_OAUTH_TOKEN: "", KEEP: "1" },
    });
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
    expect(made.seen()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ server: "lab", provider: "claude-old", key: "" }),
        expect.objectContaining({ server: "home", provider: "claude-moved", key: made.print }),
      ]),
    );
  } finally {
    await made.scope.close();
  }
});

test("Move it here, step 1: the token must leave its server, confirmed, before anything is written here", async () => {
  const made = await servers({
    home: {},
    lab: { "claude-old": { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } } },
  });
  try {
    const ask: AccountAdd = {
      harness: "claude",
      kind: "token",
      servers: ["home"],
      name: "twice",
      secret: TOKEN,
      move: true,
    };
    // lab does not keep the patch: the token stays there
    made.deaf.add("lab");
    expect(await made.add(ask)).toEqual({
      kind: "refused",
      why: "The token is still on lab. Nothing was written on Home.",
    });
    expect(made.providers.home).toEqual({});

    // lab refuses the write: why (never the token)
    made.deaf.clear();
    made.fail.on = (at) => (at === "lab" ? `bad value ${TOKEN}` : "");
    expect(await made.add(ask)).toEqual({
      kind: "failed",
      error: "Could not take the token off lab: bad value •••. Nothing was written on Home.",
    });
    expect(made.providers.home).toEqual({});

    // lab takes the patch, then does not answer: it may still have it
    made.fail.on = (at) => {
      if (at === "lab") made.broken.add("lab");
      return "";
    };
    expect(await made.add(ask)).toEqual({
      kind: "refused",
      why: "Could not confirm it left lab. Nothing was written on Home.",
    });
    expect(made.providers.home).toEqual({});
  } finally {
    await made.scope.close();
  }
});

test("Move it here, step 2: a save here that fails leaves the token on no server, and says so", async () => {
  const made = await servers({
    home: {},
    lab: { "claude-old": { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } } },
  });
  try {
    made.fail.on = (at) => (at === "home" ? `bad value ${TOKEN}` : "");
    expect(
      await made.add({
        harness: "claude",
        kind: "token",
        servers: ["home"],
        name: "five",
        secret: TOKEN,
        move: true,
      }),
    ).toEqual({
      kind: "adrift",
      why: "Not saved on Home: bad value •••. The token left lab, so it is on no server now.",
      from: { server: "lab", name: "lab" },
    });
    expect(made.providers.lab?.["claude-old"]?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "" });
    // the write failed, so its new folder (with the token in it) is gone
    expect(existsSync(made.folder("claude-five"))).toBe(false);
  } finally {
    await made.scope.close();
  }
});

test("Move it here, not sure it arrived: unknown (not adrift), kept as here, and no second copy goes back", async () => {
  const made = await servers({
    home: {},
    lab: { "claude-old": { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } } },
  });
  try {
    made.fade.add("home");
    const moved = await made.add({
      harness: "claude",
      kind: "token",
      servers: ["home"],
      name: "six",
      secret: TOKEN,
      move: true,
    });
    expect(moved).toEqual({
      kind: "added",
      servers: [
        {
          server: "home",
          name: "Home",
          id: "claude-six",
          state: "unknown",
          why: "Not sure it arrived on Home.",
          key: made.print,
        },
      ],
      from: { server: "lab", name: "lab" },
    });
    // it may be here: the guard knows it, and its folder stays
    expect(made.seen()).toContainEqual(
      expect.objectContaining({ server: "home", provider: "claude-six", key: made.print }),
    );
    expect(existsSync(made.folder("claude-six"))).toBe(true);

    // a put back now (home still not read) is refused, and writes nothing on lab
    const before = made.patched.length;
    expect(
      await made.add({
        harness: "claude",
        kind: "token",
        servers: ["lab"],
        name: "six",
        secret: TOKEN,
      }),
    ).toMatchObject({ kind: "refused" });
    expect(made.patched.length).toBe(before);
  } finally {
    await made.scope.close();
  }
});

test("a token is added only when its fingerprint reads back; a failed add's folder is never taken up again", async () => {
  const made = await servers({ home: {}, lab: {} });
  try {
    // lab keeps the profile but not its token
    made.strip.add("lab");
    expect(
      await made.add({
        harness: "claude",
        kind: "token",
        servers: ["lab"],
        name: "lost",
        secret: TOKEN,
      }),
    ).toEqual({
      kind: "added",
      servers: [
        {
          server: "lab",
          name: "lab",
          id: "claude-lost",
          state: "failed",
          why: "Paseo did not keep the profile",
        },
      ],
    });

    // a folder left on disk with no profile: a new add takes a fresh one
    mkdirSync(made.folder("claude-stale"), { recursive: true });
    writeFileSync(`${made.folder("claude-stale")}/settings.json`, "{}");
    expect(
      await made.add({ harness: "claude", kind: "subscription", servers: ["home"], name: "stale" }),
    ).toMatchObject({ kind: "added", servers: [{ id: "claude-stale-2", state: "added" }] });
    expect(made.providers.home?.["claude-stale-2"]?.env).toEqual({
      CLAUDE_CONFIG_DIR: expect.stringContaining(made.folder(".mission-profile-")),
      ...blanks,
    });
  } finally {
    await made.scope.close();
  }
});

test("Move it here from this server: the token leaves the profile's folder (the rest stays) and the profile goes off", async () => {
  const made = await servers({ home: {}, lab: {} });
  try {
    const folder = made.folder("claude-here");
    mkdirSync(folder, { recursive: true });

    const file = `${folder}/settings.json`;
    writeFileSync(
      file,
      JSON.stringify({ model: "x", env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN, KEEP: "1" } }),
    );
    made.providers.home = {
      "claude-here": { extends: "claude", label: "here", env: { CLAUDE_CONFIG_DIR: folder } },
    };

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

    expect(await made.scope.run(claudeTokenOff, { input: { folder, secret: TOKEN } })).toBe("kept");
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

test("Replace token: a token that runs on another server, or on another profile here, is refused; its own is not", async () => {
  const made = await servers({ home: {}, lab: {} });
  const work = made.folder("claude-work");
  const codex = made.folder("codex-work");
  mkdirSync(work, { recursive: true });
  mkdirSync(codex, { recursive: true });
  made.providers.home = {
    "claude-work": { extends: "claude", env: { CLAUDE_CONFIG_DIR: work } },
    "codex-work": { extends: "codex", env: { CODEX_HOME: codex } },
  };
  made.providers.lab = {
    "claude-old": { extends: "claude", label: "old", env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } },
  };
  const replace = (id: string, token: string) =>
    made.scope.run(tokenReplace, { input: { id, token } });
  const kept = () => JSON.parse(readFileSync(`${work}/settings.json`, "utf8")).env;

  try {
    const there = {
      kind: "refused",
      why: "This token runs on lab as claude-old. A token runs on one server: Add an account moves it here.",
    };
    expect(await replace("claude-work", TOKEN)).toEqual(there);
    expect(existsSync(`${work}/settings.json`)).toBe(false);

    // gone from lab: saved here; saved again on the same profile, its own place is not another one
    made.providers.lab = {};
    expect(await replace("claude-work", TOKEN)).toEqual({ kind: "saved" });
    expect(kept()).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
    expect(await replace("claude-work", ` ${TOKEN} `)).toEqual({ kind: "saved" });

    // another profile here has it now: refused, and nothing is written there
    const twin = made.folder("claude-twin");
    mkdirSync(twin, { recursive: true });
    made.providers.home["claude-twin"] = { extends: "claude", env: { CLAUDE_CONFIG_DIR: twin } };
    expect(await replace("claude-twin", TOKEN)).toEqual({
      kind: "refused",
      why: "This token already runs on Home as claude-work.",
    });
    expect(existsSync(`${twin}/settings.json`)).toBe(false);

    // a server that cannot be read: no one can say the token is not there
    made.broken.add("lab");
    expect(await replace("claude-twin", "tok-test-2-abcdefgh")).toMatchObject({ kind: "refused" });
    made.broken.clear();

    // the list of servers does not read: no one can say where the token runs
    const hosts = made.answers.listHosts;
    made.answers.listHosts = () => {
      throw new Error("no list");
    };
    expect(await replace("claude-twin", "tok-test-2-abcdefgh")).toEqual({
      kind: "refused",
      why: "Mission cannot read the servers it links to. Try again.",
    });
    if (hosts) {
      made.answers.listHosts = hosts;
    }

    // Paseo's own claude with a folder of its own: guarded as a profile is
    const own = made.folder("claude");
    mkdirSync(own, { recursive: true });
    made.providers.home.claude = { env: { CLAUDE_CONFIG_DIR: own } };
    expect(await replace("claude", TOKEN)).toEqual({
      kind: "refused",
      why: "This token already runs on Home as claude-work.",
    });
    expect(existsSync(`${own}/settings.json`)).toBe(false);

    // an API key here is not a token: a server that cannot be read does not stop its replace
    const keys = made.folder("claude-keys");
    mkdirSync(keys, { recursive: true });
    writeFileSync(
      `${keys}/settings.json`,
      JSON.stringify({ env: { ANTHROPIC_API_KEY: "key-test-old" } }),
    );
    made.providers.home["claude-keys"] = { extends: "claude", env: { CLAUDE_CONFIG_DIR: keys } };
    made.broken.add("lab");
    expect(await replace("claude-keys", "key-test-new-abcdefgh")).toEqual({ kind: "saved" });
    expect(JSON.parse(readFileSync(`${keys}/settings.json`, "utf8")).env).toEqual({
      ANTHROPIC_API_KEY: "key-test-new-abcdefgh",
    });

    // a key only in the provider's env: the writer reads the folder and writes a token there, so the guard holds
    const envKey = made.folder("claude-envkey");
    mkdirSync(envKey, { recursive: true });
    made.providers.home["claude-envkey"] = {
      extends: "claude",
      env: { CLAUDE_CONFIG_DIR: envKey, ANTHROPIC_API_KEY: "key-test-env" },
    };
    expect(await replace("claude-envkey", "tok-test-4-abcdefgh")).toMatchObject({
      kind: "refused",
    });
    expect(existsSync(`${envKey}/settings.json`)).toBe(false);
    made.broken.clear();

    // a Codex key has no fingerprint: it goes to codex login as it is
    expect(await replace("codex-work", TOKEN)).toEqual({ kind: "saved" });
    expect(made.fed).toEqual([`codex login --with-api-key CODEX_HOME the key`]);

    // this server's config does not read: nothing is written
    made.broken.add("home");
    expect(await replace("claude-work", "tok-test-3-abcdefgh")).toEqual({
      kind: "failed",
      error: "home is down",
    });
    expect(kept()).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
  } finally {
    await made.scope.close();
  }
});

test("Replace token: the login of the token before does not show as one that went", async () => {
  const made = await servers({ home: {}, lab: {} });
  const work = made.folder("claude-work");
  mkdirSync(work, { recursive: true });
  made.providers.home = {
    "claude-work": { extends: "claude", env: { CLAUDE_CONFIG_DIR: work } },
  };
  const data = `${made.home}/.local/share/mission`;
  mkdirSync(data, { recursive: true });
  const at = "2026-12-24T12:00:00.000Z";
  const on = { server: "home", provider: "claude-work", name: "work" };
  const probe = { key: "tok:0123456789ab", at, windows: [], on, failed: null };
  writeFileSync(`${data}/account-probes.json`, JSON.stringify({ probes: [probe] }));

  const env = daemonEnv({ HOME: made.home, MISSION_CONFIG: `${made.home}/config.json` });
  const input = { id: "claude-work", token: TOKEN };
  expect(await made.scope.run(tokenReplace, { input, tags: [env] })).toEqual({ kind: "saved" });
  expect(JSON.parse(readFileSync(`${data}/account-probes.json`, "utf8")).probes).toEqual([
    { ...probe, removed: true },
  ]);

  const [saved] = existsSync(seenPath(made.home)) ? made.seen() : [];
  expect(saved).toMatchObject({
    server: on.server,
    provider: on.provider,
    key: made.print,
    set: { key: made.print, at: saved?.at },
  });
  expect(Date.parse(saved!.at)).toBeGreaterThan(0);
  await made.scope.close();
});

test("two adds of one name at once on a linked server make two profiles", async () => {
  const made = await servers({ home: {}, lab: {} });
  const add = (secret: string) =>
    made.add({ harness: "claude", kind: "apikey", servers: ["lab"], name: "console", secret });
  try {
    const said = await Promise.all([add("key-one-abcdefgh"), add("key-two-abcdefgh")]);

    expect(
      said.flatMap((one) => (one.kind === "added" ? one.servers : [])).map((one) => one.id),
    ).toEqual(["claude-console", "claude-console-2"]);
    expect(made.providers.lab?.["claude-console"]?.env).toEqual({
      ANTHROPIC_API_KEY: "key-one-abcdefgh",
    });
    expect(made.providers.lab?.["claude-console-2"]?.env).toEqual({
      ANTHROPIC_API_KEY: "key-two-abcdefgh",
    });
  } finally {
    await made.scope.close();
  }
});

test("a token moves off a profile while a newer token is saved on it: the newer one stays, and the profile stays on", async () => {
  const made = await servers({ home: {}, lab: {} });
  const work = made.folder("claude-work");
  const file = `${work}/settings.json`;
  mkdirSync(work, { recursive: true });
  writeFileSync(file, JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } }));
  made.providers.home = { "claude-work": { extends: "claude", env: { CLAUDE_CONFIG_DIR: work } } };
  const newer = "tok-test-2-abcdefgh";

  // the replace comes while the move asks this server for its leads
  const agents = made.answers.fetchAgents;
  let replaced: Promise<unknown> | undefined;
  made.answers.fetchAgents = async (at, args) => {
    replaced ??= made.scope.run(tokenReplace, { input: { id: "claude-work", token: newer } });
    await replaced;
    return agents?.(at, args);
  };
  try {
    const moved = await made.add({
      harness: "claude",
      kind: "token",
      servers: ["lab"],
      name: "there",
      secret: TOKEN,
      move: true,
    });

    expect(moved.kind).toBe("added");
    expect(await replaced).toEqual({ kind: "saved" });
    expect(JSON.parse(readFileSync(file, "utf8")).env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: newer });
    expect(made.providers.home["claude-work"]?.enabled).toBeUndefined();
  } finally {
    await made.scope.close();
  }
});

for (const harness of ["claude", "codex"] as const) {
  test(
    "a new linked " + harness + " subscription is private, off and checked on its own server",
    async () => {
      const made = await servers({ home: {}, lab: {} });

      try {
        let folder = "";
        const ask = { harness, kind: "subscription" as const, servers: ["lab"], name: "Team" };
        const calls: string[] = [];

        made.answers.createProjectDirectory = (at, args) => {
          expect(at).toBe("lab");
          const { name, parentPath } = Object(args[0]);
          expect(parentPath).toBe("~");
          if (name.startsWith(".mission-profile-")) folder = "/fake space/" + name;
          return { directoryPath: "/fake space/" + name };
        };

        made.answers.createWorkspace = (_at, args) => ({
          workspace: { id: "space", workspaceDirectory: Object(args[0]).source.path },
        });
        made.answers.createTerminal = (at, args) => {
          expect(at).toBe("lab");
          calls.push(...Object(args[3]).args);
          return { terminal: { id: "private" } };
        };

        made.answers.captureTerminal = () => ({ lines: ["PRIVATE_OK    "] });

        const answer = await made.add(ask);
        expect(answer).toMatchObject({
          kind: "added",
          servers: [{ server: "lab", id: harness + "-team", state: "added" }],
        });

        expect(folder).toMatch(/^\/fake space\/\.mission-profile-/);
        expect(calls).toContain(folder);
        expect(calls.join(" ")).toContain("chmod 700");
        expect(made.providers.lab?.[harness + "-team"]).toMatchObject({
          extends: harness,
          enabled: false,
          env: { [harness === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"]: folder },
        });

        expect(JSON.stringify(answer)).not.toContain(folder);
        made.strip.add("lab");
        expect(await made.add(ask)).toMatchObject({ servers: [{ state: "failed" }] });

        made.answers.captureTerminal = () => ({ lines: ["PRIVATE_FAILED"] });
        expect(await made.add(ask)).toMatchObject({ servers: [{ state: "failed" }] });

        made.answers.createProjectDirectory = () => ({ directoryPath: "/other" });
        expect(await made.add(ask)).toMatchObject({ servers: [{ state: "failed" }] });
        expect(made.patched).toHaveLength(2);
      } finally {
        await made.scope.close();
      }
    },
  );
}

for (const harness of ["codex", "claude"] as const) {
  test(
    "only verified pairing enables a pending linked " + harness + " profile after restart",
    async () => {
      const folder = "/fake/.mission-profile-12345678-1234-1234-1234-123456789012";
      const id = harness + "-team",
        server = "lab";
      const own = harness === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR";

      const made = await servers({
        home: {},
        lab: {
          [id]: {
            enabled: false,
            extends: harness,
            label: "Team · Not signed in yet",
            env: { [own]: folder },
          },
        },
      });

      made.answers.getProvidersSnapshot = () => ({
        entries: [{ provider: id, enabled: false, status: "disabled", models: [] }],
      });
      const pair = (action: "start" | "cancel" | "poll", attempt = "") =>
        made.scope.run(pairAccount, { input: { action, id, server, attempt } });
      const start = async () => {
        const { attempt } = await pair("start");
        expect(attempt).toBeTruthy();
        return attempt!;
      };

      try {
        expect
          .soft(
            (await made.scope.run(accountChange, { input: { action: "enable", server, id } })).ok,
          )
          .toBe(false);

        made.flow.answer = "no";
        await pair("cancel", await start());
        made.flow.finish(0);
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          const expired = await start();
          await vi.advanceTimersByTimeAsync(900_001);
          made.flow.finish(0);
          expect((await pair("poll", expired)).phase).toBe("failed");
        } finally {
          vi.useRealTimers();
        }

        for (const exit of [1, 0]) {
          made.flow.answer = "no";
          const attempt = await start();
          made.flow.finish(exit);
          expect((await pair("poll", attempt)).phase).toBe("failed");
        }

        expect(made.patched).toHaveLength(0);
        made.deaf.add(server);
        const ignored = await start();
        made.flow.answer = "yes";
        made.flow.finish(0);
        expect((await pair("poll", ignored)).phase).toBe("failed");

        made.deaf.delete(server);
        made.flow.answer = "no";
        const attempt = await start();
        made.flow.answer = "yes";
        made.flow.finish(0);

        expect((await pair("poll", attempt)).phase).toBe("finished");
        expect(made.providers.lab?.[id]).toMatchObject({
          enabled: true,
          label: "Team",
          env: { [own]: folder },
        });
        expect(made.patched).toHaveLength(2);

        // Signing in on a profile paused later must not turn it back on.
        made.providers.lab![id]!.enabled = false;
        const paused = await start();
        made.flow.finish(0);
        expect((await pair("poll", paused)).phase).toBe("finished");
        expect(made.providers.lab?.[id]?.enabled).toBe(false);
      } finally {
        await made.scope.close();
      }
    },
  );
}

const team = { harness: "claude", kind: "subscription", servers: ["lab"], name: "Team" } as const;

const pending = {
  enabled: false,
  extends: "claude",
  label: "Team · Not signed in yet",
  env: { CLAUDE_CONFIG_DIR: "/fake/.mission-profile-12345678-1234-1234-1234-123456789012" },
};

const target = { server: "lab", id: "claude-team" };

test("a linked subscription refuses a base login or address before making a folder", async () => {
  const made = await servers({ home: {}, lab: {} });
  const folder = vi.fn(() => ({ directoryPath: "/other" }));
  made.answers.createProjectDirectory = folder;
  try {
    for (const key of [
      "OPENAI_BASE_URL",
      "OPENAI_API_KEY",
      "CODEX_API_KEY",
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_BASE_URL",
      "CLAUDE_CODE_OAUTH_TOKEN",
    ]) {
      const harness = /^(OPENAI|CODEX)/.test(key) ? "codex" : "claude";
      made.providers.lab = { [harness]: { env: { [key]: "private-value" } } };
      const result = await made.add({ ...team, servers: ["lab"], harness });
      expect(result).toMatchObject({
        servers: [{ state: "failed", why: expect.stringContaining("lab") }],
      });
      expect(JSON.stringify(result)).not.toContain("private-value");
    }
    expect(folder).not.toHaveBeenCalled();
    expect(made.patched).toHaveLength(0);
  } finally {
    await made.scope.close();
  }
});

test("a base login added during pairing prevents activation", async () => {
  const made = await servers({ home: {}, lab: { [target.id]: pending } });
  try {
    made.flow.answer = "no";
    const { attempt } = await made.scope.run(pairAccount, {
      input: { ...target, action: "start", attempt: "" },
    });

    made.providers.lab!.claude = { env: { ANTHROPIC_AUTH_TOKEN: "private-value" } };
    made.flow.answer = "yes";
    made.flow.finish(0);

    const result = await made.scope.run(pairAccount, {
      input: { ...target, action: "poll", attempt: attempt! },
    });
    expect(result).toMatchObject({ phase: "failed", message: expect.stringContaining("lab") });
    expect(result.message).not.toContain("private-value");
    expect(made.patched).toHaveLength(0);
  } finally {
    await made.scope.close();
  }
});

function privateFolders(made: Awaited<ReturnType<typeof servers>>) {
  const dirs = new Set<string>();
  made.answers.createProjectDirectory = (_at, args) => {
    const name = Object(args[0]).name;
    const directoryPath = "/fake/" + name;
    if (dirs.has(name)) {
      return { directoryPath, error: "Already exists", errorCode: "directory_exists" };
    }
    dirs.add(name);
    return { directoryPath };
  };
  made.answers.createWorkspace = (_at, args) => ({
    workspace: { id: "space", workspaceDirectory: Object(args[0]).source.path },
  });

  made.answers.createTerminal = () => ({ terminal: { id: "private" } });
  made.answers.captureTerminal = () => ({ lines: ["PRIVATE_OK"] });
  return dirs;
}

test("a linked retry skips an abandoned folder and finds its replacement", async () => {
  const made = await servers({ home: {}, lab: {} });
  const dirs = privateFolders(made);
  const ask = { ...team, servers: ["lab"], requestId: crypto.randomUUID() };
  const folders = () => [...dirs].filter((name) => name.startsWith(".mission-profile-"));
  try {
    made.answers.captureTerminal = () => {
      made.broken.add("lab");
      return { lines: ["PRIVATE_OK"] };
    };
    expect(await made.add(ask)).toMatchObject({ servers: [{ state: "failed" }] });
    expect(folders()).toHaveLength(1);
    expect(made.patched).toHaveLength(0);

    made.broken.clear();
    made.answers.captureTerminal = () => ({ lines: ["PRIVATE_OK"] });
    const added = await made.add(ask);
    expect(added).toMatchObject({ servers: [{ id: target.id, state: "added" }] });
    expect(await made.add(ask)).toEqual(added);

    expect(folders()).toHaveLength(2);
    expect(made.providers.lab?.[target.id]?.env?.CLAUDE_CONFIG_DIR).toBe("/fake/" + folders()[1]);
    expect(made.patched).toHaveLength(1);
  } finally {
    await made.scope.close();
  }
});

test("different names competing for claude-team-2 on Home keep both login folders", async () => {
  const made = await servers({ home: { "claude-team": { extends: "claude" } }, lab: {} });
  privateFolders(made);
  const add = (name: string) =>
    made.add({ ...team, name, servers: ["home", "lab"], requestId: crypto.randomUUID() });
  try {
    const answers = await Promise.all([add("Team"), add("Team 2")]);
    const ids = answers.map((answer) =>
      answer.kind === "added"
        ? answer.servers.find((one) => one.server === "home" && one.state === "added")?.id
        : undefined,
    );
    expect(new Set(ids).size).toBe(2);

    const profiles = ids.map((id) => made.providers.home?.[id!]);
    expect(profiles.map((one) => one?.label)).toEqual([
      "Team · Not signed in yet",
      "Team 2 · Not signed in yet",
    ]);
    expect(new Set(profiles.map((one) => one?.env?.CLAUDE_CONFIG_DIR)).size).toBe(2);
  } finally {
    await made.scope.close();
  }
});

test("concurrent and lost replies to one mixed add return one profile per server", async () => {
  const made = await servers({ home: {}, lab: {} });
  privateFolders(made);
  const ask = { ...team, servers: ["home", "lab"], requestId: crypto.randomUUID() };
  try {
    const [first, second] = await Promise.all([made.add(ask), made.add(ask)]);
    expect(first).toMatchObject({
      servers: [
        { server: "home", id: target.id, state: "added" },
        { server: "lab", id: target.id, state: "added" },
      ],
    });
    expect(second).toEqual(first);
    expect(await made.add(ask)).toEqual(first);

    expect(made.patched).toHaveLength(2);
    expect(Object.keys(made.providers.home!)).toEqual([target.id]);
    expect(Object.keys(made.providers.lab!)).toEqual([target.id]);

    const restarted = await servers(made.providers);
    try {
      expect(await restarted.add(ask)).toEqual(first);
      expect(restarted.patched).toHaveLength(0);
    } finally {
      await restarted.scope.close();
    }

    expect(await made.add({ ...ask, requestId: crypto.randomUUID() })).toMatchObject({
      servers: [{ id: "claude-team-2" }, { id: "claude-team-2" }],
    });
  } finally {
    await made.scope.close();
  }
});

for (const retry of ["start", "resume"] as const) {
  test("a pending login recovers after a dropped check on " + retry, async () => {
    const made = await servers({ home: {}, lab: { [target.id]: pending } });
    try {
      const pair = (action: "start" | "poll" | "resume", attempt = "") =>
        made.scope.run(pairAccount, { input: { ...target, action, attempt } });
      made.flow.answer = "no";
      const { attempt } = await pair("start");

      made.flow.answer = "yes";
      made.broken.add("lab");
      made.flow.finish(0);
      expect((await pair("poll", attempt)).phase).toBe("failed");

      made.broken.clear();
      expect(await pair(retry, retry === "resume" ? attempt : "")).toMatchObject({
        phase: "finished",
        message: "Signed in",
      });
      expect(made.flow.starts).toBe(1);
      expect(made.providers.lab?.[target.id]?.enabled).toBe(true);
    } finally {
      await made.scope.close();
    }
  });
}

for (const recover of [false, true]) {
  test(
    "a second window keeps the result during linked activation, recovery " + recover,
    async () => {
      const made = await servers({ home: {}, lab: { [target.id]: pending } });
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();

      const patch = made.answers.patchDaemonConfig!;
      made.answers.patchDaemonConfig = async (at, args) => {
        entered.resolve();
        await release.promise;
        return patch(at, args);
      };
      const pair = (action: "start" | "poll", attempt = "") =>
        made.scope.run(pairAccount, { input: { ...target, action, attempt } });
      try {
        made.flow.answer = recover ? "yes" : "no";
        const start = pair("start");
        if (!recover) {
          await start;
          made.flow.answer = "yes";
          made.flow.finish(0);
        }

        await entered.promise;
        const shared = await pair("start");
        release.resolve();
        const first = await start;

        if (!recover) expect(shared.attempt).toBe(first.attempt);
        expect((await pair("poll", shared.attempt)).phase).toBe("finished");
        expect(made.patched).toHaveLength(1);
        expect(made.flow.starts).toBe(recover ? 0 : 1);
      } finally {
        release.resolve();
        await made.scope.close();
      }
    },
  );
}

test("Replace and take-off never write through a shared settings link, even a dangling one", async () => {
  const made = await servers({ home: {}, lab: {} });
  const folder = made.folder(target.id);
  mkdirSync(folder, { recursive: true });
  const original = made.home + "/settings.json";

  symlinkSync(original, folder + "/settings.json");
  made.providers.home![target.id] = { extends: "claude", env: { CLAUDE_CONFIG_DIR: folder } };
  const replace = () => made.scope.run(tokenReplace, { input: { id: target.id, token: TOKEN } });
  try {
    expect((await replace()).kind).toBe("refused");
    expect(existsSync(original)).toBe(false);

    const text = JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
    writeFileSync(original, text);

    expect(await made.scope.run(claudeTokenOff, { input: { folder, secret: TOKEN } })).toBe("kept");
    expect((await replace()).kind).toBe("refused");
    expect(readFileSync(original, "utf8")).toBe(text);
  } finally {
    await made.scope.close();
  }
});

for (const alias of ["linked settings", "same folder", "missing target"]) {
  test("Replace refuses another Claude profile reading the same file: " + alias, async () => {
    const made = await servers({ home: {}, lab: {} });
    const real = made.folder("real");
    const first = made.folder("first");
    const second = made.folder("second");
    mkdirSync(real, { recursive: true });
    symlinkSync(real, first);
    if (alias === "same folder") symlinkSync(real, second);
    else {
      mkdirSync(second);
      symlinkSync("../real/settings.json", second + "/settings.json");
    }

    const file = real + "/settings.json";
    if (alias !== "missing target") writeFileSync(file, "{}");
    made.providers.home = {
      claude: { env: { CLAUDE_CONFIG_DIR: first } },
      team: { extends: "claude", label: "Team", env: { CLAUDE_CONFIG_DIR: second } },
    };
    try {
      const saved = await made.scope.run(tokenReplace, { input: { id: "claude", token: TOKEN } });
      expect(saved).toMatchObject({ kind: "refused", why: expect.stringContaining("Team") });
      expect(JSON.stringify(saved)).not.toContain(made.home);
      if (alias === "missing target") expect(existsSync(file)).toBe(false);
      else expect(readFileSync(file, "utf8")).toBe("{}");
    } finally {
      await made.scope.close();
    }
  });
}

test("Replace accepts the same Claude login folder through a linked Paseo", async () => {
  const made = await servers({ home: {}, lab: {} }, "lab");
  try {
    const first = made.home + "/.claude";
    mkdirSync(first);
    symlinkSync(first, made.home + "/alias");
    made.providers.home = { claude: { env: { CLAUDE_CONFIG_DIR: first } } };
    made.providers.lab = { claude: { env: { CLAUDE_CONFIG_DIR: "~/alias" } } };

    const saved = await made.scope.run(tokenReplace, {
      input: { id: "claude", token: TOKEN },
      tags: [made.env],
    });
    expect(saved).toEqual({ kind: "saved" });
    expect(existsSync(first + "/settings.json")).toBe(true);
  } finally {
    await made.scope.close();
  }
});

for (const share of ["link", "local tilde"]) {
  test("Replace protects a Claude reader on a linked server via " + share, async () => {
    const made = await servers({ home: {}, lab: {} }, share === "local tilde" ? "lab" : undefined);
    try {
      const first = made.home + "/.claude";
      const second = made.folder("reader");
      mkdirSync(first);
      mkdirSync(second, { recursive: true });
      const file = first + "/settings.json";
      writeFileSync(file, "{}");
      symlinkSync(file, second + "/settings.json");
      const folder = share === "local tilde" ? "~/profiles/reader" : second;
      made.providers.home = { claude: { env: { CLAUDE_CONFIG_DIR: first } } };
      made.providers.lab = {
        claude: { env: { CLAUDE_CONFIG_DIR: first } },
        team: { extends: "claude", label: "Team", env: { CLAUDE_CONFIG_DIR: folder } },
      };

      const saved = await made.scope.run(tokenReplace, {
        input: { id: "claude", token: TOKEN },
        tags: [made.env],
      });
      expect(saved).toMatchObject({ kind: "refused", why: expect.stringContaining("Team on lab") });
      expect(JSON.stringify(saved)).not.toContain(made.home);
      expect(readFileSync(file, "utf8")).toBe("{}");
    } finally {
      await made.scope.close();
    }
  });
}

function sharedSettings(made: Awaited<ReturnType<typeof servers>>) {
  const first = made.folder("first"),
    second = made.folder("second");
  mkdirSync(first, { recursive: true });
  mkdirSync(second);
  const file = first + "/settings.json";
  symlinkSync(file, second + "/settings.json");
  made.providers.home = { claude: { env: { CLAUDE_CONFIG_DIR: first } } };
  made.providers.lab = {
    team: { extends: "claude", label: "Team", env: { CLAUDE_CONFIG_DIR: second } },
  };

  return file;
}

test("Replace uses its first linked read and keeps the reader until a good read replaces it", async () => {
  const made = await servers({ home: {}, lab: {} });
  try {
    const file = sharedSettings(made);
    const config = made.answers.getDaemonConfig;
    const directory = made.answers.listHosts;
    let reads = 0,
      lists = 0;
    made.answers.listHosts = (at, args) => {
      lists++;
      return directory?.(at, args);
    };
    made.answers.getDaemonConfig = (at, args) => {
      if (at === "lab" && ++reads > 1) throw Error("Disconnected");
      return config?.(at, args);
    };

    const refused = { kind: "refused", why: expect.stringContaining("Team on lab") };
    const call = { input: { id: "claude", token: TOKEN }, tags: [made.env] };
    expect(await made.scope.run(tokenReplace, call)).toMatchObject(refused);
    expect([lists, reads]).toEqual([1, 1]);
    expect(await made.scope.run(profileToken, call)).toMatchObject(refused);
    expect(await made.scope.run(tokenReplace, call)).toMatchObject(refused);
    expect(reads).toBe(3);

    made.answers.listHosts = () => ({
      self: { serverId: "home", label: "Home" },
      hosts: [{ serverId: "lab", label: "lab", enabled: true, status: "offline" }],
    });
    expect(await made.scope.run(tokenReplace, call)).toMatchObject(refused);
    expect(reads).toBe(3);
    expect(existsSync(file)).toBe(false);

    made.answers.listHosts = (at, args) => directory?.(at, args);
    made.answers.getDaemonConfig = (at, args) => config?.(at, args);
    made.providers.lab = {};
    expect(await made.scope.run(tokenReplace, call)).toEqual({ kind: "saved" });
  } finally {
    await made.scope.close();
  }
});

test("a reader seen in Accounts is still known when that server later goes offline", async () => {
  const made = await servers({ home: {}, far: {} });
  try {
    const first = made.folder("first"),
      second = made.folder("second");
    mkdirSync(first, { recursive: true });
    mkdirSync(second);
    made.providers.home = { claude: { env: { CLAUDE_CONFIG_DIR: first } } };
    made.providers.far = { claude: { label: "Studio", env: { CLAUDE_CONFIG_DIR: second } } };

    made.answers.getProvidersSnapshot = () => ({
      entries: [{ provider: "claude", status: "ready", models: [], modes: [] }],
    });
    const book = await made.scope.run(serverLogins, {
      input: { server: "far", name: "Loft", saved: {} },
      tags: [made.env],
    });
    expect(book.server).toBe("far");
    symlinkSync("../first/settings.json", second + "/settings.json");
    const saved = await made.scope.run(tokenReplace, {
      input: { id: "claude", token: TOKEN },
      tags: [made.env],
    });
    expect(saved).toMatchObject({
      kind: "refused",
      why: expect.stringContaining("Studio on Loft"),
    });
    expect(existsSync(first + "/settings.json")).toBe(false);
  } finally {
    await made.scope.close();
  }
});

test("an absent folder, a distant home and an offline server are not local readers", async () => {
  const made = await servers({ home: {}, lab: {} });
  try {
    const folder = made.folder("first");
    mkdirSync(folder, { recursive: true });
    made.providers.home = { claude: { env: { CLAUDE_CONFIG_DIR: folder } } };
    made.providers.lab = {
      claude: { env: { CLAUDE_CONFIG_DIR: "~/profiles/first" } },
      other: { extends: "claude", env: { CLAUDE_CONFIG_DIR: made.folder("absent") } },
    };
    made.providers.far = made.providers.home;

    const saved = await made.scope.run(tokenReplace, {
      input: { id: "claude", token: TOKEN },
      tags: [made.env],
    });
    expect(saved).toEqual({ kind: "saved" });
  } finally {
    await made.scope.close();
  }
});

test("a silent server cannot hide an answering reader or stall a private settings check", async () => {
  const made = await servers({ home: {}, lab: {} });
  try {
    const folder = made.folder("first");
    mkdirSync(folder, { recursive: true });
    made.providers.home = { claude: { env: { CLAUDE_CONFIG_DIR: folder } } };
    const other = made.folder("other");
    mkdirSync(other);
    symlinkSync("../first/settings.json", other + "/settings.json");
    made.providers.lab = { claude: { label: "Team", env: { CLAUDE_CONFIG_DIR: other } } };
    made.answers.listHosts = () => ({
      hosts: ["busy", "lab"].map((serverId) => ({
        serverId,
        label: serverId,
        status: "online",
        enabled: true,
      })),
    });
    let asked = Promise.withResolvers<void>();
    made.answers.getDaemonConfig = (at) => {
      if (at === "busy") {
        asked.resolve();
        return new Promise(() => {});
      }
      return { config: { providers: made.providers[at] } };
    };
    const save = async () => {
      const answer = made.scope.run(profileToken, {
        input: { id: "claude", token: TOKEN },
        tags: [made.env],
      });
      await Promise.race([asked.promise, answer]);
      await vi.advanceTimersByTimeAsync(3_000);
      return answer;
    };

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    expect(await save()).toMatchObject({
      kind: "refused",
      why: expect.stringContaining("Team on lab"),
    });
    asked = Promise.withResolvers<void>();
    made.providers.lab = {};
    expect(await save()).toEqual({ kind: "saved" });
  } finally {
    vi.useRealTimers();
    await made.scope.close();
  }
});

test("an unrelated broken settings link cannot block saving a private token", async () => {
  const made = await servers({ home: {}, lab: {} });
  const first = made.folder("first");
  const second = made.folder("second");
  mkdirSync(first, { recursive: true });
  mkdirSync(second);
  symlinkSync("../gone/settings.json", second + "/settings.json");

  made.providers.home = {
    claude: { env: { CLAUDE_CONFIG_DIR: first } },
    team: { extends: "claude", env: { CLAUDE_CONFIG_DIR: second } },
  };
  try {
    const saved = await made.scope.run(tokenReplace, { input: { id: "claude", token: TOKEN } });
    expect(saved).toEqual({ kind: "saved" });
    expect(existsSync(second + "/settings.json")).toBe(false);
  } finally {
    await made.scope.close();
  }
});

const blanks = { CLAUDE_CODE_OAUTH_TOKEN: "", ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "" };

const names = [
  "settings.json",
  "CLAUDE.md",
  "skills",
  "plugins",
  "agents",
  "commands",
  "rules",
  "output-styles",
];

const excluded = [
  ".credentials.json",
  ".claude.json",
  "projects",
  "sessions",
  "history",
  "stats",
  "backups",
  "policy-limits",
  "remote-settings",
];

function shellTools(home: string, without = "") {
  const bin = home + "/bin";
  mkdirSync(bin);
  const tools = "chmod ln mv mkdir rmdir readlink grep date rm sleep stat flock";
  for (const tool of tools.split(" ")) {
    if (tool !== without) symlinkSync("/usr/bin/" + tool, bin + "/" + tool);
  }
  return bin;
}

async function shareFiles(prepare: (source: string) => void, without = "") {
  const made = await servers({ home: {}, lab: {} });
  try {
    const source = made.home + "/.claude";
    mkdirSync(source);
    made.status.path = shellTools(made.home, without);
    prepare(source);
    made.status.script = true;
    made.status.signed = true;
    await made.add({ ...team, servers: ["home"] });
    const result = await made.scope.run(pairAccount, {
      input: { action: "start", id: target.id, attempt: "" },
      tags: [made.env],
    });

    const profile = made.providers.home?.[target.id];
    expect(profile?.enabled).toBe(true);
    expect(result.phase).toBe("finished");
    const folder = profile?.env?.CLAUDE_CONFIG_DIR ?? "";
    return { folder, sharing: result.sharing, files: readdirSync(folder).sort() };
  } finally {
    await made.scope.close();
  }
}

test("absent Claude files need no warning", async () => {
  const result = await shareFiles(() => {});
  expect(result.sharing).toBeFalsy();
  expect(result.files).toEqual([]);
});

test("external rules under projects are allowed but login files are still private", async () => {
  const outside = mkdtempSync(root + "/outside-") + "/projects/dotfiles";
  mkdirSync(outside, { recursive: true });
  writeFileSync(outside + "/CLAUDE.md", "rules");
  writeFileSync(outside + "/.claude.json", "{}");

  const result = await shareFiles((source) => {
    symlinkSync(outside + "/CLAUDE.md", source + "/CLAUDE.md");
    symlinkSync(outside + "/.claude.json", source + "/settings.json");
  });
  expect(result.sharing).toBe("Couldn’t share settings.json.");
  expect(realpathSync(result.folder + "/CLAUDE.md")).toBe(outside + "/CLAUDE.md");
  expect(result.files).toEqual(["CLAUDE.md"]);
});

test("a login saved between the check and ln removes just the new settings link", async () => {
  const result = await shareFiles((source) => {
    mkdirSync(source + "/skills");
    writeFileSync(source + "/settings.json", "{}");
    writeFileSync(
      source + "/../bin/ln",
      `#!/bin/sh
if [ "$3" = settings.json ]; then
  echo '{"env":{"ANTHROPIC_AUTH_TOKEN":"fake"}}' > "$2"
fi
exec /usr/bin/ln "$@"
`,
      { mode: 0o700 },
    );
  }, "ln");
  expect(result.sharing).toContain("they contain a login");
  expect(result.files).toEqual(["skills"]);
  expect(
    readFileSync(realpathSync(result.folder + "/skills") + "/../settings.json", "utf8"),
  ).toContain("ANTHROPIC_AUTH_TOKEN");
});

test("a credential name anywhere in settings skips only settings", async () => {
  const result = await shareFiles((source) => {
    mkdirSync(source + "/skills");
    writeFileSync(source + "/settings.json", '{"note":"ANTHROPIC_AUTH_TOKEN"}');
  });
  expect(result.sharing).toContain("Settings weren’t shared");
  expect(result.files).toEqual(["skills"]);
});

for (const [text, reason] of [
  ['{"apiKeyHelper":"example"}', "key helper"],
  ['{"env":{"ANTHROPIC_API_\\u004bEY":"fake"}}', "can’t check"],
] as const) {
  test("settings stay private: " + reason, async () => {
    const result = await shareFiles((source) => {
      mkdirSync(source + "/skills");
      writeFileSync(source + "/settings.json", text);
    });
    expect(result.sharing).toContain(reason);
    expect(result.files).toEqual(["skills"]);
  });
}

test("a CLAUDE.md alias cannot share history", async () => {
  const result = await shareFiles((source) => {
    writeFileSync(source + "/history.jsonl", "{}");
    symlinkSync("history.jsonl", source + "/CLAUDE.md");
  });
  expect(result.sharing).toContain("CLAUDE.md");
  expect(result.files).toEqual([]);
});

// Pause the first recovery in the old directory. If the second gets in,
// let it reach cleanup or the file move before releasing the first.
function recoveryTools(home: string, pause: string) {
  const bin = shellTools(home);
  const script = `#!/bin/sh
    wait_for() {
      i=0
      until [ -e "$HOME/$1" ]; do
        i=$((i+1))
        [ "$i" -lt 300 ] || exit 1
        sleep 0.01
      done
    }
    tool=\${0##*/}
    case "$tool:$1" in
      ${pause})
        if /usr/bin/mkdir "$HOME/paused"; then
          wait_for go
          /usr/bin/"$tool" "$@" || exit 1
          : >"$HOME/resumed"
          wait_for finish
          exit 0
        fi ;;
      rmdir:.mission-rules-lock.old-*/*) ;;
      rmdir:.mission-rules-lock.old-*)
        if [ -e "$HOME/claim" ]; then
          : >"$HOME/go"
          wait_for resumed
        fi ;;
      mv:CLAUDE.md)
        if [ ! -e "$HOME/finish" ]; then
          : >"$HOME/inside"
          wait_for done
        fi ;;
    esac
    exec /usr/bin/"$tool" "$@"
  `;
  for (const tool of ["mkdir", "rmdir", "mv"]) {
    rmSync(bin + "/" + tool);
    writeFileSync(bin + "/" + tool, script, { mode: 0o700 });
  }
  return bin;
}

test.each(["claim", "rename"])(
  "a fresh rules lock holds, but two contenders can recover a stale lock without losing files (pause at %s)",
  async (pause) => {
    const made = await servers({ home: {}, lab: {} });
    const folder = made.home + "/.mission-profile-" + crypto.randomUUID() + "-rules";
    const lock = folder + "/.mission-rules-lock";
    mkdirSync(lock, { recursive: true });
    mkdirSync(made.home + "/.claude");
    writeFileSync(made.home + "/.claude/CLAUDE.md", "first");
    writeFileSync(folder + "/CLAUDE.md", "mine");

    made.status.script = true;
    made.status.path = recoveryTools(
      made.home,
      pause === "claim" ? "mkdir:claim-*" : "mv:../.mission-rules-lock",
    );
    const share = () => made.scope.run(sameRules, { input: { folder }, tags: [made.env] });
    const mark = (name: string) => writeFileSync(made.home + "/" + name, "");
    const seen = (name: string) => existsSync(made.home + "/" + name);

    try {
      expect(await share()).toContain("Couldn’t share");
      expect(readFileSync(folder + "/CLAUDE.md", "utf8")).toBe("mine");
      const old = new Date(Date.now() - 250000);
      utimesSync(lock, old, old);
      mark(pause);
      const first = share();
      await expect.poll(() => seen("paused")).toBe(true);

      // The claim itself can age past the stale interval while the process sleeps.
      if (pause === "rename") {
        const again = new Date(Date.now() - 125000);
        utimesSync(lock, again, again);
      }
      const second = share().finally(() => mark("returned"));
      await expect.poll(() => seen("returned") || seen("inside")).toBe(true);
      mark("finish");
      mark("go");
      const result = await first;
      mark("done");
      const other = await second;

      const files = readdirSync(folder).sort();
      expect(files).toEqual(["CLAUDE.md", expect.stringMatching(/^CLAUDE\.md\.own-/)]);
      expect(readFileSync(folder + "/" + files[1], "utf8")).toBe("mine");
      expect(readFileSync(folder + "/CLAUDE.md", "utf8")).toBe("first");
      expect([result, other]).toEqual(["", expect.stringContaining("Couldn’t share")]);
      expect(seen("inside")).toBe(false);
    } finally {
      await made.scope.close();
    }
  },
);

test("without flock a stale rules lock stays in place and the missing tool is named", async () => {
  const made = await servers({ home: {}, lab: {} });
  const folder = made.home + "/.mission-profile-" + crypto.randomUUID() + "-rules";
  const lock = folder + "/.mission-rules-lock";
  mkdirSync(lock, { recursive: true });
  const old = new Date(Date.now() - 121000);
  utimesSync(lock, old, old);

  made.status.script = true;
  made.status.path = shellTools(made.home, "flock");
  const share = () => made.scope.run(sameRules, { input: { folder }, tags: [made.env] });
  try {
    expect(await share()).toContain("needs flock");
    expect(readdirSync(folder)).toEqual([".mission-rules-lock"]);
    rmSync(lock, { recursive: true });
    expect(await share()).toBe("");
  } finally {
    await made.scope.close();
  }
});

test("the window names the missing tool without failing sign-in", async () => {
  const result = await shareFiles((source) => mkdirSync(source + "/skills"), "ln");
  expect(result.sharing).toContain("ln");
  expect(result.files).toEqual([]);
});

for (const remote of [false, true]) {
  test(
    "Claude shares only rules after verification and unlinks on remove, linked " + remote,
    async () => {
      const made = await servers({ home: {}, lab: {} });
      const server = remote ? "lab" : "home";
      const source = made.home + "/first Claude";
      mkdirSync(source);

      [...names, ...excluded].forEach((name) => {
        if (name === "settings.json" || name === "CLAUDE.md") {
          writeFileSync(source + "/" + name, "{}");
        } else mkdirSync(source + "/" + name);
      });

      const additionalModels = [
        { id: "extra", label: "Extra", thinkingOptions: [{ id: "high", label: "High" }] },
      ];
      made.providers[server]!.claude = { env: { CLAUDE_CONFIG_DIR: source }, additionalModels };
      made.status.script = true;
      const answers = made.answers;
      if (remote) {
        privateFolders(made);
        answers.createProjectDirectory = (_at, args) => {
          const directoryPath = made.home + "/" + Object(args[0]).name;
          mkdirSync(directoryPath, { recursive: true });
          return { directoryPath };
        };

        const bin = shellTools(made.home);
        let screen = "";
        answers.createTerminal = (_at, args) => {
          const words = Object(args[3]).args;
          const fake = "sleep() { :; }; " + words[1];
          screen = execFileSync("/bin/sh", ["-c", fake, ...words.slice(2)], {
            encoding: "utf8",
            env: { HOME: made.home, PATH: bin },
          });

          expect(screen).not.toContain(made.home);
          expect(screen).not.toContain("private-value");
          return { terminal: { id: "fake" } };
        };
        answers.captureTerminal = () => ({ lines: screen.split("\n") });
      }
      try {
        const ask = { ...team, servers: [server], requestId: crypto.randomUUID() };
        expect(await made.add(ask)).toMatchObject({ servers: [{ state: "added" }] });
        const profile = () => made.providers[server]![target.id]!;
        expect(profile().additionalModels).toEqual(additionalModels);
        expect(profile()).toMatchObject({ enabled: false, env: blanks });

        const folder = profile().env!.CLAUDE_CONFIG_DIR!;
        expect(existsSync(folder + "/skills")).toBe(false);

        mkdirSync(folder + "/skills");
        writeFileSync(folder + "/skills/mine", "mine");
        const pair = (action: "start" | "poll" | "share", attempt = "") =>
          made.scope.run(pairAccount, {
            input: { id: target.id, server: remote ? server : undefined, action, attempt },
            tags: [made.env],
          });

        made.flow.answer = "no";
        const { attempt } = await pair("start");
        expect(existsSync(folder + "/plugins")).toBe(false);
        expect(profile().enabled).toBe(false);

        const patch = answers.patchDaemonConfig!;
        let shared = false;
        answers.patchDaemonConfig = (at, args) => {
          shared = lstatSync(folder + "/skills").isSymbolicLink();
          return patch(at, args);
        };

        made.flow.answer = "yes";
        made.status.signed = true;
        made.flow.finish(0);

        const done = await pair("poll", attempt);
        expect(done.phase).toBe("finished");
        expect(shared).toBe(true);
        expect(profile().enabled).toBe(true);
        expect(done.sharing).toBeFalsy();

        for (const name of names) {
          expect(realpathSync(folder + "/" + name)).toBe(source + "/" + name);
        }
        for (const name of excluded) expect(existsSync(folder + "/" + name)).toBe(false);
        const backup = readdirSync(folder).find((n) => n.startsWith("skills.own-"));
        expect(readFileSync(folder + "/" + backup + "/mine", "utf8")).toBe("mine");

        answers.getProvidersSnapshot = () => ({
          entries: [{ provider: target.id, enabled: true, status: "ready", models: [] }],
        });
        const retired = await made.scope.run(accountRetire, {
          input: { server, id: target.id, mode: "remove", wipe: false },
          tags: [made.env],
        });
        expect(retired.kind).toBe("done");
        expect(readdirSync(folder)).toEqual([backup]);
        expect(readFileSync(source + "/settings.json", "utf8")).toBe("{}");

        if (!remote) {
          symlinkSync(source + "/skills", folder + "/skills");
          expect(
            await made.scope.run(wipeFolder, {
              input: { folder, others: [source] },
              tags: [made.env],
            }),
          ).toBe("");
          expect(existsSync(source + "/skills")).toBe(true);
        }
      } finally {
        await made.scope.close();
      }
    },
    15000,
  );
}

for (const key of Object.keys(blanks)) {
  test("a private setting blocks only settings, and sharing can be retried: " + key, async () => {
    const made = await servers({ home: {}, lab: {} });
    const source = made.home + "/.claude";
    mkdirSync(source);
    for (const name of ["skills", "plugins"]) mkdirSync(source + "/" + name);
    writeFileSync(source + "/CLAUDE.md", "keep");
    writeFileSync(source + "/settings.json", JSON.stringify({ env: { [key]: "private-value" } }));

    const pair = (action: "start" | "share", attempt = "") =>
      made.scope.run(pairAccount, { input: { id: target.id, action, attempt }, tags: [made.env] });
    try {
      made.status.script = true;
      await made.add({ ...team, servers: ["home"], requestId: crypto.randomUUID() });
      const folder = made.providers.home![target.id]!.env!.CLAUDE_CONFIG_DIR!;
      made.status.signed = true;
      const result = await pair("start");
      expect(result.phase).toBe("finished");
      expect(result.sharing).toContain("Settings");
      expect(JSON.stringify(result)).not.toContain("private-value");
      expect(made.providers.home![target.id]!.enabled).toBe(true);
      expect(existsSync(folder + "/settings.json")).toBe(false);
      expect(realpathSync(folder + "/skills")).toBe(source + "/skills");

      writeFileSync(source + "/settings.json", "{}");
      const next = await pair("share", result.attempt);
      expect(next.phase).toBe("finished");
      expect(next.sharing).toBeFalsy();
      expect(realpathSync(folder + "/settings.json")).toBe(source + "/settings.json");
      expect(readdirSync(folder)).toHaveLength(4);
      expect(made.flow.starts).toBe(0);
    } finally {
      await made.scope.close();
    }
  });
}

test("a new Claude subscription can keep its own rules but never an inherited credential", async () => {
  const made = await servers({ home: {}, lab: {} });
  try {
    await made.add({
      ...team,
      servers: ["home"],
      requestId: crypto.randomUUID(),
      sameRules: false,
    });
    const profile = () => made.providers.home![target.id]!;
    expect(profile()).toMatchObject({ enabled: false, env: blanks });
    const pair = () =>
      made.scope.run(pairAccount, {
        input: { id: target.id, action: "start", attempt: "" },
        tags: [made.env],
      });
    made.status.signed = true;

    profile().env!.ANTHROPIC_AUTH_TOKEN = "not-empty";
    expect((await pair()).phase).toBe("failed");
    expect(profile().enabled).toBe(false);
    profile().env!.ANTHROPIC_AUTH_TOKEN = "";
    const answer = await pair();
    expect(answer.phase).toBe("finished");
    expect(answer.sharing).toBeFalsy();
    expect(profile().enabled).toBe(true);
    expect(readdirSync(profile().env!.CLAUDE_CONFIG_DIR!)).toEqual([]);
  } finally {
    await made.scope.close();
  }
});

test("a rule name pointing into private files is left alone without blocking sign-in", async () => {
  const made = await servers({ home: {}, lab: {} });
  const source = made.home + "/.claude";
  mkdirSync(source);
  mkdirSync(source + "/plugins");
  mkdirSync(source + "/sessions");

  writeFileSync(source + "/.credentials.json", "{}");
  symlinkSync(".credentials.json", source + "/settings.json");
  symlinkSync("sessions", source + "/skills");
  writeFileSync(source + "/CLAUDE.md", "keep");

  made.status.script = true;
  made.status.signed = true;
  try {
    await made.add({ ...team, servers: ["home"] });
    const folder = made.providers.home![target.id]!.env!.CLAUDE_CONFIG_DIR!;
    const result = await made.scope.run(pairAccount, {
      input: { action: "start", id: target.id, attempt: "" },
      tags: [made.env],
    });
    expect(result.phase).toBe("finished");
    expect(made.providers.home![target.id]!.enabled).toBe(true);

    expect(result.sharing).toBe("Couldn’t share settings.json, skills.");
    expect(readdirSync(folder).sort()).toEqual(["CLAUDE.md", "plugins"]);
  } finally {
    await made.scope.close();
  }
});

test.each(["accounts", "places", "refresh"])(
  "a late %s read cannot erase a newer linked settings reader",
  async (from) => {
    const made = await servers({ home: {}, lab: {} });
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      const settings = await made.scope.resolve(linkedSettings);
      const target = { server: "lab", name: "lab", id: "lab" };
      const input = { server: "lab", name: "lab", saved: {} };
      const tags = [made.env];
      made.answers.getProvidersSnapshot = () => ({ entries: [] });

      let held = true;
      made.answers.getDaemonConfig = async () => {
        if (held) {
          held = false;
          started.resolve();
          await release.promise;
          return { config: { providers: {} } };
        }
        const claude = { label: "Studio", env: { CLAUDE_CONFIG_DIR: made.folder("other") } };
        return { config: { providers: { claude } } };
      };

      const earlier = async () => {
        if (from === "refresh") return settings.refresh();
        if (from === "accounts") return made.scope.run(serverLogins, { input, tags });
        return made.scope.run(tokenPlaces, { input: { targets: [target], print: "unused" }, tags });
      };
      const stale = earlier();
      await started.promise;
      expect(await settings.refresh()).toEqual([]);
      release.resolve();
      const result = await stale;
      if (from === "places") expect(result).toEqual({ kind: "read", places: [] });
      expect(settings.servers()).toMatchObject([{ profiles: [{ name: "Studio" }] }]);
    } finally {
      release.resolve();
      await made.scope.close();
    }
  },
);

test.each(["open", "failed"])(
  "a newer linked read that is %s cannot hide a shared settings file",
  async (state) => {
    const made = await servers({ home: {}, lab: {} });
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const next = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();

    try {
      const file = sharedSettings(made);
      const config = made.answers.getDaemonConfig;
      let reads = 0;
      made.answers.getDaemonConfig = async (at, args) => {
        if (at !== "lab") return config?.(at, args);
        if (++reads === 1) {
          started.resolve();
          await release.promise;
          return config?.(at, args);
        }
        next.resolve();
        if (state === "open") await finish.promise;
        throw Error("Disconnected");
      };

      const save = made.scope.run(tokenReplace, {
        input: { id: "claude", token: TOKEN },
        tags: [made.env],
      });
      await started.promise;
      const later = (await made.scope.resolve(linkedSettings)).refresh();
      await next.promise;
      if (state === "failed") await later;

      release.resolve();
      const saved = await save;
      finish.resolve();
      expect(await later).toEqual(["lab"]);
      expect(saved).toMatchObject({ kind: "refused", why: expect.stringContaining("Team on lab") });
      expect(existsSync(file)).toBe(false);
    } finally {
      finish.resolve();
      release.resolve();
      await made.scope.close();
    }
  },
);
