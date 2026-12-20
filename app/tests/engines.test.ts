import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import type { AccountEntry } from "@/paseo/account-contract";
import { modelRows } from "@/paseo/engines";

const run = async (input: AccountEntry[]) => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  return scope.run(modelRows, { input });
};

const entry = (id: string, over: Partial<AccountEntry> = {}): AccountEntry => ({
  id,
  label: id,
  base: "claude",
  enabled: true,
  status: "ready",
  leads: [],
  shared: [],
  models: [],
  ...over,
});

test("one row for a model that several accounts serve, most accounts first", async () => {
  const rows = await run([
    entry("claude", { models: [{ id: "opus", label: "Opus" }, { id: "haiku" }], model: "opus" }),
    entry("work", { status: "loading", models: [{ id: "opus" }] }),
    entry("codex", { base: "codex", models: [{ id: "gpt" }] }),
    entry("off", { enabled: false, models: [{ id: "opus" }] }),
  ]);

  expect(rows.map((row) => [row.label, row.accounts.map((one) => one.id)])).toEqual([
    ["Opus", ["claude", "work"]],
    ["gpt", ["codex"]],
    ["haiku", ["claude"]],
  ]);
  expect(rows[0]?.accounts).toEqual([
    { id: "claude", label: "claude", ready: true, main: true },
    { id: "work", label: "work", ready: false, main: false },
  ]);
});

test("no accounts, no rows", async () => {
  expect(await run([])).toEqual([]);
});
