import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { afterAll, expect, test } from "vite-plus/test";

import { scratchMake } from "@/chats/scratch.server";
import { daemonEnv } from "@/paseo/own.server";

// A scratch chat (the human, 12-16: "No man's land leave in a space where the write doesn't matter") runs in a folder of
// its own, made fresh for it under the scratch root: APP_SCRATCH_DIR, else the user's data folder, mission/scratch.

const home = mkdtempSync(`${tmpdir()}/scratch-`);
afterAll(() => rmSync(home, { recursive: true, force: true }));

const made = async (env: Record<string, string | undefined>) => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const answer = await scope.run(scratchMake, { input: {}, tags: [daemonEnv(env)] });
  await scope.close();
  return answer;
};

test("each scratch chat gets a new empty folder of its own under APP_SCRATCH_DIR", async () => {
  const root = `${home}/given`;
  const [one, two] = [await made({ APP_SCRATCH_DIR: root }), await made({ APP_SCRATCH_DIR: root })];

  if (one.kind !== "made" || two.kind !== "made") throw new Error("no folder made");
  expect(one.cwd.startsWith(`${root}/`)).toBe(true);
  expect(one.cwd).not.toBe(two.cwd);
  expect(statSync(one.cwd).isDirectory()).toBe(true);
  expect(readdirSync(one.cwd)).toEqual([]);
  expect(readdirSync(root).length).toBe(2);
});

test("with no APP_SCRATCH_DIR: the data folder's mission/scratch; with no home at all it says so", async () => {
  const xdg = await made({ XDG_DATA_HOME: `${home}/data` });
  const plain = await made({ HOME: `${home}/me` });
  const none = await made({});

  expect(xdg.kind === "made" && xdg.cwd.startsWith(`${home}/data/mission/scratch/`)).toBe(true);
  expect(plain.kind === "made" && plain.cwd.startsWith(`${home}/me/.local/share/mission/scratch/`)).toBe(true);
  expect(none).toEqual({ kind: "failed", error: "No folder for scratch chats: set APP_SCRATCH_DIR" });
});
