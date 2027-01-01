import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { missionPage } from "@/board/page.server";
import { switchAtOf } from "@/paseo/account-book.server";
import type { EnginesChange } from "@/paseo/account-contract";
import { noteChange } from "@/paseo/account-reload.server";
import { usageOf } from "@/paseo/accounts.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import { enginesRead, enginesSet } from "@/paseo/engines.server";
import { hostEntries } from "@/paseo/far-names.server";
import { homesOf } from "@/paseo/own.server";
import { loginChecks } from "@/paseo/profile-cli.server";
import { usageRead } from "@/paseo/profiles.server";

import { fakeLink } from "./browser/paseo-side";
import { commandPick } from "./command-pick.mjs";

// The app on the config file the controller and the command read (leg app-config): every key they use is there, made up
// by hand. The app reads its own part of it, and a change leaves the rest as it was.

const shape = {
  projects: { app: "~/dev/app", site: "~/dev/site" },
  paseoHome: "~/.paseo-made-up",
  daemon: "own",
  hosts: { far: { serverId: "srv_far", port: 1, projects: { app: "/srv/app" } } },
  lead: "work/opus",
  mode: "plan",
  thinking: "max",
  mediator: "on",
  rotation: {
    accounts: ["work", "home", "elsewhere"],
    switchAt: 90,
    fallback: ["codex", "codex-elsewhere"],
    note: "a key of a later version",
  },
  rotationStrategy: { fallback: "same-family-first", running: "interrupt", recover: "stay" },
  compact: { claude: { fromMin: 45, toMin: 56, minTokens: 100000 }, everyone: true },
  daemonServer: "srv_home",
  codexWatch: {
    account: "someone@example.test",
    plan: "",
    switchAt: 90,
    model: "opus",
    to: { home: ["home"] },
    dry: true,
  },
};

const change: EnginesChange = {
  lead: { provider: "work", model: "opus" },
  mode: "plan",
  thinking: "max",
  rotation: {
    accounts: ["home", "work", "elsewhere"],
    switchAt: 90,
    fallback: ["codex", "codex-elsewhere"],
  },
};

const levels = [{ id: "opus", thinkingOptions: [{ id: "high" }, { id: "max" }] }];

/** What a daemon lists for a login: a start is proved by this list (shared/start-gate.ts). */
const models = (login: unknown) => ({
  models: String(login).startsWith("codex") ? [{ id: "gpt" }] : levels,
});

const answers: Record<string, unknown> = {
  listProviderModels: models("claude"),
  listProviderUsage: { providers: [] },
  fetchAgents: { entries: [], pageInfo: { nextCursor: null } },
  getProvidersSnapshot: {
    entries: [
      { provider: "work", status: "ready", enabled: true, models: levels },
      { provider: "home", status: "ready", enabled: true, models: levels },
      { provider: "codex", status: "ready", enabled: true, models: [{ id: "gpt" }] },
    ],
  },
};

/** What another program does to the file right after the app's next read of it; null: nothing. */
const other: { write: (() => void) | null } = { write: null };

const sharedDisk = resource({
  label: "test.sharedDisk",
  depends: { real: disk },
  factory: ({ real }) => ({
    ...real,
    read: (p: string, strict?: boolean) => {
      const text = real.read(p, strict);
      if (p.endsWith("/config.json")) {
        const { write } = other;
        other.write = null;
        write?.();
      }
      return text;
    },
  }),
});

/** The app's server on a config file of the test's own, 0600 as the live one, and in a folder with nothing else. */
async function server(
  config: unknown = shape,
  call: (method: string, args: readonly unknown[], server?: string) => Promise<unknown> = async (
    method,
  ) => answers[method] ?? null,
) {
  const root = mkdtempSync(`${tmpdir()}/config-shape-`);
  mkdirSync(`${root}/mission`);
  const file = `${root}/mission/config.json`;
  writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });

  const env = { HOME: root, MISSION_CONFIG: file };
  const sent: string[] = [];
  const fake = fakeLink([], false, {
    call: (method, args, server) => call(method, args, server),
    send: async (agent, text, at) => {
      sent.push(`${at ?? "home"} ${agent}: ${text}`);
    },
  });
  const clock = makeTestClock({ now: Date.now() });
  const scope = await createScope({
    clock,
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({ url: "ws://test/ws", env }),
      missionPage({
        env,
        ledgers: `${root}/ledgers`,
        host: hostOf({ backend: sharedDisk }),
      }),
    ],
    presets: [preset(link, async () => fake.link)],
  }).ready;
  return {
    scope,
    clock,
    root,
    file,
    sent,
    now: () => JSON.parse(readFileSync(file, "utf8")),
    close: async () => {
      other.write = null;
      await scope.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("each reader takes its part of the controller's config", async () => {
  const { scope, root, close } = await server();

  try {
    const engines = await scope.run(enginesRead, { input: {} });
    expect(engines).toMatchObject({
      kind: "read",
      lead: { provider: "work", model: "opus" },
      mode: "plan",
      thinking: "max",
      rotation: { switchAt: 90, fallback: ["codex", "codex-elsewhere"] },
    });
    const rooms = engines.kind === "read" ? engines.rotation?.rooms : [];
    expect(rooms?.map((one) => one.id)).toEqual(["work", "home", "elsewhere"]);

    expect(await scope.run(switchAtOf)).toBe(90);
    expect((await scope.run(hostEntries)).map(({ key, serverId }) => ({ key, serverId }))).toEqual([
      { key: "far", serverId: "srv_far" },
    ]);
    expect(await scope.run(homesOf)).toMatchObject({
      live: `${root}/.paseo-made-up`,
      homeIsOwn: true,
    });
    expect((await scope.run(missionPage.projects, { input: {} })).projects).toEqual([
      { name: "app", dir: `${root}/dev/app` },
      { name: "site", dir: `${root}/dev/site` },
    ]);
  } finally {
    await close();
  }
});

/** What the daemon and the controller's files say in one case, and the account a new lead starts on then. */
type Facts = {
  /** each account's fullest window, in %; "off": the usage does not read */
  used: Record<string, number | null> | "off";
  /** a call that fails */
  fails?: string;
  /** the controller's files in the ledger folder, and the app's token probes */
  files?: Record<string, unknown>;
  /** the token work signs in with */
  token?: string;
  /** the daemon's agents */
  agents?: object[];
  /** the config's mode, when not the shape's: plan has no equal on Codex, so no lead in it falls back there */
  mode?: string;
  account: string;
  /** the rolling accounts it passes by */
  out: string[];
};

const later = "2999-01-01T00:00:00Z";

/** An agent on work at rest, as the daemon says it: its last prompt and its last change, in hours ago. */
const agentAt = (id: string, asked: number, last: number) => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  return {
    id,
    title: id,
    status: "idle",
    provider: "work",
    labels: {},
    cwd: "/srv/made-up",
    createdAt: ago(48),
    lastUserMessageAt: ago(asked),
    updatedAt: ago(last),
  };
};

/** An agent on work whose login was refused: its prompt came `asked` h ago, and it changed last `last` h ago. */
const refused = (asked: number, last: number) => ({
  ...agentAt("refused", asked, last),
  status: "error",
  lastError: "Failed to authenticate. API Error: 401 OAuth access token is invalid.",
});

function memoryOf(id: string, hours: number) {
  const at = Date.now() - hours * 3_600_000;
  return {
    ".account-memory.json": { version: 1, refused: [["home\n" + id, { at, here: at, asked: at }]] },
  };
}

const facts: Record<string, () => Facts> = {
  "the most room, of the lead's harness": () => ({
    used: { work: 95, home: 10, codex: 0 },
    account: "home",
    out: ["work", "elsewhere"],
  }),
  "an account that is not on this daemon is passed over": () => ({
    used: { work: 95, home: 96 },
    account: "work",
    out: ["work", "home", "elsewhere"],
  }),
  "a lead in plan mode does not fall back to Codex, which has no equal mode": () => ({
    used: { work: 95, home: 96, codex: 0 },
    account: "work",
    out: ["work", "home", "elsewhere"],
  }),
  "a live percentage proves a fallback of another kind, even at zero": () => ({
    mode: "auto",
    used: { work: 95, home: 96, codex: 0 },
    account: "codex",
    out: ["work", "home", "elsewhere"],
  }),
  "an available fallback with no percentage is still unproven": () => ({
    mode: "auto",
    used: { work: 95, home: 96, codex: null },
    account: "work",
    out: ["work", "home", "elsewhere"],
  }),
  "a recent heartbeat proves a fallback with no usage reading": () => ({
    mode: "auto",
    used: { work: 95, home: 96 },
    files: {
      ".account-probes.json": {
        home: { shown: [{ id: "codex", by: "heartbeat", ok: true, at: Date.now() }] },
      },
    },
    account: "codex",
    out: ["work", "home", "elsewhere"],
  }),
  "yesterday's heartbeat no longer proves a fallback": () => ({
    mode: "auto",
    used: { work: 95, home: 96 },
    files: {
      ".account-probes.json": {
        home: {
          shown: [{ id: "codex", by: "heartbeat", ok: true, at: Date.now() - 25 * 3_600_000 }],
        },
      },
    },
    account: "work",
    out: ["work", "home", "elsewhere"],
  }),
  "a refused fallback even with a percentage": () => ({
    mode: "auto",
    used: { work: 95, home: 96, codex: 10 },
    files: memoryOf("codex", 1),
    account: "work",
    out: ["work", "home", "elsewhere"],
  }),
  "a long ago refusal still in the controller's memory, with the agent gone": () => ({
    used: { work: 10, home: 60 },
    files: memoryOf("work", 30 * 24),
    account: "home",
    out: ["work", "elsewhere"],
  }),
  "the list of accounts does not read: each may be on": () => ({
    used: { work: 95, home: 96 },
    fails: "getProvidersSnapshot",
    account: "elsewhere",
    out: ["work", "home"],
  }),
  "an account that a heartbeat found out": () => {
    const beat = { by: "heartbeat", ok: false, why: "Token expired", at: Date.now() };
    return {
      used: { work: 95 },
      files: { ".account-probes.json": { home: { shown: [{ id: "home", ...beat }] } } },
      account: "home",
      out: ["work", "home", "elsewhere"],
    };
  },
  "an account whose limit of the lead's model the controller holds": () => {
    const at = Date.now();
    const limit = { host: "home", id: "work", model: "opus", until: at + 3_600_000, at };
    return {
      used: { work: 10, home: 40 },
      files: { ".account-memory.json": { version: 1, models: [limit] } },
      account: "home",
      out: ["work", "elsewhere"],
    };
  },
  "a token's room, from the app's own probe": () => {
    const key = `tok:${createHash("sha256").update("made-up").digest("hex").slice(0, 12)}`;
    const windows = [{ id: "5h", usedPct: 97, resetsAt: later }];
    const probe = { key, at: new Date().toISOString(), windows, failed: null };
    return {
      used: {},
      token: "made-up",
      files: { "account-probes.json": { probes: [probe] } },
      account: "home",
      out: ["work", "elsewhere"],
    };
  },
  "a login refused 2 h ago, and no turn there since": () => ({
    used: { work: 10, home: 40 },
    agents: [refused(2, 2)],
    account: "home",
    out: ["work", "elsewhere"],
  }),
  "a login refused 2 h ago, and a clean turn there since": () => ({
    used: { work: 10, home: 40 },
    agents: [refused(2, 2), agentAt("clean", 1.1, 1)],
    account: "work",
    out: ["elsewhere"],
  }),
  "a login refused 2 h ago, and a turn there since that has not ended": () => ({
    used: { work: 10, home: 40 },
    agents: [refused(2, 2), { ...agentAt("busy", 1.1, 1), nextTurnPending: true }],
    account: "home",
    out: ["work", "elsewhere"],
  }),
  "a login refused on a prompt of 30 h ago, by an agent that changed since": () => ({
    used: { work: 10, home: 40 },
    agents: [refused(30, 1)],
    account: "work",
    out: ["elsewhere"],
  }),
  "the usage does not read: the first that is on": () => ({
    used: "off",
    account: "work",
    out: ["elsewhere"],
  }),
};

/** The daemon of one case: what it answers to a call. */
function daemonOf({ used, fails, token, agents = [] }: Facts) {
  const env = token ? { env: { CLAUDE_CODE_OAUTH_TOKEN: token } } : {};
  const providers = Object.entries(used === "off" ? {} : used).map(([providerId, usedPct]) => ({
    providerId,
    status: "available",
    windows: [{ id: "weekly", usedPct, resetsAt: later }],
  }));
  const said: Record<string, unknown> = {
    ...answers,
    listProviderUsage: { providers },
    fetchAgents: { entries: agents.map((agent) => ({ agent })), pageInfo: { nextCursor: null } },
    getDaemonConfig: {
      config: {
        providers: {
          work: { extends: "claude", ...env },
          home: { extends: "claude" },
          elsewhere: { extends: "claude" },
        },
      },
    },
  };
  const off = new Set([fails, used === "off" ? "listProviderUsage" : ""]);
  return async (method: string, args: readonly unknown[] = []) => {
    if (off.has(method)) throw new Error("no answer");
    return method === "listProviderModels" ? models(args[0]) : (said[method] ?? null);
  };
}

test.each(Object.entries(facts))(
  "the page and the command start a new lead on the same account: %s",
  async (_, made) => {
    const one = made();
    const call = daemonOf(one);

    const cfg = { ...shape, mode: one.mode ?? shape.mode };

    // with the live strategy, and as a config with none
    for (const config of [cfg, { ...cfg, rotationStrategy: undefined }]) {
      const { scope, root, file, close } = await server(config, call);
      const kept = `${root}/.local/share/mission`;
      mkdirSync(kept, { recursive: true });
      for (const [name, text] of Object.entries(one.files ?? {})) {
        writeFileSync(`${kept}/${name}`, JSON.stringify(text));
      }

      try {
        const command = await commandPick({ home: root, config: file, state: kept, call });
        expect(command).toBe(one.account);
        const page = await scope.run(enginesRead, { input: {} });
        // the places stay: each account of the rolling, also one that is not on here, and it says which is passed by
        expect(page).toMatchObject({
          rotation: {
            next: { account: command },
            rooms: shape.rotation.accounts.map((id) => ({ id, out: one.out.includes(id) })),
          },
        });
      } finally {
        await close();
      }
    }
  },
);

test("an unreadable controller memory leaves the next account unknown", async () => {
  const { scope, root, close } = await server(
    shape,
    daemonOf({ used: { work: 10 }, account: "work", out: [] }),
  );
  try {
    mkdirSync(`${root}/.local/share/mission/.account-memory.json`, { recursive: true });
    expect(await scope.run(enginesRead, { input: {} })).toMatchObject({
      rotation: { next: { account: null, why: "Couldn’t read Mission’s account checks." } },
    });
  } finally {
    await close();
  }
});

test("the page asks the daemon once for each fact, also with many agents", async () => {
  const agents = Array.from({ length: 150 }, (_, at) => agentAt(`a${at}`, 2, 1));
  const answer = daemonOf({ used: { work: 10 }, agents, account: "work", out: ["elsewhere"] });
  const calls: string[] = [];
  const { scope, close } = await server(shape, async (method) => {
    calls.push(method);
    return answer(method);
  });

  try {
    await scope.run(enginesRead, { input: {} });
    const facts = ["fetchAgents", "getDaemonConfig", "getProvidersSnapshot", "listProviderUsage"];
    expect(calls.toSorted()).toEqual(facts);
  } finally {
    await close();
  }
});

test("what the accounts are built on does not read: the next lead stays on its own, and the page says why", async () => {
  const { scope, close } = await server();

  try {
    expect(await scope.run(enginesRead, { input: {} })).toMatchObject({
      rotation: {
        next: { account: "work", why: "Couldn’t read the account types." },
      },
    });
  } finally {
    await close();
  }
});

test.each([
  ["Failed to authenticate. API Error: 401 at /private/place", "Sign in again"],
  ["Login rejected (HTTP 401). Run claude to refresh it. /private/place", "Sign in again"],
  ["Login rejected (HTTP 403). Run claude to refresh it. /private/place", "Sign in again"],
  ["Connection failed at /private/place", "No answer from its last check"],
])("no provider error reaches Rolling or the next lead (%#)", async (error, why) => {
  const config = { ...shape, rotation: { accounts: ["work"] } };
  const daemon = daemonOf({ used: {}, account: "work", out: [] });
  const { scope, close } = await server(config, async (method) =>
    method === "listProviderUsage"
      ? { providers: [{ providerId: "work", status: "error", error, windows: [] }] }
      : daemon(method),
  );
  try {
    const page = await scope.run(enginesRead, { input: {} });
    expect(JSON.stringify(page)).not.toContain("/private/");
    expect(page).toMatchObject({
      rotation: { rooms: [{ id: "work", why }], next: { account: "work", why } },
    });
  } finally {
    await close();
  }
});

test("no other key of the config goes to a tab", async () => {
  const { scope, file, close } = await server();
  const secret = "someone@example.test";

  try {
    const said = [
      await scope.run(enginesRead, { input: {} }),
      await scope.run(missionPage.projects, { input: {} }),
      await scope.run(enginesSet, { input: { ...change, mode: "" } }).catch(String),
    ];
    expect(JSON.stringify(said)).not.toContain(secret);

    // a file cut in the middle: keep its path and contents off the page
    writeFileSync(file, `{ "codexWatch": ${secret}`);
    const broken = await scope.run(enginesRead, { input: {} });
    expect(broken).toEqual({ kind: "failed", error: "Couldn’t read the settings file." });
  } finally {
    await close();
  }
});

test("with the mediator on, the human's message still goes at once: to a lead, a doer and a far lead", async () => {
  const { scope, root, sent, close } = await server();
  const say = (agent: string, at?: string) =>
    scope.run(paseoServer.send, { input: { agent, text: "now", ...(at ? { server: at } : {}) } });

  try {
    expect(await say("lead")).toEqual({ kind: "sent" });
    expect(await say("doer")).toEqual({ kind: "sent" });
    expect(await say("lead-far", "srv_far")).toEqual({ kind: "sent" });
    expect(sent).toEqual(["home lead: now", "home doer: now", "srv_far lead-far: now"]);

    // no note for the mediator to hold: no ledger is written
    expect(readdirSync(root)).toEqual(["mission"]);
  } finally {
    await close();
  }
});

test("a change keeps every other key, in the rotation too, and the ids this daemon does not offer", async () => {
  const { scope, now, close } = await server();

  try {
    expect(await scope.run(enginesSet, { input: change })).toEqual({ kind: "saved" });
    const { rotation } = shape;
    expect(now()).toEqual({
      ...shape,
      rotation: { ...rotation, accounts: ["home", "work", "elsewhere"] },
    });
    expect(Object.keys(now())).toEqual(Object.keys(shape));

    // an id that is new to the file must still be one of this daemon's
    const stray = { accounts: ["home", "made-up"], switchAt: 90 };
    expect(await scope.run(enginesSet, { input: { ...change, rotation: stray } })).toEqual({
      kind: "refused",
      why: "made-up is no account that is on here",
    });
  } finally {
    await close();
  }
});

test("a lead's account that is off here does not stop a change of the rolling", async () => {
  const { scope, now, close } = await server({ ...shape, lead: "elsewhere/opus" });
  const lead = { provider: "elsewhere", model: "opus" };

  try {
    expect(await scope.run(enginesSet, { input: { ...change, lead } })).toEqual({ kind: "saved" });
    expect(now()).toMatchObject({ lead: "elsewhere/opus" });
  } finally {
    await close();
  }
});

test("the file stays 0600, a link stays a link, and nothing is left beside it", async () => {
  const { scope, root, file, now, close } = await server();
  const real = `${root}/real.json`;

  try {
    expect(await scope.run(enginesSet, { input: change })).toEqual({ kind: "saved" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(`${root}/mission`).sort()).toEqual(["config.json", "config.json.lock"]);

    writeFileSync(real, JSON.stringify(shape));
    chmodSync(real, 0o640);
    rmSync(file);
    symlinkSync(real, file);
    mkdirSync(`${root}/new`);
    expect(await scope.run(enginesSet, { input: change })).toEqual({ kind: "saved" });
    const added = await scope.run(missionPage.add, { input: { name: "new", dir: `${root}/new` } });
    expect(added).toMatchObject({ kind: "added" });

    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(statSync(real).mode & 0o777).toBe(0o640);
    expect(now()).toMatchObject({
      projects: { ...shape.projects, new: `${root}/new` },
      rotation: { accounts: ["home", "work", "elsewhere"] },
      codexWatch: shape.codexWatch,
    });
  } finally {
    await close();
  }
});

test("a rotation with no accounts keeps its other keys when something else changes", async () => {
  const rotation = { ...shape.rotation, accounts: [] };
  const { scope, now, close } = await server({ ...shape, rotation });

  try {
    const off = { ...change, mode: "default", rotation: null };
    expect(await scope.run(enginesSet, { input: off })).toEqual({ kind: "saved" });
    expect(now()).toMatchObject({ mode: "default", rotation });
  } finally {
    await close();
  }
});

test("a link to a file that is not there stays a link: the file is made where it names", async () => {
  const { scope, root, file, now, close } = await server();
  const dir = `${root}/new`;
  mkdirSync(dir);
  rmSync(file);
  // one link names the next, by its place beside it
  symlinkSync("next.json", file);
  symlinkSync("../kept/config.json", `${root}/mission/next.json`);

  try {
    const added = await scope.run(missionPage.add, { input: { name: "new", dir } });
    expect(added).toMatchObject({ kind: "added" });
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(statSync(`${root}/kept/config.json`).mode & 0o777).toBe(0o600);
    expect(now()).toEqual({ projects: { new: dir } });

    // links that name each other lead nowhere: nothing is written, and it says so
    rmSync(`${root}/mission/next.json`);
    symlinkSync("config.json", `${root}/mission/next.json`);
    mkdirSync(`${root}/more`);
    const lost = await scope.run(missionPage.add, {
      input: { name: "more", dir: `${root}/more` },
    });
    expect(lost).toMatchObject({ kind: "failed", why: expect.stringContaining("Could not write") });
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
  } finally {
    await close();
  }
});

test("a write of another program between the app's read and its write is not lost", async () => {
  const { scope, root, file, now, close } = await server();
  const put = (text: object) => () => writeFileSync(file, JSON.stringify(text));

  try {
    // the other program writes after the read that judges the change, and after the one the change is made from; the
    // read after these is the last look, and the file is replaced right after it
    for (const after of [1, 2]) {
      const next = { ...shape, compact: { everyone: false, after } };
      writeFileSync(file, JSON.stringify(shape));
      let left = after;
      const wait = () => {
        left -= 1;
        if (left === 0) put(next)();
        else other.write = wait;
      };

      other.write = wait;
      expect(await scope.run(enginesSet, { input: change })).toEqual({ kind: "saved" });

      expect(now()).toMatchObject({
        compact: next.compact,
        rotation: { accounts: ["home", "work", "elsewhere"] },
      });
    }

    mkdirSync(`${root}/new`);
    writeFileSync(file, JSON.stringify(shape));
    const projects = { ...shape.projects, theirs: "/srv/theirs" };
    const wait = () => {
      other.write = put({ ...shape, projects });
    };
    other.write = wait;
    await scope.run(missionPage.add, { input: { name: "new", dir: `${root}/new` } });
    expect(now()).toMatchObject({ projects: { ...projects, new: `${root}/new` } });
  } finally {
    await close();
  }
});

test("a change made from an old read of the defaults is refused, and says so", async () => {
  const { scope, file, now, close } = await server();
  const was = {
    lead: { provider: "work", model: "opus" },
    mode: "plan",
    thinking: "max",
    rotation: {
      accounts: ["work", "home", "elsewhere"],
      switchAt: 90,
      fallback: ["codex", "codex-elsewhere"],
    },
  };

  try {
    // the Codex watch gave new leads another account while the page was open
    writeFileSync(file, JSON.stringify({ ...shape, lead: "home/opus" }));
    expect(await scope.run(enginesSet, { input: { ...change, was } })).toEqual({
      kind: "refused",
      why: "The defaults changed in the meantime. Try again.",
      changed: true,
    });
    expect(now()).toMatchObject({ lead: "home/opus", rotation: shape.rotation });

    writeFileSync(file, JSON.stringify(shape));
    expect(await scope.run(enginesSet, { input: { ...change, was } })).toEqual({ kind: "saved" });
  } finally {
    await close();
  }
});

/** Paseo names both readings after the tool. Only an agent can identify its profile. */
function mixedUsage(reverse: boolean, switching = false) {
  const agents = [
    { ...agentAt("a", 2, 1), provider: "claude", usageScopeKey: "first" },
    { ...agentAt("b", 2, 1), usageScopeKey: "second" },
  ];
  const windows = (usedPct: number) => [
    { id: "weekly", label: "Weekly", usedPct, resetsAt: later },
  ];
  const calls: string[] = [];

  const answers: Record<string, (args: readonly unknown[], server?: string) => unknown> = {
    listProviderModels: ([login]) => models(login),
    listProviderUsage: () => ({
      providers: (reverse ? [10, 97] : [97, 10]).map((n) => ({
        providerId: "claude",
        status: "available",
        windows: windows(n),
      })),
    }),
    getDaemonConfig: () => ({ config: { providers: { work: { extends: "claude" } } } }),
    getProvidersSnapshot: () => ({
      entries: agents.map(({ provider }) => ({
        provider,
        enabled: true,
        status: "ready",
        models: levels,
      })),
    }),
    fetchAgents: () => ({
      entries: agents.map((agent) => ({ agent })),
      pageInfo: { nextCursor: null },
    }),
    fetchAgent: ([id]) => ({ agent: agents.find((a) => a.id === id) }),
    listAgentQueue: ([id]) => ({ items: switching && id === "a" ? [{ providerSwitch: {} }] : [] }),
    listUsageReports: ([ask], server) => {
      const n = Object(ask).agentId === "a" ? 97 : server ? 25 : 10;
      return {
        reports: [
          {
            sourceId: "claude",
            report: { status: "available", planLabel: "Plan " + n, windows: windows(n) },
          },
        ],
      };
    },
  };

  const call = async (method: string, args: readonly unknown[], server?: string) => {
    calls.push(method + " " + (server ?? "local"));
    return answers[method]?.(args, server) ?? null;
  };
  return { call, calls };
}

test.each([true, false])(
  "Rolling and the chat agree with the command on two Claude profiles, reversed %s",
  async (reverse) => {
    const cfg = {
      ...shape,
      lead: "claude/opus",
      rotation: { accounts: ["claude", "work"], switchAt: 90 },
    };
    const { call, calls } = mixedUsage(reverse);
    const { scope, root, file, close } = await server(cfg, call);
    try {
      const command = await commandPick({ home: root, config: file, state: root, call });
      calls.length = 0;

      // The two screens can open together or Rolling can be the first to read.
      const pageRead = scope.run(enginesRead, { input: {} });
      if (reverse) await pageRead;
      const [page, usage] = await Promise.all([pageRead, scope.run(usageRead, { input: {} })]);
      expect(command).toBe("work");
      expect(page.kind === "read" && page.rotation).toMatchObject({
        next: { account: command },
        rooms: [
          { id: "claude", room: 3 },
          { id: "work", room: 90 },
        ],
      });

      expect(usage).toMatchObject({
        kind: "read",
        byId: {
          claude: { plan: "Plan 97", windows: [{ label: "Weekly", usedPct: 97 }] },
          work: { plan: "Plan 10", windows: [{ label: "Weekly", usedPct: 10 }] },
        },
      });
      if (reverse) {
        expect(calls.filter((c) => c.startsWith("fetchAgents"))).toHaveLength(1);
        expect(calls.filter((c) => c.startsWith("getDaemonConfig"))).toHaveLength(1);
      }
      expect(calls.filter((c) => c.startsWith("listProviderUsage"))).toHaveLength(1);
      expect(calls.filter((c) => c.startsWith("listUsageReports"))).toHaveLength(2);
    } finally {
      await close();
    }
  },
);

test("one usage read per minute per server, and no number for a profile whose agent is moving", async () => {
  const { call, calls } = mixedUsage(false, true);
  const { scope, clock, close } = await server(shape, call);
  const read = (server?: string) => scope.run(usageRead, { input: { server } });
  try {
    const [here, there] = await Promise.all([read(), read("far"), read("far")]);
    expect(here).toMatchObject({ kind: "read", byId: { work: { windows: [{ usedPct: 10 }] } } });
    expect(there).toMatchObject({ kind: "read", byId: { work: { windows: [{ usedPct: 25 }] } } });
    expect(there.kind === "read" && there.byId.claude).toBeUndefined();

    clock.advance(59_999);
    await read("far");
    expect(calls.filter((c) => c === "listProviderUsage far")).toHaveLength(1);
    expect(calls.filter((c) => c === "listUsageReports far")).toHaveLength(1);
    expect(calls.filter((c) => c === "listUsageReports local")).toHaveLength(1);

    clock.advance(1);
    await read("far");
    expect(calls.filter((c) => c === "listProviderUsage far")).toHaveLength(2);
  } finally {
    await close();
  }
});

test("cached and deferred readings cannot follow a linked login to its new owner", async () => {
  const { call, calls } = mixedUsage(false);
  const place = { server: "far", id: "work", base: "claude", folder: "second" };
  const date = (at: number) => new Date(at).toISOString();
  const old = date(Date.now() - 10_000);
  let success: string | undefined = old;
  let observed: string | undefined;

  const { scope, clock, close } = await server(shape, async (method, args, server) => {
    if (method === "getDaemonConfig") {
      return {
        config: {
          providers: { work: { extends: "claude", env: { CLAUDE_CONFIG_DIR: place.folder } } },
        },
      };
    }
    if (method !== "listUsageReports" || Object(args[0]).agentId !== "b") {
      return call(method, args, server);
    }

    calls.push("listUsageReports " + server);
    return {
      reports: [
        {
          sourceId: "claude",
          fetchedAt: date(clock.currentTimeMillis()),
          successfulAt: success,
          refreshDeferred: { reason: "waiting" },
          report: {
            status: "available",
            observedAt: observed,
            windows: [{ id: "hour", label: "Hour", usedPct: 30 }],
          },
        },
      ],
    };
  });

  const used = async () => {
    const answer = await scope.run(usageRead, { input: { server: "far" } });
    if (answer.kind !== "read") throw new Error("no usage");
    expect(answer.byId.claude?.windows[0]?.usedPct).toBe(97);
    return answer.byId.work?.windows[0]?.usedPct;
  };
  try {
    const checks = scope.resolve(loginChecks);
    expect(await used()).toBe(30);
    checks.put(place, true, true);
    expect(await used()).toBeUndefined();
    expect(calls.filter((c) => c === "listProviderUsage far")).toHaveLength(1);

    clock.advance(60_000);
    expect(await used()).toBeUndefined();
    success = undefined;
    clock.advance(60_000);
    expect(await used()).toBeUndefined();

    observed = old;
    success = date(clock.currentTimeMillis());
    clock.advance(60_000);
    expect(await used()).toBeUndefined();
    observed = undefined;
    clock.advance(60_000);
    expect(await used()).toBe(30);
    checks.put(place, false);
    expect(await used()).toBeUndefined();
  } finally {
    await close();
  }
});

test("one changed profile needs a dated success, never the list time or the latest failed attempt", async () => {
  const { call } = mixedUsage(false);
  const when = (ms: number) => new Date(ms).toISOString();
  let failed = false;
  const windows = [{ id: "day", label: "Daily", usedPct: 42 }];

  const { scope, clock, close } = await server(shape, async (method, args, server) => {
    if (method === "getDaemonConfig") return { config: {} };
    const fetchedAt = when(clock.currentTimeMillis());
    if (method === "listProviderUsage") {
      return {
        fetchedAt,
        providers: [
          {
            providerId: "claude",
            status: failed ? "error" : "available",
            windows: failed ? [] : windows,
          },
        ],
      };
    }
    if (method !== "listUsageReports") return call(method, args, server);

    const last = {
      fetchedAt: when(clock.currentTimeMillis() - 1000),
      report: { status: "available", windows },
    };
    const answer = failed
      ? { lastSuccessful: last, report: { status: "error" } }
      : { successfulAt: last.fetchedAt, report: last.report };
    return { reports: [{ sourceId: "claude", fetchedAt, ...answer }] };
  });
  const read = () => scope.run(usageOf, { input: {} });
  try {
    scope.resolve(loginChecks).put({ id: "claude", base: "claude" }, true, true);
    expect(await read()).toEqual([]);
    clock.advance(60_000);
    expect(await read()).toMatchObject([
      { successfulAt: when(clock.currentTimeMillis() - 1000), windows: [{ usedPct: 42 }] },
    ]);

    failed = true;
    clock.advance(60_000);
    expect(await read()).toMatchObject([
      { successfulAt: when(clock.currentTimeMillis() - 1000), status: "error", windows: [] },
    ]);
  } finally {
    await close();
  }
});

test("the popover hides another owner's report, while Rolling follows the command", async () => {
  const { call } = mixedUsage(false);
  const { scope, close } = await server(
    {
      ...shape,
      lead: "claude/opus",
      rotation: { accounts: ["claude", "work"], switchAt: 90 },
    },
    async (method, args, server) => {
      const result = await call(method, args, server);
      if (method === "listUsageReports") {
        Object(result).reports[0].account = { label: "  First  " };
      }
      return result;
    },
  );
  try {
    const checks = scope.resolve(loginChecks);
    checks.put({ id: "claude", base: "claude" }, true, false, "first");
    const read = () => scope.run(usageRead, { input: {} });
    await read();

    checks.put({ id: "work", base: "claude" }, true, false, "Second");
    const shown = await read();
    expect(shown.kind === "read" && shown.byId.claude?.windows[0]?.usedPct).toBe(97);
    expect(shown.kind === "read" && shown.byId.work?.windows[0]).toBeUndefined();
    expect(JSON.stringify(shown)).not.toContain("First");

    const page = await scope.run(enginesRead, { input: {} });
    expect(page.kind === "read" && page.rotation?.next.account).toBe("work");
  } finally {
    await close();
  }
});

test("a manual refresh replaces only that server's shared reading", async () => {
  const { call, calls } = mixedUsage(false);
  const { scope, close } = await server(shape, call);
  const read = (server: string, fresh = false) =>
    scope.run(usageRead, { input: { server, fresh } });
  try {
    await read("far");
    await read("other");

    await read("far", true);
    await read("far");
    await read("other");

    expect(calls.filter((c) => c === "listProviderUsage far")).toHaveLength(2);
    expect(calls.filter((c) => c === "listProviderUsage other")).toHaveLength(1);
  } finally {
    await close();
  }
});

test.each(["noted", "failed"] as const)(
  "a sign-in or saved token drops usage when checking loaded chats says %s",
  async (outcome) => {
    const { call, calls } = mixedUsage(false);
    const { scope, close } = await server(shape, async (method, args, server) => {
      if (method === "getLastServerInfoMessage" && outcome === "noted") return { serverId: server };
      return call(method, args, server);
    });
    const read = (server: string) => scope.run(usageRead, { input: { server } });
    try {
      await read("far");
      await read("other");

      const noted = await scope.run(noteChange, { input: { server: "far", provider: "work" } });
      expect(noted.kind).toBe(outcome);
      await read("far");
      await read("other");

      expect(calls.filter((c) => c === "listProviderUsage far")).toHaveLength(2);
      expect(calls.filter((c) => c === "listProviderUsage other")).toHaveLength(1);
    } finally {
      await close();
    }
  },
);

test("a stalled usage read expires after thirty seconds and cannot replace its successor", async () => {
  const { call } = mixedUsage(false);
  const slow = Promise.withResolvers<void>();
  let asks = 0;

  const { scope, clock, close } = await server(shape, async (method, args, server) => {
    if (method === "listProviderUsage" && ++asks === 1) {
      await slow.promise;
      return { providers: [] };
    }
    return call(method, args, server);
  });
  const read = () => scope.run(usageRead, { input: {} });
  try {
    const first = read();
    await expect.poll(() => asks).toBe(1);

    clock.advance(30_000);
    const next = read();
    expect((await first).kind).toBe("failed");
    expect(await next).toMatchObject({ kind: "read", byId: { work: { plan: "Plan 10" } } });

    slow.resolve();
    expect(await read()).toEqual(await next);
    expect(asks).toBe(2);
  } finally {
    slow.resolve();
    await close();
  }
});

test.each([
  ["Other", "available", undefined],
  ["First", "available", 10],
  ["", "available", undefined],
  ["First", "error", undefined],
  ["First", "offline", undefined],
] as const)(
  "one cached profile uses the verified report for %s (%s) only in chat",
  async (label, status, expected) => {
    let reads = 0;
    const window = (usedPct: number) => ({ id: "day", label: "Daily", usedPct });
    const { scope, close } = await server(shape, async (method) => {
      if (method === "getDaemonConfig") return { config: {} };
      if (method === "listProviderUsage") {
        reads++;
        return {
          providers: [{ providerId: "claude", status: "available", windows: [window(60)] }],
        };
      }
      if (status === "offline") throw Error("Offline");
      return {
        reports: [
          {
            sourceId: "claude",
            account: { label },
            report: { status, planLabel: "New", windows: [window(10)] },
          },
        ],
      };
    });
    try {
      const before = await scope.run(usageRead, { input: {} });
      expect(before.kind === "read" && before.byId.claude?.windows[0]?.usedPct).toBe(60);

      // The CLI learned the new owner after we cached the old report.
      scope.resolve(loginChecks).put({ id: "claude", base: "claude" }, true, false, "First");
      const shown = await scope.run(usageRead, { input: {} });
      const row = shown.kind === "read" && shown.byId.claude;
      if (expected === undefined) expect(row).toBeUndefined();
      else expect(row).toMatchObject({ plan: "New", windows: [window(expected)] });
      expect(reads).toBe(1);
      expect(await scope.run(usageOf, { input: {} })).toMatchObject([
        { windows: [{ usedPct: 60 }] },
      ]);
    } finally {
      await close();
    }
  },
);

test.each([
  ["Second", "First", 10],
  ["First", "Second", 10],
  ["Second", "Other", undefined],
  ["First", " FIRST ", undefined],
] as const)(
  "two Claude reports without an agent show only First's windows (%s, %s)",
  async (a, b, expected) => {
    const windows = (usedPct: number) => [{ id: "day", label: "Daily", usedPct }];
    const { scope, clock, close } = await server(shape, async (method) => {
      if (method === "getDaemonConfig") return { config: {} };
      if (method === "listProviderUsage") {
        return { providers: [{ providerId: "claude", status: "available", windows: windows(60) }] };
      }
      if (method !== "listUsageReports") return answers[method];
      return {
        reports: [a, b].map((label) => ({
          sourceId: "claude",
          account: { label },
          successfulAt: new Date(
            clock.currentTimeMillis() - (label === "First" ? 100 : 2000),
          ).toISOString(),
          report: { status: "available", windows: windows(label === "First" ? 10 : 90) },
        })),
      };
    });
    const chat = async () => {
      const shown = await scope.run(usageRead, { input: {} });
      return shown.kind === "read" && shown.byId.claude?.windows[0]?.usedPct;
    };
    try {
      const checks = scope.resolve(loginChecks);
      const place = { id: "claude", base: "claude" };
      expect(await chat()).toBe(60);
      checks.put(place, true, false, "First");
      expect(await chat()).toBe(expected);
      expect(await scope.run(usageOf, { input: {} })).toMatchObject([
        { windows: [{ usedPct: 60 }] },
      ]);

      // Only First's report was taken after the sign-in. The old list has no date.
      clock.advance(61_000);
      checks.put(place, true, true, "First");
      clock.advance(1000);
      expect(await chat()).toBe(expected);
      checks.put(place, true, false, "Second");
      expect(await chat()).toBeUndefined();
      expect(await scope.run(usageOf, { input: {} })).toEqual([]);
    } finally {
      await close();
    }
  },
);

test("a stalled owner report cannot delay Rolling, and a late answer fills the chat", async () => {
  const hold = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let lists = 0;
  let reports = 0;
  const windows = (usedPct: number) => [{ id: "weekly", usedPct }];

  const { scope, clock, close } = await server(shape, async (method) => {
    if (method === "listProviderUsage") {
      lists++;
      return { providers: [{ providerId: "codex", status: "available", windows: windows(32) }] };
    }
    if (method !== "listUsageReports") return answers[method];

    reports++;
    started.resolve();
    await hold.promise;
    return {
      reports: [
        {
          sourceId: "codex",
          successfulAt: new Date(clock.currentTimeMillis()).toISOString(),
          account: { label: "First" },
          report: { status: "available", windows: windows(14) },
        },
      ],
    };
  });

  const rolling = () =>
    scope.run(usageOf, { input: { providers: { codex: { enabled: true } }, agents: [] } });
  const chat = () => scope.run(usageRead, { input: {} });
  try {
    const reading = rolling();
    await Promise.race([reading, started.promise]);
    clock.advance(30_001);
    expect((await reading)?.[0]?.windows[0]?.usedPct).toBe(32);

    scope.resolve(loginChecks).put({ id: "codex", base: "codex" }, true, false, "First");
    const waiting = chat();
    await started.promise;
    expect((await rolling())?.[0]?.windows[0]?.usedPct).toBe(32);

    clock.advance(1000);
    expect(await waiting).toEqual({ kind: "read", byId: {} });

    // A later owner report cannot put a new date on the old list.
    scope.resolve(loginChecks).put({ id: "codex", base: "codex" }, true, true, "First");
    clock.advance(1);
    hold.resolve();
    await expect.poll(chat).toMatchObject({ byId: { codex: { windows: [{ usedPct: 14 }] } } });
    expect(await rolling()).toEqual([]);
    expect([lists, reports]).toEqual([1, 1]);
  } finally {
    hold.resolve();
    await close();
  }
});

test("a required date shares Rolling's original deadline and can be read again after it", async () => {
  const hold = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let reports = 0;

  const { scope, clock, close } = await server(shape, async (method) => {
    if (method === "listProviderUsage") {
      return {
        providers: [{ providerId: "codex", status: "available", windows: [{ usedPct: 32 }] }],
      };
    }
    if (method !== "listUsageReports") return answers[method];

    if (++reports === 1) {
      started.resolve();
      await hold.promise;
    }
    return {
      reports: [
        {
          sourceId: "codex",
          successfulAt: new Date(clock.currentTimeMillis()).toISOString(),
          report: { status: "available" },
        },
      ],
    };
  });

  const read = () => scope.run(usageOf, { input: { providers: {}, agents: [] } });
  try {
    scope.resolve(loginChecks).put({ id: "codex", base: "codex" }, true, true);
    const first = read();
    await started.promise;

    clock.advance(30_000);
    expect(await first).toBeUndefined();
    expect((await read())?.[0]?.windows[0]?.usedPct).toBe(32);
    expect(reports).toBe(2);
  } finally {
    hold.resolve();
    await close();
  }
});
