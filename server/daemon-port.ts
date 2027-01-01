import { LIMIT, MODEL_LIMIT, REFUSED } from "mission-core/accounts.ts";
import { RecoveryRefused } from "./recovery-receipt.ts";
import { providerFamily } from "../shared/provider-mode.ts";
import { modelOffers, profileThinking, selectable } from "../shared/role-defaults.ts";
import { loginReading, profileUsage, windowsOf } from "./profile-usage.ts";
import { tokenKeys } from "./token-room.ts";
import { BeforeCreate, OldHost } from "../shared/home-launch.ts";
import { noAnswer } from "../shared/no-answer.ts";
import { soon } from "../shared/start-gate.ts";
// The port to Paseo over a connection to the daemon, the way the paseo CLI makes one. The bin opens it only for a
// command that needs Paseo, and only once for a call. The plugin keeps one open: the API a plugin gets from Paseo has
// no schedules, no label change and no receipt for a message, so it cannot give what the paseo CLI gives.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { LEAD_POINTER } from "./both-port.ts";
import { manyPort } from "./many-port.ts";
import { terminalVisibility } from "./terminal-visibility.ts";
import { type Config, configPath } from "./core/config.ts";
import type { RunRequest as LeadRun } from "mission-core/types.ts";
import type { PaseoPort, PortAgent, PortPlan, PortSchedule, PortTerminal, PortWorkspace } from "./core/port.ts";

// Local commands also produce assistant messages. A stopped model can have text without usage metrics.
function replyProof(e: any): { proof?: "prompt" | "reply"; turnId?: string } {
  const item = e.item, text = typeof item?.text === "string" ? item.text.trim() : "";
  if (!text || item.error || item.isError || item.is_error || e.error || e.isError) return {};
  const turn = typeof e.turnId === "string" ? { turnId: e.turnId } : {};
  if (item.type === "user_message" && !text.startsWith("/")) return { ...turn, proof: "prompt" };
  if (item.type !== "assistant_message" || /^\[(?:System )?Error\]/i.test(text) || LIMIT.test(text) || MODEL_LIMIT.test(text) || REFUSED.test(text)) return {};
  return { ...turn, proof: "reply" };
}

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
  return { id: s.id, name: s.name ?? null, cadence, target, ...(s.target.type === "new-agent" ? { cwd: s.target.config.cwd } : { agentId: s.target.agentId }), status: s.status, nextRunAt: s.nextRunAt ?? null };
}
/** The files of a unified diff: its headers (diff --git, ---, +++, rename and copy from/to), never a line of a hunk (a
 *  hunk's own counts say where it ends). unsure: a name Git quoted (an escape, a space), which this does not decode. */
export function diffFiles(text: string): { files: string[]; unsure: boolean } {
  const files: string[] = [];
  let unsure = false, old = 0, now = 0;
  for (const l of text.split(/\r?\n/)) {
    if (old > 0 || now > 0) {
      const c = l[0] ?? " ";
      if (c === " " || c === "-" || c === "+" || c === "\\") { if (c !== "+" && c !== "\\") old--; if (c !== "-" && c !== "\\") now--; continue; }
      old = 0; now = 0;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(l);
    if (hunk) { old = Number(hunk[1] ?? 1); now = Number(hunk[2] ?? 1); continue; }
    const head = /^(?:diff --git |--- |\+\+\+ |rename from |rename to |copy from |copy to )(.*)$/.exec(l);
    if (!head) continue;
    if (head[1].includes('"')) { unsure = true; continue; }
    const git = /^diff --git a\/(.+) b\/(.+)$/.exec(l);
    const names = git ? [git[1], git[2]] : l.startsWith("diff --git ") ? [] : [l.startsWith("--- ") || l.startsWith("+++ ") ? head[1].split("\t")[0].replace(/^[ab]\//, "") : head[1]];
    if (l.startsWith("diff --git ") && !git) unsure = true;
    files.push(...names.filter((x) => x !== "/dev/null" && x !== ""));
  }
  return { files, unsure };
}
/** The files a prompt would touch, as its structured detail or input names them (an edit, a write, a read; Claude's
 *  file_path, notebook_path or path; a shell's folder, Codex's input.cwd; each file of a Codex patch, whose edit names its
 *  first file only, and the place a move goes, "Moved to:"). Modes without verified review use these paths to check the worktree. */
const pathsOf = (p: any): { paths?: string[]; unsure?: true } => {
  const diff = typeof p?.detail?.unifiedDiff === "string" ? diffFiles(p.detail.unifiedDiff) : { files: [], unsure: false };
  // Codex's move notice is the whole of its newString ("\n\nMoved to: <path>"); the words in an edit's text are no move
  const move = typeof p?.detail?.newString === "string" ? /^\s*Moved to: ([^\r\n]+?)\s*$/.exec(p.detail.newString) : null, moved = move ? [move[1]] : [];
  const all = [p?.detail?.filePath, p?.input?.file_path, p?.input?.notebook_path, p?.input?.path, p?.input?.cwd, p?.detail?.cwd, ...(Array.isArray(p?.detail?.filePaths) ? p.detail.filePaths : []), ...diff.files, ...moved].filter((x): x is string => typeof x === "string" && x !== "");
  return { ...(all.length > 0 ? { paths: [...new Set(all)] } : {}), ...(diff.unsure ? { unsure: true as const } : {}) };
};
/** Background work of its own that runs. A schedule that targets the agent is a heartbeat item of it: not work that runs (the migrate proof,
 *  scripts/ops-migrate.ts: a lead with a schedule was never idle) */
const jobsOf = (a: any): number => typeof a.backgroundWork?.count === "number" ? a.backgroundWork.count - (typeof a.backgroundWork.heartbeatCount === "number" ? a.backgroundWork.heartbeatCount : 0) : 0;
/** What else keeps it busy: a turn runs or is queued, a permission is open, or it waits on other agents. Paseo's waitingOn counts its background work too. */
const heldOf = (a: any): boolean => a.activeTurn != null || a.nextTurnPending === true || (Array.isArray(a.pendingPermissions) && a.pendingPermissions.length > 0) || (typeof a.waitingOn === "number" && a.waitingOn > Math.max(0, jobsOf(a)));
const agentOf = (a: any): PortAgent => ({
  id: a.id, title: a.title ?? null, status: a.status, labels: a.labels ?? {}, metadata: a.metadata ?? {}, workspaceId: a.workspaceId ?? null, cwd: a.cwd, createdAt: a.createdAt, background: a.background === true,
  ...(typeof a.provider === "string" ? { provider: a.provider, model: a.model ?? null, thinking: a.thinkingOptionId ?? null } : {}),
  ...(typeof a.runtimeInfo?.extra?.runtimeModel === "string" ? { runtimeModel: a.runtimeInfo.extra.runtimeModel } : {}),
  ...(typeof a.currentModeId === "string" || typeof a.provider === "string" ? { mode: a.currentModeId ?? null } : {}),
  ...(typeof a.lastError === "string" ? { lastError: a.lastError } : {}), ...(typeof a.updatedAt === "string" ? { updatedAt: a.updatedAt } : {}),
  ...(typeof a.lastUsage?.contextWindowUsedTokens === "number" ? { contextTokens: a.lastUsage.contextWindowUsedTokens } : {}),
  ...(typeof a.lastUsage?.inputTokens === "number" ? { inputTokens: a.lastUsage.inputTokens } : {}),
  ...(typeof a.activeTurn?.turnId === "string" ? { activeTurnId: a.activeTurn.turnId } : {}), ...(typeof a.activeTurn?.startedAt === "string" ? { activeTurnAt: a.activeTurn.startedAt } : {}),
  ...(typeof a.lastUserMessageAt === "string" ? { lastUserMessageAt: a.lastUserMessageAt } : {}),
  // its open permission prompts, for mission doer answer
  ...(Array.isArray(a.pendingPermissions) && a.pendingPermissions.length > 0
    ? { asks: a.pendingPermissions.map((p: any) => ({ id: String(p.id), ...(typeof p.provider === "string" ? { provider: p.provider } : {}), name: String(p.name ?? ""), kind: String(p.kind ?? ""), ...(typeof p.title === "string" ? { title: p.title } : {}), ...(p.kind === "question" && p.input?.questions?.length === 1 ? { options: (p.input.questions[0].options ?? []).map((o: any) => String(o?.label ?? "")) } : {}), ...pathsOf(p) })) } : {}),
  busy: heldOf(a) || jobsOf(a) > 0,
  ...(!heldOf(a) && jobsOf(a) > 0 ? { jobOnly: true as const } : {}),
});
const workspaceOf = (w: any): PortWorkspace => ({ id: w.id, name: w.name, dir: w.workspaceDirectory, createdAt: w.createdAt, metadata: w.metadata ?? {}, background: w.background === true });

/** The client id of one connection. Paseo keys a session by it (websocket-server.js sessionConnectionKey): a second
 *  connection with the same id resumes that session and takes it over, which closes the first one's host routes. Two
 *  mission commands at once (a remote check and a status) each need their own. */
export const clientIdOf = (): string => `mission-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;

/** connectMs: how long the first connect may take (the second daemon of bothDaemons waits less). */
export async function daemonPort(cfg: Config, env: Record<string, string | undefined> = process.env, connectMs = 5000, connect = daemonClient): Promise<{ port: PaseoPort; close: () => Promise<void>; alive: () => boolean }> {
  const c = await connect(cfg, env, connectMs);
  // the client does not connect again by itself: who keeps the port asks "alive" and makes a new one
  return { port: portOn(c, !env.PASEO_HOST), close: async () => { await c.close().catch(() => {}); }, alive: () => c.isConnected === true };
}

/** Mission's own daemon did not let hostLink in: that says nothing of the host behind it. */
export class HomeSilent extends Error {}

/** Only a failed attempt to open the route, confirmed offline by the same home connection. */
export class OfflineRoute extends Error {
  readonly hosts: readonly { serverId: string | null; label: string | null }[];
  constructor(hosts: OfflineRoute["hosts"]) { super("the enabled route is offline"); this.hosts = hosts; }
}

/** A host that Mission's daemon is connected to (Settings > Hosts), through a client of that daemon: closing the link
 *  closes both. */
export async function hostLink(cfg: Config, serverId: string, env: Record<string, string | undefined> = process.env, confirm = false): Promise<Awaited<ReturnType<typeof hostPort>>> {
  const c = await daemonClient(cfg, env, 5000).catch((err: unknown) => { throw new HomeSilent(err instanceof Error ? err.message : String(err)); });
  try {
    const l = await hostPort(c, serverId, confirm);
    return { ...l, close: async () => { await l.close(); await c.close().catch(() => {}); } };
  } catch (err) { await c.close().catch(() => {}); throw err; }
}

/** How a client reaches the daemon of a home, from its paseo.pid: Paseo 0.22's owner socket (Unix, private), where the
 *  owner gets in with no password; else (a Paseo before 0.22) the socket it listens on, with the home's token, which such
 *  a daemon with a password lets in. host: PASEO_HOST, when it names the daemon; the home's token goes only to its own socket. */
export function homeReach(home: string, host = ""): { where: string; legacy: string } {
  const pidFile = join(home, "paseo.pid");
  const lock = host ? (() => { try { return JSON.parse(readFileSync(pidFile, "utf8")); } catch { return null; } })() : JSON.parse(readFileSync(pidFile, "utf8"));
  const where: string = host || lock.ownerEndpoint || lock.listen;
  // PASEO_HOST may name another daemon, or a 0.22 owner socket, which refuses that token
  // one spelling per daemon: a Unix socket by its full path, an address with no tcp://
  const bare = (s: string): string => (/^(unix:\/\/|\/|\.)/.test(s) ? resolve(s.replace(/^unix:\/\//, "")) : s.replace(/^tcp:\/\//, ""));
  const legacy = !lock || lock.ownerEndpoint || bare(where) !== bare(lock.listen) ? "" : (() => { try { return readFileSync(join(home, "local-credential"), "utf8").trim(); } catch { return ""; } })();
  return { where, legacy };
}

/** A connected client of the daemon of cfg.paseoHome (PASEO_HOST wins), as the paseo CLI reaches it. */
export async function daemonClient(cfg: Config, env: Record<string, string | undefined>, connectMs: number): Promise<any> {
  const { createHostClient } = await import("@getpaseo/client/node");
  const { where, legacy } = homeReach(cfg.paseoHome, env.PASEO_HOST);
  const c: any = createHostClient(where, { clientId: clientIdOf(), clientType: "cli", ...(legacy ? { legacyLocalCredential: legacy } : {}), connectTimeoutMs: connectMs, reconnect: { enabled: false } } as any);
  try { await c.connect(); } catch (err) { await c.close().catch(() => {}); throw new Error(`cannot reach the Paseo daemon at ${where}: ${(err as Error).message}`); }
  return c;
}

/** Paseo's words for a workspace that is not there ("Workspace wks_... not found", "Workspace not found: ..."), and for nothing else */
export const workspaceGone = (said: string): boolean => /\bworkspace (\S+ )?not found\b/i.test(said);

/** The port over one client of a daemon: a client of the daemon itself, or one routed to a host through it (hostPort). */
export function portOn(c: any, localProfiles = false, unread?: (line: string) => void): PaseoPort {
  const profiles = async (ids: string[]) => {
    const providers = c.getDaemonConfig ? (await c.getDaemonConfig()).config?.providers ?? {} : {};
    const bases = Object.fromEntries(Object.entries(providers).flatMap(([id, p]: [string, any]) => (typeof p?.extends === "string" ? [[id, p.extends]] : [])));
    return { bases, keys: await tokenKeys(providers, ids, localProfiles) };
  };
  /** The models of a login that may be picked (shared/role-defaults.ts selectable). */
  const pickable = async (provider: string, cwd: string): Promise<any[]> => {
    const r: any = await c.listProviderModels(provider, { cwd });
    if (r?.error || !Array.isArray(r?.models)) throw new Error(String(r?.error ?? "no list"));
    return r.models.filter(selectable);
  };
  const visible = terminalVisibility((id) => c.fetchWorkspace(id, { timeout: 3000 }), Date.now);
  /** every page of a list */
  const pages = async (fetch: (page: object) => Promise<any>): Promise<any[]> => {
    const all: any[] = []; let cursor: string | undefined;
    do { const r = await fetch({ limit: 200, ...(cursor ? { cursor } : {}) }); all.push(...r.entries); cursor = r.pageInfo?.nextCursor ?? undefined; } while (cursor);
    return all;
  };
  /** the words the paseo CLI puts before the reason of a failure */
  const as = async <T>(what: string, call: () => Promise<T>): Promise<T> => { try { return await call(); } catch (err) { throw new Error(`${what}: ${(err as Error).message}`, { cause: err }); } };
  const sender = ({ from, fromHost }: { from: string; fromHost?: string }) => {
    const f = c.getLastServerInfoMessage?.()?.features;
    if (from === "" || (f && (f.agentMessageProvenance !== true || (fromHost && f.agentMessageBatching !== true)))) return {};
    return { sourceAgentId: from, ...(fromHost ? { sourceAgentServerId: fromHost } : {}) };
  };
  const moveRoster = () => {
    const seen = new Set<string>();
    let count = 0, total: number | undefined;
    return pages(async page => {
      const reply = await c.fetchAgents({ filter: { includeBackground: true }, page });
      const { nextCursor, hasMore, totalCount } = reply.pageInfo;
      count += reply.entries.length;
      if (totalCount !== undefined) {
        if (total !== undefined && totalCount !== total) throw new Error("Incomplete roster");
        total = totalCount;
      }
      if (!hasMore && total !== undefined && count !== total) throw new Error("Incomplete roster");
      if (nextCursor !== null) {
        if (typeof nextCursor !== "string" || !nextCursor || seen.has(nextCursor)) throw new Error("Incomplete roster");
        seen.add(nextCursor);
      }
      if (hasMore !== (nextCursor !== null)) throw new Error("Incomplete roster");
      return reply;
    });
  };
  // Partial pages can witness a message, but never its absence or the last switch.
  type Cursor = { epoch: string; seq: number };
  const timelinePage = async (id: string, limit: number, cursor?: Cursor) => {
    const p = await c.fetchAgentTimeline(id, { ...(cursor ? { direction: "before", cursor } : { direction: "tail" }), limit, projection: "projected" });
    const entries: any[] = Array.isArray(p.entries) ? p.entries : [], start: Cursor | null = p.startCursor;
    const valid = typeof p.epoch === "string" && p.epoch !== "" && (!cursor || (p.epoch === cursor.epoch && entries.length > 0))
      && (start == null || (start.epoch === p.epoch && Number.isSafeInteger(start.seq) && start.seq >= 0 && (!cursor || start.seq < cursor.seq)));
    const next = valid && p.hasOlder === true && entries.length ? start : null;
    const whole = valid && p.error == null && p.gap === false && p.reset === false && p.staleCursor === false
      && (p.hasOlder === false || next != null) && typeof p.hasNewer === "boolean" && (cursor !== undefined || !p.hasNewer)
      && Array.isArray(p.entries) && entries.every(e => typeof e?.item?.type === "string");
    return { entries, whole, next };
  };
  /** A message by its id, in the queue and then in the timeline, which is the way that it goes. none: both were read whole, and it is in neither.
   *  since: a time by this daemon's own clock that the message came after; with none the timeline is read to its start. fault: neither read at all. */
  const lookFor = async (id: string, messageId: string, since?: string): Promise<{ stands: "seen" | "none" | "unread"; fault?: unknown }> => {
    const inQueue = async (): Promise<"seen" | "none" | "unread"> => {
      const q = await c.listAgentQueue(id);
      return !Array.isArray(q.items) ? "unread" : q.items.some((i: any) => i?.id === messageId) ? "seen" : "none";
    };
    const inTimeline = async (): Promise<"seen" | "none" | "unread"> => {
      const floor = since ? Date.parse(since) - 3600e3 : NaN;
      let cursor: Cursor | undefined, complete = true;
      for (;;) {
        const { entries, whole, next } = await timelinePage(id, 200, cursor);
        if (entries.some(e => e?.item?.type === "user_message" && (e.item.messageId === messageId || e.item.clientMessageId === messageId)
          // with a sender it is shown as a call of its own (Paseo's agent-messages/envelope.js projectAgentMessage)
          || e?.item?.type === "tool_call" && e.item.callId === "paseo-agent-message:" + messageId)) return "seen";
        complete &&= whole;
        const oldest = Date.parse(entries[0]?.timestamp ?? "");
        if (!next || (Number.isFinite(floor) && Number.isFinite(oldest) && oldest < floor)) return complete ? "none" : "unread";
        cursor = next;
      }
    };
    const [[q], [t]] = [await Promise.allSettled([inQueue()]), await Promise.allSettled([inTimeline()])], said = [q, t].map((r) => (r.status === "fulfilled" ? r.value : "unread"));
    if (said.includes("seen")) return { stands: "seen" };
    return { stands: said.every((r) => r === "none") ? "none" : "unread", ...(q.status === "rejected" && t.status === "rejected" ? { fault: t.reason } : {}) };
  };
  const answering = new Set<string>();
  const port: PaseoPort = {
    // "ls" asks as "paseo ls -g" does (the newest first); "all" asks as the doctor of the bash tools does (with the background ones)
    agents: async (view) => (await pages((page) => c.fetchAgents(view === "ls" ? { sort: [{ key: "created_at", direction: "desc" }], page } : { filter: { includeBackground: true }, page })))
      .map((e) => e.agent).filter((a) => !a.archivedAt).map(agentOf),
    workspaces: async (view) => (await pages((page) => c.fetchWorkspaces(view === "ls" ? { page } : { filter: { includeBackground: true }, page })))
      .filter((w) => view === "ls" || !w.archivingAt).map(workspaceOf),
    run: async (r) => {
      let dispatched = false;
      try {
        const i = r.provider.indexOf("/"), provider = i === -1 ? r.provider : r.provider.slice(0, i), model = i === -1 ? undefined : r.provider.slice(i + 1);
        const s = r.session;
        if (s && r.birth && s.agentId !== r.birth.agentId) throw new Error("Mission MCP agent differs from the birth id");
        const w = (await c.fetchWorkspaces({ filter: { query: r.workspace }, page: { limit: 200 } })).entries.find((e: any) => e.id === r.workspace);
        if (!w) throw new Error(`Workspace not found: ${r.workspace}`);
        // The id, the key and the tag must go with the create itself. The client drops or refuses them for a host without
        // these features only after this call has begun, when nothing says whether it was sent.
        const can = r.birth || r.once ? c.getLastServerInfoMessage?.()?.features : undefined;
        if (r.birth && (can?.creationLifecycle !== true || can?.entityMetadata !== true)) throw new OldHost("the Paseo of this host cannot promise to start a doer only once: update it");
        // no callerAgentId: the lead starts as the human, with no parent
        // Read Mission's named defaults on the daemon actually starting this lead, after rotation.
        const config = r.labels.role === "lead" && c.getDaemonConfig ? (await c.getDaemonConfig()).config : undefined;
        if (config?.providers?.[provider]?.enabled === false) throw new Error("Lead profile disabled. Choose an enabled account.");
        const defaults = config?.agentProfiles?.find((one: { provider: string; id: string }) => one.provider === provider && one.id === "mission-" + provider);
        let profiled = profileThinking(defaults, model, r.selectedRole);
        // an effort that the config names goes before the profile's, if the model offers it; no list, no change
        if (profiled && r.namedEffort && r.thinking !== profiled && modelOffers(await soon(pickable(provider, w.workspaceDirectory)), model ?? defaults?.model, r.thinking)) profiled = undefined;
        const request = { provider, cwd: w.workspaceDirectory, workspaceId: w.id, title: r.title, modeId: r.mode || undefined, model: model ?? defaults?.model, thinkingOptionId: profiled ?? r.thinking, initialPrompt: s?.mcpServers.mission
            ? r.prompt + "\nIf the mission MCP server is missing or fails to start, report the missing tools and any error before continuing." : r.prompt,
          // The open hook sees no saved servers. Give it a durable marker in the same creation.
          labels: s?.mcpServers.mission ? { ...r.labels, missionTools: "mcp" } : Object.keys(r.labels).length > 0 ? r.labels : undefined,
          ...(s ? { agentId: s.agentId, ...(s.systemPrompt ? { systemPrompt: s.systemPrompt } : {}), mcpServers: s.mcpServers } : {}),
          // a lead's launch by its key, so that what became of it can be read; an older daemon starts it with none
          ...(r.once && can?.creationLifecycle === true ? { idempotencyKey: r.once } : {}),
          ...(r.birth ? { agentId: r.birth.agentId, idempotencyKey: r.birth.key, metadata: r.birth.metadata } : {}) };
        dispatched = true;
        // this client does not reconnect, and a create it sent before its connection went never settles: say so at once,
        // or the caller holds the mission until its own time limit
        let off: (() => void) | undefined;
        const gone = new Promise<never>((_, fail) => { if (r.birth || r.once) off = c.subscribeConnectionStatus?.((s: { status: string }) => { if (s.status === "disconnected" || s.status === "disposed") fail(new Error("the connection to the daemon went away before its answer")); }); });
        try { return (await Promise.race([c.createAgent(request), gone]) as { id: string }).id; }
        finally { off?.(); }
      } catch (err) {
        const message = "Failed to create agent: " + (err instanceof Error ? err.message : String(err));
        throw dispatched ? new Error(message) : err instanceof OldHost ? err : new BeforeCreate(message);
      }
    },
    // always a behaviour: with none and no sender, Paseo interrupts the running turn and clears its pending permissions
    // (server session.js handleSendAgentMessageRequest: send() with "interrupt", clearPendingPermissions true). "queue" waits for
    // the turn's end; a host below 0.18.2 refuses it with no sender (the client says "Update the Paseo host..."): that error
    // goes on to the caller, never a fall back to the interrupt.
    // The sender goes with it, so Paseo shows the message as that agent's and not as the human's. A host too old to take one
    // gets the message with none (its head line says whose it is); the client would refuse it.
    send: (id, text, how) => as("Failed to send message", async () => (await c.sendAgentMessage(id, text, { ...sender(how), activeTurnBehavior: how.interrupt ? "interrupt" : how.steer ? "steer" : "queue", ...(how.messageId ? { messageId: how.messageId } : {}) })) ?? {}),
    // a read: with no subscription the daemon only says what it has on disk of this creation
    creation: (key) => as("Failed to read the creation", async () => {
      // an older daemon surely keeps no record of one
      const info = c.getLastServerInfoMessage?.();
      if (info && info.features?.creationLifecycle !== true) return null;
      const r = await c.sendCorrelatedSessionRequest({ message: { type: "creation.subscribe.request", kind: "agent", idempotencyKey: key, subscribe: false }, responseType: "creation.subscribe.response", timeout: 15_000 });
      // it was made, and its agent was removed since: nothing is being made any more
      if (r.error && /no longer exists/i.test(r.error)) return { phase: "completed", agentId: null, error: String(r.error), failedStage: null, outcomeUnknown: false };
      if (r.error) throw new Error(r.error);
      const s = r.snapshot;
      return s ? { phase: String(s.phase), agentId: s.agentId ?? null, error: s.error ?? null, failedStage: s.failedStage ?? null, outcomeUnknown: s.outcomeUnknown === true } : null;
    }),
    startsOnce: async () => { const f = c.getLastServerInfoMessage?.()?.features; return f?.creationLifecycle === true && f?.entityMetadata === true; },
    serverId: async () => c.getLastServerInfoMessage?.()?.serverId ?? null,
    updateAgent: (id, change) => as("Failed to update agent", async () => { await c.updateAgent(id, change); }),
    setAgentMetadata: async (id, metadata) => { await c.setAgentMetadata(id, metadata); },
    archiveAgent: (id) => as("Failed to archive agent", async () => (await c.archiveAgent(id)).archivedAt),
    cancelAgent: (id) => as("Failed to cancel agent", async () => { await c.cancelAgent(id); }),
    // one call for each thing given (mission doer set): the mode, the model, the thinking option
    setAgent: (id, ch) => as("Failed to set agent", async () => {
      if (ch.mode !== undefined) await c.setAgentMode(id, ch.mode);
      if (ch.model !== undefined) await c.setAgentModel(id, ch.model);
      if (ch.thinking !== undefined) await c.setAgentThinkingOption(id, ch.thinking);
    }),
    // an open permission prompt (mission doer answer): allow, or deny with the why as its message
    // waits for the daemon to say how the prompt was resolved: a prompt the human answered first, or one that went, is
    // no answer of the lead's (no decided: line after it)
    // one answer to a prompt at a time on this client: Paseo's resolution would end both waits
    answerAgent: (id, rid, x) => as("Failed to answer agent", async () => {
      const k = `${id} ${rid}`;
      if (answering.has(k)) throw new Error(`an answer to prompt ${rid} runs already`);
      answering.add(k);
      try {
        const r = await c.respondToPermissionAndWait(id, rid, x.allow ? { behavior: "allow", ...(x.option !== undefined ? { selectedActionId: x.option } : {}) } : { behavior: "deny", message: x.why });
        const got = r?.resolution?.behavior, msg = r?.resolution?.message;
        if (got !== (x.allow ? "allow" : "deny") || (!x.allow && msg !== x.why)) throw new Error(`prompt ${rid} was resolved as ${String(got ?? "nothing")}, not by this answer`);
      } finally { answering.delete(k); }
    }),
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
      return r.schedules.filter((s: any) => s.target.type === "new-agent" || (["self", "agent"].includes(s.target.type) && s.target.agentId)).map(scheduleRow);
    },
    pauseSchedule: async (id, agentId) => {
      const have = await c.scheduleInspect({ id });
      const target = have.schedule?.target;
      const same = agentId ? target?.agentId === agentId && ["self", "agent"].includes(target.type) : target?.type === "new-agent";
      if (have.error || !same) throw new Error(have.error ?? `Schedule not found: ${id}`);
      const r = await c.schedulePause({ id });
      if (r.error || !r.schedule) throw new Error(r.error ?? `Failed to pause schedule: ${id}`);
      return scheduleRow(r.schedule);
    },
    plans: async () => {
      const r = await c.scheduleList();
      if (r.error) throw new Error(r.error);
      // the list gives summaries, with no runs: a schedule with a cap is read whole, so a copy gets only the runs left
      // (undefined: not known; a migrate does not copy that one)
      const ranOf = async (s: any): Promise<number | undefined> => {
        if (Array.isArray(s.runs)) return s.runs.length;
        if (s.maxRuns === null || s.maxRuns === undefined) return 0;
        const x = await c.scheduleInspect({ id: s.id }).catch(() => null);
        return x && !x.error && Array.isArray(x.schedule?.runs) ? x.schedule.runs.length : undefined;
      };
      return Promise.all(r.schedules.map(async (s: any): Promise<PortPlan> => ({ id: s.id, name: s.name ?? null, status: s.status, prompt: s.prompt, cadence: s.cadence, target: s.target, maxRuns: s.maxRuns ?? null, expiresAt: s.expiresAt ?? null, ...await ranOf(s).then((ran) => (ran === undefined ? {} : { ran })) })));
    },
    setPlan: async (id, to) => {
      const r = to === "pause" ? await c.schedulePause({ id }) : await c.scheduleResume({ id });
      if (r.error || !r.schedule) throw new Error(r.error ?? `Failed to ${to} schedule: ${id}`);
    },
    makePlan: async (p) => {
      const r = await c.scheduleCreate({ prompt: p.prompt, name: p.name, cadence: p.cadence, target: p.target, ...(p.maxRuns !== null ? { maxRuns: p.maxRuns } : {}), ...(p.expiresAt !== null ? { expiresAt: p.expiresAt } : {}) } as any);
      if (r.error || !r.schedule?.id) throw new Error(r.error ?? "Failed to create schedule");
      return String(r.schedule.id);
    },
    // each account's usage, as the Paseo app shows it (mission/account-auto-rotation)
    heartbeat: (h) => as("Failed to create agent", async () => {
      const room = (fresh: string) => c.createWorkspace({ source: { kind: "directory", path: h.dir }, title: "mission heartbeat", background: true, idempotencyKey: "mission-heartbeat:" + h.dir + fresh });
      let listed = false;
      const make = async (fresh = ""): Promise<string> => {
        // one that is there and not archived first (a fresh one made after an archive has its own key)
        const list = await c.fetchWorkspaces({ filter: { includeBackground: true, query: "mission heartbeat" }, page: { limit: 200 } }).catch(() => null);
        listed = !!list?.entries;
        const live = list?.entries
          ?.find((e: any) => e.name === "mission heartbeat" && e.background === true && e.workspaceDirectory === h.dir && !e.archivedAt && !e.archivingAt);
        let w = live && !fresh ? { workspace: live } : await room(fresh);
        // a workspace someone archived keeps its key: a fresh one (as the broker's); only then, so a chat that fails
        // to start for another reason makes no new workspace each beat
        if (w?.workspace && (w.workspace.archivedAt || w.workspace.archivingAt)) w = await room(":" + String(Date.now()));
        if (!w?.workspace?.id) throw new Error("no workspace for the heartbeat on " + h.dir + ": " + String(w?.error ?? "no reason"));
        const a = await c.createAgent({ provider: h.account, cwd: h.dir, workspaceId: String(w.workspace.id), title: "heartbeat " + h.account, model: h.model,
          ...(h.thinking ? { thinkingOptionId: h.thinking } : {}), initialPrompt: h.prompt, labels: { role: "heartbeat", account: h.account, owner: h.owner }, background: true });
        return String(a.id);
      };
      // a workspace whose archive the reply does not show, or one deleted since, whose id its key still gives back: a fresh one, when
      // the start says so. For a deleted one only with a list that reads: with none the next beat would not find it, and make one more
      return make().catch(async (e: unknown) => {
        const said = e instanceof Error ? e.message : String(e);
        if (!/archiv/i.test(said) && !(listed && workspaceGone(said))) throw e;
        return make(":" + String(Date.now()));
      });
    }),
    // the list names a harness, not a profile: with two of one harness each has the reading of an agent of its own (server/profile-usage.ts)
    usage: (pick) => as("Failed to list provider usage", async () =>
      profileUsage(c, ((await c.listProviderUsage()).providers ?? []).map((p: any) => ({ id: p.providerId, status: p.status, error: p.error ?? "", windows: windowsOf(p.windows) })), {
        agents: async () => (await pages((page) => c.fetchAgents({ filter: { includeBackground: true }, page }))).map((e) => e.agent), ...(unread ? { unread } : {}), ...(pick ? { pick } : {}) })),
    providers: () => as("Failed to list providers", async () =>
      ((await c.getProvidersSnapshot({})).entries ?? []).filter((e: any) => e.enabled !== false).map((e: any) => String(e.provider))),
    // each provider's base in the daemon's config ("extends"): a profile account of claude is claude (idle compaction)
    providerBases: () => as("Failed to read the daemon config", async () => (await profiles([])).bases),
    ...(c.getDaemonConfig ? { providerEntries: () => as("Failed to read the daemon config", async () => (await c.getDaemonConfig()).config?.providers ?? {}) } : {}),
    ...(c.patchDaemonConfig ? { patchProviders: (patch: { providers?: Record<string, unknown>; removeProviders?: string[] }) => as("Failed to change the daemon config", async () => { await c.patchDaemonConfig(patch); }) } : {}),
    rotationProfiles: profiles,
    // No refresh, provider warm-up or credential lookup. Only Move requires a complete idle reading.
    moveAgents: async () => (await moveRoster()).map(e => e.agent).filter(a => !a.archivedAt).map(a => {
      const row = agentOf(a), info = a.runtimeInfo;
      // Paseo omits nextTurnPending until a turn is claimed. Its public roster always counts waitingOn, even at zero.
      if (!Array.isArray(a.pendingPermissions) || (a.nextTurnPending !== undefined && typeof a.nextTurnPending !== "boolean") || a.waitingOn !== 0 ||
          (a.backgroundWork != null && typeof a.backgroundWork.count !== "number"))
        row.busy = true;
      if (row.status !== "idle" || row.busy || row.lastError || a.providerUnavailable || !(a.lastUsage?.outputTokens > 0) ||
          !info?.model || info.model !== row.model) return row;
      return { ...row, usedModel: info.model };
    }),
    moveReading: (to, family) => loginReading(c, to, family, async () => (await moveRoster()).map(e => e.agent)),
    moveQueueClear: async id => {
      const q = await c.listAgentQueue(id);
      return q.held === false && Array.isArray(q.items) && q.items.length === 0;
    },
    moveProfiles: async (from, to) => {
      const providers = (await c.getDaemonConfig()).config.providers;
      if (!Object.hasOwn(providers, to) || !providers[to]) return null;
      const bases = Object.fromEntries(Object.entries(providers).map(([id, p]: [string, any]) => [id, p.extends]));
      const family = providerFamily(from, bases);
      const folder = (id: string) => providers[id]?.env?.[family === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"];
      const a = folder(from), b = folder(to);
      return { family: family === providerFamily(to, bases) ? family : null,
        separate: typeof a === "string" && typeof b === "string" && !!a && !!b && resolve(a) !== resolve(b),
        enabled: providers[to].enabled === undefined || providers[to].enabled === true };
    },
    // whether messages wait in the agent's queue, or the queue is held (idle compaction sends nothing then)
    queued: (id) => as("Failed to list the agent queue", async () => {
      const q = await c.listAgentQueue(id);
      return q.held === true || (Array.isArray(q.items) && q.items.length > 0);
    }),
    movesOnce: async () => { const f = c.getLastServerInfoMessage?.()?.features; return f?.providerSwitching === true && f?.agentMessageQueue === true; },
    switching: (id) => as("Failed to list the agent queue", async () => {
      // a daemon with no such call (Paseo before 0.18.2) holds no switch in a queue; one whose call fails may hold one
      const info = c.getLastServerInfoMessage?.();
      if (info && info.features?.agentMessageQueue !== true) return false;
      const q = await c.listAgentQueue(id);
      if (!Array.isArray(q.items)) throw new Error("incomplete queue");
      return q.items.some((i: any) => i.providerSwitch != null);
    }),
    // a switch whose new account opens no session stays first in the queue, held: each next message tries it again, however
    // old it is, and is not delivered while it fails (seen on 0.22.3). One that waits for a turn's end is not held
    failedSwitch: (id, withMail) => as("Failed to list the agent queue", async () => {
      const info = c.getLastServerInfoMessage?.();
      if (info && info.features?.agentMessageQueue !== true) return null;
      const items = (await c.listAgentQueue(id)).items, i = items?.[0];
      if (i?.providerSwitch == null || i.held !== true || i.state !== "queued") return null;
      const failed = { id: String(i.id), to: String(i.providerSwitch.provider ?? "") };
      if (!withMail || !Array.isArray(items)) return failed;
      const mail: string[] = [];
      for (const item of items.slice(1)) {
        if (item?.providerSwitch != null) break;
        if (typeof item?.id !== "string" || !item.id) return failed;
        if (item.held === true) mail.push(item.id);
      }
      return { ...failed, mail };
    }),
    withdrawQueued: (id, item) => as("Failed to take a message out of the queue", async () => (await c.withdrawAgentQueueItem(id, item))?.withdrawn === true),
    // Paseo 0.22.3 opens the whole inbox when promoting. A later Stop must survive the end of this turn too.
    letGo: (id, personal) => as("Failed to set off the messages of the queue", async () => {
      const promote = async (n: number, key: string) => ({ n, went: (await c.promoteAgentQueueItem?.(id, key, "steer"))?.promoted === true });
      const read = async (): Promise<any[]> => {
        const items = (await c.listAgentQueue(id)).items;
        if (!Array.isArray(items) || (personal && items.some(i => typeof i?.id !== "string" || !i.id))) throw new Error("queue did not read");
        return items;
      };
      if (!personal) {
        const items = await read(), next = items.findIndex(i => i?.providerSwitch != null), wait = next < 0 ? items : items.slice(0, next);
        if (!wait.some(i => i?.held === true)) return { n: 0, went: false };
        return promote(wait.length, String(wait.at(-1).id));
      }
      const ids = new Set(personal.ids);
      for (let pass = 1; ; pass++) {
        const items = await read();
        if (items.some(i => i.id === "account-" + personal.request)) return { n: -1, went: false };
        const last = items.findLastIndex(i => i.held === true && ids.has(i.id));
        if (last < 0) return { n: 0, went: false };
        if (items.some(i => i.providerSwitch != null || !ids.has(i.id))) return { n: -1, went: false };
        if (pass === 2) return promote(last + 1, items[last].id);
      }
    }),
    // a queued item's id is its messageId (withdraw and promote take it); a delivered one is a user_message in the timeline.
    // Not found proves nothing: the caller keeps holding.
    // The queue and the timeline are read independently: either one proves it; a miss in one that read is not proof.
    // The timeline is paged back to before the intent (since, with an hour's allowance for clock skew), or its start.
    messageSeen: (id, messageId, since) => as("Failed to look for the message", async () => {
      const r = await lookFor(id, messageId, since);
      if (r.fault !== undefined) throw r.fault;
      return r.stands === "seen";
    }),
    messageStands: async (id, messageId, since, scope) => (await lookFor(id, messageId, scope === "automatic" ? since : undefined)).stands,
    // the tail of an agent's timeline, each item's kind and time (idle compaction: when the model last answered)
    timeline: (id, limit) => as("Failed to fetch the agent timeline", async () => {
      const { entries, whole } = await timelinePage(id, limit);
      return { whole, entries: entries.map((e: any) => ({ type: String(e.item?.type ?? ""), at: String(e.timestamp ?? ""), ...replyProof(e),
          ...(e.item?.type === "assistant_message" && /^\s*\[System Error\]/.test(String(e.item.text ?? "")) ? { error: true as const, said: String(e.item.text).replace(/^\s*\[System Error\]/, "").trim() } : {}),
          ...(e.item?.type === "user_message" ? { messageId: e.item.clientMessageId ?? e.item.messageId } : {}),
          ...(e.item?.type === "provider_switch" ? { to: String(e.item.toProvider ?? "") } : {}),
          // no input and no output of a call leaves this place
          ...(e.item?.type === "tool_call" ? { tool: { name: String(e.item.name ?? ""), server: String(e.item.mcp?.server ?? ""), tool: String(e.item.mcp?.tool ?? ""), status: String(e.item.status ?? "") } } : {}) })) };
    }),
    moveModels: (provider, cwd) => as("Failed to list provider models", async () => {
      return (await pickable(provider, cwd)).map((m: any) => ({ id: String(m?.id ?? ""), names: (m?.aliases ?? []).map(String), efforts: (m?.thinkingOptions ?? []).map((o: any) => String(o?.id ?? "")) }));
    }),
    // a move to another harness keeps the lead's mode only where the target has it (src/mission/accounts.ts planMoves)
    providerModes: (providers, pick) => as("Failed to list provider modes", async () => Object.fromEntries(await Promise.all(providers.map(async (p) => {
      // for a pick of an account no answer stays one; else the login has no modes
      const r: any = await c.listProviderModes(p).catch((e: unknown) => { if (pick && noAnswer(e)) throw e; return null; });
      return [p, !r || r.error || !Array.isArray(r.modes) ? [] : r.modes.map((m: any) => String(m?.id ?? ""))];
    })))),
    providerModels: (provider, cwd) => as("Failed to list provider models", async () => { return (await pickable(provider, cwd)).map((m: any) => ({ id: String(m?.id ?? ""), label: String(m?.label ?? ""), ...(m?.aliases?.length ? { names: m.aliases.map(String) } : {}) })); }),
    // after the running turn (queue), so a lead is never moved inside one
    switchProvider: async (id, to, text, messageId) => {
      if (messageId && c.getLastServerInfoMessage) {
        const features = c.getLastServerInfoMessage()?.features;
        if (!features?.providerSwitching || !features.agentMessageQueue) throw new RecoveryRefused("switch unavailable before dispatch");
      }
      try {
        await c.switchAgentProvider(id, { provider: to.provider, model: to.model, modeId: to.mode, thinkingOptionId: to.thinking,
          text, activeTurnBehavior: "queue", ...(messageId ? { messageId } : {}) });
      } catch (e) {
        // The client constructs this class only for a matching response with accepted:false.
        if (messageId && e instanceof (await import("@getpaseo/client/internal/daemon-client-core")).AgentProviderSwitchError)
          throw new RecoveryRefused("daemon declined provider switch");
        throw new Error("Failed to switch provider: " + (e instanceof Error ? e.message : String(e)));
      }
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
    // no folder and no workspace: every terminal of the daemon
    listTerminals: () => as("Failed to list terminals", async () => {
      const r = await c.listTerminals();
      const rows = (r.terminals ?? []).map((x: any) => ({ id: String(x.id), name: String(x.name ?? ""), workspaceId: String(x.workspaceId ?? ""), cwd: String(x.cwd ?? ""), createdAt: String(x.createdAt ?? "") }));
      return visible<PortTerminal>(rows);
    }),
    captureTerminal: (id) => as("Failed to capture terminal", async () => (await c.captureTerminal(id, { stripAnsi: true })).lines.map(String)),
    typeTerminal: (id, data) => as("Failed to send to terminal", async () => { c.sendTerminalInput(id, { type: "input", data }); }),
  };
  return port;
}

/** The port of a host through the daemon of origin (a client of Mission's daemon): a whole DaemonClient over the host's
 *  route, as Paseo's hosts.client opens one (@getpaseo/client dist/hosts/index.js client), so every call of portOn works
 *  there, schedules too. These two imports are the package's internal paths: check them at a Paseo update. */
export async function hostPort(origin: any, serverId: string, confirm = false, unread?: (line: string) => void): Promise<{ pluginCheck: (plugin: string, request: unknown) => Promise<unknown>; port: PaseoPort; close: () => Promise<void>; alive: () => boolean }> {
  const [{ DaemonClient }, { createHostChannelTransport }] = await Promise.all([import("@getpaseo/client/internal/daemon-client"), import("@getpaseo/client/internal/hosts")]);
  const scopeId = `mission-${crypto.randomUUID()}`;
  let routeId: string;
  const fail = (err: unknown): Error => new Error(`cannot reach host ${serverId}: ${err instanceof Error ? err.message : String(err)}`);
  // a route that was asked for and did not open is cancelled; one that opened is closed when no client takes it
  try { routeId = await origin.openHostRoute(serverId, scopeId); }
  catch (err) {
    try { origin.cancelHostRoute?.(scopeId); } catch { /* gone */ }
    if (confirm) {
      const rows: { serverId: string | null; enabled: boolean; status: string; label: string | null }[] = (await origin.listHosts())?.hosts ?? [];
      const linked = rows.filter((one) => one.serverId === serverId), one = linked[0];
      if (linked.length === 1 && one?.enabled === true && one.status === "offline") throw new OfflineRoute(rows);
    }
    throw fail(err);
  }
  let c: any;
  try {
    const codecs = origin.getFrameCodecs?.() ?? [];
    c = new DaemonClient({ url: "ws://routed-host/ws", clientId: scopeId, ...(codecs.length > 0 ? { frameCodecs: codecs } : {}), transportFactory: createHostChannelTransport(origin, serverId, scopeId, routeId), reconnect: { enabled: false } } as any);
  } catch (err) { try { origin.closeHostRoute?.(routeId); } catch { /* gone */ } throw fail(err); }
  try { await c.connect(); }
  catch (err) { await c.close().catch(() => {}); try { origin.closeHostRoute?.(routeId); } catch { /* gone */ } throw fail(err); }
  return { pluginCheck: (plugin, request) => c.invokePluginRpc(plugin, "mission.check", request), port: portOn(c, false, unread), close: async () => { await c.close().catch(() => {}); }, alive: () => c.isConnected === true };
}

type Link = { port: PaseoPort; close: () => Promise<void>; alive: () => boolean };

/** The home of the other daemon on this machine: the live one (the paseoHome word) when home is Mission's daemon
 *  (daemonHome), Mission's daemon when home is the live one, and none ("") for any other home: a scratch PASEO_HOME
 *  never merges with the real daemons. live and own are those two homes. */
export const otherHomeOf = (home: string, live: string, own: string): string => (resolve(live) === resolve(own) ? "" : resolve(home) === resolve(own) ? live : resolve(home) === resolve(live) ? own : "");

/** That other home once its daemon has stopped, while its agents folder is there (after the move): the agent files read
 *  it as the config's pastHome (src/mission/ctx.ts agentFiles), never as live leads. "" while it runs (otherHome reads
 *  it then), for none, or when PASEO_HOST names one daemon. */
export const pastHomeOf = (beside: string, otherHome: string, host: string | undefined, exists: (path: string) => boolean = existsSync): string =>
  host || otherHome !== "" || beside === "" || !exists(join(beside, "agents")) ? "" : beside;

/** The live home and Mission's daemon's home, read from the config file as cmds/mission.ts reads them (for the plugin,
 *  whose config has no daemon words). */
export function daemonHomes(env: Record<string, string | undefined>): { live: string; own: string } {
  const home = env.HOME || homedir(), t = (p: string): string => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p);
  const raw: Record<string, unknown> = {};
  try {
    const v: unknown = JSON.parse(readFileSync(configPath(env), "utf8"));
    if (v !== null && typeof v === "object") Object.assign(raw, v);
  } catch { /* no config file: the defaults */ }
  const word = (k: string): string => { const v = raw[k]; return typeof v === "string" ? v : ""; };
  return {
    live: t(word("paseoHome") || "~/.paseo"),
    own: t(env.MISSION_DAEMON_HOME || word("daemonHome") || join(env.XDG_DATA_HOME || join(home, ".local", "share"), "mission-daemon", "home")),
  };
}

/** Is a daemon running in this home, as a pid file and its socket tell: paseo.pid names a process that is there, and
 *  when it listens on a Unix socket, that socket file is there too (a pid of a dead daemon may be another process's now). */
export function running(home: string): boolean {
  if (home === "") return false;
  try {
    const v: unknown = JSON.parse(readFileSync(join(home, "paseo.pid"), "utf8"));
    const pid = v !== null && typeof v === "object" && "pid" in v ? Number(v.pid) : 0;
    const listen = v !== null && typeof v === "object" && "listen" in v && typeof v.listen === "string" ? v.listen : "";
    if (!(pid > 0)) return false;
    if (listen.startsWith("unix://") && !existsSync(listen.slice("unix://".length))) return false;
    process.kill(pid, 0);
    return true;
  } catch { return false; }
}

/** The other daemon's home while it runs (else ""; PASEO_HOST names one daemon): the server core's otherHome, which
 *  the plugin and the bin give it, as cmds/mission.ts gives src/mission's config its own. */
export function besideRunning(env: Record<string, string | undefined>, paseoHome: string): string {
  const { live, own } = daemonHomes(env), other = otherHomeOf(paseoHome, live, own);
  return !env.PASEO_HOST && running(other) ? other : "";
}

/** Both words of the config for it (cmds/mission.ts makes the same). */
export function besideHomes(env: Record<string, string | undefined>, paseoHome: string): { otherHome: string; pastHome: string } {
  const { live, own } = daemonHomes(env), otherHome = besideRunning(env, paseoHome);
  return { otherHome, pastHome: pastHomeOf(otherHomeOf(paseoHome, live, own), otherHome, env.PASEO_HOST) };
}

/** A lead's run on a daemon Mission does not own goes as the bash CLI's run: no session (its plugin gives the rules and
 *  the tools), and the rules back in the first prompt where src/mission/lead-cmds.ts put the pointer to them. The session
 *  it drops is marked dropped, so spawnLead does not look for its id. */
export function noSession(p: PaseoPort): PaseoPort {
  return {
    ...p,
    // the request as the mission core makes it (src/mission/types.ts): every field but the session goes on
    run: (r: LeadRun) => {
      const { session: s, ...rest } = r;
      if (s) s.dropped = true;
      const prompt = s && r.prompt.endsWith(LEAD_POINTER) ? r.prompt.slice(0, r.prompt.length - LEAD_POINTER.length) + s.systemPrompt : r.prompt;
      return p.run({ ...rest, prompt });
    },
  };
}

/** May the daemon of a home that is not reached have this agent: its record there is not archived, or does not read. A home
 *  with no record of it never had it, so a daemon that is off for good holds up no other doer. */
export function mayHave(home: string, id: string): boolean {
  const dir = join(home, "agents"), name = id + ".json";
  if (!existsSync(dir)) return false;
  try {
    return [name, ...readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(e.name, name))].map((f) => join(dir, f)).filter((f) => existsSync(f)).some((f) => {
      const r: unknown = JSON.parse(readFileSync(f, "utf8"));
      return r === null || typeof r !== "object" || !("archivedAt" in r) || r.archivedAt == null;
    });
  } catch { return true; }
}

/** The port of the command line: the daemon of cfg.paseoHome, as daemonPort gives it, and with it the daemon in
 *  otherHome when that one runs and connects (server/both-port.ts; it gets 2 s to connect). PASEO_HOST names one daemon:
 *  no other. When the other is not there, or its socket refuses or is gone, the home alone, and nothing is said; when it
 *  does not connect otherwise (a timeout), the home alone, and say (the command line's stderr; the plugin gives none) gets one line: a read that misses its leads could
 *  start a second lead. On each path a lead's run on a daemon Mission does not own drops its session (noSession).
 *  double: the other is in. open: for the tests. */
/** The daemons of this machine by name: home, and beside when it is in; owner: which one the last read of agents listed an id
 *  on (the mediator keeps it with a delivery, and asks only that daemon about it again). */
export interface Daemons { home: PaseoPort; beside?: PaseoPort; owner: (id: string) => "home" | "beside" | undefined }
export async function bothDaemons(cfg: Config, otherHome: string, env: Record<string, string | undefined> = process.env, open: typeof daemonPort = daemonPort, say: (line: string) => void = () => {}): Promise<Link & { double: boolean; daemons: Daemons }> {
  const owned = (h: string, p: PaseoPort): PaseoPort => (existsSync(join(h, ".mission-daemon")) ? p : noSession(p));
  const one = await open(cfg, env);
  const home = owned(cfg.paseoHome, one.port);
  // alone: the home's reads are all there is, so what they list is the home's. The other daemon of this machine, not in the port
  // whatever the reason, is named for an agent that it may have (config: it is known there also with no pid file)
  const silent = async (id: string): Promise<string[]> => {
    const own = daemonHomes(env), other = otherHome || otherHomeOf(cfg.paseoHome, own.live, own.own);
    return [...(await home.silent?.(id) ?? []), ...(other !== "" && resolve(other) !== resolve(cfg.paseoHome) && mayHave(other, id) ? [`the Paseo daemon in ${other}`] : [])];
  };
  const alone = { ...one, port: { ...home, silent }, double: false, daemons: { home, owner: (): "home" => "home" } };
  if (env.PASEO_HOST || otherHome === "" || resolve(otherHome) === resolve(cfg.paseoHome) || !existsSync(join(otherHome, "paseo.pid"))) return alone;
  let two: Link;
  try { two = await open({ ...cfg, paseoHome: otherHome }, env, 2000); }
  catch (err) {
    // a socket that refuses or is gone is a daemon that is not running (a pid and a socket left by a crash): nothing said
    if (!/\b(ECONNREFUSED|ENOENT)\b/.test(err instanceof Error ? err.message : String(err))) say(`mission: the Paseo daemon in ${otherHome} does not answer: its leads are not shown\n`);
    return alone;
  }
  // as server/both-port.ts bothPort: the other is strict (a read that misses its leads could start a second lead)
  const beside = owned(otherHome, two.port), many = manyPort(home, [{ name: `the Paseo daemon in ${otherHome}`, port: beside, strict: true }]);
  return {
    port: many.port,
    close: async () => { await Promise.all([one.close(), two.close()]); },
    alive: () => one.alive() && two.alive(),
    double: true,
    daemons: { home, beside, owner: (id) => { const o = many.owner(id); return o === undefined ? undefined : o === "home" ? "home" : "beside"; } },
  };
}
