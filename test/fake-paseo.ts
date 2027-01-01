import { BeforeCreate } from "../shared/home-launch.ts";
// A made-up Paseo for the tests. Its state is one JSON file, so the bash CLI (through a "paseo" on its PATH and a
// copy of mission-meta with this client) and the new core (through the port) see and change the same things.
// Every change is written down in "calls": a test compares them with what the bash CLI did.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import type { PaseoPort, PortAgent, PortPlan, PortSchedule, PortWorkspace } from "../server/core/port.ts";

export interface FakeAgent extends PortAgent { archivedAt: string | null }
export interface FakeWorkspace extends PortWorkspace { archivedAt: string | null; /** a Paseo worktree: its archive removes the folder, as Paseo does */ worktree?: boolean }
export interface FakeState {
  agents: FakeAgent[]; workspaces: FakeWorkspace[]; schedules: PortSchedule[]; seq: number; calls: Record<string, any>[];
  /** schedules of any target, with their prompt (PaseoPort plans) */
  plans?: PortPlan[];
  /** changes that fail, by their op, with the reason Paseo gives */
  fail?: Record<string, string>;
  /** a daemon that gives a lead an id of its own, not the one Mission chose */
  ignoreId?: boolean;
  /** agents.providers of the daemon's config */
  providerSets?: Record<string, Record<string, unknown>>;
}

export const loadState = (file: string): FakeState => JSON.parse(readFileSync(file, "utf8"));

/** Makes one change and writes it down. Gives what Paseo gives back. */
export function change(file: string, nowMs: number, call: Record<string, any>): any {
  const st = loadState(file), now = new Date(nowMs).toISOString();
  const agent = (id: string): FakeAgent => { const a = st.agents.find((x) => x.id === id); if (!a) throw new Error(`Agent not found: ${id}`); return a; };
  const ws = (id: string): FakeWorkspace => { const w = st.workspaces.find((x) => x.id === id && !x.archivedAt); if (!w) throw new Error(`Workspace not found: ${id}`); return w; };
  let out: any = null;
  // fail.run refuses before the fake records or dispatches a creation.
  if (call.op === "run" && st.fail?.run) throw new BeforeCreate(st.fail.run);
  if (st.fail?.[call.op]) throw new Error(st.fail[call.op]);
  st.calls.push(call);
  switch (call.op) {
    case "run": {
      const w = ws(call.workspace), n = String(++st.seq);
      out = (st.ignoreId ? undefined : call.session?.agentId) ?? call.birth?.agentId ?? `a${n.padStart(7, "0")}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
      st.agents.push({ id: out, title: call.title ?? null, status: "running", labels: call.labels ?? {}, metadata: call.birth?.metadata ?? {}, workspaceId: w.id, cwd: w.dir, createdAt: now, background: false, archivedAt: null });
      break;
    }
    // as Paseo 0.21.3 answers (agent-messages/guidance.js): a queued message is "queued" to an idle agent too
    case "send": {
      const a = agent(call.to);
      out = call.steer ? {} : { deliveryStatus: "queued", guidance: a.status === "running" ? "Message queued: the agent reads it when its turn ends"
        : call.from ? "Queued. The agent is idle, so your message starts a turn in about 2 seconds." : "The agent is idle, so your message starts a turn now." };
      break;
    }
    case "update": { const a = agent(call.id); if (call.name) a.title = call.name; Object.assign(a.labels, call.labels ?? {}); break; }
    case "agent-meta": Object.assign(agent(call.id).metadata, call.metadata); break;
    case "archive": agent(call.id).archivedAt = now; out = now; break;
    case "ws-create": {
      out = `wks_a${String(++st.seq).padStart(15, "0")}`;
      st.workspaces.push({ id: out, name: call.title, dir: call.dir, createdAt: now, metadata: call.metadata ?? {}, background: false, archivedAt: null });
      break;
    }
    // top-level keys replace; null removes the key (Paseo's patch)
    case "ws-meta": { const md = ws(call.id).metadata; for (const [k, v] of Object.entries(call.metadata as Record<string, unknown>)) { if (v === null) delete md[k]; else md[k] = v; } break; }
    case "ws-title": ws(call.id).name = call.title; break;
    case "ws-archive": {
      const w = ws(call.id);
      // Paseo removes the folder of a worktree with its uncommitted files; the branch stays (probe 12-11)
      if (w.worktree) { const g = spawnSync("git", ["-C", w.dir, "worktree", "remove", "--force", w.dir], { encoding: "utf8" }); if (g.status !== 0) throw new Error(g.stderr); }
      w.archivedAt = now; out = now; break;
    }
    case "wt-create": {
      // a real git worktree, so the git that the commands run sees it
      let dir = `${call.repo}.worktrees/${call.branch}`;
      const has = (b: string): boolean => spawnSync("git", ["-C", call.repo, "rev-parse", "-q", "--verify", `refs/heads/${b}`]).status === 0;
      // as Paseo does (worktree.js, 0.22.3): a branch to check out that is only at origin is fetched; one to make that is there already
      // gets another name, <branch>-1, without a word
      if (!call.fresh && !has(call.branch) && spawnSync("git", ["-C", call.repo, "fetch", "-q", "origin", `${call.branch}:${call.branch}`]).status !== 0) throw new Error(`Unknown branch: ${call.branch}`);
      if (call.fresh && has(call.branch)) { dir = `${dir}-1`; call = { ...call, branch: `${call.branch}-1` }; }
      let g = spawnSync("git", ["-C", call.repo, "worktree", "add", "-q", ...(call.fresh ? ["-b", call.branch, dir, call.base] : [dir, call.branch])], { encoding: "utf8" });
      // as Paseo does: a branch checked out elsewhere gets a new branch <branch>-1 from it
      if (g.status !== 0 && !call.fresh && /already (checked out|used by worktree)/.test(g.stderr)) { dir = `${dir}-1`; g = spawnSync("git", ["-C", call.repo, "worktree", "add", "-q", "-b", `${call.branch}-1`, dir, call.branch], { encoding: "utf8" }); }
      if (g.status !== 0) throw new Error(g.stderr.trim());
      const id = `wks_w${String(++st.seq).padStart(15, "0")}`;
      st.workspaces.push({ id, name: call.branch, dir, createdAt: now, metadata: {}, background: false, archivedAt: null, worktree: true });
      out = { id, dir };
      break;
    }
    // as Paseo merges a patch of its config: removeProviders out, the rest key by key
    case "providers-patch": {
      const sets = (st.providerSets ??= {});
      for (const id of call.removeProviders ?? []) delete sets[id];
      for (const [id, set] of Object.entries(call.providers ?? {})) sets[id] = { ...sets[id], ...(set as Record<string, unknown>) };
      break;
    }
    case "pause": { const s = st.schedules.find((x) => x.id === call.id); if (!s) throw new Error(`Schedule not found: ${call.id}`); if (s.status === "completed") throw new Error(`Schedule ${call.id} is already completed`); s.status = "paused"; s.nextRunAt = null; out = s; break; }
    case "plan-set": { const s = (st.plans ?? []).find((x) => x.id === call.id); if (!s) throw new Error(`Schedule not found: ${call.id}`); s.status = call.to === "pause" ? "paused" : "active"; break; }
    case "plan-make": { out = `sch_${String(++st.seq).padStart(6, "0")}`; (st.plans ??= []).push({ ...call.plan, id: out, status: "active" }); break; }
    default: throw new Error(`fake paseo: no such change: ${call.op}`);
  }
  writeFileSync(file, JSON.stringify(st, null, 1));
  return out;
}

/** What a read of Paseo sees. With fail.read no read works: the daemon is not there. */
export function readState(file: string): FakeState { const st = loadState(file); if (st.fail?.read) throw new Error(st.fail.read); return st; }
const live = <T extends { archivedAt: string | null }>(xs: T[]): T[] => xs.filter((x) => !x.archivedAt);
const newestFirst = (A: FakeAgent[]): FakeAgent[] => A.map((a, i) => ({ a, i })).sort((x, y) => Date.parse(y.a.createdAt) - Date.parse(x.a.createdAt) || x.i - y.i).map((e) => e.a);
/** What "paseo ls -g" reads from the daemon: not archived, not in the background, the newest first. */
export const lsAgents = (file: string): FakeAgent[] => newestFirst(live(readState(file).agents).filter((a) => !a.background));
export const lsWorkspaces = (file: string): FakeWorkspace[] => live(readState(file).workspaces).filter((w) => !w.background);

/** The port of the new core. */
export function fakePort(file: string, nowMs: number): PaseoPort {
  const ch = (call: Record<string, any>): any => change(file, nowMs, call);
  return {
    agents: async (view) => (view === "ls" ? lsAgents(file) : live(readState(file).agents)),
    workspaces: async (view) => (view === "ls" ? lsWorkspaces(file) : live(readState(file).workspaces)),
    run: async (r) => ch({ op: "run", ...r, asHuman: true }),
    send: async (to, text, how) => ch({ op: "send", to, text, steer: how.steer, from: how.from, ...(how.fromHost ? { fromHost: how.fromHost } : {}), ...(how.messageId ? { messageId: how.messageId } : {}) }),
    updateAgent: async (id, c) => { ch({ op: "update", id, ...c }); },
    setAgentMetadata: async (id, metadata) => { ch({ op: "agent-meta", id, metadata }); },
    archiveAgent: async (id) => ch({ op: "archive", id }),
    createWorkspace: async (dir, title, metadata) => ch({ op: "ws-create", dir, title, metadata }),
    setWorkspaceMetadata: async (id, metadata) => { ch({ op: "ws-meta", id, metadata }); },
    setWorkspaceTitle: async (id, title) => { ch({ op: "ws-title", id, title }); },
    archiveWorkspace: async (id) => ch({ op: "ws-archive", id }),
    createWorktree: async (r) => ch({ op: "wt-create", ...r }),
    schedules: async () => readState(file).schedules,
    pauseSchedule: async (id) => ch({ op: "pause", id }),
    plans: async () => readState(file).plans ?? [],
    setPlan: async (id, to) => { ch({ op: "plan-set", id, to }); },
    makePlan: async (plan) => ch({ op: "plan-make", plan }),
    providerEntries: async () => readState(file).providerSets ?? {},
    patchProviders: async (patch) => { ch({ op: "providers-patch", ...patch }); },
  };
}

/** The daemon client that the copy of mission-meta gets. */
export function fakeClient(file: string, nowMs: number): Record<string, (...a: any[]) => Promise<any>> {
  const ch = (call: Record<string, any>): any => change(file, nowMs, call);
  return {
    fetchWorkspaces: async () => ({ entries: live(readState(file).workspaces).map((w) => ({ id: w.id, name: w.name, workspaceDirectory: w.dir, createdAt: w.createdAt, metadata: w.metadata })), pageInfo: {} }),
    fetchAgents: async () => ({ entries: readState(file).agents.map((agent) => ({ agent })), pageInfo: {} }),
    setWorkspaceMetadata: async (id: string, metadata: any) => ch({ op: "ws-meta", id, metadata }),
    setWorkspaceTitle: async (id: string, title: string) => ch({ op: "ws-title", id, title }),
    setAgentMetadata: async (id: string, metadata: any) => ch({ op: "agent-meta", id, metadata }),
    createWorkspace: async (r: any) => ({ workspace: { id: ch({ op: "ws-create", dir: r.source.path, title: r.title, metadata: r.metadata }) } }),
    close: async () => {},
  };
}
