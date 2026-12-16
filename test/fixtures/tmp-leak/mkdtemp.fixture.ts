// Run by tmp-leak.test.ts as a test of its own: it leaves a temp dir behind, as many tests do, and says its temp dir.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("a test that leaves a temp dir", () => {
  console.log("TMPDIR=" + tmpdir());
  const d = mkdtempSync(join(tmpdir(), "leak-"));
  writeFileSync(join(d, "f"), "x");
  expect(spawnSync("sh", ["-c", 'mktemp -d "${TMPDIR:-/tmp}/leak-child-XXXXXX"']).status).toBe(0);
});
