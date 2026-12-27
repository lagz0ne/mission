// Did a lead's Mission tools come after its account changed? A new account is a new session of the agent, and Claude Code and
// Codex ask for their MCP tools only at a session's start: when home could not be reached then, the lead works on without them
// and nobody sees it (12-27). So the controller notes when each lead on another host last started its session with home
// (server/lead-mcp.ts), and the rotation's look (server/rotation.ts) says when none came after a change, whoever made it. It
// mends nothing: a reload of the agent does, and that ends a turn that runs.
// Not seen: a session that starts again on the same account, and a change made while the controller did not run.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

import type { PortAgent } from "./core/port.ts";

/** A turn on the new account runs this long with no word from its session: Claude Code gives up after about 126 s. */
export const TOOLS_MS = 180_000;
interface Missing { agent: string; host: string; provider: string; since: number }
export interface ToolsWatch {
  /** a session of this lead asked home for its tools now */
  came: (agent: string, host: string) => void;
  /** the leads a host lists, asked for at `at` */
  look: (host: string, name: string, leads: readonly PortAgent[], at: number) => void;
}

/** file: what road reads (src/mission/tools-missing.ts), by <project>/<slug>. far: a lead whose tools come over HTTP to home. */
export function toolsWatch(o: { file: string; far: (agent: string, host: string) => boolean; say?: (line: string) => void; now?: () => number }): ToolsWatch {
  const now = o.now ?? Date.now, key = (host: string, agent: string): string => host + "\n" + agent;
  const starts = new Map<string, number>();
  // at: the last look that saw it on provider. since: the last look before it changed. turn: the first look after with a turn on it
  const seen = new Map<string, { provider: string; at: number; since?: number; turn?: number }>();
  let missing: Record<string, Missing> = {};
  // a restart forgets the starts, not what was missing
  try {
    const v: unknown = JSON.parse(readFileSync(o.file, "utf8"));
    if (v !== null && typeof v === "object") for (const [m, x] of Object.entries(v)) if (typeof x?.agent === "string" && typeof x.host === "string" && typeof x.provider === "string" && typeof x.since === "number") missing[m] = x;
  } catch { /* none yet */ }
  const save = (next: Record<string, Missing>): void => {
    missing = next;
    try { const tmp = o.file + "." + process.pid; writeFileSync(tmp, JSON.stringify(missing), { mode: 0o600 }); renameSync(tmp, o.file); }
    catch (e) { o.say?.(`tools: ${o.file} was not written: ${e instanceof Error ? e.message : String(e)}`); }
  };
  const without = (drop: (x: Missing) => boolean): void => {
    const rest = Object.entries(missing).filter(([, x]) => !drop(x));
    if (rest.length < Object.keys(missing).length) save(Object.fromEntries(rest));
  };
  return {
    came(agent, host) {
      starts.set(key(host, agent), now());
      const s = seen.get(key(host, agent));
      if (s) { delete s.since; delete s.turn; }
      const of = Object.entries(missing).find(([, x]) => x.agent === agent && x.host === host);
      if (!of) return;
      o.say?.(`tools: lead ${agent.slice(0, 7)} (${of[0]}) has its Mission tools again`);
      without((x) => x === of[1]);
    },
    look(host, name, leads, at) {
      for (const k of seen.keys()) if (k.startsWith(host + "\n") && !leads.some((a) => key(host, a.id) === k)) seen.delete(k);
      without((x) => x.host === host && !leads.some((a) => a.id === x.agent));
      for (const a of leads) {
        if (a.provider === undefined || !o.far(a.id, host)) continue;
        const k = key(host, a.id), s = seen.get(k);
        if (!s) { seen.set(k, { provider: a.provider, at }); continue; }
        if (s.provider !== a.provider) {
          s.provider = a.provider; s.since = s.at; delete s.turn;
          without((x) => x.agent === a.id && x.host === host);
        }
        s.at = at;
        if (s.since === undefined) continue;
        if ((starts.get(k) ?? 0) >= s.since) { delete s.since; delete s.turn; continue; }
        // a session starts with a turn: a lead that rests on its new account has not asked yet
        if (a.status === "running" || Date.parse(a.lastUserMessageAt ?? "") > s.since) s.turn ??= at;
        if (s.turn === undefined || at - s.turn < TOOLS_MS) continue;
        const mission = `${a.labels.project ?? "?"}/${a.labels.mission ?? "?"}`;
        o.say?.(`tools: lead ${a.id.slice(0, 7)} (${mission}) on ${name} changed to ${a.provider} and its session never asked for its Mission tools: it works without them until the agent is reloaded in Paseo (a reload ends a turn that runs)`);
        save({ ...missing, [mission]: { agent: a.id, host, provider: a.provider, since: s.since } });
        delete s.since; delete s.turn;
      }
    },
  };
}
