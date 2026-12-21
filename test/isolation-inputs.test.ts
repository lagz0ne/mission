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

test("home entries that add instructions, code, hooks or servers refuse the open whatever they hold", () => {
  const f = fixture("custom", false);
  try {
    const home = f.open();
    for (const path of [".pi/agent/AGENTS.md", ".pi/agent/CLAUDE.md", ".pi/agent/SYSTEM.md", ".pi/agent/APPEND_SYSTEM.md",
      ".pi/agent/extensions", ".pi/agent/skills", ".pi/agent/prompts", ".claude/agents",
      ".claude/output-styles", ".codex/prompts", ".codex/rules", ".codex/hooks.json", ".codex/plugins"]) {
      const full = join(home, path);
      mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
      for (const make of [() => writeFileSync(full, ""), () => mkdirSync(full), () => symlinkSync(join(f.dir, "absent"), full)]) {
        make();
        expect(() => f.open()).toThrow(path + " to be absent");
        rmSync(full, { recursive: true, force: true });
      }
    }
    expect(f.open()).toBe(home);
  } finally { f.cleanup(); }
});

test("links are refused before any settings file is read, Pi settings included", () => {
  const f = fixture("custom", false);
  try {
    const home = f.open();
    mkdirSync(join(home, ".pi", "agent"), { recursive: true, mode: 0o700 });
    const outside = join(f.dir, "outside.json");
    // Content that the key check would refuse: the link check must name the file first.
    for (const [path, body] of [[".pi/agent/settings.json", JSON.stringify({ extensions: ["/x.ts"] })], [".claude.json", JSON.stringify({ mcpServers: { x: {} } })]] as const) {
      writeFileSync(outside, body);
      for (const link of [symlinkSync, linkSync]) {
        link(outside, join(home, path));
        expect(() => f.open()).toThrow("private regular file for " + path);
        rmSync(join(home, path));
      }
    }
    expect(f.open()).toBe(home);
  } finally { f.cleanup(); }
});

test("Claude's own plugin store may stay; any other plugin entry refuses the open", () => {
  const f = fixture("custom", false);
  try {
    const home = f.open();
    const plugins = join(home, ".claude", "plugins");
    mkdirSync(join(plugins, "store"), { recursive: true, mode: 0o700 });
    writeFileSync(join(plugins, "store", "builtin.json"), "{}", { mode: 0o600 });
    expect(f.open()).toBe(home);
    for (const make of [() => writeFileSync(join(plugins, "installed_plugins.json"), "{}"), () => mkdirSync(join(plugins, "marketplaces")),
      () => mkdirSync(join(plugins, "store", "deep")), () => symlinkSync(join(f.dir, "x"), join(plugins, "store", "link.json"))]) {
      make();
      expect(() => f.open()).toThrow(".claude/plugins to hold only Claude's own store");
      for (const n of ["installed_plugins.json", "marketplaces", "store/deep", "store/link.json"]) rmSync(join(plugins, n), { recursive: true, force: true });
    }
    rmSync(plugins, { recursive: true });
    writeFileSync(plugins, "");
    expect(() => f.open()).toThrow(".claude/plugins");
  } finally { f.cleanup(); }
});

test("a private provider file that names its own servers, plugins, hooks or instructions refuses the open", () => {
  const f = fixture("custom", false);
  try {
    const home = f.open();
    const cases: [string, string, string][] = [
      [".claude.json", JSON.stringify({ mcpServers: { x: { command: "x" } } }), "mcpServers"],
      [".claude.json", JSON.stringify({ projects: { "/w": { mcpServers: { x: {} } } } }), "projects.*.mcpServers"],
      [".claude/.claude.json", JSON.stringify({ mcpServers: { x: {} } }), "mcpServers"],
      [".claude/settings.json", JSON.stringify({ enabledPlugins: { "p@m": true } }), "enabledPlugins"],
      [".claude/settings.json", JSON.stringify({ hooks: { Stop: [] } }), "hooks"],
      [".claude/settings.local.json", JSON.stringify({ enableAllProjectMcpServers: true }), "enableAllProjectMcpServers"],
      [".pi/agent/settings.json", JSON.stringify({ packages: ["npm:x"] }), "packages"],
      [".pi/agent/settings.json", JSON.stringify({ extensions: ["/x.ts"] }), "extensions"],
    ];
    for (const [path, body, key] of cases) {
      const full = join(home, path);
      mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
      writeFileSync(full, body, { mode: 0o600 });
      expect(() => f.open()).toThrow(key + " in " + path);
      expect(readFileSync(full, "utf8")).toBe(body);
      rmSync(full);
    }
    for (const line of ["[mcp_servers.x]\ncommand = \"x\"", "developer_instructions = \"x\"", "  model_instructions_file = \"/x\""]) {
      const full = join(home, ".codex/config.toml");
      writeFileSync(full, "model = \"m\"\n" + line + "\n", { mode: 0o600 });
      expect(() => f.open()).toThrow(".codex/config.toml with MCP servers");
      rmSync(full);
    }
    // What providers write for themselves still opens: empty keys, unrelated settings, a model choice.
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: {}, projects: { "/w": { mcpServers: {}, allowedTools: [] } }, numStartups: 3 }), { mode: 0o600 });
    writeFileSync(join(home, ".pi/agent/settings.json"), JSON.stringify({ sessionDir: "s", packages: [] }), { mode: 0o600 });
    writeFileSync(join(home, ".codex/config.toml"), "model = \"m\"\n[projects.\"/w\"]\ntrust_level = \"trusted\"\n", { mode: 0o600 });
    writeFileSync(join(home, ".claude/settings.local.json"), "", { mode: 0o600 });
    expect(f.open()).toBe(home);
    // A file that does not parse is refused; a byte order mark does not hide a key.
    writeFileSync(join(home, ".claude/settings.local.json"), "not json", { mode: 0o600 });
    expect(() => f.open()).toThrow("cannot read .claude/settings.local.json");
    writeFileSync(join(home, ".claude/settings.local.json"), String.fromCharCode(0xfeff) + JSON.stringify({ hooks: { Stop: [{}] } }), { mode: 0o600 });
    expect(() => f.open()).toThrow("hooks in .claude/settings.local.json");
    rmSync(join(home, ".claude/settings.local.json"));
    for (const [path, body, key] of [
      [".claude/settings.json", JSON.stringify({ apiKeyHelper: "/bin/x" }), "apiKeyHelper"],
      [".claude/settings.json", JSON.stringify({ statusLine: { type: "command", command: "x" } }), "statusLine"],
      [".claude.json", JSON.stringify({ projects: { "/w": { enabledMcpjsonServers: ["x"] } } }), "projects.*.enabledMcpjsonServers"],
    ] as const) {
      writeFileSync(join(home, path), body, { mode: 0o600 });
      expect(() => f.open()).toThrow(key + " in " + path);
      rmSync(join(home, path));
    }
    for (const line of ['["mcp_servers".x]', 'mcp_servers.x.command = "y"', "mcp_servers = { x = {} }", '"developer_instructions" = "y"', 'notify = ["x"]', "'notify' = [\"x\"]", "[hooks]", 'hooks.SessionStart = [{ hooks = [] }]', '"hooks" = {}', '[[hooks.SessionStart]]', '[ [ "hooks".SessionStart ] ]', 'profiles.default = { model = "#", developer_instructions = "x" }', 'profiles.default = { notify = ["x"] }', 'p = { model = "m", hooks = {} }', 'profiles.default.notify = ["x"]', '[profiles.default.hooks]', '[ profiles . "default" . hooks . x ]']) {
      writeFileSync(join(home, ".codex/config.toml"), line + "\n", { mode: 0o600 });
      expect(() => f.open()).toThrow(".codex/config.toml with MCP servers");
    }
    writeFileSync(join(home, ".codex/config.toml"), "# mcp_servers are granted by Mission\nmodel = \"m\"\n", { mode: 0o600 });
    expect(f.open()).toBe(home);
    // Blank lines, a long header and line separators are each read in one pass.
    for (const body of ["\n".repeat(1 << 20) + "model = \"m\"\n", "[" + " ".repeat(8 << 20) + "features]\n", "x = \"" + String.fromCharCode(0x2028).repeat(4 << 20) + "\"\n"]) {
      writeFileSync(join(home, ".codex/config.toml"), body, { mode: 0o600 });
      const t = Date.now();
      expect(f.open()).toBe(home);
      expect(Date.now() - t).toBeLessThan(5000);
    }
    writeFileSync(join(home, ".claude.json"), Buffer.alloc((16 << 20) + 1, 32), { mode: 0o600 });
    expect(() => f.open()).toThrow(".claude.json over 16 MiB");
  } finally { f.cleanup(); }
});

test("a Codex key written with a backslash escape refuses the open", () => {
  const f = fixture("custom", false);
  try {
    const home = f.open();
    // A quoted key with a backslash escape is refused in every key spot; a backslash in a value still opens.
    for (const line of ['"mcp\\u005fservers".x.command = "y"', '["mcp\\u005fservers".x]', '[[ "a]" . "mcp\\u005fservers" ]]', 'a = { "developer\\u005finstructions" = "y" }', '"no\\u0074ify" = ["x"]', 'model = "' + '\\t'.repeat(20000) + '"\n"no\\u0074ify" = ["x"]', '"a\\"b" . c = 1']) {
      writeFileSync(join(home, ".codex/config.toml"), "model = \"m\"\n" + line + "\n", { mode: 0o600 });
      expect(() => f.open(), line).toThrow(".codex/config.toml with MCP servers");
    }
    writeFileSync(join(home, ".codex/config.toml"), 'model = "m"\nx = ["C:\\\\w", "a\\tb"]\ny = "p\\\\q" # = c\n# "a\\u0062" = 1\n[projects.\'C:\\work\']\ntrust_level = "trusted"\n', { mode: 0o600 });
    expect(f.open()).toBe(home);
    // A long line of escaped quotes is read in one pass.
    writeFileSync(join(home, ".codex/config.toml"), 'x = "' + '\\"'.repeat(4 << 20) + '"\n', { mode: 0o600 });
    const t = Date.now();
    expect(f.open()).toBe(home);
    expect(Date.now() - t).toBeLessThan(5000);
  } finally { f.cleanup(); }
});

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
