import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { missionPage } from "@/board/page.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import { enginesRead } from "@/paseo/engines.server";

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

async function read(config: string | null) {
  const root = mkdtempSync(`${tmpdir()}/engines-`);
  if (config !== null) writeFileSync(`${root}/config.json`, config);

  const fake = fakeLink([], false, {
    call: async (method) => (method === "listProviderUsage" ? usage : null),
  });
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
  try {
    return await scope.run(enginesRead, { input: {} });
  } finally {
    await scope.close();
    rmSync(root, { recursive: true, force: true });
  }
}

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
