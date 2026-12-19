import type { PluginHookContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { BUILTIN_PROVIDER_IDS } from "@getpaseo/protocol/provider-manifest";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, opendirSync, readFileSync, realpathSync, writeFileSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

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

// Check this fixed set for all providers, including wrappers and aliases.
function checkInputs(home: string) {
  // Paseo's Pi adapter merges this file before launch. Even a private copy
  // can introduce servers that home never granted to the lead.
  if (lstatSync(join(home, ".pi/agent/mcp.json"), { throwIfNoEntry: false })) {
    throw new Error("Mission isolation requires .pi/agent/mcp.json to be absent. Use Mission grants for Pi MCP servers.");
  }
  for (const path of [".agents/skills", ".codex/skills", ".claude/skills", ".claude/rules", ".claude/commands"]) {
    checkCollection(home, path);
  }
  for (const path of [
    ".codex/AGENTS.md", ".codex/AGENTS.override.md", ".codex/config.toml",
    ".claude/CLAUDE.md", ".claude/CLAUDE.local.md", ".claude/settings.json", ".claude/settings.local.json",
    ".claude.json", ".claude/.claude.json",
  ]) {
    const entry = lstatSync(join(home, path), { throwIfNoEntry: false });
    if (entry && !privateInput(entry)) throw new Error("Mission isolation requires a private regular file for " + path);
  }
}

// Claude walks above the Git root even when HOME is private. Match only
// instruction files in each ancestor, leaving the checkout's own rules intact.
function claudeParents(cwd: string, home: string) {
  if (!isAbsolute(cwd)) throw new Error("Claude isolation requires an absolute checkout");
  const excludes: string[] = [];
  for (let p = dirname(realpathSync(cwd)); ; p = dirname(p)) {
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
  if (!existing) {
    writeFileSync(file, JSON.stringify({ claudeMdExcludes: excludes }) + "\n", { flag: "wx", mode: 0o600 });
    return;
  }
  // Never overwrite an existing provider config or silently resume with
  // stale exclusions when a lead moves to a different checkout.
  if (!privateInput(existing) || JSON.stringify(JSON.parse(readFileSync(file, "utf8"))?.claudeMdExcludes) !== JSON.stringify(excludes)) {
    throw new Error("Claude isolation settings do not match the checkout");
  }
}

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
export function isolatedOpen(request: PluginSessionOpenRequest, root: string, shim?: string, claude = request.provider === "claude", extra: Record<string, string> = {}): PluginSessionOpenRequest {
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
  if (claude) claudeParents(request.cwd, home);
  // Codex refuses an explicit CODEX_HOME that does not exist yet.
  const codexHome = join(home, ".codex");
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  const env = {
    // The lead's mission (MISSION_KEY, HUBQ_FROM), from the plugin; first, so it never replaces an isolated value.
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
    wrap: ["/usr/bin/env", "-i", ...Object.entries(env).map(([key, value]) => key + "=" + value)],
  };
}
