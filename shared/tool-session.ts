// Paseo keeps a session's MCP servers when it resumes or changes harness.
// The guard supplies Pi's tools itself. A child always uses its own birth id.
import type { LeadSession } from "mission-core/types.ts";

// The project chat launcher passes its current release as both variables.
// That path is for starting the CLI. The saved MCP command must survive an upgrade.
export function installedCommand(home: string, env: Record<string, string | undefined>, configured?: string): string {
  const explicit = env.MISSION_SELF !== env.APP_MISSION_BIN ? env.MISSION_SELF : undefined;
  const path = (explicit || configured || "").replace(/^~(?=\/|$)/, home);
  return !path || /\/mission-app\/(cli|src)-[^/]+\/dist\/mission$/.test(path) ? home + "/.local/bin/mission" : path;
}

type Hand = "doer" | "reviewer";
type Home = { paseoHome: string; otherHome?: string; self?: string[]; configFile?: string };
export function ownHome(c: Home, exists: (path: string) => boolean): string {
  return [c.paseoHome, c.otherHome].find(h => h && exists(h + "/.mission-daemon")) ?? "";
}

export function toolSession(c: Home, home: string, agentId: string, hand?: Hand): LeadSession | undefined {
  const [command, ...pre] = c.self ?? [];
  if (!home || !command) return;
  const env = { PASEO_AGENT_ID: agentId, PASEO_HOME: home, ...(c.configFile ? { MISSION_CONFIG: c.configFile } : {}), ...(hand ? { MISSION_TOOL_ROLE: hand } : {}) };
  return { agentId, systemPrompt: "", mcpServers: { mission: { type: "stdio", command, args: [...pre, "mcp"], env } } };
}

// On a linked host only its installed command knows the way home. No token
// or path on the controller belongs in the child's saved launch.
export function hostChildSession(agentId: string, hand: Hand): LeadSession {
  return { agentId, systemPrompt: "", mcpServers: { mission: { type: "stdio", command: "/bin/sh",
    args: ["-c", 'exec "$HOME/.local/share/mission/bin/mission" mcp'],
    env: { PASEO_AGENT_ID: agentId, MISSION_TOOL_ROLE: hand } } } };
}
