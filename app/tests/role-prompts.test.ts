import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { type Cli, missionLife } from "@/board/lifecycle.server";

// The role prompts reader runs `mission rules --roles --json` through the app's command runner; here a stand-in
// prints a short made-up answer of the real shape, or one of its failures.

const fake = new URL("./fixtures/fake-rules.ts", import.meta.url).pathname;

async function open(mode: string, more: Partial<Cli> = {}) {
  const env = { ...process.env, FAKE_RULES: mode, PASEO_AGENT_ID: "a1", ...more.env };
  const life = missionLife({
    env,
    host: hostOf({ backend: disk }),
    cli: {
      argv: [process.execPath, fake],
      itemSeconds: 20,
      capSeconds: 60,
      ...more,
      env,
    },
  });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), life],
  }).ready;
  return { scope, read: () => scope.run(life.prompts, { input: {} }) };
}

test("a good role-prompts answer is read whole with every role in its shape", async () => {
  const { scope, read } = await open("good");
  try {
    expect(await read()).toEqual({
      kind: "read",
      command: "a5b6b6e765c230fcc669c3169ee58387e2dc4c4f",
      roles: [
        { role: "manager", given: "system", text: "Manager prompt.\nSecond line.\n" },
        { role: "lead", given: "system", text: "Lead prompt." },
        { role: "doer", given: "first-message", text: "Doer prompt." },
        { role: "reviewer", given: "first-message", text: "Reviewer prompt." },
      ],
    });
  } finally {
    await scope.close();
  }
});

for (const mode of ["exit1", "unknown"]) {
  test("a command that fails or does not know the flag reads as old (" + mode + ")", async () => {
    const { scope, read } = await open(mode);
    try {
      expect(await read()).toEqual({ kind: "old" });
    } finally {
      await scope.close();
    }
  });
}

test("another exit 1 from a command that knows the flag is a plain failure", async () => {
  const { scope, read } = await open("busy");
  try {
    expect(await read()).toEqual({ kind: "failed" });
  } finally {
    await scope.close();
  }
});

for (const mode of ["wrong-version", "wrong-shape", "not-json"]) {
  test("another version or shape is a plain failure (" + mode + ")", async () => {
    const { scope, read } = await open(mode);
    try {
      expect(await read()).toEqual({ kind: "failed" });
    } finally {
      await scope.close();
    }
  });
}

test("a command that says nothing for the item time is stopped as a failure", async () => {
  const { scope, read } = await open("slow", { itemSeconds: 0.4, capSeconds: 5 });
  try {
    expect(await read()).toEqual({ kind: "failed" });
  } finally {
    await scope.close();
  }
});
