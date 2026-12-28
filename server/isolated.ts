import type { PluginHookContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { BUILTIN_PROVIDER_IDS } from "@getpaseo/protocol/provider-manifest";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, opendirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { leadGuardScript } from "./core/guard.ts";
import { compactScript } from "./core/hooks.ts";

// Check configured paths from the top down, before mkdir can follow a link.
// The operator still controls the ancestors and the contents of root/bin.
function launchPath(path: string, kind: "root" | "command folder") {
  if (!isAbsolute(path) || path.includes(":") || path.split("/").includes("..")) {
    throw new Error(`Mission isolation ${kind} must be an absolute PATH entry without ':' or '..'`);
  }
  let dir = "/";
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    dir = join(dir, part);
    const entry = lstatSync(dir, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) throw new Error(`Mission isolation ${kind} needs a real directory at every level`);
  }
  if (dir === "/") throw new Error(`Mission isolation ${kind} cannot be /`);
  return dir;
}

// Never repair permissions or take ownership of existing provider state.
function checkDirectory(dir: string, kind: "root" | "command folder" | "bin" | "home" | "state", label: string = kind) {
  const entry = lstatSync(dir, { throwIfNoEntry: false });
  if (!entry && (kind === "state" || kind === "bin")) return;
  if (!entry?.isDirectory()) throw new Error(`Mission isolation ${label} requires a real directory`);
  if (entry.uid !== process.geteuid?.()) throw new Error(`Mission isolation ${label} requires the daemon as directory owner`);
  // A provider with umask 002 can legitimately create 0775 children inside a closed home.
  if (kind === "state") return entry;
  if (entry.mode & 0o022) throw new Error(`Mission isolation ${kind} is writable by group or others`);
  if (kind === "home" && (entry.mode & 0o077)) throw new Error("Mission isolation requires a private home");
}

// A private directory can still contain a link to the operator's instructions.
// lstat rejects symlinks without reading their targets. nlink catches hard links.
function privateInput(entry: Stats) {
  return entry.isFile() && entry.nlink === 1 && entry.uid === process.geteuid?.();
}

// Codex can discover another skill even below a folder with its own SKILL.md.
// Bound the synchronous open hook and refuse a tree we cannot check in full.
function checkCollection(home: string, path: string) {
  const root = join(home, path);
  if (!checkDirectory(root, "state", path)) return;
  const skills = path.endsWith("/skills");
  const pending = [root];
  let count = 0;
  while (pending.length) {
    const dir = pending.pop()!;
    const entries = opendirSync(dir);
    try {
      for (let item; (item = entries.readSync());) {
        if (++count > 8192) throw new Error("Mission isolation exceeds 8192 entries in " + path);
        const child = join(dir, item.name);
        const entry = lstatSync(child);
        const manifest = skills && dir !== root && item.name === "SKILL.md";
        if (!manifest && entry.isDirectory() && entry.uid === process.geteuid?.()) {
          pending.push(child);
        } else if (!privateInput(entry)) {
          const kind = manifest ? "SKILL.md" : "entry";
          throw new Error("Mission isolation requires a private " + kind + " in " + path);
        }
      }
    } finally { entries.closeSync(); }
  }
}

// Entries that refuse the open whatever their content (see checkInputs).
const ABSENT = [
  ".pi/agent/mcp.json", ".pi/agent/AGENTS.md", ".pi/agent/CLAUDE.md", ".pi/agent/SYSTEM.md", ".pi/agent/APPEND_SYSTEM.md",
  ".pi/agent/extensions", ".pi/agent/skills", ".pi/agent/prompts",
  ".claude/agents", ".claude/output-styles",
  ".codex/prompts", ".codex/rules", ".codex/hooks.json", ".codex/plugins",
];
// JSON files a provider writes for itself, and the keys that must stay empty.
// "projects.*.mcpServers" checks that key in every project entry.
const CLAUDE_SETTINGS = ["mcpServers", "enabledPlugins", "extraKnownMarketplaces", "hooks", "enableAllProjectMcpServers",
  "enabledMcpjsonServers", "apiKeyHelper", "statusLine", "disableAllHooks"];
const GRANTING: [string, string[]][] = [
  [".claude.json", ["mcpServers", "projects.*.mcpServers", "projects.*.enabledMcpjsonServers"]],
  [".claude/.claude.json", ["mcpServers", "projects.*.mcpServers", "projects.*.enabledMcpjsonServers"]],
  [".claude/settings.json", CLAUDE_SETTINGS],
  [".claude/settings.local.json", CLAUDE_SETTINGS],
  [".pi/agent/settings.json", ["packages", "extensions", "skills", "prompts"]],
];
// Codex config that adds servers, instructions or a program to run. Read line by line in one pass:
// no multiline anchor and no overlapping repeats, so no 16 MiB file can stall the open.
// A whole-line comment is skipped. Anything else is read whole, so a # inside a string hides nothing.
// A hooks key is refused under any table: a fake header in a multi-line string could hide a root one.
// A word in a path (a project folder named mcp_servers) is refused too: one plain rule, no parser.
// A quoted key with a backslash escape can spell any of the words (mcp\u005fservers): refuse a line
// with a backslash and then a quote before = or a dot (or ] in a table header).
const CODEX_WORD = /\b(?:mcp_servers|developer_instructions|experimental_instructions_file|model_instructions_file)\b/;
export function codexRefused(text: string): boolean {
  for (const raw of text.split("\n")) {
    const line = raw.trimStart();
    if (line.startsWith("#")) continue;
    // notify or hooks as one part of any key: at the line start, after a dot, {, a comma or [,
    // and before =, a dot or ]. That covers root, dotted, inline, header and profile spellings.
    if (CODEX_WORD.test(line) || /(?:^|[{,.\[])[ \t]*["']?(?:notify|hooks)["']?[ \t]*[=.\]]/.test(line)) return true;
    const at = line.indexOf("\\");
    if (at >= 0 && (line.startsWith("[") ? /"[ \t]*[=.\]]/ : /"[ \t]*[=.]/).test(line.slice(at))) return true;
  }
  return false;
}
// The most of one settings file read, and of Claude's own store listed.
const MAX_FILE = 16 << 20, MAX_STORE = 8192;
// A real folder of private regular files, with no folder or link inside.
function onlyFiles(dir: string): boolean {
  const entry = lstatSync(dir, { throwIfNoEntry: false });
  if (!entry?.isDirectory()) return false;
  // Read names one by one, so a huge folder is refused without listing it all.
  const names = opendirSync(dir);
  try {
    for (let n = 0, d = names.readSync(); d; d = names.readSync()) {
      if (++n > MAX_STORE) return false;
      const e = lstatSync(join(dir, d.name));
      if (!e.isFile() || !privateInput(e)) return false;
    }
    return true;
  } finally { names.closeSync(); }
}
// The text of a settings file (a byte order mark taken off), after its link check passed.
export function settingsText(home: string, path: string): string | undefined {
  const entry = lstatSync(join(home, path), { throwIfNoEntry: false });
  if (!entry) return;
  if (entry.size > MAX_FILE) throw new Error("Mission isolation refuses " + path + " over 16 MiB");
  return readFileSync(join(home, path), "utf8").replace(/^\u{FEFF}/u, "");
}
const full = (v: unknown): boolean => v !== undefined && v !== null && v !== false && v !== "" &&
  !(typeof v === "object" && Object.keys(v as object).length === 0);
function refuseKeys(home: string, path: string, keys: string[], allowed: (key: string, value: unknown) => boolean = () => false) {
  const text = settingsText(home, path);
  if (text === undefined) return;
  let data: unknown;
  // An empty file adds nothing. A file that still does not parse is refused, so a
  // provider that reads it more leniently cannot load what this check missed.
  try { data = text.trim() === "" ? {} : JSON.parse(text); }
  catch { throw new Error("Mission isolation cannot read " + path + ". Fix or remove it in the lead's private home."); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Mission isolation cannot read " + path + " as settings");
  const d = data as Record<string, unknown>;
  for (const key of keys) {
    const [head, , tail] = key.split(".");
    const values = tail ? Object.values((d[head!] ?? {}) as Record<string, Record<string, unknown>>).map((p) => p?.[tail]) : [d[key]];
    if (values.some(v => full(v) && !allowed(key, v))) throw new Error("Mission isolation refuses " + key + " in " + path + ". Use Mission grants and rules.");
  }
}

// Check this fixed set for all providers, including wrappers and aliases.
// Metadata first: no settings file is read until every link check has passed.
function checkInputs(home: string) {
  // No provider writes these for itself in a fresh home. Each one can add
  // instructions, code, hooks or MCP servers that Mission never granted, and
  // the private home lasts across resumes, so any entry refuses the open.
  for (const path of ABSENT) {
    if (lstatSync(join(home, path), { throwIfNoEntry: false })) {
      throw new Error("Mission isolation requires " + path + " to be absent. " + (path === ".pi/agent/mcp.json"
        ? "Use Mission grants for Pi MCP servers." : "Remove it from the lead's private home."));
    }
  }
  // Claude keeps its own usage counters in plugins/store and makes the folder
  // itself. Anything else there (an install list, a marketplace, a cache) is a plugin.
  const plugins = join(home, ".claude/plugins");
  const folder = lstatSync(plugins, { throwIfNoEntry: false });
  if (folder && !(folder.isDirectory() && readdirSync(plugins).every((n) => n === "store" && onlyFiles(join(plugins, n))))) {
    throw new Error("Mission isolation requires .claude/plugins to hold only Claude's own store. Remove the plugins from the lead's private home.");
  }
  for (const path of [".agents/skills", ".codex/skills", ".claude/skills", ".claude/rules", ".claude/commands"]) {
    checkCollection(home, path);
  }
  for (const path of [
    ".codex/AGENTS.md", ".codex/AGENTS.override.md", ".codex/config.toml",
    ".claude/CLAUDE.md", ".claude/CLAUDE.local.md", ".claude/settings.json", ".claude/settings.local.json",
    ".claude.json", ".claude/.claude.json", ".pi/agent/settings.json",
  ]) {
    const entry = lstatSync(join(home, path), { throwIfNoEntry: false });
    if (entry && !privateInput(entry)) throw new Error("Mission isolation requires a private regular file for " + path);
  }
  // Providers write these files themselves, so check their content: a private
  // copy must not name servers, plugins, hooks or instructions of its own.
  // Mission's own lead guard in the private Claude settings is the one hook allowed (see claudeSettings).
  for (const [path, keys] of GRANTING) refuseKeys(home, path, keys, (key, value) => path === ".claude/settings.json" && key === "hooks" && guardHooks(value, home));
  const codex = settingsText(home, ".codex/config.toml");
  if (codex !== undefined && codexRefused(codex)) {
    throw new Error("Mission isolation refuses .codex/config.toml with MCP servers, instructions or notify of its own. Use Mission grants and rules.");
  }
}

// The lead hooks of Claude Code, as the personal settings give an ordinary lead (bin/setup-lib.ts wantedHooks): the
// lead guard (bin/mission-hook.ts guard-lead: no lead made by hand, no keys to a terminal but through mission terms
// --keys, no agent started past Mission, no whole chat read with get_agent_activity), and the context after a compaction (mission-hook session-start: road, ledger, rules). A private home has no
// personal settings, so Mission writes these hooks there itself.
// The guard says onFailure continue, as there (setup-lib.ts HookSpec): one that is late does not stop the work.
// The last matcher is of a lead from before the crew door, whose guard does not say it: its next open gets the new one.
const GUARD_MATCHER = "Bash|mcp__paseo__send_terminal_keys|mcp__paseo__create_agent|mcp__paseo__get_agent_activity", OLD_MATCHER = "Bash|mcp__paseo__send_terminal_keys";
export const guardHookSettings = (command: string, matcher = GUARD_MATCHER) =>
  ({ PreToolUse: [{ matcher, hooks: [{ type: "command", command, timeout: 10, ...(matcher === OLD_MATCHER ? {} : { onFailure: "continue" }) }] }] });
// The scripts beside the settings, each run by a runtime (the plugin's, which an upgrade may move).
const GUARD_SCRIPT = "mission-guard.cjs", COMPACT_SCRIPT = "mission-compact.cjs";
const scriptCommand = (runtime: string, home: string, script: string) => runtime + " " + quoteArg(join(home, ".claude", script));
export const leadHookSettings = (runtime: string, home: string, matcher = GUARD_MATCHER) => ({
  ...guardHookSettings(scriptCommand(runtime, home, GUARD_SCRIPT), matcher),
  SessionStart: [{ matcher: "compact", hooks: [{ type: "command", command: scriptCommand(runtime, home, COMPACT_SCRIPT), timeout: 90 }] }],
});
// Anything else in hooks is refused. The runtime is exactly one quoted path, then Bun's --no-env-file if any.
// The guard alone is a lead from before the compaction hook: its next open adds it.
const QUOTED = "'[^']*'(?:\\\\''[^']*')*";
export function guardHooks(value: unknown, home: string): boolean {
  const command = (value as any)?.PreToolUse?.[0]?.hooks?.[0]?.command, tail = " " + quoteArg(join(home, ".claude", GUARD_SCRIPT));
  if (typeof command !== "string" || !command.endsWith(tail)) return false;
  const runtime = command.slice(0, -tail.length), have = JSON.stringify(value);
  // The preceding release already had the full matcher but no onFailure.
  const previous = JSON.stringify(leadHookSettings(runtime, home), (key, v) => key === "onFailure" ? undefined : v);
  return new RegExp("^" + QUOTED + "(?: '--no-env-file')?$").test(runtime) &&
    (have === previous || [GUARD_MATCHER, OLD_MATCHER].some((m) => have === JSON.stringify(guardHookSettings(command, m)) || have === JSON.stringify(leadHookSettings(runtime, home, m))));
}
// Write through a temp file of a unique name, removed when the write or the rename fails.
function replaceFile(dir: string, name: string, text: string) {
  const temp = join(dir, "." + name + "." + process.pid + "." + randomUUID() + ".tmp");
  try { writeFileSync(temp, text, { flag: "wx", mode: 0o600 }); renameSync(temp, join(dir, name)); }
  catch (e) { rmSync(temp, { force: true }); throw e; }
}
export const quoteArg = (word: string) => "'" + word.replace(/'/g, "'\\''") + "'";

// Write a hook script when it is missing or old. Only a private regular file is replaced.
function writeScript(config: string, name: string, text: string) {
  const file = join(config, name);
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (entry && !privateInput(entry)) throw new Error("Mission isolation requires a private regular file for .claude/" + name);
  // Compare sizes first: a huge file is replaced unread.
  if (entry && entry.size === Buffer.byteLength(text) && readFileSync(file, "utf8") === text) return;
  replaceFile(config, name, text);
}

// Claude walks above the Git root even when HOME is private. Match only
// instruction files in each ancestor, leaving the checkout's own rules intact.
function claudeSettings(cwd: string, home: string, guard?: string[]) {
  if (!isAbsolute(cwd)) throw new Error("Claude isolation requires an absolute checkout");
  const excludes: string[] = [], mcp: string[] = [];
  for (let p = dirname(realpathSync(cwd)); ; p = dirname(p)) {
    mcp.push(join(p, ".mcp.json"));
    // Claude loads a .mcp.json from each folder above the checkout too, and starts its servers with no approval in a
    // session Paseo runs (canary, 12-21). No setting outside managed policy turns that off: refuse the open.
    if (lstatSync(join(p, ".mcp.json"), { throwIfNoEntry: false })) {
      throw new Error("Mission isolation refuses " + join(p, ".mcp.json") + ": Claude loads a .mcp.json above the checkout. Move it into the checkout, or grant its servers with Mission.");
    }
    // Claude takes globs. A literal bracket can silently disable a rules glob.
    const parent = p.replace(/[\\*?[\]{}()!+@|]/g, "?");
    for (const file of ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", ".claude/rules/**"]) {
      excludes.push(join(parent, file));
    }
    if (p === dirname(p)) break;
  }
  const config = join(home, ".claude");
  mkdirSync(config, { recursive: true, mode: 0o700 });
  const file = join(config, "settings.json");
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (guard) {
    writeScript(config, GUARD_SCRIPT, leadGuardScript());
    writeScript(config, COMPACT_SCRIPT, compactScript());
  }
  const hooks = guard ? { hooks: leadHookSettings(guard.map(quoteArg).join(" "), home) } : {};
  if (!existing) {
    writeFileSync(file, JSON.stringify({ claudeMdExcludes: excludes, ...hooks }) + "\n", { flag: "wx", mode: 0o600 });
    return mcp;
  }
  // Never resume with stale exclusions when a lead moves to a different checkout.
  const have = privateInput(existing) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  if (JSON.stringify(have?.claudeMdExcludes) !== JSON.stringify(excludes)) {
    throw new Error("Claude isolation settings do not match the checkout");
  }
  // Keep what Claude wrote there itself; checkInputs refused anything that adds code or servers.
  // Set only Mission's hooks: a lead from before them gets them, an upgrade gets the new path.
  const next = { ...have, ...hooks };
  if (!guard) delete next.hooks;
  if (JSON.stringify(next) !== JSON.stringify(have)) replaceFile(config, "settings.json", JSON.stringify(next) + "\n");
  return mcp;
}

// Claude can start again inside a session (a changed setting): each launch checks the folders above the checkout
// for a .mcp.json once more, then runs the provider. The paths are this checkout's, fixed at open.
const MCP_GUARD = 'while [ "$1" != -- ]; do if [ -e "$1" ] || [ -L "$1" ]; then echo "Mission isolation refuses $1: Claude loads a .mcp.json above the checkout." >&2; exit 78; fi; shift; done; shift; exec "$@"';

// The hook carries the provider id, not the adapter behind it. Read the
// launching daemon's current declaration on each custom open, including history.
export async function needsClaudeExclusions(provider: string, paseo: PluginHookContext["paseo"]) {
  if (BUILTIN_PROVIDER_IDS.includes(provider)) return provider === "claude";
  const { config } = await paseo.config.get().catch(() => {
    throw new Error("Mission isolation could not read the provider declaration");
  });
  const base = config.providers[provider]?.extends;
  // With no known base, keep the exclusions in this private home as a precaution.
  if (base === "acp") return false;
  if (typeof base === "string" && BUILTIN_PROVIDER_IDS.includes(base)) return base === "claude";
  return true;
}

// Only the scratch daemon sets this root. Provider ids include user-defined names,
// so neither they nor the agent id can be used directly as a path component.
// guard: the runtime that runs Mission's lead hooks for a Claude lead, as argv (see leadHookSettings).
export function isolatedOpen(request: PluginSessionOpenRequest, root: string, shim?: string, claude = request.provider === "claude", extra: Record<string, string> = {}, guard?: string[]): PluginSessionOpenRequest {
  if (request.wrap) throw new Error("Mission isolation cannot replace another launch wrapper");
  root = launchPath(root, "root");
  if (shim !== undefined) {
    shim = launchPath(shim, "command folder");
    checkDirectory(shim, "command folder");
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  checkDirectory(root, "root");
  checkDirectory(join(root, "bin"), "bin");
  const id = createHash("sha256").update(JSON.stringify([request.agentId, request.provider])).digest("hex");
  const home = join(root, id);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  checkDirectory(home, "home");
  // Inspect intermediate folders first, including those the provider creates lazily.
  for (const path of [".agents", ".codex", ".claude", ".config", ".cache", ".local", ".local/share", ".local/state", ".pi", ".pi/agent"]) {
    checkDirectory(join(home, path), "state", path);
  }
  checkInputs(home);
  const mcp = claude ? claudeSettings(request.cwd, home, guard) : [];
  // Codex refuses an explicit CODEX_HOME that does not exist yet.
  const codexHome = join(home, ".codex");
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  const env = {
    // The lead's mission (MISSION_KEY), from the plugin; first, so it never replaces an isolated value.
    ...extra,
    HOME: home, PATH: [shim, join(root, "bin"), "/usr/bin", "/bin"].filter(Boolean).join(":"),
    SHELL: "/bin/sh", LANG: "C.UTF-8", PASEO_AGENT_ID: request.agentId,
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local/share"),
    XDG_CACHE_HOME: join(home, ".cache"), XDG_STATE_HOME: join(home, ".local/state"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: codexHome,
    // Paseo's Pi adapter reads global MCP settings before launching the child.
    PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
  };
  // Providers can merge the daemon environment back in after agent.open.before.
  // Repeat the allowlist at exec. Never put credentials in wrapper arguments.
  return {
    ...request, env, tools: [], appendSystemPrompt: [], mcpServers: {},
    wrap: ["/usr/bin/env", "-i", ...Object.entries(env).map(([key, value]) => key + "=" + value),
      ...(claude ? ["/bin/sh", "-c", MCP_GUARD, "mission-mcp-guard", ...mcp, "--"] : [])],
  };
}
