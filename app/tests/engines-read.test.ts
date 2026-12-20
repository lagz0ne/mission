import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { missionPage } from "@/board/page.server";
import type { EnginesChange } from "@/paseo/account-contract";
import { link, paseoServer } from "@/paseo/bridge.server";
import { enginesRead, enginesSet } from "@/paseo/engines.server";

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
      { provider: "off", status: "ready", enabled: false, models: [] },
      { provider: "codex", status: "ready", enabled: true, models: [{ id: "gpt" }] },
    ],
  },
};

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
        host: hostOf({ backend: disk }),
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
        { id: "work", out: true, why: "weekly full", back: "2999-01-01T00:00:00Z" },
        { id: "home", out: false, room: null },
        { id: "gone", out: true, why: "sign in again" },
      ],
    },
  });
});

test("no file: the values mission uses, and no rolling", async () => {
  expect(await read(null)).toEqual({
    kind: "read",
    lead: { provider: "claude", model: "claude-opus-5-5" },
    mode: "auto",
    thinking: "high",
    ctxMax: 400000,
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
    expect(lacks).toEqual({ kind: "refused", why: "codex has no model opus: a lead that rolls there could not start" });
  } finally {
    await close();
  }
});

test("a file that is there but does not read, or a write that fails, is never called saved", async () => {
  const { scope, file, close } = await server(JSON.stringify({ projects: { app: "~/app" } }));

  try {
    chmodSync(file, 0o000);
    const unread = await scope.run(enginesSet, { input: change });
    expect(unread).toMatchObject({ kind: "refused" });
    chmodSync(file, 0o600);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ projects: { app: "~/app" } });

    chmodSync(dirname(file), 0o500);
    const unwritten = await scope.run(enginesSet, { input: change });
    chmodSync(dirname(file), 0o700);
    expect(unwritten).toEqual({ kind: "refused", why: `Could not write ${file}` });
  } finally {
    chmodSync(dirname(file), 0o700);
    await close();
  }
});
