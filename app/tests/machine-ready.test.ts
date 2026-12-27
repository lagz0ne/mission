import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { fillRows, noFill } from "@repo/shared/fill.ts";
import { chatRow, hooksRow, needRows, needsOf } from "@repo/shared/ready.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { missionPage } from "@/board/page.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import { readyRead } from "@/paseo/machine-ready.server";

import { fakeLink } from "./browser/paseo-side";

const input = { project: "journal", host: "loft" };

const row = {
  project: "journal",
  machine: "loft",
  kind: "git",
  name: "fetch",
  state: "unknown",
  says: "Origin gave no answer in 20 s.",
  at: "2026-12-27T12:00:00Z",
};

const missing = {
  ...row,
  kind: "secret",
  name: "INK",
  state: "missing",
  says: "The secret INK is not there.",
};

const lines = (code: number, ...rows: object[]) =>
  "cat <<'ROWS'\n" + rows.map((r) => JSON.stringify(r)).join("\n") + "\nROWS\nexit " + code;

async function run(script: string, choice = input) {
  const root = mkdtempSync(tmpdir() + "/ready-");
  const bin = root + "/fake mission";
  const env = {
    HOME: root,
    APP_MISSION_BIN: bin,
    APP_FAR_DOER: "1",
    MISSION_CONFIG: root + "/projects",
  };

  writeFileSync(env.MISSION_CONFIG, JSON.stringify({ projects: { journal: root } }));
  writeFileSync(
    bin,
    '#!/bin/sh\n[ "$MISSION_TELEMETRY" = off ] && [ "$#" = 5 ] && [ "$*" = "ready journal --host ' +
      (choice.host || "here") +
      ' --json" ] || exit 8\n' +
      script,
    { mode: 0o700 },
  );

  const fake = fakeLink([], false, {
    hosts: async () => ({
      hosts: [
        { serverId: "loft", status: "online" },
        { serverId: "away", status: "offline" },
      ],
    }),
  });
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({ url: "ws://test/ws", env }),
      missionPage({ env, ledgers: root, host: hostOf({ backend: disk }) }),
    ],
    presets: [preset(link, async () => fake.link)],
  }).ready;
  try {
    return await scope.run(readyRead, { input: choice });
  } finally {
    await scope.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test("ready reads all three exits, puts missing first and asks here for home", async () => {
  expect(await run(lines(0, { ...row, state: "ready" }))).toEqual([]);
  expect(
    await run(
      lines(1, row, missing, { ...missing, name: "BLUE", says: "The secret BLUE is not there." }),
    ),
  ).toEqual([missing.says, "The secret BLUE is not there.", row.says]);
  expect(await run(lines(2, { ...row, machine: "here" }), { ...input, host: "" })).toEqual([
    row.says,
  ]);
});

test("the command’s chat, hooks and exact version rows leave only the wrong version on screen", async () => {
  const asks = needsOf(JSON.stringify({ tools: { bun: "=1.5" } }));
  const tool = { kind: "tool" as const, name: "bun", state: "there", says: "1.6.0" };
  const rows = [
    chatRow([{ id: "chat", good: false, why: "no sign-in" }]),
    hooksRow({ host: input.host, accounts: ["lead"], dirs: {}, code: null, out: null }),
    ...needRows(asks, [tool], []),
  ].map((one) => ({ ...row, ...one }));
  expect(await run(lines(1, ...rows))).toEqual(["bun 1.5 is needed, 1.6.0 is there."]);
});

test("service keys and the machine assignment keep the command’s other rows readable", async () => {
  const needs = needsOf(JSON.stringify({ keys: ["api.example.test"] }));
  const key = needRows(needs, [], []).map((one) => ({ ...row, ...one }));
  expect(await run(lines(1, ...key, missing))).toEqual([missing.says]);

  const refused = fillRows({ ...input, needs, said: noFill("See /private/place.") });
  expect(await run(lines(2, ...refused.map((one) => ({ ...row, ...one }))))).toEqual([
    "Mission couldn’t confirm this server is assigned to the project.",
  ]);
  const pending = fillRows({ ...input, needs, said: { ...noFill(""), ours: true } });
  expect(await run(lines(2, ...pending.map((one) => ({ ...row, ...one }))))).toEqual([
    "Not known: key api.example.test.",
  ]);
});

test("only a safe name leaves the server for private details", async () => {
  const rows = [
    "Ask a@example.invalid.",
    "Look in /private/place.",
    "INK=private",
    "The value is lavender.",
    "The sign-in works.",
  ].map((says) => ({ ...missing, says }));
  expect(
    await run(
      lines(1, ...rows, {
        ...row,
        says: "Origin cannot be read: private",
        name: "name@example.invalid",
      }),
    ),
  ).toEqual([...rows.map(() => "The secret INK is not there."), "Not known: git."]);
});

test("sign-in and version sentences stay plain, diagnostics stay on the server", async () => {
  const github = {
    ...missing,
    kind: "signin",
    name: "github",
    says: "Not signed in: gh has no sign-in.",
  };
  const tool = {
    ...missing,
    kind: "tool",
    name: "bun",
    says: "bun 1.5 is needed, it is not there.",
  };
  const mail = { ...row, says: "Ask someone@example.invalid." };
  const path = { ...row, says: "See /private/place." };

  expect(
    await run(lines(1, mail, github, path, tool, { ...github, says: "This login works." })),
  ).toEqual([
    github.says,
    tool.says,
    "The signin github is not there.",
    "Not known: git fetch.",
    "Not known: git fetch.",
  ]);
});

test("private lines keep the state even when the name must go", async () => {
  const unsafe = { ...missing, says: "Look in /private/place." };
  const tool = { ...unsafe, kind: "tool", name: "/private/place" };
  expect(
    await run(
      lines(1, { ...unsafe, state: "unknown" }, tool, { ...tool, state: "unknown" }, unsafe),
    ),
  ).toEqual([
    "A tool is missing.",
    "The secret INK is not there.",
    "Not known: secret INK.",
    "Not known: tool.",
  ]);
});

test("an old command is silent, missing or broken answers are distinct", async () => {
  expect(await run('echo "mission: usage: mission list" >&2; exit 1')).toBe("unsupported");
  for (const text of [
    "exit 2",
    "kill -TERM $$",
    "echo '{bad'",
    lines(0, row),
    lines(2, { ...row, machine: "other" }),
  ]) {
    expect(await run(text)).toBe("unanswered");
  }
});

test("only listed projects and online servers can reach ready", async () => {
  for (const choice of [
    { ...input, project: "else" },
    { ...input, host: "away" },
    { ...input, host: "all" },
    { ...input, host: "--json" },
  ]) {
    expect(await run('echo "mission: usage: mission list" >&2; exit 1', choice)).toBe("unanswered");
  }
});

test("ready gate hides token prefixes and long unbroken names even in a safe sentence", async () => {
  const names = [
    "sk_live_ink",
    "sk_test_ink",
    "pk_ink",
    "rk_ink",
    "xoxb-ink",
    "AKIAink",
    "ASIAink",
    "glpat-ink",
    "npm_ink",
    "abcdefghijklmnopqrstuvwxyz",
    "ABC123456789012345678901_suffix",
  ];
  const items = names.map((name) => ({
    ...missing,
    name,
    says: "The secret " + name + " is not there.",
  }));
  expect(await run(lines(1, ...items))).toEqual(items.map(() => "A secret is missing."));
});
