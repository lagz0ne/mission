// The mark of the core must be the mark of the code on disk: the bin trusts it when it passes a command to the plugin.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { STAMP_FILE, stampOf, stampText } from "../scripts/stamp.ts";

test("server/stamp.ts is the mark of the core as it is now (if not: bun scripts/stamp.ts)", () => {
  expect(readFileSync(STAMP_FILE, "utf8")).toBe(stampText(stampOf()));
});
