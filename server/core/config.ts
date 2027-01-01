// The config file: every machine fact of the mission tools. Nothing of this is in the repo.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import type { CodexWatchWord } from "mission-core/codex-watch.ts";
import { layerFault } from "../../shared/profile.ts";
import { DOER_MODES, type DoerOnly, doerOnlyFault, doerOnlyOf, reviewerOf, type ReviewerWord, startAccounts } from "../../shared/provider-mode.ts";
import { installedCommand } from "../../shared/tool-session.ts";
import { type RoleWords, roleLocksOf, roleWordsOf } from "../../shared/role-defaults.ts";
import { type RotationStrategy, rotationStrategyOf } from "../../shared/rotation-strategy.ts";

/** The doer cap when the config file names none: claude's auto and codex's auto-review are one level (the lead, 12-22 09:0x). */
export { DOER_MODES };

/** With the words of a new project chat and a new doer (shared/role-defaults.ts). */
export interface Config extends RoleWords {
  self?: string[];
  configFile?: string;
  /** project name -> its folder */
  projects: Record<string, string>;
  /** where the ledgers are */
  ledgerDir: string;
  /** provider/model of a new lead */
  lead: string;
  /** provider/model of a new doer (mission doer start); none: the lead's */
  doer?: string;
  /** the modes a lead may give its doer (roles.md Grants: the mode cap); a mode above it is the human's; none: DOER_MODES */
  doerModes?: string[];
  /** providers for doers only, and what their doers run on and in (shared/provider-mode.ts) */
  doerOnly?: Record<string, DoerOnly>;
  /** what a new reviewer runs on (mission doer start --reviewer); none: the start asks for --model */
  reviewer?: ReviewerWord;
  mode: string;
  thinking: string;
  reporterThinking: string;
  /** the environment named the lead (MISSION_LEAD): its model changes to no other kind */
  leadNamed?: true;
  /** the environment named the mode (MISSION_MODE): it starts also where a login's kind does not read */
  leadModeNamed?: true;
  /** the config or the environment named "reporterThinking": it holds over the account profile's default */
  reporterThinkingNamed?: true;
  /** context window of a lead, in tokens */
  ctxMax: number;
  /** how long a check may run, as "timeout" takes it (30, 90s, 2m); checkTimeoutRun is for a check that runs tests or the app */
  checkTimeout: string;
  checkTimeoutRun: string;
  home: string;
  paseoHome: string;
  /** the home of the other daemon on this machine (the live one, or Mission's) while it runs: the agent files read its
   *  agents folder too, so who.ts knows an agent of either daemon (the plugin and the bin set it; src/mission's config
   *  has the same word). "" or left out: one home */
  otherHome?: string;
  /** that other home once its daemon has stopped, as in src/mission's config: its worktrees are still not this daemon's */
  pastHome?: string;
  claudeHome: string;
  /** the socket the running plugin listens on, for the bin */
  socket: string;
  /** the projects whose missions each work in their own git worktree (create's spec T1502), with the command that
   *  readies a new one ("" for none) */
  worktrees: Record<string, { setup: string }>;
  /** the projects set to false in "worktrees": a new mission there works in the project folder (new-new) */
  mainOnly?: string[];
  /** "rotation": the accounts a lead may run on, and the used % at which one is out (mission/account-auto-rotation) */
  rotation?: { accounts: string[]; switchAt: number; fallback?: string[] };
  /** "rotationStrategy": how work moves between those accounts (shared/rotation-strategy.ts); none: as before it */
  rotationStrategy?: RotationStrategy;
  /** "compact": idle compaction (server/compact.ts); none: no compaction */
  compact?: CompactWord;
  /** "codexWatch": the Codex usage watch (server/codex-watch.ts); none: no watch */
  codexWatch?: CodexWatchWord;
  /** "probe": the heartbeat of accounts with no usage read (server/heartbeat.ts): how often, in which folder, and each
   *  harness's cheapest model and lowest thinking; none: the defaults (probeOf) */
  probe?: { beatMs: number; dir: string; cheap: Record<string, { model: string; thinking: string }> };
  /** the mediator of lead messages (docs/missions/mission-mediator.md): "off" (left out) or "shadow"; mission_send reads it */
  mediator?: "off" | "shadow" | "on";
  /** the minutes of a receiver's window before quiet-mail (12-23): still read, so an old config stays valid; no longer used */
  mediatorWindow?: number;
  /** "place": "home" turns off the pick of the least-loaded host (f-place): a lead with no pin starts at home */
  place?: "home";
  /** "workTools": the tools a project's lead needs on its host, each checked there before a move (mission migrate; the
   *  human's 12-22 design through mission/app). The check runs under sh, with 30 s to answer; none: no tool rows */
  workTools?: Record<string, WorkTool[]>;
  /** "logins": for each provider id, share (Mission's app may copy its login to the hosts named) or own (each host signs
   *  in itself); a provider not named is own. Mission only reads this; the app writes it */
  logins?: Record<string, Login>;
}
/** A work tool: its name, the account it must have (the check gets it as TOOL_ACCOUNT), and a check whose exit 0 says it
 *  is there. The check's output is never shown: it can hold a token. */
export interface WorkTool { name: string; account?: string; check: string }
/** share: the login may go to hosts (none named: to none); own: each host signs in itself */
export interface Login { use: "share" | "own"; hosts?: string[] }

/** "workTools": { "<project>": [ { "name": "gh", "account": "<login>", "check": "<command>" } ] }. An item with no name or
 *  no check is left out. */
export function workToolsOf(v: unknown): { workTools?: Record<string, WorkTool[]> } {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, WorkTool[]> = {};
  for (const [p, list] of Object.entries(v)) {
    if (!Array.isArray(list)) continue;
    const tools: WorkTool[] = [];
    for (const x of list) {
      if (x === null || typeof x !== "object") continue;
      const name: unknown = Reflect.get(x, "name"), check: unknown = Reflect.get(x, "check"), account: unknown = Reflect.get(x, "account");
      if (typeof name !== "string" || name === "" || typeof check !== "string" || check === "") continue;
      tools.push({ name, check, ...(typeof account === "string" && account !== "" ? { account } : {}) });
    }
    if (tools.length > 0) out[p] = tools;
  }
  return Object.keys(out).length > 0 ? { workTools: out } : {};
}
/** "logins": { "<provider id>": { "use": "share", "hosts": ["<host>"] }, "<provider id>": { "use": "own" } }. An entry whose
 *  use is neither is left out (so it counts as own). */
export function loginsOf(v: unknown): { logins?: Record<string, Login> } {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, Login> = {};
  for (const [p, x] of Object.entries(v)) {
    if (x === null || typeof x !== "object") continue;
    const use: unknown = Reflect.get(x, "use"), hosts: unknown = Reflect.get(x, "hosts");
    if (use !== "share" && use !== "own") continue;
    const names = Array.isArray(hosts) ? hosts.filter((h): h is string => typeof h === "string" && h !== "") : [];
    out[p] = { use, ...(use === "share" ? { hosts: names } : {}) };
  }
  return Object.keys(out).length > 0 ? { logins: out } : {};
}

export const configPath = (env: Record<string, string | undefined> = process.env): string =>
  env.MISSION_CONFIG || join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "mission", "config.json");

const tilde = (p: string, home: string): string => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p);

/** "rotation": { "accounts": [<provider id>, ...], "switchAt": <used %, 95 when not given>, "fallback": [<provider id>, ...] }.
 *  No accounts: no rotation. */
export function rotationOf(v: unknown): { rotation?: { accounts: string[]; switchAt: number; fallback?: string[] } } {
  if (typeof v !== "object" || v === null) return {};
  const r = v as { accounts?: unknown; switchAt?: unknown; fallback?: unknown };
  const accounts = Array.isArray(r.accounts) ? r.accounts.filter((a): a is string => typeof a === "string" && a !== "") : [];
  if (accounts.length === 0) return {};
  const at = Number(r.switchAt ?? 95);
  // a fallback account that is in the rotation too is no fallback: it is judged with the others
  const fallback = Array.isArray(r.fallback) ? r.fallback.filter((a): a is string => typeof a === "string" && a !== "" && !accounts.includes(a)) : [];
  return { rotation: { accounts, switchAt: Number.isFinite(at) && at > 0 && at <= 100 ? at : 95, ...(fallback.length ? { fallback } : {}) } };
}

type Window = { fromMin: number; toMin: number; minTokens: number };
/** "probe": { "beatMs": <ms, 60000 to 240000 (a route's 20 s and a host's 20 s still fit the 5-min cache); 240000 when not given>, "dir": <a folder every host has; "/tmp">,
 *  "cheap": { <harness>: { "model": <id>, "thinking": <option id> } } } (the human 12-20: the heartbeat at the cheapest
 *  model and lowest effort, no longer apart than 5 min). A harness the word does not name keeps its default. Gives none
 *  when the word is not an object: the heartbeat runs with the defaults (server/heartbeat.ts). */
export function probeOf(v: unknown): { probe?: { beatMs: number; dir: string; cheap: Record<string, { model: string; thinking: string }> } } {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const ms = Number(Reflect.get(v, "beatMs"));
  const dir = Reflect.get(v, "dir");
  const said = Reflect.get(v, "cheap");
  const cheap: Record<string, { model: string; thinking: string }> = {};
  for (const [h, one] of Object.entries(said && typeof said === "object" ? said : {})) {
    const model = one && typeof one === "object" ? Reflect.get(one, "model") : undefined;
    const thinking = one && typeof one === "object" ? Reflect.get(one, "thinking") : undefined;
    if (typeof model === "string" && model) cheap[h] = { model, thinking: typeof thinking === "string" ? thinking : "" };
  }
  return { probe: { beatMs: Number.isFinite(ms) ? Math.min(240_000, Math.max(60_000, ms)) : 240_000, dir: typeof dir === "string" && dir ? dir : "/tmp", cheap } };
}

/** "codexWatch": { "account": <the Codex account, as Paseo's usage reports label it>, "plan": <its plan; "" any>,
 *  "switchAt": <used % of the week, more than 0, 100 at most>, "model": <the Claude model the agents move to>, "thinking":
 *  <its thinking; none: Paseo's>, "modes": { <mode now>: <mode on Claude>, "*": <any other> }, "to": { "home" or <host
 *  name>: [<the Claude accounts its agents may move to>] (or one name) }, "from": [<provider ids that are Codex beside codex and its profiles>], "config": { <the
 *  keys the config takes when its lead is on Codex> }, "dry": <true: says what it would do, changes nothing> }. No
 *  account, model, "home" in "to", or a switchAt in range: no watch (server/codex-watch.ts). */
export function codexWatchOf(v: unknown): { codexWatch?: CodexWatchWord } {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const text = (k: string): string => { const x: unknown = Reflect.get(v, k); return typeof x === "string" ? x : ""; };
  const names = (k: string): Record<string, string> => {
    const x: unknown = Reflect.get(v, k);
    const out: Record<string, string> = {};
    for (const [n, s] of Object.entries(x && typeof x === "object" && !Array.isArray(x) ? x : {})) if (typeof s === "string" && s !== "") out[n] = s;
    return out;
  };
  const strings = (x: unknown): string[] => (Array.isArray(x) ? x : [x]).filter((s): s is string => typeof s === "string" && s !== "");
  const lists = (k: string): Record<string, string[]> => {
    const x: unknown = Reflect.get(v, k);
    return Object.fromEntries(Object.entries(x && typeof x === "object" && !Array.isArray(x) ? x : {}).map(([n, s]) => [n, strings(s)] as const).filter(([, s]) => s.length > 0));
  };
  const at = Number(Reflect.get(v, "switchAt")), to = lists("to"), keys: unknown = Reflect.get(v, "config"), from: unknown = Reflect.get(v, "from");
  // home moves first (the config, then its agents): a word with no home in "to" would wait for it for ever
  if (!text("account") || !text("model") || !to.home || !(at > 0 && at <= 100)) return {};
  return { codexWatch: {
    account: text("account"), plan: text("plan"), switchAt: at, model: text("model"), thinking: text("thinking") || null, modes: names("modes"), to,
    from: Array.isArray(from) ? from.filter((s): s is string => typeof s === "string" && s !== "") : [],
    ...(keys && typeof keys === "object" && !Array.isArray(keys) ? { config: Object.fromEntries(Object.entries(keys)) } : {}),
    dry: Reflect.get(v, "dry") === true,
  } };
}

/** The accounts the Codex watch may move work to, by the host's name, and at home those its "config" keys start new leads
 *  on: probed and beaten beside the rotation's. None in a dry run: it changes nothing, and a heartbeat starts a chat. */
export const watchedAccounts = (word: CodexWatchWord | undefined): Record<string, string[]> =>
  (word && !word.dry ? { ...word.to, home: [...new Set([...(word.to.home ?? []), ...startAccounts(word.config)])] } : {});

/** "compact", as read: a window for each harness that is on, the labels left out, and whether every agent counts */
export type CompactWord = { claude?: Window; codex?: Window; skipLabels: string[]; everyone?: boolean };
/** the windows when the word does not say: Claude's 1-hour cache, Codex's about 30 minutes (box codex-idle-compact) */
const WINDOWS = { claude: { fromMin: 45, toMin: 56, minTokens: 100000 }, codex: { fromMin: 26, toMin: 29, minTokens: 100000 } };

/** "compact": { "claude": <window>, "codex": <window>, "skipLabels": [<"key=value" or "key">, ...;
 *  ["role=hub-queue-worker"]], "everyone": <true: every idle agent of those harnesses; else Mission's leads only> }.
 *  A window: { "fromMin": <idle minutes>, "toMin": <idle minutes>, "minTokens": <context tokens> }; a harness left out
 *  gets its defaults (claude 45..56, codex 26..29: its cache ends at about 30 min; both 100000); false, null, 0 or "off"
 *  turns it off. The flat form { "fromMin", "toMin", "minTokens" } (no "claude" or "codex") is Claude's window, and Codex
 *  is off: an old config never turns Codex on beside the box plugin it replaces. An object turns idle compaction on; anything else (or none): off. A
 *  window that is not from < to takes the defaults. */
export function compactOf(v: unknown): { compact?: CompactWord } {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const windowOf = (w: unknown, dflt: Window): Window | undefined => {
    if (w === false || w === null || w === 0 || w === "off") return undefined;
    const o: object = typeof w === "object" && w !== null && !Array.isArray(w) ? w : {};
    const word = (k: keyof Window): number => {
      const n = Number(k in o ? Reflect.get(o, k) : dflt[k]);
      return Number.isFinite(n) && n >= 0 ? n : dflt[k];
    };
    const fromMin = word("fromMin"), toMin = word("toMin");
    return { ...(fromMin < toMin ? { fromMin, toMin } : { fromMin: dflt.fromMin, toMin: dflt.toMin }), minTokens: word("minTokens") };
  };
  const flat = !("claude" in v) && !("codex" in v) && ["fromMin", "toMin", "minTokens"].some((k) => k in v);
  const claude = windowOf(flat ? v : Reflect.get(v, "claude"), WINDOWS.claude), codex = flat ? undefined : windowOf(Reflect.get(v, "codex"), WINDOWS.codex);
  const skip: unknown = Reflect.get(v, "skipLabels");
  const skipLabels = Array.isArray(skip) ? skip.filter((s): s is string => typeof s === "string" && s !== "") : ["role=hub-queue-worker"];
  return { compact: { ...(claude ? { claude } : {}), ...(codex ? { codex } : {}), skipLabels, ...(Reflect.get(v, "everyone") === true ? { everyone: true } : {}) } };
}

/** "worktrees": a list of project names, or { <project>: { "setup": "<command>" } }. */
export function worktreesOf(v: unknown): Record<string, { setup: string }> {
  const out: Record<string, { setup: string }> = {};
  if (Array.isArray(v)) { for (const p of v) if (typeof p === "string" && p !== "") out[p] = { setup: "" }; return out; }
  if (v !== null && typeof v === "object") for (const [p, x] of Object.entries(v)) {
    if (x === false) continue;
    const s = x !== null && typeof x === "object" ? (x as Record<string, unknown>).setup : undefined;
    out[p] = { setup: typeof s === "string" ? s : "" };
  }
  return out;
}

/** The projects set to false in "worktrees": each mission there works in the project folder. */
export function mainOnlyOf(v: unknown): string[] {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? Object.entries(v).filter(([, x]) => x === false).map(([p]) => p) : [];
}

/** Reads the config file. The MISSION_* variables of the bash CLI still win, so old habits and tests keep working. text: what the file said, for one that read it already. */
export function loadConfig(env: Record<string, string | undefined> = process.env, file = configPath(env), text?: string): Config {
  const home = env.HOME || homedir();
  let raw: Record<string, unknown> = {};
  if (text !== undefined || existsSync(file)) {
    try { raw = JSON.parse(text ?? readFileSync(file, "utf8")); } catch (e) { throw new Error(`config file ${file} is not JSON: ${(e as Error).message}`); }
  }
  const str = (k: string, d: string): string => (typeof raw[k] === "string" && raw[k] !== "" ? (raw[k] as string) : d);
  const num = (v: string | undefined, k: string, d: number): number => { const n = Number(v ?? raw[k] ?? d); return Number.isFinite(n) ? n : d; };
  const projects: Record<string, string> = {};
  for (const [k, v] of Object.entries((raw.projects as Record<string, string>) ?? {})) if (typeof v === "string") projects[k] = tilde(v, home);
  const paseoHome = tilde(env.PASEO_HOME || str("paseoHome", "~/.paseo"), home);
  const mediator = raw.mediator ?? "off", mediatorWindow = raw.mediatorWindow ?? 10;
  if (mediator !== "off" && mediator !== "shadow" && mediator !== "on") throw new Error(`config file ${file}: "mediator" is "off", "shadow", "on" or left out, not ${JSON.stringify(mediator)}`);
  const misplaced = doerOnlyFault({ ...raw, ...(env.MISSION_LEAD ? { lead: env.MISSION_LEAD } : {}) });
  if (misplaced !== "") throw new Error(`config file ${file}: ${misplaced}`);
  const assigned = layerFault({ ...raw, ...(env.MISSION_LEAD ? { lead: env.MISSION_LEAD } : {}) });
  if (assigned !== "") throw new Error(`config file ${file}: ${assigned}`);
  if (raw.place !== undefined && raw.place !== "home") throw new Error(`config file ${file}: "place" is "home" or left out, not ${JSON.stringify(raw.place)}`);
  if (!(typeof mediatorWindow === "number" && Number.isFinite(mediatorWindow) && mediatorWindow > 0)) throw new Error(`config file ${file}: "mediatorWindow" is minutes, more than 0, not ${JSON.stringify(mediatorWindow)}`);
  // The controller and plugin launch agents with the installed command on this host.
  const self = installedCommand(home, env, str("self", ""));
  return {
    ...(isAbsolute(self) && existsSync(self) && !env.PASEO_HOST ? { self: [self], configFile: file } : {}),
    projects,
    ledgerDir: tilde(env.MISSION_LEDGER_DIR || str("ledgerDir", "~/.local/share/mission"), home),
    lead: env.MISSION_LEAD || str("lead", "claude/claude-opus-5-6"),
    ...(env.MISSION_LEAD ? { leadNamed: true as const } : {}),
    ...(env.MISSION_MODE ? { leadModeNamed: true as const } : {}),
    ...(env.MISSION_REPORTER_THINKING || str("reporterThinking", "") ? { reporterThinkingNamed: true as const } : {}),
    ...(typeof raw.doer === "string" && raw.doer !== "" ? { doer: raw.doer } : {}),
    doerModes: Array.isArray(raw.doerModes) && raw.doerModes.length > 0 && raw.doerModes.every((x: unknown) => typeof x === "string" && x !== "") ? raw.doerModes.map(String) : [...DOER_MODES],
    ...reviewerOf(raw.reviewer),
    ...doerOnlyOf(raw.doerOnly),
    ...roleWordsOf(raw), ...(raw.roleStarts ? { roleFile: file, ...roleLocksOf(env) } : {}), rowsFile: file,
    mode: env.MISSION_MODE || str("mode", "auto"),
    thinking: env.MISSION_THINKING || str("thinking", "high"),
    reporterThinking: env.MISSION_REPORTER_THINKING || str("reporterThinking", "high"),
    ctxMax: num(env.MISSION_CTX_MAX, "ctxMax", 400000),
    checkTimeout: String(env.MISSION_CHECK_TIMEOUT || raw.checkTimeout || 30),
    checkTimeoutRun: String(env.MISSION_CHECK_TIMEOUT_RUN || raw.checkTimeoutRun || 90),
    home,
    paseoHome,
    claudeHome: tilde(str("claudeHome", "~/.claude"), home),
    socket: tilde(env.MISSION_SOCKET || str("socket", join(paseoHome, "mission.sock")), home),
    worktrees: worktreesOf(raw.worktrees),
    mainOnly: mainOnlyOf(raw.worktrees),
    ...rotationOf(raw.rotation),
    ...rotationStrategyOf(raw.rotationStrategy),
    ...compactOf(raw.compact),
    ...codexWatchOf(raw.codexWatch),
    ...probeOf(raw.probe),
    ...workToolsOf(raw.workTools),
    ...loginsOf(raw.logins),
    mediator,
    mediatorWindow,
    ...(raw.place === "home" ? { place: "home" as const } : {}),
  };
}
