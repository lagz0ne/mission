import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

import { tryFlock } from "@repo/server/core/lock.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { tokenOff } from "@/paseo/account-add.server";
import type { HarnessRead, HarnessSaved } from "@/paseo/account-contract";
import { link, paseoServer } from "@/paseo/bridge.server";
import { harnessRead, harnessSet } from "@/paseo/harness.server";
import { daemonEnv } from "@/paseo/own.server";
import { cli } from "@/paseo/profile-cli.server";

import { loginWorkspace } from "./browser/login-workspace";
import { fakeLink } from "./browser/paseo-side";

// Engines > Harnesses on the server: each harness of every server, and a change written on each one. A fake daemon
// keeps its config as Paseo does: in memory a patch merges key by key, on disk a provider's keys are replaced whole.

type Provider = {
  extends?: string;
  label?: string;
  enabled?: boolean;
  env?: Record<string, string>;
  shownModels?: string[];
  options?: unknown;
  params?: unknown;
};

type Daemon = {
  memory: Record<string, Provider>;
  disk: Record<string, Provider>;
  fails?: string;
  keeps?: boolean;
  /** the providers whose usage Paseo reads: each holds a login */
  used?: string[];
  /** the providers its leads run on */
  leads?: string[];
  /** its snapshot names a harness by its id ("claude"), or not at all, as Paseo can */
  bare?: boolean;
  limited?: boolean;
  /** what a login check in a terminal on it says: LOGIN_YES, LOGIN_NO, or UNKNOWN */
  login?: string;
};

/** This server's CLIs: signed in, or not (an installed CLI with no login). */
const clis = (signed: boolean) => {
  const run = async (name: string) =>
    name === "claude"
      ? { code: 0, out: JSON.stringify({ loggedIn: signed }) }
      : { code: signed ? 0 : 1, out: signed ? "Logged in using ChatGPT" : "Not logged in" };
  return preset(cli, async () => ({
    run,
    exec: run,
    feed: run,
    where: async (name: string) => name,
  }));
};

const snapshotOf = (daemon: Daemon) => ({
  entries: [
    {
      provider: "claude",
      label: daemon.bare ? "claude" : "Claude Code",
      status: "ready",
      enabled: daemon.memory.claude?.enabled ?? true,
      defaultModeId: "auto",
      modes: [{ id: "auto" }, { id: "bypassPermissions", isUnattended: true }],
      models: [
        { id: "opus", label: "Opus", contextWindowMaxTokens: 1_000_000 },
        { id: "sonnet", label: "Sonnet" },
        ...(daemon.limited ? [] : [{ id: "haiku", label: "Haiku" }]),
      ],
    },
    { provider: "work", label: "Work", status: "ready", enabled: true, models: [{ id: "opus" }] },
    {
      provider: "codex",
      ...(daemon.bare ? {} : { label: "Codex" }),
      status: "ready",
      enabled: true,
      models: [{ id: "gpt" }],
    },
    {
      provider: "gemini",
      label: "Gemini",
      status: "unavailable",
      enabled: daemon.memory.gemini?.enabled ?? true,
      models: [],
    },
  ],
});

/** A daemon with a Claude profile on its own folder; `fails`: its patches throw. */
const daemon = (more: Partial<Daemon> = {}): Daemon => {
  const providers = (): Record<string, Provider> => ({
    claude: { env: { OTHER: "x" }, shownModels: ["opus"] },
    work: {
      extends: "claude",
      label: "Work",
      env: { CLAUDE_CONFIG_DIR: "/c", CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "50" },
    },
  });
  return { memory: providers(), disk: providers(), keeps: true, ...more };
};

/** Paseo's two merges: deep in memory, one level on disk. */
const patchInto = (one: Daemon, patch: Record<string, Provider>) => {
  for (const [id, change] of Object.entries(patch)) {
    const was = one.memory[id] ?? {};
    one.memory[id] = {
      ...was,
      ...change,
      ...(change.env ? { env: { ...was.env, ...change.env } } : {}),
    };
    one.disk[id] = { ...one.disk[id], ...change };
  }
};

/** This server and box online, lab offline; each call goes to its own daemon. */
async function servers(
  home = daemon(),
  box = daemon({ used: ["claude"] }),
  signed = true,
  usage = () => Promise.resolve(),
  beforeWrite?: () => Promise<void>,
) {
  const calls: { method: string; server?: string; args: readonly unknown[] }[] = [];
  const hosts = {
    hosts: [
      { serverId: "srv_box", label: "box", status: "online", enabled: true },
      { serverId: "srv_lab", label: "lab", status: "offline", enabled: true },
    ],
  };
  const reads: Record<string, (one: Daemon) => unknown> = {
    getLastServerInfoMessage: (one) => ({ serverId: one === home ? "home" : "srv_box" }),
    listHosts: () => hosts,
    getProvidersSnapshot: snapshotOf,
    getDaemonConfig: (one) => ({ config: { providers: structuredClone(one.memory) } }),
    listProviderUsage: async (one) => {
      if (one === home) await usage();
      return {
        providers: (one.used ?? []).map((providerId) => ({ providerId, status: "available" })),
      };
    },
    fetchAgents: (one) => ({
      entries: (one.leads ?? []).map((provider, at) => ({
        agent: { id: "lead" + at, provider, labels: { role: "lead" } },
      })),
      pageInfo: { nextCursor: null },
    }),
    createTerminal: () => ({ terminal: { id: "check" } }),
    captureTerminal: (one) => ({ lines: [one.login ?? "UNKNOWN"] }),
  };
  const call = async (method: string, args: readonly unknown[], server?: string) => {
    calls.push({ method, server, args });
    const workspace = loginWorkspace(method, args, server);
    if (workspace) return workspace;
    const one = server === "srv_box" ? box : home;
    const read = reads[method];
    if (read) return read(one);
    if (method !== "patchDaemonConfig") return null;

    if (one.fails) throw new Error(one.fails);
    await beforeWrite?.();
    if (one.keeps) patchInto(one, Object(args[0]).providers);
    return {};
  };

  const fake = fakeLink([], false, { call });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [preset(link, async () => fake.link), clis(signed)],
  }).ready;
  const patches = (server?: string) =>
    calls
      .filter((one) => one.method === "patchDaemonConfig" && one.server === server)
      .map((one) => one.args[0]);
  return { scope, home, box, patches, calls };
}

/** A harness of a read, or the test stops. */
function harnessIn(read: HarnessRead, id: string) {
  const one =
    read.kind === "read" ? read.harnesses.find((harness) => harness.id === id) : undefined;
  if (!one) throw new Error(`no harness ${id}`);
  return one;
}

/** What a change did on each server, in order; a refusal stops the test. */
function states(said: HarnessSaved) {
  if (said.kind === "refused") throw new Error(said.why);
  return said.servers.map((one) => one.state);
}

/** A provider as the daemon keeps it on disk. */
const onDisk = (one: Daemon, id: string): Provider => one.disk[id] ?? {};

test("each harness of every server: its accounts, pins and compact; one not used; a host offline", async () => {
  const home = daemon();
  home.memory.claude = {
    ...home.memory.claude,
    env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000", CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "80" },
  };
  const { scope } = await servers(home);

  try {
    const read = await scope.run(harnessRead, { input: {} });
    if (read.kind !== "read") throw new Error(read.error);

    expect(read.offline).toEqual([{ server: "srv_lab", name: "lab" }]);
    expect(read.harnesses.map((one) => [one.id, one.label, one.inUse])).toEqual([
      ["claude", "Claude Code", true],
      ["codex", "Codex", true],
      ["gemini", "Gemini", false],
    ]);

    const claude = harnessIn(read, "claude");
    expect(claude.servers[0]?.permissions?.[0]).toMatchObject({
      provider: "claude",
      defaultModeId: "auto",
      modes: [{ id: "auto" }, { id: "bypassPermissions", isUnattended: true }],
    });
    expect(claude.pins).toEqual(["opus"]);
    expect(claude.compact).toEqual({ window: 400_000, pct: 80, off: false });
    expect(claude.compacts).toBe(true);
    expect(claude.models).toEqual([
      { id: "opus", label: "Opus", max: 1_000_000 },
      { id: "sonnet", label: "Sonnet", max: null },
      { id: "haiku", label: "Haiku", max: null },
    ]);
    expect(
      claude.servers.map((at) => [at.server, at.name, at.accounts.map((one) => one.id)]),
    ).toEqual([
      ["home", "This server", ["claude", "work"]],
      // The unscoped Claude reading on box cannot prove the built-in login has a subscription.
      ["srv_box", "box", ["work"]],
    ]);
    // box's own compact is Claude Code's default: it differs from this server's
    expect(claude.servers.map((at) => at.compact.window)).toEqual([400_000, null]);
    expect(harnessIn(read, "gemini").servers.map((at) => at.on)).toEqual([true, true]);
  } finally {
    await scope.close();
  }
});

test("a harness Paseo names by its id, or not at all, shows its own name: Claude Code, Codex", async () => {
  const { scope } = await servers(daemon({ bare: true }));

  try {
    const read = await scope.run(harnessRead, { input: {} });
    if (read.kind !== "read") throw new Error(read.error);

    expect(read.harnesses.map((one) => [one.id, one.label])).toEqual([
      ["claude", "Claude Code"],
      ["codex", "Codex"],
      ["gemini", "Gemini"],
    ]);
  } finally {
    await scope.close();
  }
});

test("compact is set once on the base of each server; a write keeps CLAUDE_CONFIG_DIR and every other env key", async () => {
  const { scope, home, box, patches } = await servers();

  try {
    const input = {
      kind: "compact",
      harness: "claude",
      off: false,
      window: 300_000,
      pct: 70,
    } as const;
    expect(await scope.run(harnessSet, { input })).toEqual({
      kind: "saved",
      servers: [
        { server: "home", name: "This server", state: "set", why: "" },
        { server: "srv_box", name: "box", state: "set", why: "" },
        { server: "srv_lab", name: "lab", state: "offline", why: "" },
      ],
    });
    // the whole env goes in the patch: on disk Paseo replaces it
    expect(patches()).toEqual([
      {
        providers: {
          claude: {
            env: {
              OTHER: "x",
              CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000",
              CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "70",
            },
          },
          // the profile's own % would win over the base: it takes the same values
          work: {
            env: {
              CLAUDE_CONFIG_DIR: "/c",
              CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "70",
              CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000",
            },
          },
        },
      },
    ]);
    for (const one of [home, box]) {
      expect(onDisk(one, "work").env).toEqual({
        CLAUDE_CONFIG_DIR: "/c",
        CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "70",
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000",
      });
      expect(onDisk(one, "claude").env).toEqual({
        OTHER: "x",
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000",
        CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "70",
      });
    }

    // off sets DISABLE_AUTO_COMPACT; on again turns it to 0, as Paseo cannot take a key out of the env
    await scope.run(harnessSet, { input: { ...input, off: true } });
    expect(onDisk(home, "claude").env).toMatchObject({ DISABLE_AUTO_COMPACT: "1" });
    expect(onDisk(home, "work").env).toMatchObject({ DISABLE_AUTO_COMPACT: "1" });

    await scope.run(harnessSet, { input });
    expect(onDisk(home, "claude").env).toMatchObject({ DISABLE_AUTO_COMPACT: "0" });
    expect(onDisk(home, "work").env).toMatchObject({ CLAUDE_CONFIG_DIR: "/c" });

    expect(await scope.run(harnessSet, { input: { ...input, harness: "codex" } })).toEqual({
      kind: "refused",
      why: "Codex compacts by its own settings: Mission sets Claude Code's only",
    });
    expect(await scope.run(harnessSet, { input: { ...input, harness: "nope" } })).toEqual({
      kind: "refused",
      why: "nope is no harness on any server",
    });
  } finally {
    await scope.close();
  }
});

test("compact in the base's --settings text: the read takes it over the env; a set writes it there and in the env", async () => {
  // found 12-20 on main: Paseo's claude provider sets the window in options.extraArgs.settings, not in its env
  const flag = (env: Record<string, unknown>) => ({
    extraArgs: { settings: JSON.stringify({ env, model: "opus" }), more: "kept" },
    other: 1,
  });
  const home = daemon();
  for (const where of [home.memory, home.disk]) {
    where.claude = {
      env: { OTHER: "x", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000" },
      options: flag({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: 500000, KEEP: "me" }),
    };
  }
  const { scope } = await servers(home);

  try {
    // the --settings key wins over the env; the % is the profile's own, not the base's
    const read = await scope.run(harnessRead, { input: {} });
    const claude = harnessIn(read, "claude");
    expect(claude.compact).toEqual({ window: 500_000, pct: null, off: false });

    const input = {
      kind: "compact",
      harness: "claude",
      off: false,
      window: 300_000,
      pct: 70,
    } as const;
    expect(states(await scope.run(harnessSet, { input }))).toEqual(["set", "set", "offline"]);

    // the base: the key its text holds changes there, the rest of the text stays; the env gets both keys
    const base = onDisk(home, "claude");
    expect(base.env).toMatchObject({
      OTHER: "x",
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000",
      CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "70",
    });
    expect(base.options).toEqual(flag({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000", KEEP: "me" }));

    // the profile runs with the base's options: it gets its own copy with the new window, so it wins there too
    expect(onDisk(home, "work").options).toEqual(
      flag({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000", KEEP: "me" }),
    );
    const again = harnessIn(await scope.run(harnessRead, { input: {} }), "claude");
    expect(again.compact).toEqual({ window: 300_000, pct: 70, off: false });

    // a --settings text that does not read is left as it is: only the env is written
    home.memory.claude = {
      ...home.memory.claude,
      options: { extraArgs: { settings: "{not json" } },
    };
    expect(states(await scope.run(harnessSet, { input: { ...input, pct: 60 } }))[0]).toBe("set");
    expect(home.memory.claude.options).toEqual({ extraArgs: { settings: "{not json" } });
  } finally {
    await scope.close();
  }
});

test("compact in --settings: on clears its own off flag; a field left null keeps its value there", async () => {
  const flag = (env: Record<string, unknown>) => ({
    extraArgs: { settings: JSON.stringify({ env }) },
  });
  const home = daemon();
  for (const where of [home.memory, home.disk]) {
    where.claude = {
      env: { OTHER: "x", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000" },
      options: flag({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: "500000", DISABLE_AUTO_COMPACT: "1" }),
    };
  }
  const { scope } = await servers(home);

  try {
    expect(harnessIn(await scope.run(harnessRead, { input: {} }), "claude").compact).toEqual({
      window: 500_000,
      pct: null,
      off: true,
    });

    // on, with only a %: the window in --settings stays 500k, and its off flag turns to 0
    const input = {
      kind: "compact",
      harness: "claude",
      off: false,
      window: null,
      pct: 70,
    } as const;
    expect(states(await scope.run(harnessSet, { input }))[0]).toBe("set");
    expect(home.memory.claude?.options).toEqual(
      flag({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: "500000", DISABLE_AUTO_COMPACT: "0" }),
    );
    expect(harnessIn(await scope.run(harnessRead, { input: {} }), "claude").compact).toEqual({
      window: 500_000,
      pct: 70,
      off: false,
    });
  } finally {
    await scope.close();
  }
});

test("pins go in order on the base and each profile on it, where the harness has an account", async () => {
  const { scope, home, box, patches } = await servers();

  try {
    const input = { kind: "pins" as const, harness: "claude", pins: ["sonnet", "opus"] };
    expect(states(await scope.run(harnessSet, { input }))).toEqual(["set", "set", "offline"]);
    expect(patches("srv_box")).toEqual([
      {
        providers: {
          claude: { shownModels: ["sonnet", "opus"] },
          work: { shownModels: ["sonnet", "opus"] },
        },
      },
    ]);
    for (const one of [home, box]) {
      expect(onDisk(one, "claude").shownModels).toEqual(["sonnet", "opus"]);
      // a pin write leaves the env alone
      expect(onDisk(one, "work")).toMatchObject({
        shownModels: ["sonnet", "opus"],
        env: { CLAUDE_CONFIG_DIR: "/c" },
      });
    }

    const read = await scope.run(harnessRead, { input: {} });
    expect(harnessIn(read, "claude").pins).toEqual(["sonnet", "opus"]);

    expect(await scope.run(harnessSet, { input: { ...input, pins: ["opus", "nano"] } })).toEqual({
      kind: "refused",
      why: "Claude Code has no model nano",
    });
    expect(await scope.run(harnessSet, { input: { ...input, pins: ["opus", "opus"] } })).toEqual({
      kind: "refused",
      why: "A model is pinned twice",
    });
  } finally {
    await scope.close();
  }
});

test("a harness not used is turned off on each server, and on again; one with an account is refused", async () => {
  const { scope, home, box, patches } = await servers();

  try {
    const off = await scope.run(harnessSet, {
      input: { kind: "on", harness: "gemini", on: false },
    });
    expect(states(off)).toEqual(["set", "set", "offline"]);
    expect(patches()).toEqual([{ providers: { gemini: { enabled: false } } }]);
    expect([onDisk(home, "gemini").enabled, onDisk(box, "gemini").enabled]).toEqual([false, false]);

    const read = await scope.run(harnessRead, { input: {} });
    expect(harnessIn(read, "gemini").servers.map((at) => at.on)).toEqual([false, false]);

    await scope.run(harnessSet, { input: { kind: "on", harness: "gemini", on: true } });
    expect([onDisk(home, "gemini").enabled, onDisk(box, "gemini").enabled]).toEqual([true, true]);

    expect(
      await scope.run(harnessSet, { input: { kind: "on", harness: "claude", on: false } }),
    ).toEqual({
      kind: "refused",
      why: "Claude Code has an account: retire its accounts first",
    });
  } finally {
    await scope.close();
  }
});

test("a server that fails says failed and why; the others are still set; one that does not keep it says so", async () => {
  const { scope, home } = await servers(daemon({ keeps: false }), daemon({ fails: "box is gone" }));

  try {
    const said = await scope.run(harnessSet, {
      input: { kind: "pins", harness: "claude", pins: ["haiku"] },
    });
    expect(said).toEqual({
      kind: "saved",
      servers: [
        {
          server: "home",
          name: "This server",
          state: "failed",
          why: "Paseo did not keep the change",
        },
        { server: "srv_box", name: "box", state: "failed", why: "box is gone" },
        { server: "srv_lab", name: "lab", state: "offline", why: "" },
      ],
    });
    home.keeps = true;
    const again = await scope.run(harnessSet, {
      input: { kind: "pins", harness: "claude", pins: ["haiku"] },
    });
    expect(states(again)).toEqual(["set", "failed", "offline"]);
  } finally {
    await scope.close();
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
    expect(await scope.run(harnessRead, { input: {} })).toEqual({
      kind: "failed",
      error: "daemon gone",
    });
    expect(
      await scope.run(harnessSet, { input: { kind: "on", harness: "claude", on: true } }),
    ).toEqual({ kind: "refused", why: "daemon gone" });
  } finally {
    await scope.close();
  }
});

test("a harness is in use only with an account: a login, a login env or usage; an installed CLI with no login is not", async () => {
  // this server's CLIs say signed out, and box reads no usage
  const { scope } = await servers(daemon(), daemon(), false);

  try {
    const read = await scope.run(harnessRead, { input: {} });
    const claude = harnessIn(read, "claude");

    // the profile keeps its own login folder (CLAUDE_CONFIG_DIR): it is an account; the base signed out is not
    expect(claude.inUse).toBe(true);
    expect(claude.servers.map((at) => at.accounts.map((one) => one.id))).toEqual([
      ["work"],
      ["work"],
    ]);
    // box reads no usage: its CLI's login is not known, and it counts in use
    expect(claude.servers.map((at) => at.unknown.map((one) => one.id))).toEqual([[], ["claude"]]);
    expect(harnessIn(read, "codex").inUse).toBe(true);
  } finally {
    await scope.close();
  }
});

test("a server whose pins differ shows its own; the next pin write makes them the same", async () => {
  const box = daemon({ used: ["claude"] });
  box.memory.claude = { ...box.memory.claude, shownModels: ["sonnet"] };
  const { scope } = await servers(daemon(), box);

  try {
    const before = harnessIn(await scope.run(harnessRead, { input: {} }), "claude");
    expect(before.pins).toEqual(["opus"]);
    expect(before.servers.map((at) => [at.name, at.pins])).toEqual([
      ["This server", ["opus"]],
      ["box", ["sonnet"]],
    ]);

    await scope.run(harnessSet, { input: { kind: "pins", harness: "claude", pins: ["opus"] } });
    const after = harnessIn(await scope.run(harnessRead, { input: {} }), "claude");
    expect(after.servers.map((at) => at.pins)).toEqual([["opus"], ["opus"]]);
  } finally {
    await scope.close();
  }
});

test("a login a read cannot check stops a turn off until a check says signed out", async () => {
  // nobody signed in here; box reads no usage, and its terminal check cannot say
  const { scope, box, patches } = await servers(daemon(), daemon(), false);
  const off = { kind: "on", harness: "codex", on: false } as const;

  try {
    expect(await scope.run(harnessSet, { input: off })).toEqual({
      kind: "refused",
      why: "Codex: cannot check its login on box",
    });
    box.login = "LOGIN_YES";
    expect(await scope.run(harnessSet, { input: off })).toEqual({
      kind: "refused",
      why: "Codex has an account on box: retire its accounts first",
    });
    expect(patches()).toEqual([]);

    box.login = "LOGIN_NO";
    expect(states(await scope.run(harnessSet, { input: off }))).toEqual(["set", "set", "offline"]);
  } finally {
    await scope.close();
  }
});

test("compact keys on a linked server's base leave its login check working", async () => {
  // no profile on Claude: its base is the only account it can have
  const home = daemon();
  const box = daemon({ login: "LOGIN_YES" });
  delete home.memory.work;
  delete box.memory.work;
  box.memory.claude = {
    env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000", DISABLE_AUTO_COMPACT: "0" },
  };
  const { scope, calls } = await servers(home, box, false);

  try {
    expect(
      await scope.run(harnessSet, { input: { kind: "on", harness: "claude", on: false } }),
    ).toEqual({
      kind: "refused",
      why: "Claude Code has an account on box: retire its accounts first",
    });
    // the check runs with the login folder alone: the compact values stay out of the terminal
    const made = calls.filter((one) => one.method === "createTerminal");
    expect(made.map((one) => one.server)).toEqual(["srv_box"]);
    expect(made[0]?.args[3]).toMatchObject({ workspaceId: "login-srv_box" });
    expect(JSON.stringify(made)).not.toContain("300000");
  } finally {
    await scope.close();
  }
});

test("a harness with a lead on any server is not turned off", async () => {
  const { scope, patches } = await servers(daemon({ leads: ["gemini"] }));

  try {
    expect(
      await scope.run(harnessSet, { input: { kind: "on", harness: "gemini", on: false } }),
    ).toEqual({ kind: "refused", why: "Gemini has leads on This server: move them first" });
    expect(patches()).toEqual([]);
  } finally {
    await scope.close();
  }
});

test("the pins come from a server with an account, where pins are written, not from this server", async () => {
  const home = daemon();
  const box = daemon({ used: ["claude"] });
  delete home.memory.work;
  delete box.memory.work;
  box.memory.claude = { ...box.memory.claude, shownModels: ["sonnet"] };
  // this server has no Claude account, and stale pins
  const { scope } = await servers(home, box, false);

  try {
    const claude = harnessIn(await scope.run(harnessRead, { input: {} }), "claude");
    expect(claude.servers.map((at) => [at.name, at.pins, at.accounts.length])).toEqual([
      ["This server", ["opus"], 0],
      ["box", ["sonnet"], 1],
    ]);
    expect(claude.pins).toEqual(["sonnet"]);
  } finally {
    await scope.close();
  }
});

test("a lead blocks a turn off only where its provider is on that harness: a profile id can differ per server", async () => {
  // here work is on Claude Code, with a lead; on box work is on Gemini, and off
  const home = daemon({ leads: ["work"] });
  const box = daemon({ used: ["claude"] });
  box.memory.work = { extends: "gemini", enabled: false };
  const { scope } = await servers(home, box);
  const off = { kind: "on", harness: "gemini", on: false } as const;

  try {
    expect(states(await scope.run(harnessSet, { input: off }))).toEqual(["set", "set", "offline"]);

    box.leads = ["work"];
    expect(await scope.run(harnessSet, { input: off })).toEqual({
      kind: "refused",
      why: "Gemini has leads on box: move them first",
    });
  } finally {
    await scope.close();
  }
});

test("a token taken off a server while a compact save waits for another server stays off, and the compact is kept", async () => {
  const box = daemon({ used: ["claude"] });
  const env = { ...box.memory.work?.env, CLAUDE_CODE_OAUTH_TOKEN: "tok-1" };
  box.memory.work = { ...box.memory.work, env };
  box.disk = structuredClone(box.memory);
  const asked = Promise.withResolvers<void>();
  const slow = Promise.withResolvers<void>();
  const { scope } = await servers(daemon(), box, true, () => {
    asked.resolve();
    return slow.promise;
  });

  try {
    const place = { server: "srv_box", at: "srv_box", name: "box", id: "work" };
    const set = structuredClone(box.memory.work);
    const compact = {
      kind: "compact",
      harness: "claude",
      off: false,
      window: 300_000,
      pct: 70,
    } as const;
    const saving = scope.run(harnessSet, { input: compact });
    await asked.promise;
    const off = await scope.run(tokenOff, {
      input: { place: { ...place, set }, secret: "tok-1" },
    });
    slow.resolve();

    expect(off).toEqual({ kind: "off" });
    expect(states(await saving)).toEqual(["set", "set", "offline"]);
    expect(onDisk(box, "work").env).toMatchObject({
      CLAUDE_CODE_OAUTH_TOKEN: "",
      CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "70",
    });
  } finally {
    slow.resolve();
    await scope.close();
  }
});

test("a single server offers and pins its own models without changing another server", async () => {
  const { scope, box, patches } = await servers(daemon(), daemon({ limited: true }));
  try {
    const input = {
      kind: "pins" as const,
      harness: "claude",
      server: "srv_box",
      pins: ["sonnet", "opus"],
    };

    expect(states(await scope.run(harnessSet, { input }))).toEqual(["set"]);
    expect(patches()).toEqual([]);
    expect(onDisk(box, "work").shownModels).toEqual(input.pins);

    const got = harnessIn(await scope.run(harnessRead, { input: {} }), "claude");
    expect(got.servers[1]?.models?.map((m) => m.id)).toEqual(["opus", "sonnet"]);
    expect((await scope.run(harnessSet, { input: { ...input, pins: ["haiku"] } })).kind).toBe(
      "refused",
    );
    expect((await scope.run(harnessSet, { input: { ...input, server: "missing" } })).kind).toBe(
      "refused",
    );

    expect(patches("srv_box")).toHaveLength(1);
    expect(
      states(
        await scope.run(harnessSet, {
          input: { ...input, server: "home", harness: "codex", pins: ["gpt"] },
        }),
      ),
    ).toEqual(["set"]);
    expect(patches()).toEqual([{ providers: { codex: { shownModels: ["gpt"] } } }]);
  } finally {
    await scope.close();
  }
});

test("Claude start arguments stay on one server and keep compact and private options intact", async () => {
  const { scope, box, patches } = await servers();
  const settings = JSON.stringify({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" } });
  const saved = {
    extraArgs: { settings, other: "private text", "max-turns": "25" },
    fast_mode: true,
  };

  box.memory.claude = { options: saved };
  box.memory.work = { extends: "claude", options: { extraArgs: { "max-turns": "20" } } };
  try {
    const read = async () => harnessIn(await scope.run(harnessRead, { input: {} }), "claude");
    const before = await read();
    expect(before.servers[1]?.start).toEqual({ values: { "max-turns": "varies" }, hidden: true });
    expect(JSON.stringify(before)).not.toContain("private text");

    const extraArgs = { "thinking-display": "omitted", "max-budget-usd": "2.50" };
    const input = { kind: "args" as const, server: "srv_box", harness: "claude", extraArgs };

    expect(states(await scope.run(harnessSet, { input }))).toEqual(["set"]);
    expect(patches()).toEqual([]);

    expect(onDisk(box, "claude").options).toEqual({
      ...saved,
      extraArgs: { ...saved.extraArgs, ...extraArgs },
    });
    expect(onDisk(box, "work").options).toEqual({ extraArgs: { "max-turns": "20", ...extraArgs } });
    expect((await read()).servers[1]?.start?.values).toEqual({
      "max-turns": "varies",
      ...extraArgs,
    });

    expect(
      states(
        await scope.run(harnessSet, {
          input: { kind: "compact", harness: "claude", window: 300000, pct: null, off: false },
        }),
      )[1],
    ).toBe("set");
    expect(onDisk(box, "claude").options).toMatchObject({ extraArgs });

    box.keeps = false;
    expect(
      states(await scope.run(harnessSet, { input: { ...input, extraArgs: { "max-turns": "8" } } })),
    ).toEqual(["failed"]);
    box.fails = "private text";
    expect(JSON.stringify(await scope.run(harnessSet, { input }))).not.toContain("private text");
  } finally {
    await scope.close();
  }
});

test("only known Claude start arguments and their checked values can be written", async () => {
  const { scope, patches } = await servers();
  try {
    const input = {
      kind: "args" as const,
      server: "home",
      harness: "claude",
      extraArgs: { "max-turns": "10" },
    };
    const bad: Record<string, string | null>[] = [
      { "dangerously-skip-permissions": null },
      { "permission-mode": "auto" },
      { settings: "{}" },
      { "max-turns": "10 --unsafe" },
      { "max-budget-usd": "0" },
      { "thinking-display": "private text" },
      { "api-key": "private text" },
      {},
    ];
    for (const extraArgs of bad) {
      const result = await scope.run(harnessSet, { input: { ...input, extraArgs } });
      expect(result).toMatchObject({ kind: "refused", why: expect.stringContaining("Only") });
      expect(JSON.stringify(result)).not.toContain("private text");
    }

    expect((await scope.run(harnessSet, { input: { ...input, harness: "codex" } })).kind).toBe(
      "refused",
    );
    expect(patches()).toEqual([]);

    expect(states(await scope.run(harnessSet, { input }))).toEqual(["set"]);
    expect(patches()).toEqual([
      { providers: { claude: { options: { extraArgs: input.extraArgs } } } },
    ]);
  } finally {
    await scope.close();
  }
});

const windowOptions = (window: string) => ({
  extraArgs: { settings: JSON.stringify({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: window } }) },
  other: "kept",
});

const compactWindow = {
  kind: "compact",
  harness: "claude",
  window: 300000,
  pct: null,
  off: false,
} as const;

test("a start argument and compact saved by two apps on the same daemon both survive", async () => {
  const home = daemon();
  home.memory.claude = { options: windowOptions("400000") };
  const root = mkdtempSync(tmpdir() + "/harness-");
  const tags = [daemonEnv({ APP_STATE_DIR: root })];
  const compact = await servers(home);

  const saveCompact = async () =>
    states(await compact.scope.run(harnessSet, { input: compactWindow, tags }))[0];
  let other: Promise<string | undefined> | undefined;
  const args = await servers(home, undefined, true, undefined, async () => {
    // At the last possible moment, let a second instance save compact. Without
    // a lock it lands first. With a lock it must finish after this patch.
    const probe = await tryFlock(root + "/harness-home.lock", 0);
    if (probe !== "busy") await probe();
    other = saveCompact();
    if (probe !== "busy") await other;
  });
  try {
    const input = {
      kind: "args",
      harness: "claude",
      server: "home",
      extraArgs: { "max-turns": "25" },
    } as const;
    expect(states(await args.scope.run(harnessSet, { input, tags }))).toEqual(["set"]);
    expect(await other).toBe("set");

    const options = windowOptions("300000");
    const expected = { ...options, extraArgs: { ...options.extraArgs, ...input.extraArgs } };
    expect(home.memory.claude.options).toEqual(expected);
    expect(onDisk(home, "claude").options).toEqual(expected);
  } finally {
    await args.scope.close();
    await compact.scope.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("compact updates each profile's own legacy params before reporting set", async () => {
  const home = daemon();
  home.memory.work = { extends: "claude", params: windowOptions("400000") };
  const { scope } = await servers(home);
  try {
    expect(states(await scope.run(harnessSet, { input: compactWindow }))[0]).toBe("set");
    expect(home.memory.work.options ?? home.memory.work.params).toEqual(windowOptions("300000"));
    expect(onDisk(home, "work").options).toEqual(windowOptions("300000"));
  } finally {
    await scope.close();
  }
});

test("a busy compact lock reports only that server as failed", { timeout: 15000 }, async () => {
  const root = mkdtempSync(tmpdir() + "/harness-");
  const tags = [daemonEnv({ APP_STATE_DIR: root })];
  const { scope, patches } = await servers();
  const release = await tryFlock(root + "/harness-srv_box.lock", 0);
  try {
    if (release === "busy") throw Error("Expected to hold the lock");
    const saved = await scope.run(harnessSet, { input: compactWindow, tags });

    expect(states(saved)).toEqual(["set", "failed", "offline"]);
    expect(saved).toMatchObject({
      servers: [
        { server: "home" },
        { server: "srv_box", why: "Couldn’t lock the settings. Try again." },
        { server: "srv_lab" },
      ],
    });
    expect(patches()).toHaveLength(1);
    expect(patches("srv_box")).toEqual([]);
  } finally {
    if (release !== "busy") await release();
    await scope.close();
    rmSync(root, { recursive: true, force: true });
  }
});
