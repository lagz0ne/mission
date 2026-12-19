import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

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
  for (const dir of [home, config]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw new Error("Claude isolation requires a private directory");
  }
  const file = join(config, "settings.json");
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (!existing) {
    writeFileSync(file, JSON.stringify({ claudeMdExcludes: excludes }) + "\n", { flag: "wx", mode: 0o600 });
    return;
  }
  // Never overwrite an existing provider config or silently resume with
  // stale exclusions when a lead moves to a different checkout.
  if (!existing.isFile() || JSON.stringify(JSON.parse(readFileSync(file, "utf8"))?.claudeMdExcludes) !== JSON.stringify(excludes)) {
    throw new Error("Claude isolation settings do not match the checkout");
  }
}

// Only the scratch daemon sets this root. Provider ids include user-defined names,
// so neither they nor the agent id can be used directly as a path component.
export function isolatedOpen(request: PluginSessionOpenRequest, root: string, shim?: string): PluginSessionOpenRequest {
  if (!isAbsolute(root)) throw new Error("Mission isolation requires an absolute root");
  if (request.wrap) throw new Error("Mission isolation cannot replace another launch wrapper");
  const id = createHash("sha256").update(JSON.stringify([request.agentId, request.provider])).digest("hex");
  const home = join(root, id);
  if (request.provider === "claude") claudeParents(request.cwd, home);
  // Codex refuses an explicit CODEX_HOME that does not exist yet.
  const codexHome = join(home, ".codex");
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  const env = {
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
