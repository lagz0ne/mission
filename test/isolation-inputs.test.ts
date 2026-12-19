import { expect, test } from "bun:test";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isolatedOpen } from "../server/isolated.ts";

function fixture(provider: string, claude: boolean) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "isolated-inputs-"));
  const root = join(dir, "private");
  const open = () => isolatedOpen({ agentId: "lead", provider, cwd: dir } as Parameters<typeof isolatedOpen>[0],
    root, undefined, claude).env!.HOME!;
  return { dir, open, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

for (const [provider, files] of [
  ["codex", [".codex/AGENTS.md", ".codex/AGENTS.override.md", ".codex/config.toml"]],
  ["custom", [".claude/settings.json"]],
  ["cedar", [".claude/CLAUDE.md", ".claude/CLAUDE.local.md", ".claude/settings.json",
    ".claude/settings.local.json", ".claude.json", ".claude/.claude.json"]],
] as const) {
  test(provider + " refuses redirected personal inputs even when their content would pass", () => {
    const f = fixture(provider, provider === "cedar");
    try {
      const home = f.open();
      const other = join(f.dir, "outside");
      for (const file of files) {
        const path = join(home, file);
        // Include valid parent exclusions so reading the linked settings cannot hide a missed link.
        const value = provider === "cedar" && file === ".claude/settings.json" ? readFileSync(path, "utf8") : "{}\n";
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        rmSync(path, { force: true });
        writeFileSync(other, value);
        for (const link of [symlinkSync, linkSync]) {
          link(other, path);
          expect(() => f.open()).toThrow("private regular file for " + file);
          expect(readFileSync(other, "utf8")).toBe(value);
          rmSync(path);
        }
        writeFileSync(path, value);
        expect(f.open()).toBe(home);
        expect(readFileSync(path, "utf8")).toBe(value);
      }
    } finally { f.cleanup(); }
  });
}

test("a dangling link or a directory cannot stand in for an optional configuration file", () => {
  const f = fixture("custom", false);
  try {
    const path = join(f.open(), ".codex", "config.toml");
    symlinkSync(join(f.dir, "missing"), path);
    expect(() => f.open()).toThrow("config.toml");
    rmSync(path);
    mkdirSync(path);
    expect(() => f.open()).toThrow("config.toml");
  } finally { f.cleanup(); }
});

test("an isolated lead refuses links at the root of each skill, rule and command folder on reopen", () => {
  const f = fixture("custom", false);
  try {
    const home = f.open();
    for (const name of [".agents/skills", ".codex/skills", ".claude/skills", ".claude/rules", ".claude/commands"]) {
      const folder = join(home, name);
      mkdirSync(dirname(folder), { recursive: true, mode: 0o700 });
      symlinkSync(f.dir, folder);
      expect(() => f.open()).toThrow(name + " requires a real directory");
      rmSync(folder);
      mkdirSync(folder);
      expect(f.open()).toBe(home);
    }
  } finally { f.cleanup(); }
});
