import type { BranchNow } from "../../shared/branch.ts";
import type { Birth } from "../../shared/first-doer.ts";
import type { FillAsk, FillSaid } from "../../shared/fill.ts";
import type { Creation, LaunchStore } from "../../shared/home-launch.ts";
import type { ReviewerWord } from "../../shared/provider-mode.ts";
import type { ReadyRow } from "../../shared/ready.ts";
import type { RoleWords } from "../../shared/role-defaults.ts";
import type { RotationStrategy } from "../../shared/rotation-strategy.ts";
// The shapes the mission tools pass around: the config, the host (disk, processes, terminal), the port to Paseo.
// Types only: the cmd gives the values.

/** With the words of a new project chat and a new doer (shared/role-defaults.ts). */
export interface Config extends RoleWords {
  commandSha?: string;
  linkedHost?: boolean;
  /** project name -> its folder */
  projects: Record<string, string>;
  ledgerDir: string;
  lead: string;
  /** provider/model of a new doer (mission doer start); none: the lead's */
  doer?: string;
  /** the modes a lead may give its doer (roles.md Grants: the mode cap); none: DOER_MODES of server/core/config.ts */
  doerModes?: string[];
  /** providers for doers only (shared/provider-mode.ts) */
  doerOnly?: Record<string, { models: string[]; effort: string; read?: string[]; path?: string }>;
  /** what a new reviewer runs on (mission doer start --reviewer); none: the start asks for --model */
  reviewer?: ReviewerWord;
  mode: string;
  thinking: string;
  reporterThinking: string;
  leadNamed?: true;
  leadModeNamed?: true;
  reporterThinkingNamed?: true;
  ctxMax: number;
  checkTimeout: string;
  checkTimeoutRun: string;
  home: string;
  paseoHome: string;
  claudeHome: string;
  /** where the tools keep what they can read again (no ledger, nothing that must last) */
  cacheDir: string;
  /** the projects whose missions each work in their own git worktree, with the command that readies a new one */
  worktrees: Record<string, { setup: string }>;
  /** the projects set to false in "worktrees": a new mission there works in the project folder (new-new) */
  mainOnly?: string[];
  /** "home": no pick of the least-loaded host (f-place); left out: a start with no pin picks one */
  place?: "home";
  /** this program as a command to run (the bin, or bun and the script), for the MCP server of a lead; empty when it
   *  cannot be named or the daemon is not the config's (PASEO_HOST) */
  self?: string[];
  /** the accounts a lead may run on, and the used % at which an account counts as out (mission/account-auto-rotation);
   *  none: every lead runs on `lead`, as before */
  rotation?: Rotation;
  /** "rotationStrategy": how work moves between those accounts (shared/rotation-strategy.ts); none: as before it */
  rotationStrategy?: RotationStrategy;
  /** "probe": the heartbeat of accounts with no usage read (server/heartbeat.ts); none: the defaults */
  probe?: { beatMs: number; dir: string; cheap: Record<string, { model: string; thinking: string }> };
  /** idle compaction (server/compact.ts): an idle Claude or Codex agent with a big context gets "/compact" before its
   *  prompt cache expires; none: no compaction */
  compact?: Compact;
  /** the config file this program read, for the MCP server of a lead to read the same */
  configFile?: string;
  /** why self is empty: "remote" (PASEO_HOST names another daemon: no session, nothing said), or what to fix */
  selfWhy?: string;
  /** the home of the other daemon beside this one (the live one or Mission's) when it runs: its agents and workspaces
   *  are read too (server/both-port.ts); "" or left out: one daemon */
  otherHome?: string;
  /** the home of that other daemon when it does not run but its agents folder is there (after the move, the live one
   *  stopped): its agent records still count, as the authors of old ledger lines, gens and retired leads
   *  (src/mission/ctx.ts agentFiles); "" or left out: none */
  pastHome?: string;
  /** the mediator of lead messages (docs/missions/mission-mediator.md): "off" (left out) sends at once, as before;
   *  "shadow" sends at once too, and writes each send's msg and delivered lines in the receiver's ledger */
  mediator?: "off" | "shadow" | "on";
  /** on: how long a receiver's window stays open, in minutes, from its first held note (config word mediatorWindow; 10, steer-window 12-22) */
  mediatorWindow?: number;
  /** "workTools": per project, the tools its lead needs on its host, checked there before a move (server/core/config.ts) */
  workTools?: Record<string, { name: string; account?: string; check: string }[]>;
  /** "logins": per provider id, share (to the hosts named) or own; not named: own (server/core/config.ts) */
  logins?: Record<string, { use: "share" | "own"; hosts?: string[] }>;
}

/** What the commands may do outside the process: read and write files, run a process, print. */
/** A check's outcome. notRun: why it did not run (its host is offline): no result, neither ok nor fail. evidence: the
 *  evidence file where the check ran, when that is another host: "<host>:<path>", and its sha256 taken there. */
/** A lead on another host: its id there, the host's serverId and its name in the config. */
export interface FarLeadInfo { agentId: string; serverId: string; name: string;
  /** a parked one whose start lost its answer: when. Its host may still make it (retire waits RELEASE_MS for that) */
  launched?: string;
  /** a parked one that a retire archived, but whose doers it could not archive, or not see: when */
  archived?: string; crew?: string[] }
/** The lead's directory on its host. An empty branch means the main checkout. */
export interface RemoteCheckout { dir: string; branch: string }
/** A start on another host: where (its serverId, the project's clone there), the lead's id and its MCP entry (the token in
 *  it is never printed). */
export interface HostLeadPlan {
  /** True once home has subscribed to the plugin for this exact lead. */
  readonly linked?: boolean;
  setCheckout?: (checkout: RemoteCheckout) => void;
  name: string; serverId: string; repo: string; agentId: string; mcp: LeadMcp; revoke: () => void | Promise<void>;
  /** puts the mission command and the lead's token on the host, for the lead working in cwd there; gives where the
   *  command is, as the lead reads it. Throws what failed. None: the lead has the MCP tools only. */
  install?: (cwd: string, workspaceId?: string) => string | Promise<string>;
  /** the MCP servers of the config granted to the mission, each an HTTP entry at the controller's door (/s/<name>) with
   *  the lead's token; none or empty: no others */
  servers?: Record<string, LeadMcp>;
  /** where the handoff of slug is on the host, looked at in the worktree cwd there: the file in it, or the ref of its
   *  clone that has it ("" none); remote: the clone there has origin/main. Throws when the host does not answer. None:
   *  this command line cannot look there. */
  handoff?: (cwd: string, workspaceId: string, slug: string) => Promise<{ at: "" | "file" | "origin/main" | "main"; remote: boolean }>;
  /** puts the worktree cwd there at origin's branch, or says why not (shared/branch.ts); how: made just now, or there from before.
   *  None: as handoff. */
  branch?: (cwd: string, workspaceId: string, branch: string, how: "made" | "there") => Promise<BranchNow>;
}

/** refused: the box it belongs in cannot be made, so a line that would take it as a baseline is not written */
export interface CheckRun { checkDir?: string; checkedSha?: string; rc: number; out: string; notRun?: string; refused?: true; evidence?: { path: string; sha256: string | null } }

export interface Host {
  cloudflare?: { hint(project: string): string; run(project: string, args: string[]): number };
  /** Supplement the chosen daemon's report with fresh, login-matched token windows. */
  tokenRoom?(port: PaseoPort, rotation: Rotation, usage: PortUsage[] | null, now: number): Promise<PortUsage[] | null>;
  launchStore: LaunchStore;
  /** which first doer requests the live controller of this machine starts (server/lead-state.ts); 0: surely none; undefined, or unset:
   *  not known, so nothing that needs its absence goes */
  controllerVersion?(): number | undefined | Promise<number | undefined>;
  /** the text of a file, or null when it cannot be read */
  read(path: string, strict?: boolean): string | null;
  /** the start of a regular file, or of the input (/dev/stdin), at most max bytes; more: it goes on; bytes: the size it
   *  says it has, or what was read. null when it is neither, or cannot be read. A pipe or a device never holds it up */
  readUpTo(path: string, max: number): { text: string; bytes: number; more: boolean } | null;
  /** runs a program with its arguments and no shell, for at most ms. code null: it did not run, or ran too long */
  exec?(argv: string[], ms: number): Promise<{ code: number | null; out: string; err: string }>;
  /** writes the config file whole, only while it still says was, under the lock the app takes too; throws else */
  editConfig?(file: string, was: string, text: string): Promise<void>;
  /** Mission's own word of which agent it started on a profile (server/profile-doers.ts); null: forget it */
  profileDoer?(ledgerDir: string, agentId: string, doer: { key: string; profile: string; byRow: boolean } | null): void;
  /** takes a file away; none there is no fault */
  unlink(path: string): void;
  /** the size of a file in bytes, or -1 when there is none */
  size(path: string): number;
  /** the time of the last change, in ms, or null */
  mtime(path: string): number | null;
  exists(path: string): boolean;
  isDir(path: string): boolean;
  /** the names in a folder, or null when it is not one */
  list(path: string): string[] | null;
  /** realpath of an existing path, or null */
  realpath(path: string): string | null;
  /** adds text to a file; makes its folders */
  /** Revalidate a remote doer after asynchronous work, before committing a write. */
  refreshDoer?(): Promise<void>;
  append(path: string, text: string): void;
  write(path: string, text: string): void;
  mkdir(path: string): void;
  /** the times of the last change of the text (mtime) and of the file (ctime: also a chmod, a rename, a set time), in
   *  ms with their fraction, its size and inode; null when there is none */
  stat(path: string): { mtime: number; ctime: number; size: number; dev?: number; ino: number } | null;
  /** writes a whole file by a new file and a rename: a reader sees the old text or the new, never half; best effort */
  replace(path: string, text: string): void;
  /** sha256 of the bytes of a regular file, in hex; null when it is no regular file or cannot be read */
  sha256(path: string): string | null;
  /** the lines of a file, the last first */
  linesFromEnd(path: string): Iterable<string>;
  /** git -C dir <args>: stdout */
  git(dir: string, args: string[]): string;
  /** git -C dir <args> in a process of its own, so calls run side by side, without GIT_DIR, GIT_WORK_TREE or
   *  GIT_INDEX_FILE from outside: stdout; null when git fails or takes 10 s */
  gitAsync(dir: string, args: string[]): Promise<string | null>;
  /** gitAsync with its exit code: code null when git did not run or took 10 s (git merge-tree exits 1 on a conflict) */
  gitRun(dir: string, args: string[]): Promise<{ code: number | null; out: string }>;
  /** runs a check as the bash CLI does: cd dir && timeout seconds bash -c cmd 2>&1 </dev/null; rc 124 = timeout */
  check(dir: string, cmd: string, seconds: string): Promise<{ rc: number; out: string }>;
  /** a check as the line that runs it in the box of a doer on a provider for doers only (server/doer-box.ts), for check(); or why no box can be made */
  boxed?(dir: string, cmd: string, words: { read?: readonly string[]; path?: string }): Promise<{ cmd: string; end: () => void } | { why: string }>;
  /** runs a check on the host of a lead there, in its cwd (server/remote-check.ts); where a check runs is the operation
   *  ledger.checkRoute's to say. None: this command line reaches no other host. */
  checkOn?(far: FarLeadInfo, cmd: string, seconds: string): Promise<CheckRun>;
  /** the lead of mission on another host, as its token says (server/host-start.ts); null: none. No host words: none. */
  farLeadOf?(mission: string): FarLeadInfo | null;
  /** takes back the tokens of the leads of mission on other hosts; gives how many */
  revokeLeads?(mission: string): number | Promise<number>;
  /** the leads of mission on other hosts that a retire could not archive (their host did not answer): kept, so the host
   *  stays in the reads and the next retire archives them; start refuses while there is one */
  parkedOf?(mission: string): FarLeadInfo[];
  /** a migrate's cutover: the mission's lead tokens stop working but are kept (server/lead-tokens.ts hold); gives how many */
  holdLeads?(mission: string): number;
  /** the mission's held tokens (a migrate in its cutover, or one that was stopped there) */
  heldOf?(mission: string): FarLeadInfo[];
  /** the mission's held tokens work again: a failed migrate gives the old lead back; gives how many */
  releaseLeads?(mission: string): number;
  /** the mission's held tokens go for good, and their files on the old lead's host (a migrate that went through, or one
   *  that cannot go back) */
  dropHeld?(mission: string, far: FarLeadInfo): Promise<number>;
  park?(mission: string, far: FarLeadInfo): void;
  unpark?(agentId: string): void;
  missedHost?(serverId: string): boolean;
  /** This command tried the enabled, configured route and home confirmed it offline. */
  unanswered?(serverId: string): boolean;
  leftBehind(ledgerDir: string, agentId: string): boolean;
  leaveBehind?(mission: string, far: FarLeadInfo): void;
  /** what a start of mission on host needs, its token minted (taken: this machine's agent ids); throws what to do when a
   *  piece is missing. revoke takes the token back when the start fails after. */
  hostServer?(name: string): string;
  hostLead?(o: { mission: string; project: string; host: string; taken: string[] }): HostLeadPlan | Promise<HostLeadPlan>;
  /** where a lead of project would go on host, checked as hostLead does but with no token (migrate's preflight); throws
   *  what to do when a piece is missing */
  hostTarget?(o: { project: string; host: string }): Promise<{ name: string; serverId: string; repo: string }>;
  /** a terminal on a host (its serverId) in a workspace there: run gives the script's exit code and output */
  termOn?(serverId: string, cwd: string, workspaceId: string): Promise<{ run: (script: string, args: string[], input: string) => Promise<{ code: number | null; out: string }>; close: () => Promise<void> }>;
  /** the load of home and of each linked host with a clone of project (server/host-load.ts), for the pick of a start
   *  (src/mission/place.ts); a read that failed is down */
  hostLoads?(project: string): Promise<HostLoad[]>;
  /** the load of home and of every linked host, for doctor's rows (f-place) */
  allLoads?(): Promise<HostLoad[]>;
  /** is a machine ready for a project (server/ready.ts): the hosts with a clone of it, a host's serverId ("" for none), and
   *  the look at one. None: this command line reaches no Paseo that way, and nothing is held back. */
  ready?: { hosts(project: string): string[]; serverId(name: string): string; look(a: ReadyAsk): Promise<ReadyRow[]>;
    /** a fill of a host whose config names a sender (shared/fill.ts); an Error when nothing was asked for. host: its name in the config */
    fill?(a: FillAsk): Promise<FillSaid & { host: string }> };
  /** writes a whole file once, on the disk before it has its name: false when that name is there already, and then nothing changes */
  once?(path: string, text: string): boolean;
  /** the hosts that may have a doer of this mission, by its credentials and the book of its places; not home */
  doerHosts?(mission: string): string[];
  /** why this agent is no doer that may be moved (server/doer-heal.ts standing); "" when it is one. ports: home ("home") and every host of its doers */
  doerStands?(ports: { id: string; port: PaseoPort }[], host: string, agentId: string): Promise<string>;
  /** takes the flock of a file (wait 0: -n); "busy" when another holds it; else the function that lets go */
  flock(path: string, wait: number, shared?: boolean): Promise<"busy" | (() => Promise<void>)>;
  out(text: string): void;
  /** one line to stdout */
  say(line: string): void;
  err(text: string): void;
}

/** What to look for: host "here" or a name; dir: the project's folder at home; wantsRemote: home has a clone with origin/main,
 *  so a clone with no remote is not ready; list: the project's list as home has it (text null for none; doubt: why it may not be
 *  the one of now, or ""), "there" when home has no clone to say it; accounts: those a lead may
 *  run on; refused: those of them whose last try on that machine failed; chat: those the project chat may run on, where they
 *  are others; hooks: look for Mission's hooks in the settings there too. */
export interface ReadyAsk { project: string; host: string; dir: string; wantsRemote: boolean; list: { text: string | null; doubt: string } | "there"; accounts: string[]; refused: { id: string; why: string }[]; at: string; chat?: string[]; hooks?: true }

/** One machine's load: home (this one) or a linked host by its config name. load: the 1-minute load average; agents:
 *  those running there now. down: not read (no link, no answer, an answer that did not read). */
export interface HostLoad { name: string; home: boolean; down: boolean; cpus: number; load: number; agents: number }

export interface PortAgent {
  id: string;
  title: string | null;
  status: string;
  labels: Record<string, string>;
  metadata: Record<string, unknown>;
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
  /** it is busy, and only with background work of its own: no turn, no message that waits, no question, no agent that it waits on */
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
export interface PortWorkspace { id: string; name: string; dir: string; createdAt: string; metadata: Record<string, unknown>; background: boolean }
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
/** On a daemon Mission owns, what a lead's session gets at its start: its id (chosen by Mission), the lead rules as its
 *  system prompt, and its MCP servers (server/daemon-port.ts passes them to Paseo). dropped: the port set it, because the
 *  lead went to a daemon Mission does not own, which got no session (server/daemon-port.ts noSession). */
/** The mission tools of a lead: a server this machine starts (stdio), or, for a lead on another host, the lead MCP over
 *  HTTP through the tunnel with its token (server/host-start.ts). */
export type LeadMcp = { type: "stdio"; command: string; args: string[]; env: Record<string, string> } | { type: "http"; url: string; headers: Record<string, string> };
export interface LeadSession { agentId: string; systemPrompt: string; mcpServers: Record<string, LeadMcp>; dropped?: boolean }
/** mode, thinking: none on a fallback account, which starts on its own defaults (another harness may have other words) */
export interface RunRequest {
  /** A checked role choice takes precedence over the daemon profile. */
  selectedRole?: true;
  /** thinking was named by the config: it takes precedence where the model offers it (shared/role-defaults.ts effortHolds) */
  namedEffort?: true;
  workspace: string; provider: string; mode?: string; thinking?: string; title: string; labels: Record<string, string>; prompt: string; session?: LeadSession; birth?: Birth; /** the key the daemon keeps this creation by, when it can (a lead at home: its launch label), for PaseoPort creation */ once?: string }
export type View = "ls" | "all";
/** host: the serverId of the host it is made on (a many port routes it; server/many-port.ts); none: here */
export interface WorktreeRequest { repo: string; branch: string; base: string; fresh: boolean; host?: string }
/** A terminal that runs a command for the human, in the workspace of the agent that asks (mission term). */
/** A live terminal, as the daemon lists it. */
export interface PortTerminal { id: string; name: string; workspaceId: string; cwd: string; createdAt: string }
export interface TerminalRequest { cwd: string; workspaceId: string; name: string; command: string; args: string[] }
/** "rotation" in the config: accounts are Paseo provider ids (claude, or a profile built on it with its own sign-in) */
/** fallback: the accounts a lead goes to, in order, when every account of the rotation is out (Engines; the human,
 *  12-19: "fallbacks"); a lead there runs on that account's own default model */
/** One harness's idle compaction: the idle minutes after the last model call in which "/compact" is sent (from, to),
 *  and the least context in tokens worth a compaction. */
export interface CompactWindow { fromMin: number; toMin: number; minTokens: number }
/** The harnesses idle compaction knows: Claude Code (1-hour prompt cache) and Codex (about 30 minutes). */
export type CompactFamily = "claude" | "codex";
/** "compact" in the config: a window for each harness (none: that harness is not compacted); skipLabels: the agents
 *  left out, by a label ("key=value", or "key" for any value; ["role=hub-queue-worker"] when not given); everyone:
 *  every idle agent of those harnesses, not only Mission's leads */
export interface Compact { claude?: CompactWindow; codex?: CompactWindow; skipLabels: string[]; everyone?: boolean }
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
export interface Rotation { accounts: string[]; switchAt: number; fallback?: string[] }
/** One account's usage as the daemon reports it: "available", or why not (error: its words); each window with how full
 *  it is (null: not said) and when it resets ("" : not said). */
export interface PortUsage { id: string; status: string; error: string; /** when it was read; none: now */ at?: number; windows: { id: string; usedPct: number | null; resetsAt: string }[] }
export interface PaseoPort {
  agents(view: View): Promise<PortAgent[]>;
  workspaces(view: View): Promise<PortWorkspace[]>;
  run(req: RunRequest): Promise<string>;
  /** from: the agent that sends it, "mission" for the controller itself, "" for the human (Paseo then shows it as the human's own). fromHost:
   *  the server id of that agent's daemon when it is another one */
  send(agentId: string, text: string, how: { steer: boolean; from: string; fromHost?: string; messageId?: string; interrupt?: boolean }): Promise<{ deliveryStatus?: string; guidance?: string; messageId?: string }>;
  updateAgent(agentId: string, change: { name?: string; labels?: Record<string, string> }): Promise<void>;
  setAgentMetadata(agentId: string, metadata: Record<string, unknown>): Promise<void>;
  archiveAgent(agentId: string): Promise<string>;
  /** ends the agent's running turn (Paseo's cancelAgent); only a port on a daemon has it (mission doer stop) */
  cancelAgent?(agentId: string): Promise<void>;
  /** sets the agent's model, thinking (effort) or mode, each one given (mission doer set) */
  setAgent?(agentId: string, change: { model?: string; thinking?: string; mode?: string }): Promise<void>;
  /** answers an open permission prompt of the agent (Paseo's respondToPermission): allow, or deny with the why; only a
   *  port on a daemon has it (mission doer answer) */
  answerAgent?(agentId: string, requestId: string, answer: { allow: boolean; why: string; option?: string }): Promise<void>;
  /** whether this daemon makes an agent only once for a key, under an id the caller chose (RunRequest birth) */
  startsOnce?(workspace?: string): Promise<boolean>;
  createWorkspace(dir: string, title: string, metadata: Record<string, unknown>): Promise<string>;
  setWorkspaceMetadata(id: string, metadata: Record<string, unknown>): Promise<void>;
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
  usage?(): Promise<PortUsage[]>;
  /** starts the heartbeat chat of an account (server/heartbeat.ts): a background agent in a background workspace on dir,
   *  on the account's cheapest model and lowest thinking, labelled role=heartbeat, account and owner (the controller that keeps it); gives its id */
  heartbeat?(h: { account: string; model: string; thinking: string; dir: string; prompt: string; owner: string }): Promise<string>;
  /** the providers the daemon has turned on (Paseo's providers snapshot): the accounts a lead there can move to */
  providers?(workspace?: string): Promise<string[]>;
  /** Profile bases on the daemon that owns this exact agent. */
  agentProviderBases?(id: string): Promise<Record<string, string>>;
  /** the base each provider of the daemon's config builds on (its "extends": a profile like claude-longterm is "claude") */
  providerBases?(): Promise<Record<string, string>>;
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
  /** The visible tail, oldest first. Only a whole page can prove the last switch. */
  timeline?(agentId: string, limit: number): Promise<{ entries: PortTimelineItem[]; whole: boolean }>;
  /** the mode ids of each of these providers, as the daemon lists them (empty: none known) */
  providerModes?(providers: string[]): Promise<Record<string, string[]>>;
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
/** The way to Paseo: opened on the first call that needs it, once for a command. */
export interface PaseoLink { open(): Promise<PaseoPort> }

/** One line of a ledger: a JSON object. */
export type Line = Record<string, unknown>;
