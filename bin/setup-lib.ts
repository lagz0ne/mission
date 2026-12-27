// What mission-setup does on a machine: it puts two launchers on the PATH, and it puts the lead hooks into the
// settings of Claude Code. It changes a file only after a copy of it is made, and it leaves alone what is not its own.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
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
${bun ? `  if [ -x ${q(bun)} ]; then exec ${q(bun)} --no-env-file "$best/${name}.ts" "$@"; fi\n` : ""}  if command -v bun >/dev/null 2>&1; then exec bun --no-env-file "$best/${name}.ts" "$@"; fi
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
export function setup(o: SetupOptions): Result {
  return store.locked(o.hooks === false ? undefined : o.list, !!o.dryRun, () => applySetup(o));
}
function applySetup(o: SetupOptions): Result {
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
  if (o.hooks !== false && setupHooks(o, at, lines, did)) code = 1;
  return { lines, code };
}
/** Is there a link of this name (also one that points to nothing)? */
const existsSyncLink = (file: string): boolean => { try { return lstatSync(file).isSymbolicLink(); } catch { return false; } };

interface Change {
  file: string; target: string; link: string | null; before: string | null; mode: number;
  copy: string | null; copySha: string | null; sha: string | null;
}
interface Placement { events: string[]; made: boolean; removed?: string[] }
export interface HookList { again: string; files: Record<string, Placement>; undo?: { files: Change[]; list: HookList["files"] } }
export const hookListFile = (ledgerDir: string): string => join(ledgerDir, ".claude-hooks.json");
type Snapshot = Pick<Change, "target" | "link" | "mode"> & { text: string | null };
type Edit = { next: string | null; entry?: Placement };
type Result = { lines: string[]; code: number };

// Also sent to a linked host. Keep this function self-contained, with only built-in modules as arguments.
export function hookFiles(fs: typeof import("node:fs"), path: typeof import("node:path"), crypto: typeof import("node:crypto"), spawn: typeof spawnSync) {
  const digest = (text: string | null) => text === null ? null : crypto.createHash("sha256").update(text).digest("hex");
  const key = (file: string) => {
    const dir = path.dirname(file);
    return path.join(fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir), path.basename(file));
  };
  // flock on an inherited descriptor locks our open file until close, even if the process is killed.
  function locked(file: string | undefined, dry: boolean, run: () => Result): Result {
    if (dry || !file) return run();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(file + ".lock", fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
    try {
      if (spawn("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "ignore", fd] }).status !== 0)
        return { code: 1, lines: ["NOT changed: cannot lock " + file + ". Check flock or retry when setup finishes."] };
      return run();
    } finally { fs.closeSync(fd); }
  }
  function readList(file: string): HookList | null {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return null;
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    const entries = (x: any) => x && typeof x === "object" && !Array.isArray(x) &&
      Object.values(x).every((f: any) => Array.isArray(f?.events) && (f.removed === undefined || Array.isArray(f.removed)));
    if (v?.by !== "mission-setup" || !entries(v.files) || (v.undo !== undefined && !(Array.isArray(v.undo?.files) && entries(v.undo.list))))
      throw new Error("not a list of mission-setup");
    return v;
  }
  function snapshot(file: string): Snapshot {
    const s = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!s) return { target: key(file), link: null, text: null, mode: 0o600 };
    const link = s.isSymbolicLink() ? [s.dev, s.ino, s.ctimeMs, fs.readlinkSync(file)].join(":") : null;
    const target = fs.realpathSync(file), t = fs.lstatSync(target);
    if (!t.isFile()) throw new Error("not a file");
    const body = fs.readFileSync(target), text = body.toString("utf8");
    if (!body.equals(Buffer.from(text))) throw new Error("not UTF-8");
    return { target, link, text, mode: t.mode & 0o777 };
  }
  function writable(s: Snapshot) {
    if (s.text === null) return true;
    if (!(s.mode & 0o222)) return false;
    try { fs.accessSync(s.target, fs.constants.W_OK); return true; } catch { return false; }
  }
  function put(file: string, text: string | null, mode: number, check: () => void) {
    if (text === null) { check(); fs.unlinkSync(file); return; }
    const tmp = file + ".tmp-" + crypto.randomUUID();
    fs.writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
    try { fs.chmodSync(tmp, mode); check(); fs.renameSync(tmp, file); }
    finally { fs.rmSync(tmp, { force: true }); }
  }
  function save(file: string, list: HookList) {
    if (!Object.keys(list.files).length && !list.undo) { fs.rmSync(file, { force: true }); return; }
    put(file, JSON.stringify({ by: "mission-setup", ...list }, null, 2) + "\n", 0o600, () => {});
  }
  function replace(file: string, old: Snapshot, next: string | null, mode = old.mode) {
    put(old.target, next, mode, () => {
      const now = snapshot(file);
      if (now.target !== old.target || now.link !== old.link || now.mode !== old.mode || now.text !== old.text || !writable(now))
        throw new Error("changed before replacement");
    });
  }
  // Keep a removal apart from the current set of requested events. Disabling Stop is reversible.
  function removed(kept: Placement | undefined, present: string[], again: boolean) {
    if (again || !kept) return [];
    return [...new Set([...(kept.removed ?? []), ...kept.events])].filter(e => !present.includes(e));
  }
  // The list goes in before each rename. Recover every account before a new write can replace the undo list.
  // The old bytes also cover an undo interrupted after it restored the file.
  function placements(list: HookList | null): HookList["files"] {
    const files = { ...list?.files }, undo = list?.undo;
    if (!undo) return files;
    for (const change of undo.files) {
      try {
        const now = snapshot(change.file);
        if (now.target !== change.target || now.link !== change.link || digest(now.text) !== change.before) continue;
        const prior = undo.list[change.file];
        if (prior) files[change.file] = prior;
        else delete files[change.file];
      } catch { /* No proof of the old bytes. Leave the record alone. */ }
    }
    return files;
  }
  function batch(file: string | undefined, again: string, dry: boolean, remove: boolean) {
    const list = file ? readList(file) : null, before: HookList["files"] = {};
    for (const [name, entry] of Object.entries(placements(list))) before[key(name)] = entry;
    const files = { ...before }, changes: Change[] = [];
    const record = () => {
      if (!file || dry) return;
      const undo = changes.length ? { files: changes, list: before } : list?.undo;
      save(file, { again, files, undo });
    };
    function write(name: string, old: Snapshot, edit: Edit, at: string): string | null {
      const id = key(name), changed = old.text !== edit.next;
      let copy: string | null = null;
      if (changed && old.text !== null) {
        const stem = id + ".bak-" + at;
        copy = stem;
        for (let i = 2; fs.lstatSync(copy, { throwIfNoEntry: false }); i++) copy = stem + "-" + i;
        if (!dry) fs.writeFileSync(copy, old.text, { flag: "wx", mode: 0o600 });
      }
      if (dry) return copy;
      const copySha = copy === null ? null : digest(snapshot(copy).text);
      if (copySha !== (changed ? digest(old.text) : null)) throw new Error("copy changed");
      if (edit.entry) files[id] = edit.entry; else delete files[id];
      if (changed) changes.push({ file: id, target: old.target, link: old.link, mode: old.mode,
        before: digest(old.text), copy, copySha, sha: digest(edit.next) });
      try {
        record(); // The way back must exist even when we die at the very next rename.
        if (changed) replace(name, old, edit.next);
      } catch (e) {
        if (changed) changes.pop();
        if (before[id]) files[id] = before[id]!; else delete files[id];
        record();
        throw e;
      }
      return copy;
    }
    // A completed --remove is itself a rollback. It leaves no installed hooks to undo.
    function finish() { if (file && !dry && remove) save(file, { again, files }); }
    return { files, write, finish };
  }
  function restore(c: Change, dry: boolean) {
    const current = snapshot(c.file);
    if (current.target !== c.target || current.link !== c.link) throw new Error("different link or file");
    const original = c.copy === null ? null : snapshot(c.copy);
    if (original?.link || digest(original?.text ?? null) !== c.copySha || c.copySha !== c.before ||
        (c.copy !== null && original?.text === null)) throw new Error("bad copy");
    const hash = digest(current.text);
    if (hash === c.before) return; // Cut before the replacement or after undo restored this one.
    if (hash !== c.sha || !writable(current)) throw new Error("changed after setup");
    if (!dry) replace(c.file, current, original?.text ?? null, current.text === null ? c.mode : current.mode);
  }
  function accountSettings(paseoHomes: string[], claudeHome: string, home: string): string[] {
    const { realpathSync, readFileSync } = fs, { resolve, join } = path;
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

  return { key, locked, accountSettings, readList, placements, snapshot, writable, removed, batch, restore, save };
}
const store = hookFiles(fs, path, crypto, spawnSync);
export const readHookList = store.readList;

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
export const accountSettings = store.accountSettings;

/** Install or remove hooks under the same lock as undo. */
function setupHooks(o: SetupOptions, at: string, lines: string[], did: (line: string) => void): number {
  const specs = wantedHooks(join(o.binDir, "mission-hook"), o.stop !== false, o.holdOnly === true);
  const dry = !!o.dryRun, remove = !!o.remove;
  let batch: ReturnType<typeof store.batch>;
  try { batch = store.batch(o.list, o.again ?? "", dry, remove); }
  catch { lines.push("NOT changed: the hooks. " + o.list + " does not read. Check the list before trying again."); return 1; }
  let code = 0;
  const done = new Set<string>();
  for (const file of [o.settings, ...(o.accounts ?? []), ...(remove && o.accounts ? Object.keys(batch.files) : [])]) {
    const refuse = (why: string) => { lines.push("NOT changed: " + file + " " + why); code = 1; };
    try {
      if (!existsSync(dirname(file))) {
        if (file !== o.settings) {
          if (!remove) lines.push("no folder " + dirname(file) + ": left alone. Once Claude Code has made it, run mission-setup again");
          continue;
        }
        if (!dry && !remove) mkdirSync(dirname(file), { recursive: true });
      }
      const id = store.key(file);
      if (done.has(id)) continue;
      done.add(id);
      const kept = batch.files[id];
      let old: Snapshot;
      try { old = store.snapshot(file); }
      catch { refuse(existsSyncLink(file) && !existsSync(file) ? "is a link to a file that is not there" : "cannot be read"); continue; }
      if (!store.writable(old)) { refuse("is read-only"); continue; }
      const text = old.text ?? "";
      let before: unknown;
      try { before = JSON.parse(old.text ?? "{}"); } catch { refuse("is not JSON"); continue; }
      const out = store.removed(kept, ownEvents(before), !!o.hooksAgain);
      const wanted = specs.filter(s => !out.includes(s.event));
      let merged: ReturnType<typeof mergeHooks>;
      try { merged = mergeHooks(before, wanted, { remove, replaceBash: o.replaceBash }); }
      catch { refuse("has hooks this setup cannot read"); continue; }
      for (const note of merged.notes) lines.push(file + ": " + note);
      if (!remove && out.length) lines.push("left out of " + file + ", as they were taken out by hand: " + out.join(", ") + " (put them back with --hooks-again)");
      const same = JSON.stringify(before) === JSON.stringify(merged.settings);
      const erase = !same && remove && kept?.made && !old.link && !Object.keys(merged.settings).length;
      const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? "  ";
      const next = erase ? null : same ? old.text : JSON.stringify(merged.settings, null, indent) + (old.text !== null && !text.endsWith("\n") ? "" : "\n");
      const entry = remove && !out.length ? undefined : { events: remove ? [] : wanted.map(s => s.event),
        made: kept?.made ?? old.text === null, ...(out.length ? { removed: out } : {}) };
      const copy = batch.write(file, old, { next, entry }, at);
      if (next === old.text) { lines.push("the hooks in " + file + " are up to date"); continue; }
      if (copy) did("kept a copy: " + copy);
      if (next === null) did("took out " + file + ": mission-setup had made it, and it held nothing else");
      else did((remove ? "took the lead hooks out of " : "put the lead hooks into ") + file);
    } catch { refuse("or its copy changed or could not be written. Check the file and retry."); }
  }
  batch.finish();
  return code;
}

/** Restore only the last changed run. A conflict remains on the list for a later retry. */
export function undoHooks(listFile: string, dryRun = false): Result {
  return store.locked(listFile, dryRun, () => {
    const lines: string[] = [], left: Change[] = [];
    let list: HookList | null;
    try { list = readHookList(listFile); }
    catch { return { code: 1, lines: ["NOT put back: " + listFile + " does not read"] }; }
    if (!list?.undo) return { lines: ["nothing to put back: no run of mission-setup changed a settings file since the last way back"], code: 0 };
    const files = { ...list.undo.list };
    for (const c of list.undo.files) {
      try {
        store.restore(c, dryRun);
        lines.push((dryRun ? "would: " : "") + (c.copy === null ? "took away " + c.file + ": it was not there before" : "put back " + c.file + " from " + c.copy));
      } catch {
        lines.push("NOT put back: " + c.file + " or its link or copy changed or cannot be read or written. " +
          (c.copy === null ? "It was not there before" : "Copy: " + c.copy));
        left.push(c);
        if (list.files[c.file]) files[c.file] = list.files[c.file]!;
      }
    }
    if (!dryRun) store.save(listFile, { again: list.again, files, undo: left.length ? { files: left, list: list.undo.list } : undefined });
    return { lines, code: left.length > 0 ? 1 : 0 };
  });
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
  const files = store.placements(list);
  for (const file of o.settings) {
    if (!existsSync(dirname(file))) continue;
    let s: unknown = {};
    try { s = JSON.parse(readFileSync(file, "utf8")); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") { rows.push(`hooks    ${file} does not read: a session of this account may have no hooks of Mission`); continue; } }
    const own = ownEvents(s), out = store.removed(files[store.key(file)], own, false);
    if (out.length > 0) rows.push(`hooks    ${dirname(file)}: ${out.join(", ")} taken out by hand. To put back: ${again} --hooks-again`);
    else if (own.length === 0) rows.push(`hooks    ${dirname(file)}: a lead or a doer of this account has no hooks of Mission. Run: ${again}`);
  }
  return rows;
}
