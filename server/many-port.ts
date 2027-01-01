import { BeforeCreate } from "../shared/home-launch.ts";
// One port over N Paseo daemons: the home (Mission's daemon) and each other daemon it reaches, on this machine or
// through a host link (docs/research/hosts.md, Port). Reads give all, the home first; each change goes to the daemon that
// holds its agent, workspace, schedule or terminal. A new workspace or worktree goes to the host a mission runs on
// (named by its serverId), else to the home. An id no daemon holds goes to the home, so the failure is the home's.
// A strict member is one whose missing leads could start a second lead (the other daemon of this machine): a read
// fails with it. A host is not strict: when it does not answer, a read gives the others and names it offline.
import type { PaseoPort, View, WorktreeRequest } from "./core/port.ts";

/** A daemon beside the home. name: how a failure names it; serverId: the host it is, when it is one. */
export interface Member { name: string; port: PaseoPort; strict: boolean; serverId?: string }
/** The metadata key of a new workspace that names its host (a serverId); a worktree request names it in host. */
export const HOST_KEY = "mission.host";
/** A worktree request on a host: the core's request has no host (server/core is stamped), so it rides along as the
 *  session of a lead does (server/daemon-port.ts). */
export type HostWorktree = WorktreeRequest & { host?: string };

/** owner: the daemon the last read of agents listed an id on: "home", or a member's serverId (else its name); undefined
 *  when no read listed it (a member that did not answer lists none). */
export interface Many { port: PaseoPort; offline: () => string[]; owner: (id: string) => string | undefined; linked: (id: string) => string | undefined }

/** The port with the hosts whose link did not open (by name): they are in no list of it, so silent names them too. */
export const withUnopened = (p: PaseoPort, names: readonly string[]): PaseoPort =>
  (names.length === 0 ? p : { ...p, silent: async (id: string) => [...(await p.silent?.(id) ?? []), ...names.map((n) => `host ${n}`)] });

export function manyPort(home: PaseoPort, given: Member[]): Many {
  // a copy: a change of the caller's list after this cannot move an id to another daemon
  const members = [...given], all: PaseoPort[] = [home, ...members.map((m) => m.port)];
  const memberOf = new Map<PaseoPort, Member>(members.map((m) => [m.port, m]));
  const down = new Set<string>();
  // each agent a host listed, also one that the home shows too: an id is one host's for good
  const linkedAt = new Map<string, string>();
  const agentsAt = new Map<string, PaseoPort>(), spacesAt = new Map<string, PaseoPort>(), plansAt = new Map<string, PaseoPort>(), termsAt = new Map<string, PaseoPort>();
  const named = (m: Member, err: unknown): Error => new Error(`${m.name}: ${err instanceof Error ? err.message : String(err)}`);
  /** one list of each daemon: a strict member's failure fails the read, a host's gives none and marks it offline */
  const lists = async <T>(read: (p: PaseoPort) => Promise<T[]>): Promise<T[][]> => Promise.all([
    read(home),
    ...members.map((m) => read(m.port).then((x) => { down.delete(m.name); return x; }, (err: unknown) => {
      if (m.strict) throw named(m, err);
      down.add(m.name);
      return [] as T[];
    })),
  ]);
  /** each id noted where it is: the members' first, so an id on two is the home's (or the first member's) */
  const note = <T extends { id: string }>(at: Map<string, PaseoPort>, got: T[][]): void => {
    for (let i = got.length - 1; i >= 0; i--) for (const x of got[i] ?? []) at.set(x.id, all[i] as PaseoPort);
  };
  const read = async <T extends { id: string }>(at: Map<string, PaseoPort>, f: (p: PaseoPort) => Promise<T[]>): Promise<T[][]> => { const got = await lists(f); note(at, got); return got; };
  /** the daemon of an id; a read that fails here leaves the id to the home, whose call says what is wrong */
  // an id on a host that is offline now: its change fails, named, and never goes to the home in its place
  const holder = async <T extends { id: string }>(at: Map<string, PaseoPort>, id: string, f: (p: PaseoPort) => Promise<T[]>): Promise<PaseoPort> => {
    const live = (p: PaseoPort): PaseoPort => { const m = memberOf.get(p); if (m && down.has(m.name)) throw new Error(`${m.name} is offline: ${id} is there`); return p; };
    const seen = at.get(id);
    if (seen) return live(seen);
    note(at, await Promise.all(all.map((p) => f(p).catch(() => [] as T[]))));
    return live(at.get(id) ?? home);
  };
  /** a new id is noted where it was made, so the next change finds it even when a read of that daemon fails */
  const made = <T>(at: Map<string, PaseoPort>, p: PaseoPort, id: (x: T) => string) => (x: T): T => { at.set(id(x), p); return x; };
  /** the daemon of a host's serverId; one that is not in this port is an error, never the home */
  const hostAt = (serverId: unknown): PaseoPort => {
    if (serverId === undefined || serverId === "") return home;
    if (typeof serverId !== "string") throw new Error(`a host must be a serverId, not ${JSON.stringify(serverId)}`);
    const m = members.find((x) => x.serverId === serverId);
    if (!m) throw new Error(`no host ${serverId} is connected to this daemon`);
    return m.port;
  };
  const allAgents = (p: PaseoPort) => p.agents("all"), allSpaces = (p: PaseoPort) => p.workspaces("all");
  // Retire reads the leads first. Only their own daemon can address them, even if another uses the same id.
  const allPlans = async (p: PaseoPort) => (await p.schedules()).filter(s => !s.agentId || agentsAt.get(s.agentId) === p);
  const agentAt = (id: string) => holder(agentsAt, id, allAgents);
  const spaceAt = (id: string) => holder(spacesAt, id, allSpaces);
  const planAt = (id: string) => holder(plansAt, id, allPlans);
  /** each id once, the first that gives it (the home first) */
  const once = <T extends { id: string }>(xs: T[]): T[] => xs.filter((x, i) => xs.findIndex((y) => y.id === x.id) === i);
  const noTerminals = (): Error => new Error("this daemon has no terminals");
  const uniquelyLocal = new Set<string>();
  const port: PaseoPort = {
    connected: async (id) => {
      for (const p of all) if (p.connected ? await p.connected(id) : await p.serverId?.() === id) return true;
      return false;
    },
    agents: async (view: View) => {
      // one agent can come from two members: the home lists it through its link to a host, and another member is that
      // host's own daemon (--host smith from smith's home). Keep it once, as the first member gives it (the home first).
      const groups = await read(agentsAt, (p) => p.agents(view));
      members.forEach((m, i) => { if (m.serverId) for (const { id } of groups[i + 1] ?? []) linkedAt.set(id, m.serverId); });
      // A merged display can prefer home. Management needs a single source in a complete roster.
      if (view === "all") {
        uniquelyLocal.clear();
        const seen = new Set<string>();
        if (!down.size) groups.forEach((agents, i) => {
          for (const { id } of agents) {
            if (seen.has(id) || members[i - 1]?.serverId) uniquelyLocal.delete(id);
            else uniquelyLocal.add(id);
            seen.add(id);
          }
        });
      }
      const flat = groups.flat().filter((x, i, all) => all.findIndex((y) => y.id === x.id) === i);
      if (view !== "ls") return flat;
      // "ls": the newest first across all, as one daemon gives it; the same time keeps the order (the home first)
      return flat.map((x, i) => ({ x, i })).sort((p, q) => Date.parse(q.x.createdAt) - Date.parse(p.x.createdAt) || p.i - q.i).map((e) => e.x);
    },
    // a workspace or a schedule comes from two members the same way an agent does (above): keep each id once, as the
    // first member gives it. Twice, a mission's one workspace read as two, and retire stopped (mission/bugee, b-retire-dup)
    workspaces: async (view) => once((await read(spacesAt, (p) => p.workspaces(view))).flat()),
    schedules: async () => once((await read(plansAt, allPlans)).flatMap((rows, i) => {
      const serverId = members[i - 1]?.serverId;
      return serverId ? rows.map(s => ({ ...s, serverId })) : rows;
    })),
    // the whole request goes on: a lead on Mission's daemon carries its session in it (server/daemon-port.ts)
    run: async (req) => {
      const p = await spaceAt(req.workspace).catch(err => { throw new BeforeCreate(err instanceof Error ? err.message : String(err)); });
      return p.run(req).then(made(agentsAt, p, (id: string) => id));
    },
    // the daemon that holds the workspace it was sent to; none named, or none that lists it: the home
    creation: async (key, workspace) => { const p = workspace ? await spaceAt(workspace) : home; return p.creation ? p.creation(key, workspace) : null; },
    // the daemon that a start in this workspace goes to; none named: the home
    ...(all.some((p) => p.startsOnce) ? { startsOnce: async (workspace?: string) => (await (workspace ? spaceAt(workspace) : home)).startsOnce?.(workspace) ?? false } : {}),
    // an id means something on its own daemon only: a sender on another one than the receiver is named with that daemon
    send: async (id, text, how) => {
      const p = await agentAt(id), of = how.from === "" || how.from === "mission" || how.fromHost ? undefined : agentsAt.get(how.from);
      const fromHost = of === undefined || of === p ? undefined : of === home ? await home.serverId?.().catch(() => undefined) : memberOf.get(of)?.serverId;
      return p.send(id, text, fromHost ? { ...how, fromHost } : how);
    },
    messageSeen: async (id, messageId, since) => (await (await agentAt(id)).messageSeen?.(id, messageId, since)) ?? false,
    updateAgent: async (id, change) => (await agentAt(id)).updateAgent(id, change),
    setAgentMetadata: async (id, metadata) => (await agentAt(id)).setAgentMetadata(id, metadata),
    archiveAgent: async (id) => (await agentAt(id)).archiveAgent(id),
    answerAgent: async (id, rid, x) => { const p = await agentAt(id); if (!p.answerAgent) throw new Error("the daemon of this agent cannot answer its ask"); await p.answerAgent(id, rid, x); },
    cancelAgent: async (id) => { const p = await agentAt(id); if (!p.cancelAgent) throw new Error("the daemon of this agent cannot end its turn"); await p.cancelAgent(id); },
    setAgent: async (id, change) => { const p = await agentAt(id); if (!p.setAgent) throw new Error("the daemon of this agent cannot set its model, effort or mode"); await p.setAgent(id, change); },
    createWorkspace: async (dir, title, metadata) => { const p = hostAt(metadata?.[HOST_KEY]); return p.createWorkspace(dir, title, metadata).then(made(spacesAt, p, (id: string) => id)); },
    setWorkspaceMetadata: async (id, metadata) => (await spaceAt(id)).setWorkspaceMetadata(id, metadata),
    setWorkspaceTitle: async (id, title) => (await spaceAt(id)).setWorkspaceTitle(id, title),
    archiveWorkspace: async (id) => (await spaceAt(id)).archiveWorkspace(id),
    createWorktree: async (req) => { const { host, ...rest } = req as HostWorktree; const p = hostAt(host); return p.createWorktree(rest).then(made(spacesAt, p, (w: { id: string; dir: string }) => w.id)); },
    pauseSchedule: async (id, agentId) => (await planAt(id)).pauseSchedule(id, agentId),
    // the accounts of the home: a lead starts there, and its usage is the home's to say
    ...(home.moveModels ? { moveModels: home.moveModels.bind(home) } : {}),
    ...(home.providerModes ? { providerModes: home.providerModes.bind(home) } : {}),
    ...(home.providers ? { providers: home.providers.bind(home) } : {}),
    ...(home.rotationProfiles ? { rotationProfiles: home.rotationProfiles.bind(home) } : {}),
    ...(home.providerBases ? { providerBases: () => home.providerBases!() } : {}),
    ...(home.providerEntries ? { providerEntries: () => home.providerEntries!() } : {}),
    ...(home.patchProviders ? { patchProviders: (x: { providers?: Record<string, unknown>; removeProviders?: string[] }) => home.patchProviders!(x) } : {}),
    ...(home.providerModels ? { providerModels: (p: string, cwd: string) => home.providerModels!(p, cwd) } : {}),
    ...(home.usage ? { usage: (pick?: boolean) => home.usage?.(pick) ?? Promise.resolve([]) } : {}),
    // Workspace IDs may overlap. Resolve permission profiles by the exact agent from the complete roster.
    agentProviderBases: async (id) => {
      const p = agentsAt.get(id);
      if (!uniquelyLocal.has(id) || !p || down.size) return {};
      return p.agentProviderBases ? p.agentProviderBases(id) : await p.providerBases?.() ?? {};
    },
    localAgent: async (id) => {
      const p = agentsAt.get(id);
      return uniquelyLocal.has(id) && !!p && (p.localAgent ? p.localAgent(id) : true);
    },
    host: async (serverId) => hostAt(serverId),
    silent: async (id) => [...(await home.silent?.(id) ?? []), ...down],
    // the daemon a run in a workspace goes to: a start picks its account there (src/mission/lead-cmds.ts spawnLead)
    // a member that is itself several daemons (the home and the one beside it) names its own
    workspacePort: async (id) => { const p = await spaceAt(id); return p.workspacePort ? p.workspacePort(id) : p; },
    // which daemon that is, by the name the controller's account checks use: the home (or the home's own word, when it is
    // several daemons itself), a host's serverId, or "" for another daemon of this machine
    workspaceHost: async (id) => {
      const p = await spaceAt(id);
      if (p === home) return home.workspaceHost ? home.workspaceHost(id) : "home";
      return memberOf.get(p)?.serverId ?? "";
    },
    // a move goes to the daemon that holds the agent
    switchProvider: async (id, to, text, messageId) => {
      const p = await agentAt(id);
      if (!p.switchProvider) throw new Error("this daemon cannot move an agent to another provider");
      return p.switchProvider(id, to, text, messageId);
    },
  };
  const offline = (): string[] => [...down];
  const owner = (id: string): string | undefined => {
    const p = agentsAt.get(id);
    if (p === undefined) return undefined;
    if (p === home) return "home";
    const m = memberOf.get(p);
    return m ? (m.serverId ?? m.name) : undefined;
  };
  const linked = (id: string): string | undefined => linkedAt.get(id);
  if (!all.some((p) => p.openTerminal)) return { port, offline, owner, linked };
  return {
    offline,
    owner,
    linked,
    port: {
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
      // the terminals of each daemon (a host that does not answer gives none), each kept to the daemon that has it, so a
      // kill goes there
      listTerminals: async () => (await read(termsAt, (p) => (p.listTerminals ? p.listTerminals() : Promise.resolve([])))).flat(),
      captureTerminal: async (id) => {
        const p = termsAt.get(id) ?? home;
        if (!p.captureTerminal) throw noTerminals();
        return p.captureTerminal(id);
      },
      typeTerminal: async (id, data) => {
        const p = termsAt.get(id) ?? home;
        if (!p.typeTerminal) throw noTerminals();
        return p.typeTerminal(id, data);
      },
    },
  };
}
