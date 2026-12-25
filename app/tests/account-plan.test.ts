import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { picksOf, planWords, wordOf } from "@/paseo/account-plan";
import type { RetireRow } from "@/paseo/account-retire";

// Accounts > Remove: what each piece of work says and whether it moves or is archived. Every name is made up.

const now = Date.parse("2026-12-25T12:00:00.000Z");
const seen = { retired: ["web/old"], now };

const row = (id: string, more: Partial<RetireRow> = {}): RetireRow => ({
  id,
  name: id,
  lead: false,
  on: "max",
  onName: "Max",
  running: false,
  state: "rest",
  at: "2026-12-22T12:00:00.000Z",
  missions: [],
  under: [],
  heartbeat: false,
  server: "home",
  serverName: "Loft",
  pick: "move",
  only: false,
  to: "",
  ...more,
});

const lead = (key: string) => [{ role: "lead" as const, key }];

async function plan(rows: RetireRow[]) {
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  try {
    const picked = await live.run(picksOf, { input: { rows, seen } });
    const said: string[] = [];
    for (const one of picked) {
      const word = await live.run(wordOf, { input: { row: one, seen } });
      said.push([one.id, one.only ? "only " + one.pick : one.pick, word].join(" | "));
    }
    return { said, button: await live.run(planWords, { input: { rows: picked, end: "remove" } }) };
  } finally {
    await live.close();
  }
}

test("what is alive moves, the rest is archived, each with its state in plain words", async () => {
  const { said, button } = await plan([
    row("works", { state: "works", missions: lead("web/old") }),
    row("asks", { state: "asks" }),
    row("lead", { missions: lead("web/fix") }),
    row("doer", { state: "closed", missions: [{ role: "doer", key: "web/fix" }] }),
    row("mother", { missions: [{ role: "started", key: "web/fix" }] }),
    row("today", { at: "2026-12-24T13:00:00.000Z" }),
    row("minutes", { at: "2026-12-25T11:18:00.000Z" }),
    row("unknown", { at: "" }),
    row("rest"),
    row("closed", { state: "closed", at: "2026-12-20T12:00:00.000Z" }),
    row("retired", { missions: lead("web/old"), at: "2026-12-25T11:00:00.000Z" }),
    row("beat", { heartbeat: true, at: "2026-12-25T11:58:00.000Z" }),
  ]);

  expect(said).toEqual([
    "works | only move | Working now",
    "asks | only move | Waits for you",
    "lead | move | Lead of web/fix",
    "doer | move | Doer of web/fix",
    "mother | move | Started web/fix",
    "today | move | At rest · 23 h",
    "minutes | move | At rest · 42 min",
    "unknown | move | At rest",
    "rest | archive | At rest · 3 d",
    "closed | archive | Closed · 5 d",
    "retired | archive | Mission retired",
    "beat | archive | At rest · 2 min",
  ]);
  expect(button).toBe("Move 8, archive 4 and remove");
});

test("the human's pick wins, but a chat stays with the ones it started: an archive takes those too", async () => {
  const { said, button } = await plan([
    row("today", { at: "2026-12-25T11:00:00.000Z", want: "archive" }),
    row("old", { want: "move" }),
    row("asks", { state: "asks", want: "archive" }),
    row("mother", { under: ["old"], want: "archive" }),
  ]);

  expect(said.map((one) => one.split(" | ").slice(0, 2).join(" "))).toEqual([
    "today archive",
    "old move",
    "asks only move",
    "mother only move",
  ]);
  expect(button).toBe("Move 3, archive 1 and remove");
  expect((await plan([])).button).toBe("Remove");
  expect((await plan([row("old")])).button).toBe("Archive 1 and remove");
});
