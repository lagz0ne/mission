// Did the Mission tools of a lead, or of a doer with home's own credential, come after its account changed? A new account is a new session of the agent, and Claude Code and
// Codex ask for their MCP tools only at a session's start: when home could not be reached then, the lead works on without them
// and nobody sees it (12-27). So the controller notes when each such agent on another host last started its session with home
// (server/lead-mcp.ts), and the rotation's look (server/rotation.ts) says when none came after a change, whoever made it. It
// mends nothing: a reload of the agent does, and that ends a turn that runs.
// Not seen: a session that starts again on the same account, and a change made while the controller did not run.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

import type { PortAgent } from "./core/port.ts";
import { leadTokensFile, tokenStore } from "./lead-tokens.ts";

/** A turn on the new account runs this long with no word from its session: Claude Code gives up after about 126 s. */
export const TOOLS_MS = 180_000;
/** by agent id; a mission can have its lead and doers in it */
interface Missing { mission: string; role: "lead" | "doer"; host: string; provider: string; since: number }
export interface ToolsWatch {
  /** a session of this agent asked home for its tools now */
  came: (agent: string, host: string) => void;
  /** the agents a host lists (none that is archived), asked for at `at` */
  look: (host: string, name: string, agents: readonly PortAgent[], at: number) => void;
}

/** The agents whose Mission tools come over HTTP to home, by host and id: a lead with a token there, unless its tools come by a
 *  plugin, and a doer with a credential of its own (server/remote-doer.ts). A doer on its lead's token has no session with home. */
export function farAgents(ledgerDir: string): Set<string> {
  const ids = new Set<string>();
  for (const f of [leadTokensFile(ledgerDir), ledgerDir + "/.doer-tokens.json"]) tokenStore(f).has((l) => { if (l.kind !== "sender" && !l.plugin) ids.add(l.serverId + "\n" + l.agentId); return false; });
  return ids;
}

/** file: what road reads (src/mission/tools-missing.ts). far: farAgents, read at each look. */
export function toolsWatch(o: { file: string; far: () => Set<string>; say?: (line: string) => void; now?: () => number }): ToolsWatch {
  const now = o.now ?? Date.now, key = (host: string, agent: string): string => host + "\n" + agent;
  const starts = new Map<string, number>();
  // at: the last look that saw it on provider. since: the last look before it changed. turn: the first look after with a turn on it
  const seen = new Map<string, { provider: string; at: number; since?: number; turn?: number }>();
  let missing: Record<string, Missing> = {}, unread = "";
  // a restart forgets the starts, not what was missing
  try {
    const v: unknown = JSON.parse(readFileSync(o.file, "utf8"));
    if (v !== null && typeof v === "object") for (const [id, x] of Object.entries(v)) if (typeof x?.mission === "string" && (x.role === "lead" || x.role === "doer") && typeof x.host === "string" && typeof x.provider === "string" && typeof x.since === "number") missing[id] = x;
  } catch { /* none yet */ }
  const save = (next: Record<string, Missing>): void => {
    missing = next;
    try { const tmp = o.file + "." + process.pid; writeFileSync(tmp, JSON.stringify(missing), { mode: 0o600 }); renameSync(tmp, o.file); }
    catch (e) { o.say?.(`tools: ${o.file} was not written: ${e instanceof Error ? e.message : String(e)}`); }
  };
  const without = (drop: (agent: string, x: Missing) => boolean): void => {
    const rest = Object.entries(missing).filter(([id, x]) => !drop(id, x));
    if (rest.length < Object.keys(missing).length) save(Object.fromEntries(rest));
  };
  return {
    came(agent, host) {
      starts.set(key(host, agent), now());
      const s = seen.get(key(host, agent)), x = missing[agent];
      if (s) { delete s.since; delete s.turn; }
      if (x?.host !== host) return;
      o.say?.(`tools: ${x.role} ${agent.slice(0, 7)} (${x.mission}) has its Mission tools again`);
      without((id) => id === agent);
    },
    look(host, name, agents, at) {
      let far: Set<string>;
      // the rotation goes on when a tokens file does not read
      try { far = o.far(); unread = ""; } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        if (why !== unread) o.say?.("tools: not looked at: " + why);
        unread = why;
        return;
      }
      const mine = agents.filter((a) => (a.labels.role === "lead" || a.labels.role === "doer") && far.has(key(host, a.id)));
      for (const k of seen.keys()) if (!far.has(k) || (k.startsWith(host + "\n") && !mine.some((a) => key(host, a.id) === k))) seen.delete(k);
      // archived, retired (its token is gone, also when its host does not answer) or started anew as another agent
      without((id, x) => !far.has(key(x.host, id)) || (x.host === host && !mine.some((a) => a.id === id)));
      for (const a of mine) {
        if (a.provider === undefined) continue;
        const k = key(host, a.id), s = seen.get(k);
        if (!s) { seen.set(k, { provider: a.provider, at }); continue; }
        if (s.provider !== a.provider) {
          // it moved, or moved again: only the last change counts
          s.provider = a.provider; s.since = s.at; delete s.turn;
          without((id) => id === a.id);
        }
        s.at = at;
        if (s.since === undefined) continue;
        if ((starts.get(k) ?? 0) >= s.since) { delete s.since; delete s.turn; continue; }
        // a session starts with a turn: an agent that rests on its new account has not asked yet
        if (a.status === "running" || Date.parse(a.lastUserMessageAt ?? "") > s.since) s.turn ??= at;
        if (s.turn === undefined || at - s.turn < TOOLS_MS) continue;
        const mission = `${a.labels.project ?? "?"}/${a.labels.mission ?? "?"}`, role = a.labels.role === "doer" ? "doer" : "lead";
        o.say?.(`tools: ${role} ${a.id.slice(0, 7)} (${mission}) on ${name} changed to ${a.provider} and its session never asked for its Mission tools: it works without them until the agent is reloaded in Paseo (a reload ends a turn that runs)`);
        save({ ...missing, [a.id]: { mission, role, host, provider: a.provider, since: s.since } });
        // said once for this change
        delete s.since; delete s.turn;
      }
    },
  };
}
