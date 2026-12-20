import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { missionPage } from "@/board/page.server";
import { enginesRead } from "@/paseo/engines.server";

// Engines > Defaults: the mission config file, read as `mission` reads it, with its defaults for a key it leaves out.

async function read(config: string | null) {
  const root = mkdtempSync(`${tmpdir()}/engines-`);
  if (config !== null) writeFileSync(`${root}/config.json`, config);

  const page = missionPage({
    env: { HOME: root, MISSION_CONFIG: `${root}/config.json` },
    ledgers: `${root}/ledgers`,
    host: hostOf({ backend: disk }),
  });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), page],
  }).ready;
  try {
    return await scope.run(enginesRead, { input: {} });
  } finally {
    await scope.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test("the lead, mode, thinking, window and rolling of the config file", async () => {
  const got = await read(
    JSON.stringify({
      lead: "work/opus",
      mode: "plan",
      thinking: "max",
      ctxMax: 200000,
      rotation: { accounts: ["work", "", "home"], switchAt: 90 },
    }),
  );

  expect(got).toEqual({
    kind: "read",
    lead: { provider: "work", model: "opus" },
    mode: "plan",
    thinking: "max",
    ctxMax: 200000,
    rotation: { accounts: ["work", "home"], switchAt: 90 },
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

test("a file that is no JSON object fails, so nothing reads a wrong default", async () => {
  expect(await read("[1, 2]")).toEqual({
    kind: "failed",
    error: "The mission config file is no JSON object.",
  });
});
