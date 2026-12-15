// One port over two Paseo daemons: the live one and Mission's own (cmds/daemon.ts), while the missions move from one to
// the other. Reads give both, the home first; each change goes to the daemon that holds its agent, workspace, schedule
// or terminal. A new agent, workspace or worktree goes to the home, but a lead goes to the daemon of its workspace. An
// id that neither holds goes to the home, so the failure is the one the home alone gives; an id on both goes to the home.
import type { PaseoPort, View } from "./core/port.ts";

/** The end of a lead's first prompt in place of its rules, when the rules are in its system prompt (src/mission/lead-cmds.ts
 *  spawnLead). A run on a daemon that takes no session puts the rules back (server/daemon-port.ts). */
export const LEAD_POINTER = 'Your lead rules are in your system prompt; the mission tools are on the MCP server "mission".';

/** home and other: the two ports; otherName: how a failure of the other names it (its home folder). */
export function bothPort(home: PaseoPort, other: PaseoPort, otherName = "the other Paseo daemon"): PaseoPort {
  // who holds each id: filled by every read, and by a read of both when an id was not seen yet
  const agentsAt = new Map<string, PaseoPort>(), spacesAt = new Map<string, PaseoPort>(), plansAt = new Map<string, PaseoPort>(), termsAt = new Map<string, PaseoPort>();
  /** the other's failure names it: a list that misses a daemon's leads could start a second lead, so a read fails */
  const named = <T>(p: Promise<T>): Promise<T> => p.catch((err: unknown) => { throw new Error(`${otherName}: ${err instanceof Error ? err.message : String(err)}`); });
  /** both lists, each id noted where it is: the other's first, so an id on both is the home's */
  const both = async <T extends { id: string }>(at: Map<string, PaseoPort>, read: (p: PaseoPort) => Promise<T[]>): Promise<[T[], T[]]> => {
    const [a, b] = await Promise.all([read(home), named(read(other))]);
    for (const x of b) at.set(x.id, other);
    for (const x of a) at.set(x.id, home);
    return [a, b];
  };
  /** the daemon of an id; a read that fails here (of either) leaves the id to the home, whose call says what is wrong */
  const holder = async <T extends { id: string }>(at: Map<string, PaseoPort>, id: string, read: (p: PaseoPort) => Promise<T[]>): Promise<PaseoPort> => {
    const seen = at.get(id);
    if (seen) return seen;
    const [a, b] = await Promise.all([read(home).catch(() => []), read(other).catch(() => [])]);
    for (const x of b) at.set(x.id, other);
    for (const x of a) at.set(x.id, home);
    return at.get(id) ?? home;
  };
  const allAgents = (p: PaseoPort) => p.agents("all"), allSpaces = (p: PaseoPort) => p.workspaces("all"), allPlans = (p: PaseoPort) => p.schedules();
  const agentAt = (id: string) => holder(agentsAt, id, allAgents);
  const spaceAt = (id: string) => holder(spacesAt, id, allSpaces);
  const planAt = (id: string) => holder(plansAt, id, allPlans);
  const noTerminals = (): Error => new Error("this daemon has no terminals");
  const port: PaseoPort = {
    agents: async (view: View) => {
      const [a, b] = await both(agentsAt, (p) => p.agents(view));
      if (view !== "ls") return [...a, ...b];
      // "ls": the newest first across both, as one daemon gives it; the same time keeps the order (the home first)
      return [...a, ...b].map((x, i) => ({ x, i })).sort((p, q) => Date.parse(q.x.createdAt) - Date.parse(p.x.createdAt) || p.i - q.i).map((e) => e.x);
    },
    workspaces: async (view) => { const [a, b] = await both(spacesAt, (p) => p.workspaces(view)); return [...a, ...b]; },
    schedules: async () => { const [a, b] = await both(plansAt, allPlans); return [...a, ...b]; },
    // the whole request goes on: a lead on Mission's daemon carries its session in it (server/daemon-port.ts)
    run: async (req) => (await spaceAt(req.workspace)).run(req),
    send: async (id, text, how) => (await agentAt(id)).send(id, text, how),
    updateAgent: async (id, change) => (await agentAt(id)).updateAgent(id, change),
    setAgentMetadata: async (id, metadata) => (await agentAt(id)).setAgentMetadata(id, metadata),
    archiveAgent: async (id) => (await agentAt(id)).archiveAgent(id),
    createWorkspace: (dir, title, metadata) => home.createWorkspace(dir, title, metadata),
    setWorkspaceMetadata: async (id, metadata) => (await spaceAt(id)).setWorkspaceMetadata(id, metadata),
    setWorkspaceTitle: async (id, title) => (await spaceAt(id)).setWorkspaceTitle(id, title),
    archiveWorkspace: async (id) => (await spaceAt(id)).archiveWorkspace(id),
    createWorktree: (req) => home.createWorktree(req),
    pauseSchedule: async (id) => (await planAt(id)).pauseSchedule(id),
  };
  if (!home.openTerminal && !other.openTerminal) return port;
  return {
    ...port,
    // a terminal opens on the daemon of its workspace; following and killing it go to the daemon that opened it
    openTerminal: async (req) => {
      const p = await spaceAt(req.workspaceId);
      if (!p.openTerminal) throw noTerminals();
      const id = await p.openTerminal(req);
      termsAt.set(id, p);
      return id;
    },
    followTerminal: async (id, chunk, signal) => {
      const p = termsAt.get(id) ?? home;
      if (!p.followTerminal) throw noTerminals();
      return p.followTerminal(id, chunk, signal);
    },
    killTerminal: async (id) => {
      const p = termsAt.get(id) ?? home;
      if (!p.killTerminal) throw noTerminals();
      return p.killTerminal(id);
    },
  };
}
