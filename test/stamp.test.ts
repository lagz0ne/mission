// The mark of the core must be the mark of the code on disk: the bin trusts it when it passes a command to the plugin.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sharedOf, STAMP_FILE, stampOf, stampText } from "../scripts/stamp.ts";

test("server/stamp.ts is the mark of the core as it is now (if not: bun scripts/stamp.ts)", () => {
  expect(readFileSync(STAMP_FILE, "utf8")).toBe(stampText(stampOf()));
});

test("the mark covers each shared file that a core takes in, however the import is written", () => {
  const root = mkdtempSync(join(tmpdir(), "stamp-"));
  try {
    for (const d of ["server/core", "src/mission", "shared"]) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, "server/core/a.ts"), 'import { a } from "../../shared/a.ts";\nexport { b } from \'../../shared/b.ts\';\nimport \'../../shared/c.ts\';\n');
    writeFileSync(join(root, "src/mission/b.ts"), "export * from '../../shared/d.ts';\nconst e = await import('../../shared/e.ts');\nexport type { F } from \"../../shared/f.ts\";\n");
    for (const n of "abcdefgh") writeFileSync(join(root, "shared", n + ".ts"), n === "f" ? "export { g } from './g.ts';\n" : "");
    expect(sharedOf(root)).toEqual([..."abcdefg"].map((n) => `shared/${n}.ts`));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
