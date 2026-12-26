// What mission-setup does on a machine: it puts two launchers on the PATH, and it puts the lead hooks into the
// settings of Claude Code. It changes a file only after a copy of it is made, and it leaves alone what is not its own.
import { createHash } from "node:crypto";
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { missionIntro } from "../shared/mission-skill.ts";

const MARK = "# Written by mission-setup.";
const q = (s: string): string => "'" + s.replaceAll("'", "'\\''") + "'";

/**
 * A launcher: a small script that finds the plugin and starts its bin. Paseo keeps an installed plugin in a folder that
 * it names anew at each update (<home>/plugins/<id>/<some id>/checkout), so a link to the bin would break; the launcher
 * looks for the folder at each call, and takes the newest when an update left two. For a checkout that Paseo does not
 * keep, it names that checkout. bun: the full path of bun on this machine, for a caller whose PATH has no bun.
 */
export function launcherText(name: "mission" | "mission-hook", checkout: string, bun?: string): string {
  const m = /^(.+\/plugins\/[^/]+)\/[^/]+\/checkout$/.exec(checkout), where = m ? `${q(m[1])}/*/checkout/bin` : q(join(checkout, "bin"));
  // a hook that finds no plugin, or nothing to run it with, says nothing and lets the session go on
  const hook = name === "mission-hook";
  const none = hook ? "exit 0" : `echo ${q(`mission: no plugin at ${m ? m[1] : checkout}. Install it, then run mission-setup again.`)} >&2\nexit 127`;
  return `#!/bin/sh
${MARK} Do not change it by hand: run mission-setup again.
best=
for d in ${where}; do
  [ -f "$d/${name}.ts" ] || continue
  if [ -z "$best" ] || [ "$d" -nt "$best" ]; then best=$d; fi
done
if [ -n "$best" ]; then
${bun ? `  if [ -x ${q(bun)} ]; then exec ${q(bun)} "$best/${name}.ts" "$@"; fi\n` : ""}  if command -v bun >/dev/null 2>&1; then exec bun "$best/${name}.ts" "$@"; fi
${hook ? "  command -v node >/dev/null 2>&1 || exit 0\n" : ""}  exec node "$best/${name}.ts" "$@"
fi
${none}
`;
}
const isOurs = (file: string): boolean => { try { return readFileSync(file, "utf8").split("\n")[1]?.startsWith(MARK) === true; } catch { return false; } };

/** onFailure: a call that a session makes from its code is refused when this hook gives no answer in its time, unless the hook says
 *  "continue" (Claude Code 2.1.295 and later; an older one passes over the word). Any other value there makes Claude Code drop the hook. */
export interface HookSpec { event: string; matcher?: string; command: string; timeout: number; onFailure?: "continue" }
const entryOf = (s: HookSpec): Record<string, unknown> => ({ type: "command", command: s.command, timeout: s.timeout, ...(s.onFailure ? { onFailure: s.onFailure } : {}) });
/** The word that mission-hook gets for each event of Claude Code. */
const EVENTS: Record<string, string> = { PreToolUse: "guard", SessionStart: "session-start", Stop: "stop", UserPromptSubmit: "prompt" };
/**
 * The lead hooks that Claude Code must run, since Paseo has no hook for them: the guard, the ledger after a
 * compaction, and the Stop hook (mission-hook stop). The Stop hook holds the turn of a lead while a leg is ready (the
 * goal loop, mission/mediator-2 12-21): Paseo cannot hold a turn back, so no plugin does this, and the hook goes in on
 * each machine. It is the road nudge too, but for holdOnly: where Paseo loads the mission plugin, the plugin sends that
 * nudge after the turn, so the hook is written as "stop --hold-only" and a lead is not told twice.
 * stop: false leaves the hook out (--no-stop-hook).
 */
export const wantedHooks = (hookBin: string, stop = true, holdOnly = false): HookSpec[] => [
  // Bash, and Paseo's tools that type into a terminal, make an agent and read a whole chat (server/core/guard.ts). A guard that is
  // late on a busy machine must not stop the work: the call goes on, and the guard is open for it
  { event: "PreToolUse", matcher: "Bash|mcp__paseo__send_terminal_keys|mcp__paseo__create_agent|mcp__paseo__get_agent_activity", command: `${q(hookBin)} guard`, timeout: 10, onFailure: "continue" },
  { event: "SessionStart", matcher: "compact", command: `${q(hookBin)} session-start`, timeout: 90 },
  ...(stop ? [{ event: "Stop", command: `${q(hookBin)} stop${holdOnly ? " --hold-only" : ""}`, timeout: 30 }] : []),
  // a lead's held mail goes with its next turn, whatever started it (quiet-mail: the human, 12-23); Paseo's turn hook
  // cannot add to a turn
  { event: "UserPromptSubmit", command: `${q(hookBin)} prompt`, timeout: 10 },
];

/** Does the Paseo of this home load the mission plugin: an installed plugin folder (plugins/<id>/<some id>/checkout)
 *  that holds the mission bin, or this checkout is one. */
export function missionPluginIn(paseoHome: string, checkout: string): boolean {
  if (/\/plugins\/[^/]+\/[^/]+\/checkout\/?$/.test(checkout)) return true;
  const root = join(paseoHome, "plugins");
  let ids: string[];
  try { ids = readdirSync(root); } catch { return false; }
  for (const id of ids) {
    let subs: string[];
    try { subs = readdirSync(join(root, id)); } catch { continue; }
    if (subs.some((s) => existsSync(join(root, id, s, "checkout", "bin", "mission-hook.ts")))) return true;
  }
  return false;
}

/** The checkout the launchers name: the folder as the caller gave it (a link such as a release link stays a link, so the
 *  launcher follows it when it moves), when it is the same folder as the one this code runs from; else that one. */
export function checkoutFor(running: string, given: string | undefined): string {
  if (given === undefined || given === "") return running;
  try { return realpathSync(given) === realpathSync(running) ? given : running; } catch { return running; }
}
/** The hooks of the bash tools that the new ones stand in for. */
const BASH_HOOKS = ["lead-budget.mjs", "lead-ledger.sh", "mission-guard.sh"];

/** The words of a shell command, with their quotes taken off. */
const words = (cmd: string): string[] => (cmd.match(/(?:'[^']*'|"[^"]*"|\\.|[^\s'"])+/g) ?? []).map((w) => w.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, (_, a, b, c) => a ?? b ?? c));
const base = (w: string): string => w.slice(w.lastIndexOf("/") + 1);
/** What a hook command runs: its first word, or the script that an interpreter (node, bash ...) runs. Then the words after it. */
function program(cmd: unknown): { name: string; rest: string[] } {
  const w = typeof cmd === "string" ? words(cmd) : [];
  let i = 0;
  while (i < w.length - 1 && /^(node|bun|bash|sh)([-.]?\d[\w.]*)?$/.test(base(w[i]))) i++;
  return { name: base(w[i] ?? ""), rest: w.slice(i + 1) };
}
const isOurHook = (cmd: unknown): boolean => { const p = program(cmd); return p.name === "mission-hook" && Object.values(EVENTS).includes(p.rest[0] ?? ""); };
const isBashHook = (cmd: unknown): boolean => BASH_HOOKS.includes(program(cmd).name);

/**
 * Puts the hooks into the settings of Claude Code (the parsed JSON), or takes them out. Every other key and every other
 * hook stays as it is, and a hook of ours that is right already stays where it is. Gives the new settings and what it
 * did. Settings it cannot read as hooks are refused, not mended.
 */
export function mergeHooks(settings: unknown, specs: HookSpec[], opts: { remove?: boolean; replaceBash?: boolean } = {}): { settings: Record<string, any>; notes: string[] } {
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) throw new Error("the settings are not a JSON object");
  const out: Record<string, any> = structuredClone(settings), notes: string[] = [];
  if (out.hooks !== undefined && (typeof out.hooks !== "object" || out.hooks === null || Array.isArray(out.hooks))) throw new Error('"hooks" in the settings is not an object');
  const hooks: Record<string, any> = out.hooks ?? {};
  // each event that can hold a hook of ours or of the bash tools, also one we no longer set
  for (const event of new Set([...Object.keys(EVENTS), ...specs.map((s) => s.event)])) {
    const groups = hooks[event] ?? [], spec = opts.remove ? undefined : specs.find((s) => s.event === event);
    if (!Array.isArray(groups) || groups.some((g) => typeof g !== "object" || g === null || !Array.isArray(g.hooks))) throw new Error(`"hooks.${event}" in the settings is not a list of hook groups`);
    const own: { g: any; h: any }[] = groups.flatMap((g: any) => g.hooks.filter((h: any) => isOurHook(h?.command)).map((h: any) => ({ g, h })));
    const right = spec !== undefined && own.length === 1 && own[0].g.matcher === spec.matcher && own[0].h.type === "command" && own[0].h.command === spec.command && own[0].h.timeout === spec.timeout && own[0].h.onFailure === spec.onFailure;
    const kept: any[] = [];
    for (const g of groups) {
      const left = g.hooks.filter((h: any) => {
        if (isOurHook(h?.command)) return right;
        if (isBashHook(h?.command)) { if (opts.replaceBash) { notes.push(`took out the bash hook`); return false; } if (!opts.remove) notes.push(`the bash hook is still there, and runs too (take it out with --replace-bash)`); }
        else if (typeof h?.command === "string" && BASH_HOOKS.some((n) => h.command.includes(n))) notes.push(`left as it is, look at it by hand: a hook that names a bash lead hook but does not run it`);
        return true;
      });
      if (left.length === g.hooks.length) kept.push(g); else if (left.length > 0) kept.push({ ...g, hooks: left });
    }
    if (spec !== undefined && !right) kept.push({ ...(spec.matcher ? { matcher: spec.matcher } : {}), hooks: [entryOf(spec)] });
    if (kept.length > 0) hooks[event] = kept; else delete hooks[event];
  }
  if (Object.keys(hooks).length > 0) out.hooks = hooks; else delete out.hooks;
  return { settings: out, notes };
}

export interface SetupOptions {
  /** the folder of this plugin (its checkout) */
  checkout: string;
  /** where the launchers go: a folder on the PATH */
  binDir: string;
  /** the settings file of Claude Code */
  settings: string;
  /** the full path of bun on this machine, if it has one */
  bun?: string;
  launchers?: boolean; hooks?: boolean;
  /** take the bash tools out of the way: their hooks out of the settings, a "mission" that is not a launcher moved aside */
  replaceBash?: boolean;
  remove?: boolean; dryRun?: boolean;
  /** false: leave the Stop hook (the goal loop, the road nudge) out. It goes in when nothing is said. */
  stop?: boolean;
  /** the Stop hook holds the turn and sends no road nudge: for a machine whose Paseo loads the mission plugin, which sends it */
  holdOnly?: boolean;
  now?: Date;
  /** the settings files of the other Claude accounts of this machine; the hooks go into each whose folder is there */
  accounts?: string[];
  /** the file that says what this setup put where (HookList). With it, a hook that a person took out later stays out */
  list?: string;
  /** the command for a later run, as mission doctor shows it */
  again?: string;
  /** put back the hooks that were taken out by hand */
  hooksAgain?: boolean;
  /** the skill folders the mission pointer skill goes into (a folder "mission" in each); none: no skill */
  skillDirs?: string[];
}

/** The mission pointer skill: the way in for a session Mission did not open, or a harness that takes no system prompt
 *  (docs/research/embed.md, Skill). It only points: the rules and the tools are the command's, at its version. */
export const SKILL_TEXT = `---
name: mission
description: Mission-based work with Paseo. Use when you lead a mission (a key such as shop/checkout), or when asked about a mission's road, ledger, handoff or lead rules.
---

${missionIntro}

- With the \`mission\` MCP server in this session: use its tools (road, leg, open, log, close, note, rules, send, doer, term, terms).
- Else the command line: \`mission rules <project>/<slug>\` prints the lead rules; follow them. \`mission road
  <project>/<slug>\` shows the road.
- A lead started by Mission has its rules in its system prompt already.
`;
/** The manifest of the skill folder: what mission-setup wrote there, by the hash of each file, so it changes and takes
 *  out only its own files, and a file the user changed stays. */
const MANIFEST = ".mission-setup.json";
const sha = (t: string | Buffer): string => createHash("sha256").update(t).digest("hex");
const stampOfTime = (d: Date): string => d.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
/** A name that no file has yet: the name, or the name with -2, -3 ... */
const freeName = (name: string): string => { for (let i = 1; ; i++) { const n = i === 1 ? name : `${name}-${i}`; try { lstatSync(n); } catch { return n; } } };
/** Writes a file in one step: a reader sees the old text or the new one, never a half. It gets mode whatever the umask:
 *  for the settings that is the old file's mode (never open to more people than before); launchers are 0755 and skill
 *  files 0644, on purpose. */
function put(file: string, text: string, mode: number): void {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text, { mode });
  // the umask cuts the mode at write (077 leaves 0600): set it whole, so the old file's mode stays and a launcher runs for all
  try { chmodSync(tmp, mode); renameSync(tmp, file); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

/** Does the setup. Gives the lines to print, and the exit code: 0, or 1 when a part was refused. */
export function setup(o: SetupOptions): { lines: string[]; code: number } {
  const lines: string[] = [], dry = o.dryRun === true, at = stampOfTime(o.now ?? new Date()), did = (text: string): void => { lines.push((dry ? "would: " : "") + text); };
  let code = 0;
  if (o.launchers !== false) {
    for (const name of ["mission", "mission-hook"] as const) {
      const file = join(o.binDir, name), text = launcherText(name, o.checkout, o.bun);
      let there = true;
      try { lstatSync(file); } catch { there = false; }
      if (o.remove) { if (there && isOurs(file)) { if (!dry) rmSync(file); did(`took out the launcher ${file}`); } continue; }
      if (there && isOurs(file) && readFileSync(file, "utf8") === text) {
        // the right text with a mode an older setup left (0700 under umask 077): the mode alone is set, no new write
        const s = lstatSync(file);
        // launchers are 0755 on purpose (see put); a mode that cannot be set (another user's file) is said, and setup goes on
        if (s.isFile() && (s.mode & 0o777) !== 0o755) {
          try { if (!dry) chmodSync(file, 0o755); did(`set the mode of the launcher ${file} to 0755`); }
          catch (e) { lines.push(`NOT set: the mode of the launcher ${file} (${(e as Error).message})`); code = 1; }
        } else lines.push(`the launcher ${file} is up to date`);
        continue;
      }
      if (there && !isOurs(file)) {
        if (!o.replaceBash) { lines.push(`NOT written: ${file} is there and is no launcher of mission-setup. To move it aside and put the launcher there: --replace-bash`); code = 1; continue; }
        // moved, not copied: a link stays the link it was
        const aside = freeName(`${file}.before-setup-${at}`);
        if (!dry) renameSync(file, aside);
        did(`moved the old ${file} to ${aside}`);
      }
      if (!dry) { mkdirSync(o.binDir, { recursive: true }); put(file, text, 0o755); }
      did(`wrote the launcher ${file}`);
    }
  }
  for (const root of o.skillDirs ?? []) {
    const dir = join(root, "mission"), skill = join(dir, "SKILL.md"), man = join(dir, MANIFEST);
    // a folder that cannot be read or written is said and left; the launchers and the hooks still go on
    try {
      let dirStat: ReturnType<typeof lstatSync> | null = null;
      try { dirStat = lstatSync(dir); } catch { /* not there */ }
      if (dirStat !== null && !dirStat.isDirectory()) {
        if (!o.remove) { lines.push(`NOT written: ${dir} is there and is not a folder`); code = 1; }
        continue;
      }
      let mine: Record<string, string> | null = null, foreign = false;
      try {
        const v: unknown = JSON.parse(readFileSync(man, "utf8"));
        // a manifest of this name that another tool wrote: the folder is that tool's
        if (v !== null && typeof v === "object" && (v as { by?: unknown }).by !== "mission-setup") foreign = true;
        if (v !== null && typeof v === "object" && (v as { by?: unknown }).by === "mission-setup") {
          const files = (v as { files?: unknown }).files;
          if (files !== null && typeof files === "object" && !Array.isArray(files) && typeof (files as Record<string, unknown>)["SKILL.md"] === "string") mine = files as Record<string, string>;
        }
      } catch { /* no manifest: not ours */ }
      let skillStat: ReturnType<typeof lstatSync> | null = null;
      try { skillStat = lstatSync(skill); } catch { /* none */ }
      if (skillStat !== null && !skillStat.isFile()) {
        if (!o.remove) { lines.push(`NOT written: ${skill} is there and is not a plain file (a link or a folder)`); code = 1; }
        else if (mine !== null) lines.push(`left: ${skill} is not a plain file`);
        continue;
      }
      const have = skillStat === null ? null : readFileSync(skill, "utf8");
      // the text mission-setup writes is its own, with or without a manifest (a write cut between the two files)
      const same = have === SKILL_TEXT, ours = !foreign && (same || mine !== null && (have === null || sha(have) === mine["SKILL.md"]));
      if (o.remove) {
        if (!ours) { if (mine !== null) lines.push(`left: ${skill} was changed after mission-setup wrote it`); continue; }
        if (!dry) {
          rmSync(skill, { force: true }); rmSync(man, { force: true });
          try { if (readdirSync(dir).length === 0) rmdirSync(dir); } catch { /* gone */ }
        }
        did(have === null ? `took out the manifest of the mission skill in ${dir}` : `took out the mission skill ${skill}`);
        continue;
      }
      if (!ours && have !== null) {
        lines.push(mine === null
          ? `NOT written: ${skill} is there and is not a skill of mission-setup`
          : `NOT written: ${skill} was changed after mission-setup wrote it; move it aside to get the new one`);
        code = 1; continue;
      }
      const manText = `${JSON.stringify({ by: "mission-setup", files: { "SKILL.md": sha(SKILL_TEXT) } }, null, 2)}\n`;
      if (same) {
        let manHave: string | null = null;
        try { manHave = readFileSync(man, "utf8"); } catch { /* none */ }
        if (manHave === manText) { lines.push(`the mission skill ${skill} is up to date`); continue; }
        if (!dry) put(man, manText, 0o644);
        did(`wrote the manifest of the mission skill in ${dir}`);
        continue;
      }
      if (!dry) {
        mkdirSync(dir, { recursive: true });
        put(skill, SKILL_TEXT, 0o644);
        put(man, manText, 0o644);
      }
      did(`wrote the mission skill ${skill}`);
    } catch (e) {
      lines.push(`${o.remove ? "NOT taken out" : "NOT written"}: the mission skill in ${dir} (${(e as Error).message})`); code = 1;
    }
  }
  if (o.hooks !== false) {
    const wanted = wantedHooks(join(o.binDir, "mission-hook"), o.stop !== false, o.holdOnly === true);
    let list: HookList | null = null;
    if (o.list !== undefined) {
      try { list = readHookList(o.list); }
      catch (e) { lines.push(`NOT changed: the hooks. ${o.list} (what mission-setup put where) does not read (${(e as Error).message}): move it aside, then each hook goes in again`); return { lines, code: 1 }; }
    }
    const before = list?.files ?? {}, files: HookList["files"] = { ...before }, changed: Change[] = [], home = dirname(o.settings);
    const save = (): void => {
      if (o.list === undefined || dry) return;
      // --remove is a way back of its own, with its copies
      const undo = o.remove ? undefined : changed.length > 0 ? { files: changed, list: before } : list?.undo;
      if (Object.keys(files).length === 0 && undo === undefined) { rmSync(o.list, { force: true }); return; }
      mkdirSync(dirname(o.list), { recursive: true });
      put(o.list, `${JSON.stringify({ by: "mission-setup", again: o.again ?? "", files, ...(undo ? { undo } : {}) }, null, 2)}\n`, 0o600);
    };
    // a file of the list that no config names any more: --remove takes it too
    for (const file of new Set([o.settings, ...(o.accounts ?? []), ...(o.remove ? Object.keys(before) : [])])) {
      if (dirname(file) !== home && !existsSync(dirname(file))) { if (o.remove) delete files[file]; else lines.push(`no folder ${dirname(file)}: left alone. Once Claude Code has made it, run mission-setup again`); continue; }
      const kept = before[file];
      try {
        const r = hooksIn(file, { ...o, specs: wanted, kept, at, did, note: (l) => { lines.push(l); } });
        if (r === "refused") { code = 1; continue; }
        if (r) changed.push(r);
        if (o.remove) delete files[file]; else if (o.list !== undefined) files[file] = { events: wanted.map((s) => s.event), made: kept?.made ?? r?.copy === null };
        save();
      } catch (e) { lines.push(`NOT changed: ${file} (${(e as Error).message})`); code = 1; }
    }
    save();
  }
  return { lines, code };
}
/** Is there a link of this name (also one that points to nothing)? */
const existsSyncLink = (file: string): boolean => { try { return lstatSync(file).isSymbolicLink(); } catch { return false; } };

/** One settings file that a run changed: its copy from before (null: there was none), and the hash of what the run wrote. */
interface Change { file: string; copy: string | null; sha: string }
/** What mission-setup put into which settings file of Claude Code (one file in the ledger folder). events: the hooks it put there, so
 *  that a later run knows one that a person took out; made: the file was not there before. again: the command to run for a new
 *  account. undo: the last run that changed something. */
export interface HookList { again: string; files: Record<string, { events: string[]; made: boolean }>; undo?: { files: Change[]; list: HookList["files"] } }
export const hookListFile = (ledgerDir: string): string => join(ledgerDir, ".claude-hooks.json");
/** null: none yet. Throws when it is not such a file. */
export function readHookList(file: string): HookList | null {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  const v = JSON.parse(text), is = (x: unknown): boolean => x !== null && typeof x === "object" && !Array.isArray(x);
  const files = (x: any): boolean => is(x) && Object.values(x).every((f: any) => is(f) && Array.isArray(f.events));
  if (!is(v) || v.by !== "mission-setup" || !files(v.files) || (v.undo !== undefined && !(is(v.undo) && Array.isArray(v.undo.files) && files(v.undo.list)))) throw new Error("not a list of mission-setup");
  return v;
}
/** The events of these settings that have a hook of ours. */
export const ownEvents = (settings: any): string[] => Object.keys(EVENTS).filter((e) => Array.isArray(settings?.hooks?.[e]) && settings.hooks[e].some((g: any) => Array.isArray(g?.hooks) && g.hooks.some((h: any) => isOurHook(h?.command))));

/** The line for a Claude Code that does not know the word onFailure of the guard; "" for one that does, or whose answer to --version
 *  says nothing. */
export function oldClaude(version: string): string {
  const v = /(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number), known = [2, 1, 295], i = v ? known.findIndex((n, k) => v[k] !== n) : -1;
  return v && i >= 0 && v[i]! < known[i]! ? `Claude Code here is ${v.join(".")}: before 2.1.295 a guard that is late may stop a call. Update it` : "";
}

/** The settings files of the Claude accounts that the configs of these Paseo homes name (CLAUDE_CONFIG_DIR of a provider), but for
 *  the one of claudeHome. A config that does not read is an error: it may name one. */
export function accountSettings(paseoHomes: string[], claudeHome: string, home: string): string[] {
  const dirs: string[] = [], real = (d: string): string => { try { return realpathSync(d); } catch { return resolve(d); } };
  const providers = (config: any): void => {
    for (const group of [config?.agents?.providers, config?.providers]) {
      for (const provider of Object.values(group ?? {})) {
        const x = (provider as any)?.env?.CLAUDE_CONFIG_DIR;
        if (typeof x !== "string") continue;
        const d = x.trim().replace(/^(?:~|\$HOME)(?=\/|$)/, () => home);
        if (d.startsWith("/") && ![claudeHome, ...dirs].some((e) => real(e) === real(d))) dirs.push(resolve(d));
      }
    }
  };
  for (const h of new Set(paseoHomes)) {
    const f = join(h, "config.json");
    let text: string;
    try { text = readFileSync(f, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; throw e; }
    try { providers(JSON.parse(text)); } catch { throw new Error(`${f} is not JSON`); }
  }
  return dirs.map((d) => join(d, "settings.json"));
}

/** The hooks into one settings file, or out of it. null: nothing to change. */
function hooksIn(file: string, o: SetupOptions & { specs: HookSpec[]; kept?: { events: string[]; made: boolean }; at: string; did: (l: string) => void; note: (l: string) => void }): Change | "refused" | null {
  const refuse = (why: string): "refused" => { o.note(`NOT changed: ${file} ${why}`); return "refused"; }, dry = o.dryRun === true;
  // a settings file that is a link (kept in a folder of dotfiles) stays a link: its file is what changes
  let target = file, had = true, text = "";
  try { if (lstatSync(file).isSymbolicLink()) target = realpathSync(file); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") return refuse(`cannot be read (${(e as Error).message})`); if (existsSyncLink(file)) return refuse("is a link to a file that is not there"); had = false; }
  // only a file that is not there counts as "no settings yet": a file that cannot be read is never written over
  if (had) { try { text = readFileSync(target, "utf8"); } catch (e) { return refuse(`cannot be read (${(e as Error).message})`); } }
  let before: unknown = {};
  if (had) { try { before = JSON.parse(text); } catch { return refuse("is not JSON"); } }
  // one that this setup put there and that is gone: a person took it out
  const own = ownEvents(before), out = o.remove || o.hooksAgain ? [] : o.specs.map((s) => s.event).filter((e) => o.kept?.events.includes(e) && !own.includes(e));
  let merged: ReturnType<typeof mergeHooks>;
  try { merged = mergeHooks(before, o.specs.filter((s) => !out.includes(s.event)), { remove: o.remove, replaceBash: o.replaceBash }); }
  catch { return refuse("has hooks this setup cannot read"); }
  for (const note of merged.notes) o.note(file + ": " + note);
  if (out.length > 0) o.note(`left out of ${file}, as they were taken out by hand: ${out.join(", ")} (put them back with --hooks-again)`);
  // the file keeps its own indent and its last line end
  const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? "  ", next = JSON.stringify(merged.settings, null, indent) + (had && !text.endsWith("\n") ? "" : "\n");
  if (had ? JSON.stringify(before) === JSON.stringify(merged.settings) : o.remove && o.list !== undefined) { o.note(`the hooks in ${file} are up to date`); return null; }
  // this setup made the file, and nothing else is in it
  if (o.remove && o.kept?.made && target === file && Object.keys(merged.settings).length === 0) {
    if (!dry) rmSync(file);
    o.did(`took out ${file}: mission-setup had made it, and it held nothing else`);
    return null;
  }
  let copy: string | null = null;
  if (had) {
    copy = freeName(`${file}.bak-${o.at}`);
    if (!dry) copyFileSync(target, copy, constants.COPYFILE_EXCL);
    o.did(`kept a copy: ${copy}`);
  }
  if (!dry) { mkdirSync(dirname(target), { recursive: true }); put(target, next, had ? statSync(target).mode & 0o777 : 0o600); }
  o.did(`${o.remove ? "took the lead hooks out of" : "put the lead hooks into"} ${file}`);
  return { file, copy, sha: sha(next) };
}

/** The settings files as they were before the last run that changed one, byte for byte: each from its copy, one that was not there is
 *  taken away. A file that was changed since stays, and is named with its copy. */
export function undoHooks(listFile: string, dryRun = false): { lines: string[]; code: number } {
  const lines: string[] = [], left: Change[] = [], list = readHookList(listFile);
  if (!list?.undo) return { lines: ["nothing to put back: no run of mission-setup changed a settings file since the last way back"], code: 0 };
  for (const c of list.undo.files) {
    try {
      let target = c.file, now = "";
      try { target = realpathSync(c.file); now = readFileSync(target, "utf8"); } catch { /* gone: not what the run wrote */ }
      if (sha(now) !== c.sha) { lines.push(`NOT put back: ${c.file} was changed after mission-setup wrote it. ${c.copy === null ? "It was not there before" : `As it was before: ${c.copy}`}`); left.push(c); continue; }
      if (!dryRun) { if (c.copy === null) rmSync(target); else put(target, readFileSync(c.copy, "utf8"), statSync(target).mode & 0o777); }
      lines.push(`${dryRun ? "would: " : ""}${c.copy === null ? `took away ${c.file}: it was not there before` : `put back ${c.file} from ${c.copy}`}`);
    } catch (e) { lines.push(`NOT put back: ${c.file} (${(e as Error).message})`); left.push(c); }
  }
  if (!dryRun) {
    const files = { ...list.undo.list };
    // one that stayed is still on the list
    for (const c of left) if (list.files[c.file]) files[c.file] = list.files[c.file]!;
    if (Object.keys(files).length === 0 && left.length === 0) rmSync(listFile);
    else put(listFile, `${JSON.stringify({ by: "mission-setup", again: list.again, files, ...(left.length > 0 ? { undo: { files: left, list: list.undo.list } } : {}) }, null, 2)}\n`, 0o600);
  }
  return { lines, code: left.length > 0 ? 1 : 0 };
}

/** The lines of mission doctor on the Claude accounts here (crew-door): each folder that has none of our hooks, or not all that
 *  mission-setup put there, with the command to run. Every hook in its place: no line. */
export function accountRows(o: { paseoHomes: string[]; claudeHome: string; home: string; ledgerDir: string }): string[] {
  try { return hookRows({ settings: [join(o.claudeHome, "settings.json"), ...accountSettings(o.paseoHomes, o.claudeHome, o.home)], list: hookListFile(o.ledgerDir) }); }
  catch (e) { return [`hooks    the Claude accounts here are not known: ${(e as Error).message}`]; }
}
export function hookRows(o: { settings: string[]; list: string }): string[] {
  let list: HookList | null;
  try { list = readHookList(o.list); } catch { return [`hooks    ${o.list} does not read: move it aside, then run mission-setup again`]; }
  const again = list?.again || "bin/mission-setup --no-launchers, in the checkout of Mission", rows: string[] = [];
  for (const file of o.settings) {
    if (!existsSync(dirname(file))) continue;
    let s: unknown = {};
    try { s = JSON.parse(readFileSync(file, "utf8")); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") { rows.push(`hooks    ${file} does not read: a session of this account may have no hooks of Mission`); continue; } }
    const own = ownEvents(s), out = (list?.files[file]?.events ?? []).filter((e) => !own.includes(e));
    if (out.length > 0) rows.push(`hooks    ${dirname(file)}: ${out.join(", ")} taken out by hand. To put back: ${again} --hooks-again`);
    else if (own.length === 0) rows.push(`hooks    ${dirname(file)}: a lead or a doer of this account has no hooks of Mission. Run: ${again}`);
  }
  return rows;
}
