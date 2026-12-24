import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import type { RetireAsk } from "@/paseo/account-retire-contract";
import { accountRetire, wipeFolder } from "@/paseo/account-retire.server";
import { busy } from "@/paseo/accounts.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import { daemonEnv, fsModule } from "@/paseo/own.server";
import { cli } from "@/paseo/profile-cli.server";
import { osModule } from "@/paseo/profiles.server";

import { fakeLink } from "./browser/paseo-side";

// Hand-over (account-retire.server.ts): pause or remove a profile on this server ("home") or a linked one ("lab"),
// once no work is left on it; its login folder deleted only on a tick, here, inside the profiles folder. Every value
// is fake.

type Profile = { extends?: string; enabled?: boolean; env?: Record<string, string> };

const patchSaid = z.object({
  removeProviders: z.optional(z.array(z.string())),
  providers: z.optional(z.record(z.string(), z.object({ enabled: z.boolean() }))),
});

/** A config's profiles after a patch, as Paseo merges it: removeProviders out, the rest merged in. */
const patched = (sets: Record<string, Profile>, patch: unknown) => {
  const said = patchSaid.parse(patch);
  const kept = Object.fromEntries(
    Object.entries(sets).filter(([id]) => !said.removeProviders?.includes(id)),
  );
  for (const [id, set] of Object.entries(said.providers ?? {})) kept[id] = { ...kept[id], ...set };
  return kept;
};

async function fixture() {
  const home = mkdtempSync(`${tmpdir()}/retire-`);
  const folder = (id: string) => `${home}/profiles/${id}`;
  for (const id of ["max", "pro"]) {
    mkdirSync(folder(id), { recursive: true });
    writeFileSync(`${folder(id)}/settings.json`, "{}");
  }

  const providers: Record<string, Record<string, Profile>> = {
    home: {
      claude: {},
      max: { extends: "claude", env: { CLAUDE_CONFIG_DIR: folder("max") } },
      pro: { extends: "claude", env: { CLAUDE_CONFIG_DIR: folder("pro") } },
      twin: { extends: "claude", env: { CLAUDE_CONFIG_DIR: folder("pro") } },
      odd: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/elsewhere/odd" } },
      bare: { extends: "claude" },
    },
    lab: { max: { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-1" } } },
  };
  const agents: Record<string, { id: string; provider: string; labels: Record<string, string> }[]> =
    {
      home: [{ id: "lead-1", provider: "max", labels: { role: "lead" } }],
      lab: [],
    };
  // down: its reads fail; deaf: the write lands but its answer is lost; lost: the answer is lost and the write too; blind: no read after
  // the write; stuck: Paseo answers but keeps nothing; silent: the server does not say who it is
  const state = {
    deaf: false,
    lost: false,
    blind: false,
    stuck: false,
    silent: false,
    down: false,
    wrote: false,
    hide: [""],
  };

  const answers: Record<string, (at: string, args: readonly unknown[]) => unknown> = {
    getLastServerInfoMessage: (at) => (state.silent ? {} : { serverId: at }),
    getDaemonConfig: (at) => {
      if (state.down || (state.blind && state.wrote)) throw new Error("offline");
      return { config: { providers: structuredClone(providers[at] ?? {}) } };
    },
    getProvidersSnapshot: (at) => {
      if (state.down) throw new Error("offline");
      return {
        entries: Object.keys(providers[at] ?? {})
          .filter((provider) => !state.hide.includes(provider))
          .map((provider) => ({
            provider,
            status: "ready",
            enabled: true,
            models: [],
          })),
      };
    },
    fetchAgents: (at) => {
      if (state.down) throw new Error("offline");
      return {
        entries: (agents[at] ?? []).map((agent) => ({ agent })),
        pageInfo: { nextCursor: null },
      };
    },
    patchDaemonConfig: (at, args) => {
      state.wrote = true;
      if (state.lost) throw new Error("the line dropped");

      if (!state.stuck) providers[at] = patched(providers[at] ?? {}, args[0]);
      if (state.deaf) throw new Error("the answer dropped");
      return {};
    },
  };
  const fake = fakeLink([], false, {
    call: async (method, args, server) =>
      (answers[method] ?? (() => null))(server ?? "home", args ?? []),
  });

  const run = async () => ({ code: 0, out: "" });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [
      preset(link, async () => fake.link),
      preset(osModule, async () => ({ platform: () => "linux" as const })),
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
    ],
  }).ready;

  const config = `${home}/config.json`;
  writeFileSync(config, JSON.stringify({ profilesHome: "~/profiles" }));
  const env = daemonEnv({ HOME: home, MISSION_CONFIG: config });
  const retire = (ask: RetireAsk) => scope.run(accountRetire, { input: ask, tags: [env] });
  return { scope, home, env, providers, agents, state, folder, retire };
}

test("an account with work left on it does not change; with none, it pauses on this server, read back", async () => {
  const { scope, providers, agents, retire } = await fixture();

  expect(await retire({ server: "home", id: "max", mode: "pause", wipe: false })).toEqual({
    kind: "refused",
    why: "1 lead or chat still runs on it here. Move them first.",
  });
  agents.home?.push({ id: "chat-1", provider: "max", labels: {} });
  expect(await retire({ server: "home", id: "max", mode: "remove", wipe: false })).toEqual({
    kind: "refused",
    why: "2 leads and chats still run on it here. Move them first.",
  });
  expect(providers.home?.max?.enabled).toBeUndefined();

  agents.home = [];
  expect(await retire({ server: "home", id: "max", mode: "pause", wipe: false })).toEqual({
    kind: "done",
    said: "Paused on this server.",
  });
  expect(providers.home?.max?.enabled).toBe(false);
  await scope.close();
});

test("remove takes the profile out of Paseo's config; the folder is deleted only on the tick", async () => {
  const { scope, providers, agents, folder, retire } = await fixture();
  agents.home = [];

  expect(await retire({ server: "home", id: "max", mode: "remove", wipe: false })).toEqual({
    kind: "done",
    said: "Removed from this server.",
  });
  expect(providers.home?.max).toBeUndefined();
  expect(existsSync(folder("max"))).toBe(true);

  // a remove asked again finds it gone: that is a remove that took
  expect(await retire({ server: "home", id: "max", mode: "remove", wipe: true })).toEqual({
    kind: "done",
    said: "Removed from this server. Its login folder stays: Mission no longer knows where it is.",
  });
  expect(await retire({ server: "home", id: "max", mode: "pause", wipe: false })).toEqual({
    kind: "refused",
    why: "This account is not on this server.",
  });

  expect(await retire({ server: "home", id: "pro", mode: "remove", wipe: true })).toEqual({
    kind: "done",
    said: "Removed from this server. Its login folder: another account uses it, so it stays.",
  });
  expect(existsSync(folder("pro"))).toBe(true);
  expect(await retire({ server: "home", id: "twin", mode: "remove", wipe: true })).toEqual({
    kind: "done",
    said: "Removed from this server. Its login folder is deleted.",
  });
  expect(existsSync(folder("pro"))).toBe(false);

  expect(await retire({ server: "home", id: "odd", mode: "remove", wipe: true })).toEqual({
    kind: "done",
    said: "Removed from this server. Its login folder: it is not a folder Mission made, so it stays.",
  });
  expect(await retire({ server: "home", id: "bare", mode: "remove", wipe: true })).toEqual({
    kind: "done",
    said: "Removed from this server. Its login folder: it has none.",
  });
  await scope.close();
});

test("what is refused: the harness's own login, a wipe without a remove, a wipe on a linked server, a busy server", async () => {
  const { scope, retire } = await fixture();

  expect(await retire({ server: "home", id: "claude", mode: "remove", wipe: false })).toEqual({
    kind: "refused",
    why: "This is the harness's own login. Pause it instead.",
  });
  expect(await retire({ server: "home", id: "pro", mode: "pause", wipe: true })).toEqual({
    kind: "refused",
    why: "Only a removed account's login folder can be deleted.",
  });
  expect(await retire({ server: "lab", id: "max", mode: "remove", wipe: true })).toEqual({
    kind: "refused",
    why: "Mission deletes a login folder only on this server.",
  });

  const held = scope.resolve(busy);
  held.add("home");
  expect(await retire({ server: "home", id: "pro", mode: "pause", wipe: false })).toEqual({
    kind: "refused",
    why: "Another account change is in progress on this server.",
  });
  held.delete("home");
  await scope.close();
});

test("a profile Paseo does not list but its config still has is not called removed", async () => {
  const { scope, state, providers, retire } = await fixture();

  state.hide = ["pro"];
  expect(await retire({ server: "home", id: "pro", mode: "remove", wipe: true })).toEqual({
    kind: "failed",
    error: "Paseo does not list this account, but its config still has it. Refresh and check it.",
  });
  expect(providers.home?.pro).toBeDefined();
  await scope.close();
});

test("a linked server: its profile is removed there, token and all; its login does not show as one that went", async () => {
  const { scope, home, providers, retire } = await fixture();
  const data = `${home}/.local/share/mission`;
  mkdirSync(data, { recursive: true });
  const at = "2026-12-24T12:00:00.000Z";
  const probe = { at, windows: [], failed: null };
  const mine = { key: "tok:0123456789ab", on: { server: "lab", provider: "max", name: "Max" } };
  const other = { key: "tok:ba9876543210", on: { server: "home", provider: "max", name: "Max" } };
  writeFileSync(
    `${data}/account-probes.json`,
    JSON.stringify({
      probes: [
        { ...mine, ...probe },
        { ...other, ...probe },
      ],
    }),
  );

  expect(await retire({ server: "lab", id: "max", mode: "remove", wipe: false })).toEqual({
    kind: "done",
    said: "Removed from this server.",
  });
  expect(providers.lab).toEqual({});
  expect(JSON.parse(readFileSync(`${data}/account-probes.json`, "utf8")).probes).toEqual([
    { ...mine, ...probe, removed: true },
    { ...other, ...probe },
  ]);
  await scope.close();
});

test("an answer that did not come: the read decides; no read is unknown, and no folder is deleted", async () => {
  const { scope, state, providers, folder, retire } = await fixture();

  // the write landed but its answer was lost: the read shows it, so it is done
  state.deaf = true;
  expect(await retire({ server: "home", id: "pro", mode: "pause", wipe: false })).toEqual({
    kind: "done",
    said: "Paused on this server.",
  });

  // lost, and the read shows nothing changed: failed, with Paseo's error
  state.deaf = false;
  state.lost = true;
  expect(await retire({ server: "home", id: "twin", mode: "remove", wipe: true })).toEqual({
    kind: "failed",
    error: "the line dropped",
  });
  expect(providers.home?.twin).toBeDefined();

  // Paseo answers but keeps nothing
  state.lost = false;
  state.stuck = true;
  expect(await retire({ server: "home", id: "twin", mode: "remove", wipe: false })).toEqual({
    kind: "failed",
    error: "Paseo did not keep the change.",
  });

  // no read after the write: not sure, and the folder stays
  state.stuck = false;
  state.deaf = true;
  state.blind = true;
  state.wrote = false;
  expect(await retire({ server: "home", id: "twin", mode: "remove", wipe: true })).toEqual({
    kind: "unknown",
    why: "Not sure it changed on this server. Check again.",
  });
  expect(existsSync(folder("pro"))).toBe(true);
  await scope.close();
});

test("a server that does not say who it is, or does not answer at all, changes nothing", async () => {
  const { scope, state, retire } = await fixture();

  state.silent = true;
  expect(await retire({ server: "lab", id: "max", mode: "pause", wipe: false })).toEqual({
    kind: "failed",
    error: "This server did not answer.",
  });

  // it says who it is, then its reads fail
  // (a run with the env tag lets the error past its catch: a tinker matter; the server runs untagged)
  state.silent = false;
  state.down = true;
  const ask = { server: "lab", id: "max", mode: "pause", wipe: false } as const;
  expect(await scope.run(accountRetire, { input: ask })).toEqual({
    kind: "failed",
    error: "Could not reach this server. Refresh and check it.",
  });
  await scope.close();
});

test("a folder that cannot be deleted stays, and says so", async () => {
  const { scope, env, folder } = await fixture();
  const stuck = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS })],
    presets: [
      preset(osModule, async () => ({ platform: () => "linux" as const })),
      preset(fsModule, async () => ({
        ...(await import("node:fs/promises")),
        rm: async () => {
          throw new Error("busy");
        },
      })),
    ],
  }).ready;

  const wipe = (one: string, others: string[] = []) =>
    stuck.run(wipeFolder, { input: { folder: one, others }, tags: [env] });

  expect(await wipe(folder("max"))).toBe("Mission could not delete it. It stays.");

  // only one name right under the profiles folder: never the profiles folder, a way out, or deeper
  const profiles = folder("");
  const made = "it is not a folder Mission made, so it stays.";
  // and it must really be there: a path that does not resolve is never guessed at
  const odds = [
    profiles,
    profiles.slice(0, -1),
    folder("max") + "/sub",
    folder(".."),
    "",
    folder("missing") + "/../max",
  ];
  for (const odd of odds) {
    expect(await wipe(odd)).toBe(made);
  }

  // a link out of the profiles folder is followed: it is not one Mission made
  symlinkSync(tmpdir(), folder("out"));
  expect(await wipe(folder("out"))).toBe(made);

  // another profile's folder: the same by another spelling or a link, inside it, or one that holds it
  symlinkSync(folder("max"), folder("alias"));
  const spellings = [
    folder("max") + "/inner",
    profiles.slice(0, -1),
    profiles + "./max",
    folder("pro") + "/../max/",
    folder("alias"),
    folder("max") + "/..shared",
  ];
  for (const other of spellings) {
    expect(await wipe(folder("max"), [other])).toBe("another account uses it, so it stays.");
  }
  await stuck.close();
  await scope.close();
});
