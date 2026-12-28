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
  return { scope, life, read: () => scope.run(life.prompts, { input: {} }) };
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

const unit = "Việt Nam — dòng thử: 0123456789.\n";

const realRoles = [
  { role: "manager", given: "system", text: unit.repeat(110) },
  { role: "lead", given: "system", text: unit.repeat(400) + "Đ".repeat(100) + "\n" },
  { role: "doer", given: "first-message", text: unit.repeat(70) },
  { role: "reviewer", given: "first-message", text: unit.repeat(45) + "\n" },
];

test("a real-size role-prompts answer comes back exact", async () => {
  const { scope, read } = await open("real-size");
  try {
    const got = await read();
    expect(got).toEqual({
      kind: "read",
      command: "a5b6b6e765c230fcc669c3169ee58387e2dc4c4f",
      roles: realRoles,
    });
    if (got.kind === "read") {
      const total = got.roles.reduce((sum, one) => sum + one.text.length, 0);
      expect(total).toBeGreaterThan(20_000);
      expect(got.roles[1]?.text.length ?? 0).toBeGreaterThan(12_000);
      expect(got.roles[1]?.text.endsWith("\n")).toBe(true);
    }
  } finally {
    await scope.close();
  }
});

test("an answer over the prompts limit is failed, never a cut text", async () => {
  const { scope, read } = await open("too-big");
  try {
    expect(await read()).toEqual({ kind: "failed" });
  } finally {
    await scope.close();
  }
});

test("a normal command still keeps its last 4,000 signs", async () => {
  const { scope, life } = await open("long-output");
  try {
    const got = await scope.run(life.run, {
      input: { project: "mission", slug: "app", command: "start", goal: "" },
    });
    expect(got.kind).toBe("ran");
    if (got.kind === "ran") {
      expect(got.out.length).toBe(4000);
      expect(got.out).toBe("x".repeat(4000));
    }
  } finally {
    await scope.close();
  }
});

for (const mode of ["command-path", "empty-text"]) {
  test("a bad command or empty role text is failed without the bad value (" + mode + ")", async () => {
    const { scope, read } = await open(mode);
    try {
      const got = await read();
      expect(got).toEqual({ kind: "failed" });
      expect(JSON.stringify(got)).not.toContain("/tmp");
      expect(JSON.stringify(got)).not.toContain("mission/rules");
    } finally {
      await scope.close();
    }
  });
}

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
