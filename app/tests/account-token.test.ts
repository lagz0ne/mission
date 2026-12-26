import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { disk as machine } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { missionPage } from "@/board/page.server";
import { printOf } from "@/paseo/account-book.server";
import { accountBook } from "@/paseo/account-live.server";
import { oldChats } from "@/paseo/account-reload.server";
import { tokenSave } from "@/paseo/account-token.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import { daemonEnv } from "@/paseo/own.server";
import { cli } from "@/paseo/profile-cli.server";

import { fakeLink } from "./browser/paseo-side";

// Replace token on a linked server ("lab"): the one login field of the profile in that server's Paseo config, read back
// by its fingerprint. The fake keeps a config as Paseo 0.21.0 and 0.22.4 do (daemon-config-store.js, the same in both):
// in memory a patch merges, on disk a provider's env is replaced whole. Every token here is fake.

const OLD = "tok-test-old-abcdefgh";
const NEW = "tok-test-new-abcdefgh";
const OTHER = "tok-test-other-abcdefgh";

type Env = Record<string, string>;
type Set = { extends?: string; label?: string; enabled?: boolean; env?: Env };
type Sets = Record<string, Set>;

/** What a server of each version says of itself, and its config's shape around the providers. */
const versions = {
  "0.21.0": { config: { mcp: { injectIntoAgents: true } } },
  "0.22.4": { config: { mcp: { injectIntoAgents: true }, usage: { enabled: true }, features: {} } },
};

async function servers(version: keyof typeof versions = "0.22.4") {
  const home = mkdtempSync(join(tmpdir(), "account-token-"));
  const start = (): Sets => ({
    claude: { env: { CLAUDE_CODE_OAUTH_TOKEN: OLD, ANTHROPIC_BASE_URL: "https://proxy.test" } },
    "claude-plain": { extends: "claude", label: "Plain" },
    "claude-key": { extends: "claude", env: { ANTHROPIC_API_KEY: "key-test-1-abcdefgh" } },
    "codex-key": { extends: "codex", env: { OPENAI_API_KEY: "key-test-2-abcdefgh" } },
  });
  const memory: Record<string, Sets> = { home: {}, lab: start(), shed: start() };
  const disk: Record<string, Sets> = { home: {}, lab: start(), shed: start() };
  const patched: [string, unknown][] = [];
  const state = {
    route: "lab",
    /** why a patch is refused; "" takes it */
    refuse: "",
    /** the line drops after the patch is kept */
    late: false,
    /** the config stops reading after a patch */
    fade: false,
    down: false,
    /** Lab's config stops reading after this many reads */
    reads: Infinity,
    /** Lab's status in the list of the servers; Shed is online only while this is offline */
    lab: "online",
    /** what a guard on the server writes back, right after a patch */
    guard: undefined as string | undefined,
  };

  const set = (token: string) => {
    for (const kept of [memory, disk]) {
      kept.lab!.claude!.env = { ...kept.lab!.claude!.env, CLAUDE_CODE_OAUTH_TOKEN: token };
    }
  };
  const answers: Record<string, (at: string, args: readonly unknown[]) => unknown> = {
    listHosts: () => ({
      self: { serverId: "home", label: "Home" },
      hosts: [
        { serverId: "lab", label: "Lab", status: state.lab, enabled: true },
        ...(state.lab === "online"
          ? []
          : [{ serverId: "shed", label: "Shed", status: "online", enabled: true }]),
      ],
    }),
    getLastServerInfoMessage: (at) => ({ serverId: at === "lab" ? state.route : at, version }),
    getProvidersSnapshot: (at) => ({
      entries: Object.keys(memory[at] ?? {}).map((provider) => ({
        provider,
        label: provider,
        status: "ready",
        enabled: true,
        models: [],
      })),
    }),
    getDaemonConfig: (at) => {
      if (at === "lab" && (state.down || state.reads-- <= 0)) throw new Error("lab is down");
      return structuredClone({
        requestId: "r1",
        config: { ...versions[version].config, providers: memory[at] },
      });
    },
    patchDaemonConfig: (at, args) => {
      patched.push([at, structuredClone(args[0])]);
      if (state.refuse) throw new Error(state.refuse);

      const patch: Sets = Object(args[0]).providers;
      for (const [id, one] of Object.entries(patch)) {
        const was = memory[at]![id];
        memory[at]![id] = { ...was, ...one, env: { ...was?.env, ...one.env } };
        disk[at]![id] = { ...disk[at]![id], ...one };
      }
      if (state.guard) set(state.guard);
      if (state.fade) state.down = true;
      if (state.late) throw new Error("the line dropped");
      return { requestId: "r2", config: { providers: memory[at] } };
    },
    fetchAgents: (at) => ({
      entries:
        at === "lab"
          ? [
              {
                agent: {
                  id: "a1",
                  provider: "claude",
                  title: "Notes",
                  status: "idle",
                  usageScopeKey: "s1:opus",
                  labels: {},
                },
              },
            ]
          : [],
      pageInfo: { nextCursor: null },
    }),
  };
  const fake = fakeLink([], false, {
    call: async (method, args = [], server) =>
      (answers[method] ?? (() => null))(server ?? "home", args),
  });

  const run = async () => ({ code: 0, out: "" });
  const clock = makeTestClock({ now: Date.parse("2026-12-24T12:00:00Z") });
  const scope = await createScope({
    clock,
    tags: [daemonEnv({ HOME: home, APP_STATE_DIR: home, APP_LEDGER_DIR: home })],
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({ url: "ws://test/ws" }),
      missionPage({
        env: { HOME: home, MISSION_CONFIG: join(home, "config.json") },
        ledgers: join(home, "ledgers"),
        host: hostOf({ backend: machine }),
      }),
    ],
    presets: [
      preset(link, async () => fake.link),
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
    ],
  }).ready;

  const save = (token: string, id = "claude", server = "lab") =>
    scope.run(tokenSave, { input: { server, id, token } });
  const place = async (id = "claude") => {
    const book = await scope.run(accountBook, { input: { management: true } });
    const found = book.logins
      .flatMap((one) => one.places)
      .find((one) => one.server === "lab" && one.provider === id);
    if (!found) throw new Error("Lab shows no " + id);
    return found;
  };
  /** Every file Mission kept, as one text. */
  const files = () =>
    readdirSync(home)
      .map((name) => (name.endsWith(".json") ? readFileSync(join(home, name), "utf8") : ""))
      .join("\n");
  const old = async () => {
    const read = await scope.run(oldChats, { input: {} });
    return read.kind === "read" ? read.places : read;
  };
  const close = async () => {
    await scope.close();
    rmSync(home, { recursive: true, force: true });
  };
  return {
    home,
    clock,
    memory,
    disk,
    patched,
    state,
    set,
    answers,
    scope,
    save,
    place,
    files,
    old,
    close,
  };
}

for (const server of ["home", "lab"]) {
  test(
    "saving the same token on " + server + " keeps its ended plan until a real replacement",
    async () => {
      const lab = await servers();
      try {
        const id = "claude";
        lab.memory.home!.claude = { env: { CLAUDE_CONFIG_DIR: lab.home } };
        const save = (token: string) =>
          lab.scope.run(tokenSave, {
            input: { id, token, ...(server === "home" ? {} : { server }) },
          });
        const status = async () => {
          const book = await lab.scope.run(accountBook, { input: { management: true } });
          return book.logins.find((one) =>
            one.places.some((place) => place.server === server && place.provider === id),
          )?.status;
        };
        expect(await save(NEW)).toEqual({ kind: "saved" });
        lab.clock.advance(1000);
        const why = "Claude Code can't use your Claude subscription";
        const shown = [{ id, by: "heartbeat", ok: false, why, at: lab.clock.currentTimeMillis() }];
        writeFileSync(
          join(lab.home, ".account-probes.json"),
          JSON.stringify({ [server]: { shown } }),
        );
        expect(await status()).toBe("unpaid");

        lab.clock.advance(1000);
        expect(await save(` ${NEW} `)).toEqual({ kind: "saved" });
        expect(await status()).toBe("unpaid");

        expect(await save(OTHER)).toEqual({ kind: "saved" });
        expect(await status()).not.toBe("unpaid");
      } finally {
        await lab.close();
      }
    },
  );
}

for (const version of ["0.21.0", "0.22.4"] as const) {
  test(`Paseo ${version}: only the token of the profile changes, in memory and on disk; its open chats are old`, async () => {
    const lab = await servers(version);
    try {
      const before = structuredClone(lab.disk.lab);
      expect(await lab.save(` ${NEW} `)).toEqual({ kind: "saved" });

      // the env goes whole: Paseo keeps on disk only the keys a patch has
      const env = { CLAUDE_CODE_OAUTH_TOKEN: NEW, ANTHROPIC_BASE_URL: "https://proxy.test" };
      expect(lab.patched).toEqual([["lab", { providers: { claude: { env } } }]]);
      expect(lab.disk.lab).toEqual({ ...before, claude: { env } });
      expect(lab.memory.lab).toEqual(lab.disk.lab);

      expect(await lab.old()).toMatchObject([
        { server: "lab", provider: "claude", chats: [{ id: "a1", name: "Notes", rest: true }] },
      ]);
      expect((await lab.place()).other).toBeUndefined();
      expect(lab.files()).not.toContain(NEW);
      expect(lab.files()).not.toContain(OLD);
    } finally {
      await lab.close();
    }
  });
}

test("a write that fails keeps the old token and says so, without the token; no chat is old", async () => {
  const lab = await servers();
  try {
    lab.state.refuse = `Bad value ${NEW}.`;
    const said = await lab.save(NEW);
    expect(said).toEqual({
      kind: "failed",
      error: "Bad value •••. The old token stays on Lab.",
    });
    expect(lab.memory.lab?.claude?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(OLD);
    expect(await lab.old()).toEqual([]);

    // the line dropped after Paseo kept it: the read back decides
    lab.state.refuse = "";
    lab.state.late = true;
    expect(await lab.save(NEW)).toEqual({ kind: "saved" });
  } finally {
    await lab.close();
  }
});

test("a server that goes away between the check and the write keeps the old token, and says so", async () => {
  const lab = await servers();
  try {
    lab.state.reads = 1;
    expect(await lab.save(NEW)).toEqual({
      kind: "failed",
      error: "lab is down. The old token stays on Lab.",
    });
    expect(lab.patched).toEqual([]);
    expect(lab.memory.lab?.claude?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(OLD);
  } finally {
    await lab.close();
  }
});

test("no read back: not sure, never a success", async () => {
  const lab = await servers();
  try {
    lab.state.fade = true;
    expect(await lab.save(NEW)).toEqual({
      kind: "refused",
      why: "Not sure the token arrived on Lab. Open the account again to check.",
    });
  } finally {
    await lab.close();
  }
});

test("not sure it arrived: the token still goes to no second server while the first is offline", async () => {
  const lab = await servers();
  try {
    lab.state.fade = true;
    expect(await lab.save(NEW)).toMatchObject({ why: expect.stringContaining("Not sure") });
    expect(lab.memory.lab?.claude?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(NEW);
    expect(lab.files()).not.toContain(NEW);

    lab.state.lab = "offline";
    expect(await lab.save(NEW, "claude", "shed")).toEqual({
      kind: "refused",
      why: "This token runs on Lab, offline now. A token runs on one server.",
    });
    expect(lab.memory.shed?.claude?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(OLD);
  } finally {
    await lab.close();
  }
});

test("not sure a second token arrived, and it did: the place does not say another login", async () => {
  const lab = await servers();
  try {
    expect(await lab.save(NEW)).toEqual({ kind: "saved" });
    lab.state.fade = true;
    expect(await lab.save(OTHER)).toMatchObject({ why: expect.stringContaining("Not sure") });

    lab.state.down = false;
    expect(lab.memory.lab?.claude?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(OTHER);
    expect((await lab.place()).other).toBeUndefined();
  } finally {
    await lab.close();
  }
});

test("a guard on the server writes another login: at once it is no success; later the place says so, until a new token", async () => {
  const lab = await servers();
  try {
    lab.state.guard = OTHER;
    expect(await lab.save(NEW)).toEqual({
      kind: "refused",
      why: "This server uses another login now.",
    });

    lab.state.guard = undefined;
    expect(await lab.save(NEW)).toEqual({ kind: "saved" });
    expect((await lab.place()).other).toBeUndefined();
    // the login before comes back, and stays over the reads after it
    lab.set(OLD);
    expect((await lab.place()).other).toBe(true);
    expect((await lab.place()).other).toBe(true);
    expect((await lab.place("claude-key")).other).toBeUndefined();

    // no login at all is another one too
    lab.set("");
    expect((await lab.place()).other).toBe(true);

    lab.set(OLD);
    expect(await lab.save(NEW)).toEqual({ kind: "saved" });
    expect((await lab.place()).other).toBeUndefined();
  } finally {
    await lab.close();
  }
});

test("nothing is written where it cannot be: another server on the route, no token there, a token that runs elsewhere", async () => {
  const lab = await servers();
  try {
    const only = { kind: "refused", why: "Mission can replace only a Claude token on Lab." };
    expect(await lab.save(NEW, "claude-plain")).toEqual(only);
    expect(await lab.save(NEW, "claude-key")).toEqual(only);
    expect(await lab.save(NEW, "codex-key")).toEqual(only);
    expect(await lab.save(NEW, "gone")).toEqual(only);
    expect(await lab.save("short")).toEqual({
      kind: "refused",
      why: "A token is one word of 8 signs or more.",
    });
    expect(await lab.save(NEW, "claude", "far")).toEqual({
      kind: "refused",
      why: "This server is not online now.",
    });

    lab.memory.home = {
      "claude-here": { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: NEW } },
    };
    expect(await lab.save(NEW)).toMatchObject({
      kind: "refused",
      why: expect.stringContaining("This token runs on Home as claude-here."),
    });
    lab.memory.home = {};

    lab.state.route = "other";
    expect(await lab.save(NEW)).toMatchObject({ kind: "refused" });
    expect(lab.patched).toEqual([]);
  } finally {
    await lab.close();
  }
});

test("the file of the logins keeps the hash of what was set, never the token", async () => {
  const lab = await servers();
  try {
    await lab.save(NEW);
    const print = lab.scope.run(printOf, { input: { prefix: "tok", secret: NEW } });
    expect(lab.files()).toContain(print);
    expect(lab.files()).not.toContain(NEW);
  } finally {
    await lab.close();
  }
});
