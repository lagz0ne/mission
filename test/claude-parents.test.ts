import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedOpen } from "../server/isolated.ts";

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "claude-parents-")));
  const parent = join(root, "[team] work", "group");
  const cwd = join(parent, "checkout");
  mkdirSync(cwd, { recursive: true });
  const open = (dir = cwd) => isolatedOpen({
    agentId: "test-lead", provider: "claude", cwd: dir,
  } as Parameters<typeof isolatedOpen>[0], join(root, "private"));
  const file = join(open().env!.CLAUDE_CONFIG_DIR!, "settings.json");
  return { root, parent, cwd, file, open, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("Claude excludes rules above the real checkout, including nested rules and glob characters", () => {
  const f = fixture();
  try {
    const patterns: string[] = JSON.parse(readFileSync(f.file, "utf8")).claudeMdExcludes;
    const matches = (p: string) => patterns.some(pattern => new Bun.Glob(pattern).match(p));
    for (const file of ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", ".claude/rules/a.md", ".claude/rules/deep/a.md"]) {
      expect(matches(join(f.parent, file))).toBe(true);
      expect(matches(join(f.root, file))).toBe(true);
      expect(matches(join(f.cwd, file))).toBe(false);
    }
    expect(statSync(f.file).mode & 0o077).toBe(0);
    const alias = join(f.root, "link");
    symlinkSync(f.cwd, alias);
    expect(() => f.open(alias)).not.toThrow();
  } finally { f.cleanup(); }
});

test("a reopen preserves private state and refuses mismatched or redirected settings", () => {
  const f = fixture();
  try {
    const saved = JSON.stringify({ ...JSON.parse(readFileSync(f.file, "utf8")), language: "English" });
    writeFileSync(f.file, saved);
    f.open();
    expect(readFileSync(f.file, "utf8")).toBe(saved);
    expect(() => f.open(f.root)).toThrow("do not match");
    writeFileSync(f.file, "{}");
    expect(() => f.open()).toThrow("do not match");
    expect(readFileSync(f.file, "utf8")).toBe("{}");
    const other = join(f.root, "other");
    writeFileSync(other, saved);
    rmSync(f.file);
    symlinkSync(other, f.file);
    expect(() => f.open()).toThrow("private regular file for .claude/settings.json");
    expect(readFileSync(other, "utf8")).toBe(saved);
  } finally { f.cleanup(); }
});
