import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { STRATEGY } from "@repo/shared/rotation-strategy.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { addProjectOf, missionPage } from "@/board/page.server";
import type { EnginesChange } from "@/paseo/account-contract";
import { link, paseoServer } from "@/paseo/bridge.server";
import { enginesRead, enginesSet } from "@/paseo/engines.server";
import { strategyRead, strategySet } from "@/paseo/strategy.server";

import { fakeLink } from "./browser/paseo-side";

// Engines > Defaults and Rolling: the mission config file as `mission` reads it, and each rolling account as its keeper
// judges it from the daemon's usage.

const usage = {
  providers: [
    {
      providerId: "work",
      status: "available",
      windows: [
        { id: "weekly", usedPct: 97, resetsAt: "2999-01-01T00:00:00Z" },
        // a window whose reset has passed counts as empty, as the keeper counts it
        { id: "old", usedPct: 99, resetsAt: "2000-01-01T00:00:00Z" },
      ],
    },
    {
      providerId: "home",
      status: "available",
      windows: [{ id: "weekly", usedPct: "80", resetsAt: "2999-01-01T00:00:00Z" }],
    },
    { providerId: "gone", status: "error", error: "sign in again", windows: [] },
  ],
};

const answers: Record<string, unknown> = {
  listProviderUsage: usage,
  // a pick of an account is proved by what the daemon lists for it (shared/start-gate.ts)
  listProviderModels: { models: [{ id: "opus" }] },
  getDaemonConfig: {
    config: { providers: { work: { extends: "claude" }, home: { extends: "claude" } } },
  },
  // one page of agents: a turn on codex stopped on a usage limit (codex is not in any rolling here), and one archived
  fetchAgents: {
    entries: [
      {
        agent: {
          id: "a1",
          status: "error",
          provider: "codex",
          lastError: "You've hit your usage limit",
          updatedAt: "2999-01-01T00:00:00Z",
        },
      },
      {
        agent: {
          id: "a2",
          status: "idle",
          provider: "home",
          archivedAt: "2026-12-01T00:00:00Z",
          lastError: "You've hit your usage limit",
        },
      },
    ],
    pageInfo: { nextCursor: null },
  },
  getProvidersSnapshot: {
    entries: [
      {
        provider: "work",
        status: "ready",
        enabled: true,
        modes: [{ id: "auto" }, { id: "plan" }],
        models: [{ id: "opus", thinkingOptions: [{ id: "high" }, { id: "max" }] }],
      },
      { provider: "home", status: "ready", enabled: true, models: [{ id: "opus" }] },
      {
        provider: "low",
        status: "ready",
        enabled: true,
        models: [{ id: "opus", thinkingOptions: [{ id: "high" }] }],
      },
      { provider: "off", status: "ready", enabled: false, models: [] },
      { provider: "codex", status: "ready", enabled: true, models: [{ id: "gpt" }] },
    ],
  },
};

/** The disk, but one whose reads or writes fail when the test says so: no file mode stops a root process. */
const odd = { unread: false, unwritten: false };

const oddDisk = resource({
  label: "test.oddDisk",
  depends: { real: disk },
  factory: ({ real }) => ({
    ...real,
    read: (p: string) => (odd.unread ? null : real.read(p)),
    // a place where no process can write, root or not
    realpath: (p: string) => (odd.unwritten ? "/proc/none/config.json" : real.realpath(p)),
  }),
});

/** A server on a config file of the test's own: the scope, the file, and a way to end it. */
async function server(config: string | null) {
  const root = mkdtempSync(`${tmpdir()}/engines-`);
  if (config !== null) writeFileSync(`${root}/config.json`, config);

  const fake = fakeLink([], false, { call: async (method) => answers[method] ?? null });
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({ url: "ws://test/ws" }),
      missionPage({
        env: { HOME: root, MISSION_CONFIG: `${root}/config.json` },
        ledgers: `${root}/ledgers`,
        host: hostOf({ backend: oddDisk }),
      }),
    ],
    presets: [preset(link, async () => fake.link)],
  }).ready;
  const file = `${root}/config.json`;
  return {
    scope,
    file,
    close: async () => {
      await scope.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function read(config: string | null) {
  const { scope, close } = await server(config);
  try {
    return await scope.run(enginesRead, { input: {} });
  } finally {
    await close();
  }
}

const change: EnginesChange = {
  lead: { provider: "work", model: "opus" },
  mode: "plan",
  thinking: "max",
  rotation: { accounts: ["home", "work"], switchAt: 80 },
};

test("a change writes lead, mode, thinking and rotation; the rest of the file stays", async () => {
  const { scope, file, close } = await server(
    JSON.stringify({
      projects: { app: "~/app" },
      rotation: { accounts: ["work"] },
      ctxMax: 300000,
    }),
  );
  try {
    expect(await scope.run(enginesSet, { input: change })).toEqual({ kind: "saved" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      projects: { app: "~/app" },
      ctxMax: 300000,
      lead: "work/opus",
      mode: "plan",
      thinking: "max",
      rotation: { accounts: ["home", "work"], switchAt: 80 },
    });

    // rolling off: the key goes, so mission reads no rotation
    await scope.run(enginesSet, {
      input: { ...change, lead: { provider: "home", model: "" }, rotation: null },
    });
    const now = JSON.parse(readFileSync(file, "utf8"));
    expect(now.lead).toBe("home");
    expect("rotation" in now).toBe(false);
  } finally {
    await close();
  }
});

test("a change the daemon does not offer is refused, and the file stays as it was", async () => {
  const { scope, file, close } = await server(JSON.stringify({ lead: "work/opus" }));
  const refused = (why: string) => ({ kind: "refused", why });

  try {
    const set = (input: EnginesChange) => scope.run(enginesSet, { input });

    expect(await set({ ...change, lead: { provider: "off", model: "" } })).toEqual(
      refused("off is no account that is on here"),
    );
    expect(await set({ ...change, lead: { provider: "work", model: "gpt" } })).toEqual(
      refused("work has no model gpt"),
    );
    expect(await set({ ...change, thinking: "low" })).toEqual(
      refused("opus has no thinking level low"),
    );
    expect(await set({ ...change, mode: "yolo" })).toEqual(refused("work has no mode yolo"));
    expect(
      await set({ ...change, rotation: { accounts: ["work", "work"], switchAt: 90 } }),
    ).toEqual(refused("An account is in the rolling twice"));
    expect(await set({ ...change, rotation: { accounts: ["off"], switchAt: 90 } })).toEqual(
      refused("off is no account that is on here"),
    );
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ lead: "work/opus" });
  } finally {
    await close();
  }
});

test("the lead of the config file, and each rolling account as the keeper judges it", async () => {
  const got = await read(
    JSON.stringify({
      lead: "work/opus",
      mode: "plan",
      thinking: "max",
      ctxMax: "200000",
      rotation: { accounts: ["work", null, "home", "gone"], switchAt: "90" },
    }),
  );

  expect(got).toMatchObject({
    kind: "read",
    lead: { provider: "work", model: "opus" },
    mode: "plan",
    thinking: "max",
    ctxMax: 200000,
    rotation: {
      switchAt: 90,
      next: { account: "home", why: "" },
      rooms: [
        { id: "work", out: true, why: "Limit reached", back: "2999-01-01T00:00:00Z" },
        { id: "home", out: false, room: null },
        { id: "gone", out: true, why: "Not on this server" },
      ],
    },
  });
});

test("no file: the values mission uses, and no rolling", async () => {
  expect(await read(null)).toEqual({
    kind: "read",
    lead: { provider: "claude", model: "claude-opus-5-6" },
    mode: "auto",
    thinking: "high",
    ctxMax: 400000,
    // the doer cap: the command line's default, as the config loader fills it
    doerModes: ["auto", "acceptEdits", "auto-review"],
    rotation: null,
  });
});

test("a file that does not read fails, so nothing shows a wrong default", async () => {
  const got = await read("{ not json");
  expect(got.kind).toBe("failed");
});

test("a rolling account without the lead's model is refused: a lead that rolls there could not start", async () => {
  const { scope, close } = await server(JSON.stringify({}));

  try {
    const got = await scope.run(enginesSet, {
      input: {
        ...change,
        rotation: { accounts: ["work", "home"], switchAt: 90 },
        thinking: "high",
      },
    });
    expect(got).toEqual({ kind: "saved" });

    const lacks = await scope.run(enginesSet, {
      input: {
        ...change,
        lead: { provider: "work", model: "opus" },
        rotation: { accounts: ["codex"], switchAt: 90 },
      },
    });
    expect(lacks).toEqual({
      kind: "refused",
      why: "codex has no model opus: a lead that rolls there could not start",
    });
  } finally {
    await close();
  }
});

test("a file that is there but does not read, or a write that fails, is never called saved", async () => {
  const { scope, file, close } = await server(JSON.stringify({ projects: { app: "~/app" } }));

  try {
    odd.unread = true;
    const unread = await scope.run(enginesSet, { input: change });
    odd.unread = false;
    expect(unread).toMatchObject({ kind: "refused" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ projects: { app: "~/app" } });

    odd.unwritten = true;
    const unwritten = await scope.run(enginesSet, { input: change });
    odd.unwritten = false;
    expect(unwritten).toEqual({ kind: "refused", why: "Couldn’t save the settings file." });
  } finally {
    odd.unread = false;
    odd.unwritten = false;
    await close();
  }
});

test("a fallback: read, kept when a change says none, set, taken out, and refused in the rolling", async () => {
  const { scope, file, close } = await server(
    JSON.stringify({ lead: "work/opus", rotation: { accounts: ["work"], fallback: ["codex"] } }),
  );
  const saved = () => JSON.parse(readFileSync(file, "utf8")).rotation;

  try {
    const got = await scope.run(enginesRead, { input: {} });
    expect(got).toMatchObject({ rotation: { fallback: ["codex"] } });

    expect(await scope.run(enginesSet, { input: change })).toEqual({ kind: "saved" });
    expect(saved()).toEqual({ accounts: ["home", "work"], switchAt: 80, fallback: ["codex"] });

    const out = await scope.run(enginesSet, {
      input: { ...change, rotation: { accounts: ["work"], switchAt: 80, fallback: [] } },
    });
    expect(out).toEqual({ kind: "saved" });
    expect(saved()).toEqual({ accounts: ["work"], switchAt: 80 });

    const both = await scope.run(enginesSet, {
      input: { ...change, rotation: { accounts: ["work"], switchAt: 80, fallback: ["work"] } },
    });
    expect(both).toEqual({
      kind: "refused",
      why: "work is in the rolling: a fallback is an account outside it",
    });
  } finally {
    await close();
  }
});

test("a rolling account without the lead's thinking level is refused: a lead keeps it when it rolls", async () => {
  const { scope, close } = await server(JSON.stringify({}));

  try {
    const got = await scope.run(enginesSet, {
      input: { ...change, rotation: { accounts: ["work", "low"], switchAt: 90 } },
    });
    expect(got).toEqual({
      kind: "refused",
      why: "low: opus has no thinking level max; a lead that rolls there could not start",
    });
  } finally {
    await close();
  }
});

/** Only a controller advertising a choice can accept a change to it. */
function controller(file: string, rotationStrategy: unknown = STRATEGY) {
  const dir = file.slice(0, file.lastIndexOf("/")) + "/.local/share/mission";
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + "/.lead-mcp.json", JSON.stringify({ rotationStrategy }));
}

test("a look keeps absent defaults absent and only offers what both sides know", async () => {
  const { scope, file, close } = await server(null);
  try {
    controller(file, {
      ...STRATEGY,
      fallback: ["configured", "ask"],
      recover: ["stay", "return-after-turn"],
    });
    expect(scope.run(strategyRead, { input: {} })).toEqual({
      current: {},
      offered: { ...STRATEGY, fallback: ["configured"] },
    });
    for (const value of ["ask", "same-family-first"]) {
      expect(
        await scope.run(strategySet, { input: { key: "fallback", value, was: null } }),
      ).toMatchObject({ kind: "refused" });
    }
    expect(() => readFileSync(file)).toThrow();
  } finally {
    await close();
  }
});

test("two tabs can choose different answers while a stale answer cannot replace another tab's", async () => {
  const keep = { rotation: { accounts: ["first", "second"] }, projects: { journal: "~/journal" } };
  const extra = { recover: "future", extra: 42 };
  const { scope, file, close } = await server(JSON.stringify({ ...keep, rotationStrategy: extra }));
  try {
    controller(file);
    expect(scope.run(strategyRead, { input: {} })).toEqual({
      current: { recover: "future" },
      offered: STRATEGY,
    });

    const changes = await Promise.all([
      scope.run(strategySet, { input: { key: "fallback", value: "same-family-first", was: null } }),
      scope.run(strategySet, { input: { key: "running", value: "interrupt", was: null } }),
    ]);
    expect(changes).toEqual([{ kind: "saved" }, { kind: "saved" }]);
    expect(
      await scope.run(strategySet, {
        input: { key: "fallback", value: "same-family-only", was: null },
      }),
    ).toMatchObject({ kind: "refused", changed: true });

    controller(file, {});
    expect(
      await scope.run(strategySet, {
        input: { key: "running", value: "after-turn", was: "interrupt" },
      }),
    ).toMatchObject({ kind: "refused" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      ...keep,
      rotationStrategy: { ...extra, fallback: "same-family-first", running: "interrupt" },
    });
  } finally {
    await close();
  }
});

test("an unreadable strategy or file is never replaced", async () => {
  for (const original of ['{"rotationStrategy":"new format"}', "{"]) {
    const { scope, file, close } = await server(original);
    try {
      controller(file);
      expect(scope.run(strategyRead, { input: {} })).toBeNull();
      expect(
        await scope.run(strategySet, { input: { key: "running", value: "interrupt", was: null } }),
      ).toMatchObject({ kind: "refused" });
      expect(readFileSync(file, "utf8")).toBe(original);
    } finally {
      await close();
    }
  }
});

test("a configured doer permission only applies when the controller supports it", async () => {
  const { scope, close, file } = await server(
    JSON.stringify({
      lead: "claude/opus",
      doer: "codex/gpt",
      doerMode: "read-only",
      doerModes: ["auto", "auto-review", "read-only"],
    }),
  );
  try {
    const engines = () => scope.run(enginesRead, { input: {} });
    expect(await engines()).toMatchObject({ doerProvider: "codex" });
    expect(await engines()).not.toHaveProperty("doerMode");

    const folder = file.slice(0, file.lastIndexOf("/")) + "/.local/share/mission";
    mkdirSync(folder, { recursive: true });
    writeFileSync(folder + "/.lead-mcp.json", JSON.stringify({ roleDefaults: ["doerMode"] }));
    expect(await engines()).toMatchObject({ doerProvider: "codex", doerMode: "read-only" });
  } finally {
    await close();
  }
});

const only = { codex: { models: ["gpt"], effort: "high" } };

test("a provider for doers only is no lead, rolling or fallback account: refused in plain words, nothing written", async () => {
  const before = JSON.stringify({ lead: "work/opus", doerOnly: only });
  const { scope, file, close } = await server(before);
  const set = (input: EnginesChange) => scope.run(enginesSet, { input });
  const refused = { kind: "refused", why: "Codex is for doers only" };
  try {
    expect(await set({ ...change, lead: { provider: "codex", model: "gpt" } })).toEqual(refused);
    const roll = (accounts: string[], fallback: string[]) =>
      set({ ...change, rotation: { accounts, switchAt: 80, fallback } });
    expect(await roll(["work", "codex"], [])).toEqual(refused);
    expect(await roll(["work"], ["codex"])).toEqual(refused);
    expect(readFileSync(file, "utf8")).toBe(before);

    // the page knows it, so it does not offer it
    expect(await scope.run(enginesRead, { input: {} })).toMatchObject({
      kind: "read",
      doerOnly: ["codex"],
    });
    // a normal save still works, and keeps the word
    expect(await set(change)).toEqual({ kind: "saved" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      lead: "work/opus",
      doerOnly: only,
    });
  } finally {
    await close();
  }
});

test("no doerOnly in the file: the same provider is taken as before", async () => {
  const { scope, file, close } = await server("{}");
  try {
    const rotation = { accounts: ["work"], switchAt: 80, fallback: ["codex"] };
    expect(await scope.run(enginesSet, { input: { ...change, rotation } })).toEqual({
      kind: "saved",
    });
    expect(JSON.parse(readFileSync(file, "utf8")).rotation.fallback).toEqual(["codex"]);
    expect(await scope.run(enginesRead, { input: {} })).not.toHaveProperty("doerOnly");
  } finally {
    await close();
  }
});

test("a file that already gives it other work: the read says which, and no save of the strategy or a project writes", async () => {
  const says = (work: string) => ({
    kind: "failed",
    error: `The settings file names Codex as ${work}. Codex is for doers only. Change it there.`,
    wrong: true,
  });
  for (const [words, work] of [
    [{ lead: "codex/gpt" }, "lead"],
    [{ doer: "codex/gpt" }, "default doer"],
    [{ reporter: "codex/gpt" }, "project manager"],
    [{ reviewer: { model: "codex/gpt" } }, "reviewer"],
    [{ rotation: { accounts: ["work"], fallback: ["codex"] } }, "a rolling or fallback account"],
  ] as const) {
    expect(await read(JSON.stringify({ ...words, doerOnly: only }))).toEqual(says(work));
  }

  const { scope, file, close } = await server(null);
  controller(file);
  const wrong = JSON.stringify({ lead: "codex", doerOnly: only });
  writeFileSync(file, wrong);
  try {
    const book = await scope.run(strategyRead, { input: {} });
    const value = book?.offered.fallback.at(-1) ?? "";

    expect(await scope.run(strategySet, { input: { key: "fallback", was: null, value } })).toEqual({
      kind: "refused",
      why: "Codex is for doers only",
    });
    const dir = file.slice(0, file.lastIndexOf("/"));
    expect(await scope.run(addProjectOf, { input: { name: "one", dir } })).toEqual({
      kind: "failed",
      why: "Codex is for doers only",
    });
    expect(readFileSync(file, "utf8")).toBe(wrong);
  } finally {
    await close();
  }
});
