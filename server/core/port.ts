// The port to Paseo: the few things the mission tools ask of it. The plugin gives it its own Paseo API;
// the bin gives it the running plugin (a local socket) or a daemon connection. It gives data; the core makes the text.
import type { MoveRead } from "mission-core/move-check.ts";
import type { Birth } from "../../shared/first-doer.ts";
import type { Creation } from "../../shared/home-launch.ts";

export interface PortAgent {
  id: string;
  /** the name people see; null when the agent has none */
  title: string | null;
  status: string;
  labels: Record<string, string>;
  metadata: Record<string, any>;
  workspaceId: string | null;
  cwd: string;
  createdAt: string;
  background: boolean;
  /** the provider it runs on (its account) and its model, as the daemon says; the last error of its turn */
  provider?: string;
  model?: string | null;
  /** The provider runtime's own model, when reported separately from the setting. */
  runtimeModel?: string;
  /** its permission mode and thinking now: a move keeps them (Paseo's switch drops what it is not given) */
  mode?: string | null;
  thinking?: string | null;
  lastError?: string;
  /** its last change, as the daemon says (about when a failed turn stopped) */
  updatedAt?: string;
  /** the tokens in its context window at its last model call (Paseo's lastUsage.contextWindowUsedTokens) */
  contextTokens?: number;
  /** a turn runs or is queued, a permission is open, it waits on other agents, or its background work runs (Paseo's
   *  activeTurn, nextTurnPending, pendingPermissions, waitingOn, backgroundWork.count) */
  busy?: boolean;
  /** it is busy, and only with background work of its own (src/mission/types.ts) */
  jobOnly?: true | undefined;
  /** when the last user message came (Paseo's lastUserMessageAt) */
  lastUserMessageAt?: string;
  activeTurnId?: string;
  /** when the turn that runs began; a message of another agent starts one and does not change lastUserMessageAt */
  activeTurnAt?: string;
  /** the input tokens of its last turn (Paseo's lastUsage.inputTokens): Codex's context size when it gives no other; for
   *  Claude a sum over the turn without cache reads, never a context size */
  inputTokens?: number;
  /** its open permission prompts (Paseo's pendingPermissions): each its request id, tool name, kind, title and the files
   *  it names (its detail or input); unsure: a change whose files it cannot read in full (a quoted name in its diff) */
  asks?: { id: string; provider?: string; name: string; kind: string; title?: string; options?: string[]; paths?: string[]; unsure?: boolean }[];
}
export interface PortWorkspace {
  id: string;
  name: string;
  /** the folder of the workspace */
  dir: string;
  createdAt: string;
  metadata: Record<string, any>;
  background: boolean;
}
/** The displayed target abbreviates ids. Keep the full agentId for schedules aimed at an existing agent. */
export interface PortSchedule { id: string; agentId?: string; cwd?: string; serverId?: string; name: string | null; cadence: string; target: string; status: string; nextRunAt: string | null }
/** A schedule with all a copy of it needs, any target, as Paseo stores it (a migrate moves a lead's schedules) */
export interface PortPlan {
  id: string; name: string | null; status: string; prompt: string;
  cadence: { type: "every"; everyMs: number } | { type: "cron"; expression: string; timezone?: string };
  target: { type: "agent"; agentId: string } | { type: "new-agent"; config: { cwd: string; provider: string } & Record<string, unknown> };
  maxRuns: number | null; expiresAt: string | null;
  /** how many times it ran: a copy gets maxRuns less these */
  ran?: number;
}
export interface RunRequest {
  /** A checked role choice takes precedence over the daemon profile. */
  selectedRole?: true;
  /** thinking was named by the config: it takes precedence where the model offers it (shared/role-defaults.ts effortHolds) */
  namedEffort?: true;
  session?: import("mission-core/types.ts").LeadSession;
  workspace: string;
  /** <provider>/<model> */
  provider: string;
  mode?: string; thinking?: string; title: string; labels: Record<string, string>; prompt: string;
  /** a creation that must happen at most once (the first doer): a host that cannot promise it refuses before the call */
  birth?: Birth;
  /** the key the daemon keeps this creation by, when it can (a lead at home: its launch label), for creation below */
  once?: string;
}
/** "ls": what "paseo ls -g" and "paseo workspace ls" show: not archived, not in the background; agents the newest first.
 *  "all": the same with the background ones, in the order of the daemon (the doctor reads this). */
export type View = "ls" | "all";

export interface WorktreeRequest { repo: string; branch: string; base: string; fresh: boolean }

/** A terminal that runs a command for the human, in the workspace of the agent that asks (mission term). */
/** A live terminal, as the daemon lists it. */
export interface PortTerminal { id: string; name: string; workspaceId: string; cwd: string; createdAt: string }
export interface TerminalRequest { cwd: string; workspaceId: string; name: string; command: string; args: string[] }

export interface PaseoPort extends MoveRead {
  agents(view: View): Promise<PortAgent[]>;
  workspaces(view: View): Promise<PortWorkspace[]>;
  /** starts an agent as the human (no parent, no caller workspace), does not wait for it; gives the new id */
  run(req: RunRequest): Promise<string>;
  /** sends a message and does not wait. steer: the agent gets it inside its running turn; interrupt: its running turn
   *  stops and the message starts the next (a Claude turn takes no steer). from: the agent that sends, or "". */
  /** from: the agent that sends it, "mission" for the controller itself, "" for the human (Paseo then shows it as the human's own). fromHost:
   *  the server id of that agent's daemon when it is another one */
  send(agentId: string, text: string, how: { steer: boolean; from: string; fromHost?: string; messageId?: string; interrupt?: boolean }): Promise<{ deliveryStatus?: string; guidance?: string; messageId?: string }>;
  updateAgent(agentId: string, change: { name?: string; labels?: Record<string, string> }): Promise<void>;
  setAgentMetadata(agentId: string, metadata: Record<string, any>): Promise<void>;
  /** gives the time of the archive */
  archiveAgent(agentId: string): Promise<string>;
  /** ends the agent's running turn (Paseo's cancelAgent); only a port on a daemon has it (mission doer stop) */
  cancelAgent?(agentId: string): Promise<void>;
  /** sets the agent's model, thinking (effort) or mode, each one given (mission doer set) */
  setAgent?(agentId: string, change: { model?: string; thinking?: string; mode?: string }): Promise<void>;
  /** answers an open permission prompt of the agent (Paseo's respondToPermission): allow, or deny with the why; only a
   *  port on a daemon has it (mission doer answer) */
  answerAgent?(agentId: string, requestId: string, answer: { allow: boolean; why: string; option?: string }): Promise<void>;
  createWorkspace(dir: string, title: string, metadata: Record<string, any>): Promise<string>;
  setWorkspaceMetadata(id: string, metadata: Record<string, any>): Promise<void>;
  setWorkspaceTitle(id: string, title: string): Promise<void>;
  archiveWorkspace(id: string): Promise<string>;
  /** makes a Paseo worktree of the repo with its workspace: branch off base into a new branch, or check out a branch that
   *  is there (fresh: false). Gives the workspace id and the folder. */
  createWorktree(req: WorktreeRequest): Promise<{ id: string; dir: string }>;
  schedules(): Promise<PortSchedule[]>;
  pauseSchedule(id: string, agentId?: string): Promise<PortSchedule>;
  /** every schedule of this daemon, any target, with its prompt (a migrate moves a lead's schedules); only a port on a daemon */
  plans?(): Promise<PortPlan[]>;
  /** pauses or resumes a schedule of any target */
  setPlan?(id: string, to: "pause" | "resume"): Promise<void>;
  /** makes a schedule on this daemon; gives its id */
  makePlan?(p: Omit<PortPlan, "id" | "status">): Promise<string>;
  /** Terminals, as the Paseo app shows them; only a port on the daemon has them. openTerminal gives the new id. */
  openTerminal?(req: TerminalRequest): Promise<string>;
  /** each piece of the screen as text, until the terminal ends or the signal stops; gives its error, or "" */
  followTerminal?(id: string, chunk: (text: string) => void, signal: AbortSignal): Promise<string>;
  killTerminal?(id: string): Promise<void>;
  /** every live terminal of the daemon (mission terms) */
  listTerminals?(): Promise<PortTerminal[]>;
  /** the text a terminal shows now, line by line, with no escape codes */
  captureTerminal?(id: string): Promise<string[]>;
  /** keys to a terminal, as text */
  typeTerminal?(id: string, data: string): Promise<void>;
  /** each account's usage, as the daemon reports it (Paseo's listProviderUsage); only a port on a daemon has it */
  usage?(pick?: boolean): Promise<PortUsage[]>;
  /** starts the heartbeat chat of an account (server/heartbeat.ts): a background agent in a background workspace on dir,
   *  on the account's cheapest model and lowest thinking, labelled role=heartbeat, account and owner (the controller that keeps it); gives its id */
  heartbeat?(h: { account: string; model: string; thinking: string; dir: string; prompt: string; owner: string }): Promise<string>;
  /** the providers the daemon has turned on (Paseo's providers snapshot): the accounts a lead there can move to */
  providers?(workspace?: string): Promise<string[]>;
  /** Profile bases on the daemon that owns this exact agent. */
  agentProviderBases?(id: string): Promise<Record<string, string>>;
  /** the base each provider of the daemon's config builds on (its "extends": a profile like claude-longterm is "claude") */
  providerBases?(workspace?: string): Promise<Record<string, string>>;
  /** agents.providers of the daemon's config, as it keeps them */
  providerEntries?(): Promise<Record<string, unknown>>;
  /** merges entries in (key by key) or takes some out. The daemon does each patch as one step, so the others stay */
  patchProviders?(patch: { providers?: Record<string, unknown>; removeProviders?: string[] }): Promise<void>;
  /** Bases and the current token fingerprints for this host only, from one config read. */
  rotationProfiles?(ids: string[]): Promise<{ bases: Record<string, string>; keys: Map<string, string> }>;
  /** whether messages wait in an agent's queue, or its queue is held (Paseo's listAgentQueue) */
  queued?(agentId: string): Promise<boolean>;
  /** whether a move to another provider waits in an agent's queue (an item of listAgentQueue with a providerSwitch) */
  switching?(agentId: string): Promise<boolean>;
  /** the switch that stands first in an agent's held queue, as Paseo leaves one it could not do; null: there is none */
  failedSwitch?(agentId: string, withMail?: boolean): Promise<{ id: string; to: string; mail?: string[] } | null>;
  /** takes one item out of an agent's queue by its message id; false: it is not there, or runs already */
  withdrawQueued?(agentId: string, messageId: string): Promise<boolean>;
  /** sets off the messages that are held in an agent's queue, up to the next switch, with no turn cut: how many wait there, and
   *  whether they went */
  letGo?(agentId: string, personal?: { request: string; ids: string[] }): Promise<{ n: number; went: boolean }>;
  /** whether the daemon moves an agent under a message id, so that a call repeated after a lost answer moves it once */
  movesOnce?(): Promise<boolean>;
  /** whether a message with this id is in the agent's queue or the tail of its timeline (a resume's evidence) */
  messageSeen?(agentId: string, messageId: string, since?: string): Promise<boolean>;
  /** "none" requires both reads to be whole. Only automatic retries may stop at the host time of the original ask. */
  messageStands?(agentId: string, messageId: string, since?: string, scope?: "automatic"): Promise<"seen" | "none" | "unread">;
  /** the models of a provider that can be chosen, asked in this folder, each with its other names and its efforts. It throws when the list does not read */
  moveModels?(provider: string, cwd: string): Promise<{ id: string; names: string[]; efforts: string[] }[]>;
  /** what the daemon says of the agent creation with this key; null: it knows none (yet), or surely keeps none (an
   *  older Paseo). It throws when it cannot be read. workspace: where it was sent: a port of several daemons asks the one that holds it */
  creation?(key: string, workspace?: string): Promise<Creation | null>;
  /** whether this daemon makes an agent only once for a key, under an id the caller chose (RunRequest birth) */
  startsOnce?(workspace?: string): Promise<boolean>;
  /** the last items of an agent's timeline, the oldest first (Paseo's fetchAgentTimeline, tail) */
  timeline?(agentId: string, limit: number): Promise<{ entries: PortTimelineItem[]; whole: boolean }>;
  /** the mode ids of each of these providers, as the daemon lists them (empty: none known) */
  providerModes?(providers: string[], pick?: boolean): Promise<Record<string, string[]>>;
  /** the models a provider can start in a folder, or why it cannot say */
  providerModels?(provider: string, cwd: string, workspace?: string): Promise<{ id: string; label: string; names?: string[] }[]>;
  /** the daemon of a host (its serverId), as one port: its accounts, usage and agents (a start there picks the account
   *  from them). Only a port of many daemons has it (server/many-port.ts); a host it does not hold fails. */
  localAgent?(id: string): Promise<boolean>;
  host?(serverId: string): Promise<PaseoPort>;
  /** the daemons that this agent may be on and the last list does not have: a host that did not answer (server/many-port.ts), or whose link did
   *  not open (server/mission-port.ts), and the other daemon of this machine that is not reached and has a record of the agent
   *  (server/daemon-port.ts). None given: the port cannot say */
  silent?(id: string): Promise<string[]>;
  /** the serverId of the daemon behind this port, as Paseo names it (null: it did not say) */
  serverId?(): Promise<string | null>;
  /** Does any daemon in this joined port identify itself as this server? */
  connected?(serverId: string): Promise<boolean>;
  /** the daemon that holds a workspace, where a run in it goes (a port of several daemons; one daemon: none) */
  workspacePort?(workspace: string): Promise<PaseoPort>;
  /** which daemon holds a workspace, as the controller's account checks name it: "home" (Mission's daemon), a host's
   *  serverId, or "" (another daemon of this machine: not checked). One daemon: none (it is the home) */
  workspaceHost?(workspace: string): Promise<string>;
  /** moves an agent to another provider (account) after its running turn, with text as its first prompt there (Paseo's
   *  switchAgentProvider: a new session with a handoff of the timeline's tail) */
  switchProvider?(agentId: string, to: { provider: string; model: string | null; mode: string | null; thinking: string | null }, text: string, messageId?: string): Promise<void>;
}
/** One account's usage: "available", or why not (error: its words); each window, how full (null: not said), and when it
 *  resets ("": not said). */
/** One item of an agent's timeline: its kind (assistant_message, tool_call, compaction, ...) and when it came. */
export interface PortTimelineItem { type: string; at: string; messageId?: string;
  /** Non-command prompt or model text, without exposing the words to the keeper. */
  proof?: "prompt" | "reply"; turnId?: string;
  /** the daemon's own word on a turn that failed ("[System Error] …"), which it keeps as a message of the model */
  error?: true;
  /** its words then: what the agent's lastError was, and the daemon's details after an empty line */
  said?: string;
  /** of a provider_switch: the account it went to */
  to?: string;
  /** of a tool_call: the provider's name for it, the MCP server and tool ("" for none of one), and how it stands: running, completed, failed, canceled */
  tool?: { name: string; server: string; tool: string; status: string } }
export interface PortUsage { id: string; status: string; error: string; /** when it was read; none: now */ at?: number; windows: { id: string; usedPct: number | null; resetsAt: string }[] }

/** A call to Paseo that failed. The message is what the paseo CLI prints after "Error: ". */
export class PaseoFail extends Error {}
const failed = (err: unknown): PaseoFail => (err instanceof PaseoFail ? err : new PaseoFail(err instanceof Error ? err.message : String(err), { cause: err }));
/** Each failure of a call comes out as a PaseoFail, so a command can tell it from a fault of its own. */
export function guard(p: PaseoPort): PaseoPort {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(p) as (keyof PaseoPort)[]) out[k] = async (...a: unknown[]) => { try { return await (p[k] as (...x: unknown[]) => Promise<unknown>)(...a); } catch (err) { throw failed(err); } };
  return out as unknown as PaseoPort;
}
export const connect = async (open: () => Promise<PaseoPort>): Promise<PaseoPort> => { try { return guard(await open()); } catch (err) { throw failed(err); } };

/** Reads are kept for the length of one command; a change drops them. */
export function remember(p: PaseoPort): PaseoPort {
  const kept = new Map<string, Promise<any>>();
  const read = <T>(k: string, f: () => Promise<T>): Promise<T> => { if (!kept.has(k)) kept.set(k, f()); return kept.get(k) as Promise<T>; };
  const change = <A extends unknown[], T>(f: (...a: A) => Promise<T>) => async (...a: A): Promise<T> => { try { return await f(...a); } finally { kept.clear(); } };
  const cancel = p.cancelAgent, setA = p.setAgent, answer = p.answerAgent;
  return {
    ...(p.localAgent ? { localAgent: p.localAgent.bind(p) } : {}),
    ...(p.workspacePort ? { workspacePort: p.workspacePort.bind(p) } : {}),
    ...(p.workspaceHost ? { workspaceHost: p.workspaceHost.bind(p) } : {}),
    ...(p.connected ? { connected: p.connected.bind(p) } : {}),
    ...(p.serverId ? { serverId: p.serverId.bind(p) } : {}),
    ...(p.startsOnce ? { startsOnce: p.startsOnce.bind(p) } : {}),
    // no change, but the lists are read again after it: what it says may be newer than they are
    ...(p.creation ? { creation: change(p.creation.bind(p)) } : {}),
    ...(p.agentProviderBases ? { agentProviderBases: p.agentProviderBases.bind(p) } : {}),
    ...(p.moveModels ? { moveModels: p.moveModels.bind(p) } : {}),
    ...(p.providerModels ? { providerModels: p.providerModels.bind(p) } : {}),
    ...(p.providerModes ? { providerModes: p.providerModes.bind(p) } : {}),
    ...(p.providers ? { providers: p.providers.bind(p) } : {}),
    ...(p.usage ? { usage: p.usage.bind(p) } : {}),
    ...(p.rotationProfiles ? { rotationProfiles: p.rotationProfiles.bind(p) } : {}),
    ...(p.providerBases ? { providerBases: p.providerBases.bind(p) } : {}),
    ...(p.providerEntries ? { providerEntries: p.providerEntries.bind(p) } : {}),
    ...(p.patchProviders ? { patchProviders: change(p.patchProviders.bind(p)) } : {}),
    agents: (v) => read("a:" + v, () => p.agents(v)), workspaces: (v) => read("w:" + v, () => p.workspaces(v)), schedules: () => read("s", () => p.schedules()),
    run: change((r) => p.run(r)), send: change((a, t, h) => p.send(a, t, h)), updateAgent: change((a, ch) => p.updateAgent(a, ch)),
    setAgentMetadata: change((a, m) => p.setAgentMetadata(a, m)), archiveAgent: change((a) => p.archiveAgent(a)),
    createWorkspace: change((d, t, m) => p.createWorkspace(d, t, m)), setWorkspaceMetadata: change((i, m) => p.setWorkspaceMetadata(i, m)),
    setWorkspaceTitle: change((i, t) => p.setWorkspaceTitle(i, t)), archiveWorkspace: change((i) => p.archiveWorkspace(i)), createWorktree: change((r) => p.createWorktree(r)), pauseSchedule: change((i, agentId) => p.pauseSchedule(i, agentId)),
    ...(cancel ? { cancelAgent: change((a: string) => cancel(a)) } : {}), ...(setA ? { setAgent: change((a: string, ch: { model?: string; thinking?: string; mode?: string }) => setA(a, ch)) } : {}),
    ...(answer ? { answerAgent: change((a: string, r: string, x: { allow: boolean; why: string; option?: string }) => answer(a, r, x)) } : {}),
  };
}
