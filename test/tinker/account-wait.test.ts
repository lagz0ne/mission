import { expect, test } from "bun:test";
import { capsule, createScope, operation } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { exits } from "@tinkered/cli/test";
import { accountWait } from "../../src/mission/account-wait.ts";

const readWait = operation({ label: "test.readWait", depends: { accountWait }, run: (d, { input }: { input: { raw: string | null; key: string } }) => d.accountWait.run({ input }) });
const probe = capsule({ label: "test.accountWait", exports: { readWait } });

test("only the waiting mission shows a reset, and only until it passes", async () => {
  const p = probe();
  const now = Date.parse("2026-12-17T10:00:00Z");
  const live = await createScope({ clock: makeTestClock({ now }), capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  try {
    const read = (raw: string | null) => live.run(p.readWait, { input: { raw, key: "p/m" } });
    expect(await read(null)).toBe("");
    expect(await read("{")).toBe("");
    expect(await read(JSON.stringify({ "p/other": now + 60000 }))).toBe("");
    expect(await read(JSON.stringify({ "p/m": now }))).toBe("");
    expect(await read(JSON.stringify({ "p/m": now + 60000 }))).toBe("All accounts are out. Waiting until 2026-12-17 10:01 UTC.");
    expect(await read(JSON.stringify({ "p/m": "unknown" }))).toContain("Reset time unknown");
  } finally { await live.close(); }
});
