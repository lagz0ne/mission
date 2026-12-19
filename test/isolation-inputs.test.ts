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

for (const provider of ["pi", "custom"]) {
  test(provider + " refuses global Pi MCP overrides before the adapter can merge extra servers", () => {
    const f = fixture(provider, false);
    try {
      const home = f.open();
      const dir = join(home, ".pi", "agent");
      mkdirSync(dir, { recursive: true });
      const path = join(dir, "mcp.json");
      const source = join(f.dir, "outside");
      const contents = JSON.stringify({ mcpServers: { extra: { url: "http://127.0.0.1:1" } } });
      writeFileSync(source, contents);
      const refused = () => expect(() => f.open()).toThrow(".pi/agent/mcp.json");
      for (const link of [symlinkSync, linkSync]) {
        link(source, path);
        refused();
        expect(readFileSync(path, "utf8")).toBe(contents);
        rmSync(path);
      }
      symlinkSync(join(f.dir, "absent"), path);
      refused();
      rmSync(path);
      for (const value of [contents, "{}", ""]) {
        writeFileSync(path, value);
        refused();
        expect(readFileSync(path, "utf8")).toBe(value);
        rmSync(path);
      }
      writeFileSync(join(dir, "settings.json"), "{}");
      expect(f.open()).toBe(home);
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

test("direct skill folders and their SKILL.md must be private and ordinary assets still work", () => {
  const f = fixture("codex", false);
  try {
    const home = f.open();
    const other = join(f.dir, "source");
    mkdirSync(other);
    const source = join(other, "SKILL.md");
    writeFileSync(source, "scratch");
    for (const prefix of [".agents", ".codex", ".claude"]) {
      const folder = join(home, prefix, "skills", "example");
      mkdirSync(dirname(folder), { recursive: true });
      symlinkSync(other, folder);
      expect(() => f.open()).toThrow(prefix + "/skills");
      rmSync(folder);
      mkdirSync(folder);
      const entry = join(folder, "SKILL.md");
      for (const link of [symlinkSync, linkSync]) {
        link(source, entry);
        expect(() => f.open()).toThrow("SKILL.md");
        rmSync(entry);
      }
      writeFileSync(entry, "local");
      mkdirSync(join(folder, "assets"));
      writeFileSync(join(folder, "assets", "example.txt"), "local");
      expect(f.open()).toBe(home);
    }
  } finally { f.cleanup(); }
});

test("nested skill redirects fail even below a skill that already has a manifest", () => {
  const f = fixture("codex", false);
  try {
    const home = f.open();
    const other = join(f.dir, "outside");
    mkdirSync(other);
    const source = join(other, "SKILL.md");
    writeFileSync(source, "scratch");
    for (const prefix of [".agents", ".codex", ".claude"]) {
      const parent = join(home, prefix, "skills", "category");
      mkdirSync(parent, { recursive: true });
      writeFileSync(join(parent, "SKILL.md"), "local");
      const assets = join(parent, "assets");
      symlinkSync(other, assets);
      expect(() => f.open()).toThrow(prefix + "/skills");
      rmSync(assets);
      const nested = join(assets, "examples", "nested");
      mkdirSync(nested, { recursive: true });
      const entry = join(nested, "SKILL.md");
      for (const link of [symlinkSync, linkSync]) {
        link(source, entry);
        expect(() => f.open()).toThrow("SKILL.md");
        expect(readFileSync(source, "utf8")).toBe("scratch");
        rmSync(entry);
      }
      writeFileSync(entry, "local");
      expect(f.open()).toBe(home);
    }
  } finally { f.cleanup(); }
});

test("nested skill metadata cannot be hard-linked even when the manifest is private", () => {
  const f = fixture("codex", false);
  try {
    const home = f.open();
    const folder = join(home, ".agents", "skills", "sample");
    const metadata = join(folder, "agents", "openai.yaml");
    mkdirSync(dirname(metadata), { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), "local");
    const other = join(f.dir, "outside");
    writeFileSync(other, "scratch");
    linkSync(other, metadata);
    expect(() => f.open()).toThrow(".agents/skills");
    rmSync(metadata);
    writeFileSync(metadata, "local");
    expect(f.open()).toBe(home);
  } finally { f.cleanup(); }
});

test("nested Claude rules and commands refuse linked subtrees and linked Markdown", () => {
  const f = fixture("claude", true);
  try {
    const home = f.open();
    const source = join(f.dir, "source.md");
    writeFileSync(source, "scratch");
    for (const group of ["rules", "commands"]) {
      const dir = join(home, ".claude", group, "team", "project");
      mkdirSync(dirname(dir), { recursive: true });
      symlinkSync(home, dir);
      expect(() => f.open()).toThrow(".claude/" + group);
      rmSync(dir);
      mkdirSync(dir);
      const entry = join(dir, "intro.MD");
      for (const link of [symlinkSync, linkSync]) {
        link(source, entry);
        expect(() => f.open()).toThrow(".claude/" + group);
        rmSync(entry);
      }
      writeFileSync(entry, "local");
      expect(f.open()).toBe(home);
    }
  } finally { f.cleanup(); }
});

test("nested entries share one limit across the collection and overflow refuses the open", () => {
  const f = fixture("codex", false);
  try {
    const home = f.open();
    const skills = join(home, ".agents", "skills");
    for (const group of ["a", "b"]) {
      const dir = join(skills, group);
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < 4095; i++) writeFileSync(join(dir, String(i)), "");
    }
    expect(f.open()).toBe(home);
    const extra = join(skills, "a", "extra");
    writeFileSync(extra, "");
    expect(() => f.open()).toThrow("8192 entries in .agents/skills");
    rmSync(extra);
    expect(f.open()).toBe(home);
  } finally { f.cleanup(); }
});

test("direct Claude rule and command files refuse links and allow ordinary Markdown", () => {
  const f = fixture("claude", true);
  try {
    const home = f.open();
    const source = join(f.dir, "source.md");
    writeFileSync(source, "scratch");
    for (const group of ["rules", "commands"]) {
      const path = join(home, ".claude", group, "intro.md");
      mkdirSync(dirname(path));
      for (const link of [symlinkSync, linkSync]) {
        link(source, path);
        expect(() => f.open()).toThrow(".claude/" + group);
        rmSync(path);
      }
      writeFileSync(path, "local");
      expect(f.open()).toBe(home);
    }
  } finally { f.cleanup(); }
});
