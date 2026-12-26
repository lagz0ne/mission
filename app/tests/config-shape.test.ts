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
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { missionPage } from "@/board/page.server";
import { switchAtOf } from "@/paseo/account-book.server";
import type { EnginesChange } from "@/paseo/account-contract";
import { link, paseoServer } from "@/paseo/bridge.server";
import { enginesRead, enginesSet } from "@/paseo/engines.server";
import { hostEntries } from "@/paseo/far-names.server";
import { homesOf } from "@/paseo/own.server";

import { fakeLink } from "./browser/paseo-side";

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

const answers: Record<string, unknown> = {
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
    read: (p: string) => {
      const text = real.read(p);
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
async function server(config: unknown = shape) {
  const root = mkdtempSync(`${tmpdir()}/config-shape-`);
  mkdirSync(`${root}/mission`);
  const file = `${root}/mission/config.json`;
  writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });

  const env = { HOME: root, MISSION_CONFIG: file };
  const sent: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method) => answers[method] ?? null,
    send: async (agent, text, at) => {
      sent.push(`${at ?? "home"} ${agent}: ${text}`);
    },
  });
  const scope = await createScope({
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

test("the next lead's account is the one the command picks: the most room, of the lead's harness", async () => {
  const usageBefore = answers.listProviderUsage;
  const room = (providerId: string, usedPct: number) => ({
    providerId,
    status: "available",
    windows: [{ id: "weekly", usedPct, resetsAt: "2999-01-01T00:00:00Z" }],
  });
  answers.listProviderUsage = { providers: [room("work", 95), room("home", 10), room("codex", 0)] };
  answers.getDaemonConfig = {
    config: { providers: { work: { extends: "claude" }, home: { extends: "claude" } } },
  };
  const { scope, close } = await server();
  const next = async () => {
    const said = await scope.run(enginesRead, { input: {} });
    return said.kind === "read" ? said.rotation?.next : said;
  };

  try {
    expect(await next()).toEqual({ account: "home", why: "" });

    // what they are built on does not read: the lead stays, as in the command, and the page says why
    answers.getDaemonConfig = null;
    expect(await next()).toMatchObject({
      account: "work",
      why: expect.stringContaining("the lead stays on it"),
    });
  } finally {
    answers.listProviderUsage = usageBefore;
    delete answers.getDaemonConfig;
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

    // a file cut in the middle: the word says which file, and nothing of what is in it
    writeFileSync(file, `{ "codexWatch": ${secret}`);
    const broken = await scope.run(enginesRead, { input: {} });
    expect(broken).toEqual({ kind: "failed", error: `${file} is no JSON object` });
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
    expect(readdirSync(`${root}/mission`)).toEqual(["config.json"]);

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
