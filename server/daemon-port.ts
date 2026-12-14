// The port to Paseo over a connection to the daemon, the way the paseo CLI makes one. The bin opens it only for a
// command that needs Paseo, and only once for a call. The plugin keeps one open: the API a plugin gets from Paseo has
// no schedules, no label change and no receipt for a message, so it cannot give what the paseo CLI gives.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./core/config.ts";
import type { LeadSession } from "../src/mission/types.ts";
import type { PaseoPort, PortAgent, PortSchedule, PortWorkspace } from "./core/port.ts";

const hours = (ms: number): string => {
  const parts: string[] = []; let rest = ms;
  const h = Math.floor(rest / 3600_000); if (h > 0) { parts.push(`${h}h`); rest -= h * 3600_000; }
  const m = Math.floor(rest / 60_000); if (m > 0) { parts.push(`${m}m`); rest -= m * 60_000; }
  const s = Math.floor(rest / 1000); if (s > 0 || parts.length === 0) parts.push(`${s}s`);
  return parts.join("");
};
/** A schedule as "paseo schedule ls" shows it. */
function scheduleRow(s: any): PortSchedule {
  const cadence = s.cadence.type === "cron" ? `cron:${s.cadence.expression}${s.cadence.timezone ? ` (${s.cadence.timezone})` : ""}` : `every:${hours(s.cadence.everyMs)}`;
  const target = s.target.type === "self" ? `self:${s.target.agentId.slice(0, 7)}` : s.target.type === "agent" ? `agent:${s.target.agentId.slice(0, 7)}`
    : `new-agent:${s.target.config.provider}${s.target.config.model ? `/${s.target.config.model}` : ""}`;
  return { id: s.id, name: s.name ?? null, cadence, target, status: s.status, nextRunAt: s.nextRunAt ?? null };
}
const agentOf = (a: any): PortAgent => ({
  id: a.id, title: a.title ?? null, status: a.status, labels: a.labels ?? {}, metadata: a.metadata ?? {}, workspaceId: a.workspaceId ?? null, cwd: a.cwd, createdAt: a.createdAt, background: a.background === true,
});
const workspaceOf = (w: any): PortWorkspace => ({ id: w.id, name: w.name, dir: w.workspaceDirectory, createdAt: w.createdAt, metadata: w.metadata ?? {}, background: w.background === true });

export async function daemonPort(cfg: Config, env: Record<string, string | undefined> = process.env): Promise<{ port: PaseoPort; close: () => Promise<void>; alive: () => boolean }> {
  const { createHostClient } = await import("@getpaseo/client/node");
  const where = env.PASEO_HOST || JSON.parse(readFileSync(join(cfg.paseoHome, "paseo.pid"), "utf8")).listen;
  const secret = (): string | undefined => { try { return readFileSync(join(cfg.paseoHome, "local-credential"), "utf8").trim() || undefined; } catch { return undefined; } };
  const c: any = createHostClient(where, { clientId: "mission", clientType: "cli", localCredential: secret, connectTimeoutMs: 5000, reconnect: { enabled: false } } as any);
  try { await c.connect(); } catch (err) { await c.close().catch(() => {}); throw new Error(`cannot reach the Paseo daemon at ${where}: ${(err as Error).message}`); }
  /** every page of a list */
  const pages = async (fetch: (page: object) => Promise<any>): Promise<any[]> => {
    const all: any[] = []; let cursor: string | undefined;
    do { const r = await fetch({ limit: 200, ...(cursor ? { cursor } : {}) }); all.push(...r.entries); cursor = r.pageInfo?.nextCursor ?? undefined; } while (cursor);
    return all;
  };
  /** the words the paseo CLI puts before the reason of a failure */
  const as = async <T>(what: string, call: () => Promise<T>): Promise<T> => { try { return await call(); } catch (err) { throw new Error(`${what}: ${(err as Error).message}`); } };
  const port: PaseoPort = {
    // "ls" asks as "paseo ls -g" does (the newest first); "all" asks as the doctor of the bash tools does (with the background ones)
    agents: async (view) => (await pages((page) => c.fetchAgents(view === "ls" ? { sort: [{ key: "created_at", direction: "desc" }], page } : { filter: { includeBackground: true }, page })))
      .map((e) => e.agent).filter((a) => !a.archivedAt).map(agentOf),
    workspaces: async (view) => (await pages((page) => c.fetchWorkspaces(view === "ls" ? { page } : { filter: { includeBackground: true }, page })))
      .filter((w) => view === "ls" || !w.archivingAt).map(workspaceOf),
    run: (r) => as("Failed to create agent", async () => {
      const i = r.provider.indexOf("/"), provider = i === -1 ? r.provider : r.provider.slice(0, i), model = i === -1 ? undefined : r.provider.slice(i + 1);
      const s = (r as { session?: LeadSession }).session;
      const w = (await c.fetchWorkspaces({ filter: { query: r.workspace }, page: { limit: 200 } })).entries.find((e: any) => e.id === r.workspace);
      if (!w) throw new Error(`Workspace not found: ${r.workspace}`);
      // no callerAgentId: the lead starts as the human, with no parent
      const a = await c.createAgent({ provider, cwd: w.workspaceDirectory, workspaceId: w.id, title: r.title, modeId: r.mode, model, thinkingOptionId: r.thinking, initialPrompt: r.prompt,
        labels: Object.keys(r.labels).length > 0 ? r.labels : undefined,
        // the session of a lead on Mission's daemon (src/mission/lead-cmds.ts leadSession); the core's RunRequest has none
        ...(s ? { agentId: s.agentId, systemPrompt: s.systemPrompt, mcpServers: s.mcpServers } : {}) });
      return a.id;
    }),
    send: (id, text, how) => as("Failed to send message", async () => (await c.sendAgentMessage(id, text, { sourceAgentId: how.from || undefined, activeTurnBehavior: how.steer ? "steer" : undefined })) ?? {}),
    updateAgent: (id, change) => as("Failed to update agent", async () => { await c.updateAgent(id, change); }),
    setAgentMetadata: async (id, metadata) => { await c.setAgentMetadata(id, metadata); },
    archiveAgent: (id) => as("Failed to archive agent", async () => (await c.archiveAgent(id)).archivedAt),
    createWorkspace: async (dir, title, metadata) => {
      const r = await c.createWorkspace({ source: { kind: "directory", path: dir }, title, metadata });
      if (!r.workspace?.id) throw new Error(r.error ?? "no workspace");
      return r.workspace.id;
    },
    setWorkspaceMetadata: async (id, metadata) => { await c.setWorkspaceMetadata(id, metadata); },
    setWorkspaceTitle: async (id, title) => { await c.setWorkspaceTitle(id, title); },
    archiveWorkspace: async (id) => {
      const r = await c.archiveWorkspace(id);
      if (r.error) throw new Error(r.error);
      if (!r.archivedAt) throw new Error("Workspace archive did not return an archive timestamp");
      return r.archivedAt;
    },
    // as "paseo worktree create" asks: --mode branch-off --new-branch <branch> --base <base>, or --mode checkout-branch
    createWorktree: (r) => as("Failed to create worktree", async () => {
      const x = await c.createPaseoWorktree(r.fresh ? { cwd: r.repo, worktreeSlug: r.branch, action: "branch-off", refName: r.base } : { cwd: r.repo, action: "checkout", refName: r.branch });
      if (!x.workspace?.id || x.error) throw new Error(x.error ?? "no workspace returned");
      if (!x.workspace.workspaceDirectory) throw new Error("workspace directory missing from daemon response");
      return { id: x.workspace.id, dir: x.workspace.workspaceDirectory };
    }),
    schedules: async () => {
      const r = await c.scheduleList();
      if (r.error) throw new Error(r.error);
      return r.schedules.filter((s: any) => s.target.type === "new-agent").map(scheduleRow);
    },
    pauseSchedule: async (id) => {
      const have = await c.scheduleInspect({ id });
      if (have.error || !have.schedule || have.schedule.target.type !== "new-agent") throw new Error(have.error ?? `Schedule not found: ${id}`);
      const r = await c.schedulePause({ id });
      if (r.error || !r.schedule) throw new Error(r.error ?? `Failed to pause schedule: ${id}`);
      return scheduleRow(r.schedule);
    },
    // terminals, as the Paseo app shows them (mission term)
    openTerminal: (r) => as("Failed to create terminal", async () => {
      const made = await c.createTerminal(r.cwd, r.name, undefined, { workspaceId: r.workspaceId, command: r.command, args: r.args });
      if (!made.terminal) throw new Error(made.error ?? "Paseo made no terminal");
      return String(made.terminal.id);
    }),
    followTerminal: (id, chunk, signal) => new Promise<string>((done) => {
      const words = new TextDecoder();
      // the first answer replays the screen; then each output; the stream's end says the terminal is gone
      const owned = c.observeTerminal(id, (e: any) => {
        const bytes = e.type === "output" ? e.data : e.replay?.type === "data" ? e.replay.data : null;
        if (bytes) chunk(words.decode(bytes, { stream: true }));
      });
      const end = (why: string): void => { owned.release().catch(() => {}); done(why); };
      owned.ready.then((first: any) => { if (first?.error) end(String(first.error)); }, (err: unknown) => end(err instanceof Error ? err.message : String(err)));
      owned.subscribe({ snapshot: () => {}, update: (m: any) => { if (m.type === "terminal_stream_exit") end(m.payload?.error ?? ""); } });
      if (signal.aborted) end("stopped");
      else signal.addEventListener("abort", () => end("stopped"), { once: true });
    }),
    killTerminal: (id) => as("Failed to kill terminal", async () => { await c.killTerminal(id); }),
  };
  // the client does not connect again by itself: who keeps the port asks "alive" and makes a new one
  return { port, close: async () => { await c.close().catch(() => {}); }, alive: () => c.isConnected === true };
}
