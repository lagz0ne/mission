import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { afterAll, expect, test } from "vite-plus/test";

import { link, paseoServer } from "@/paseo/bridge.server";
import { daemonEnv } from "@/paseo/own.server";
import { osModule, profileAdd, profilesHome } from "@/paseo/profiles.server";

import { fakeLink } from "./browser/paseo-side";

// Settings adds a profile: a folder of its own in the system's place for an app's data, and a provider in Paseo's
// config built on Claude or Codex, with that folder as its CLI's home.

const root = mkdtempSync(`${tmpdir()}/profile-add-`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A config file of the test with these words. */
function configFile(name: string, words: object) {
  const file = `${root}/${name}.json`;
  writeFileSync(file, JSON.stringify(words));
  return file;
}

/** Where profiles keep their folders on this system, with this env. */
async function homeOn(platform: NodeJS.Platform, env: Record<string, string>) {
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS })],
    presets: [preset(osModule, async () => ({ platform: () => platform }))],
  }).ready;
  const home = await scope.run(profilesHome, {
    tags: [daemonEnv({ MISSION_CONFIG: `${root}/none.json`, ...env })],
  });
  await scope.close();
  return home;
}

/** A server with a fake daemon that answers each call by `answer`; each call kept as `<method> <args>`. */
async function server(answer: (method: string) => unknown) {
  const asked: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      asked.push(`${method} ${JSON.stringify(args)}`);
      return answer(method);
    },
  });

  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [
      preset(link, async () => fake.link),
      preset(osModule, async () => ({ platform: () => "linux" as const })),
    ],
  }).ready;

  const env = daemonEnv({
    HOME: root,
    MISSION_CONFIG: configFile("cfg", { profilesHome: "~/profiles" }),
  });
  const add = (label: string, base: "claude" | "codex") =>
    scope.run(profileAdd, { input: { label, base }, tags: [env] });
  return { asked, add, scope };
}

const config = { config: { providers: { "claude-work": { extends: "claude" } } } };

test("a profile's folder is where the system keeps an app's data, or where the config says", async () => {
  expect(await homeOn("linux", { HOME: "/h" })).toBe("/h/.local/share/mission/profiles");
  expect(await homeOn("linux", { HOME: "/h", XDG_DATA_HOME: "/x" })).toBe("/x/mission/profiles");
  expect(await homeOn("darwin", { HOME: "/h" })).toBe(
    "/h/Library/Application Support/Mission/profiles",
  );

  expect(await homeOn("win32", { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" })).toBe(
    "C:\\Users\\a\\AppData\\Local\\Mission\\profiles",
  );
  expect(await homeOn("win32", { USERPROFILE: "C:\\Users\\a" })).toBe(
    "C:\\Users\\a\\AppData\\Local\\Mission\\profiles",
  );

  const own = configFile("own", { profilesHome: "~/p" });
  expect(await homeOn("linux", { HOME: "/h", MISSION_CONFIG: own })).toBe("/h/p");
});

test("a profile added has its own folder, only its user's, and a provider whose CLI lives there", async () => {
  const { asked, add, scope } = await server((method) =>
    method === "getDaemonConfig" ? config : {},
  );

  const folder = `${root}/profiles/claude-work-2`;
  expect(await add("  Work 2! ", "claude")).toEqual({ kind: "added", id: "claude-work-2", folder });
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(asked).toEqual([
    "getDaemonConfig []",
    `patchDaemonConfig [{"providers":{"claude-work-2":{"extends":"claude","label":"Work 2!","env":{"CLAUDE_CONFIG_DIR":"${folder}"}}}}]`,
  ]);

  // Codex keeps its sign-in in CODEX_HOME
  const gpt = `${root}/profiles/codex-gpt`;
  expect(await add("GPT", "codex")).toEqual({ kind: "added", id: "codex-gpt", folder: gpt });
  expect(asked.at(-1)).toBe(
    `patchDaemonConfig [{"providers":{"codex-gpt":{"extends":"codex","label":"GPT","env":{"CODEX_HOME":"${gpt}"}}}}]`,
  );

  await scope.close();
});

test("a name with no letter, a profile there already, or a daemon that does not answer: not added, and why", async () => {
  const down = { now: false };
  const { asked, add, scope } = await server((method) => {
    if (down.now) throw new Error("Paseo is down");
    return method === "getDaemonConfig" ? config : {};
  });

  expect(await add(" !! ", "claude")).toEqual({
    kind: "refused",
    why: "A profile's name needs a letter or a digit.",
  });
  expect(asked).toEqual([]);

  expect(await add("Work", "claude")).toEqual({
    kind: "refused",
    why: "There is a profile claude-work already.",
  });
  expect(asked).toEqual(["getDaemonConfig []"]);

  down.now = true;
  expect(await add("Home", "claude")).toEqual({ kind: "failed", error: "Paseo is down" });

  await scope.close();
});
