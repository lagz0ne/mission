// What mission-setup does on a machine: it puts two launchers on the PATH, and it puts the lead hooks into the
// settings of Claude Code. It changes a file only after a copy of it is made, and it leaves alone what is not its own.
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MARK = "# Written by mission-setup.";
const q = (s: string): string => "'" + s.replaceAll("'", "'\\''") + "'";

/**
 * A launcher: a small script that finds the plugin and starts its bin. Paseo keeps an installed plugin in a folder that
 * it names anew at each update (<home>/plugins/<id>/<some id>/checkout), so a link to the bin would break; the launcher
 * looks for the folder at each call. For a checkout that Paseo does not keep, it names that checkout.
 */
export function launcherText(name: "mission" | "mission-hook", checkout: string): string {
  const m = /^(.+\/plugins\/[^/]+)\/[^/]+\/checkout$/.exec(checkout), where = m ? `${q(m[1])}/*/checkout/bin` : q(join(checkout, "bin"));
  // a hook that finds no plugin says nothing and lets the session go on
  const none = name === "mission-hook" ? "exit 0" : `echo ${q(`mission: no plugin at ${m ? m[1] : checkout}. Install it, then run mission-setup again.`)} >&2\nexit 127`;
  return `#!/bin/sh
${MARK} Do not change it by hand: run mission-setup again.
for d in ${where}; do
  [ -f "$d/${name}.ts" ] || continue
  if command -v bun >/dev/null 2>&1; then exec bun "$d/${name}.ts" "$@"; fi
  exec node "$d/${name}.ts" "$@"
done
${none}
`;
}
const isOurs = (file: string): boolean => { try { return readFileSync(file, "utf8").split("\n")[1]?.startsWith(MARK) === true; } catch { return false; } };

export interface HookSpec { event: string; matcher?: string; command: string; timeout: number }
/** The lead hooks that Claude Code runs: the ones Paseo has no hook for, and the road nudge inside the turn. */
export const wantedHooks = (hookBin: string): HookSpec[] => [
  { event: "PreToolUse", matcher: "Bash", command: `${q(hookBin)} guard`, timeout: 10 },
  { event: "SessionStart", matcher: "compact", command: `${q(hookBin)} session-start`, timeout: 60 },
  { event: "Stop", command: `${q(hookBin)} stop`, timeout: 20 },
];
const OURS = /(^|[\/\s"'])mission-hook["']?\s+(guard|session-start|stop)\s*$/;
/** The hooks of the bash tools that the new ones stand in for. */
const BASH = /(^|[\/\s"'])(lead-budget\.mjs|lead-ledger\.sh|mission-guard\.sh)["']?\s*$/;

/**
 * Puts the hooks into the settings of Claude Code (the parsed JSON), or takes them out. Every other key and every other
 * hook stays as it is. Gives the new settings and what it did. Settings it cannot read as hooks are refused, not mended.
 */
export function mergeHooks(settings: unknown, specs: HookSpec[], opts: { remove?: boolean; replaceBash?: boolean } = {}): { settings: Record<string, any>; notes: string[] } {
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) throw new Error("the settings are not a JSON object");
  const out: Record<string, any> = structuredClone(settings), notes: string[] = [];
  if (out.hooks !== undefined && (typeof out.hooks !== "object" || out.hooks === null || Array.isArray(out.hooks))) throw new Error('"hooks" in the settings is not an object');
  const hooks: Record<string, any> = out.hooks ?? {};
  for (const s of specs) {
    const groups = hooks[s.event] ?? [];
    if (!Array.isArray(groups) || groups.some((g) => typeof g !== "object" || g === null || !Array.isArray(g.hooks))) throw new Error(`"hooks.${s.event}" in the settings is not a list of hook groups`);
    const kept: any[] = [];
    for (const g of groups) {
      const left = g.hooks.filter((h: any) => {
        const cmd = typeof h?.command === "string" ? h.command : "";
        if (OURS.test(cmd)) return false;
        if (BASH.test(cmd)) { if (opts.replaceBash) { notes.push(`took out the bash hook: ${cmd}`); return false; } if (!opts.remove) notes.push(`the bash hook is still there, and runs too: ${cmd} (take it out with --replace-bash)`); }
        return true;
      });
      if (left.length === g.hooks.length) kept.push(g); else if (left.length > 0) kept.push({ ...g, hooks: left });
    }
    if (!opts.remove) kept.push({ ...(s.matcher ? { matcher: s.matcher } : {}), hooks: [{ type: "command", command: s.command, timeout: s.timeout }] });
    if (kept.length > 0) hooks[s.event] = kept; else delete hooks[s.event];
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
  launchers?: boolean; hooks?: boolean;
  /** take the bash tools out of the way: their hooks out of the settings, a "mission" that is not a launcher moved aside */
  replaceBash?: boolean;
  remove?: boolean; dryRun?: boolean;
  now?: Date;
}
const stampOfTime = (d: Date): string => d.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
/** Writes a file in one step: a reader sees the old text or the new one, never a half. */
function put(file: string, text: string, mode?: number): void {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  if (mode !== undefined) chmodSync(tmp, mode);
  renameSync(tmp, file);
}

/** Does the setup. Gives the lines to print, and the exit code: 0, or 1 when a part was refused. */
export function setup(o: SetupOptions): { lines: string[]; code: number } {
  const lines: string[] = [], dry = o.dryRun === true, at = stampOfTime(o.now ?? new Date()), did = (text: string): void => { lines.push((dry ? "would: " : "") + text); };
  let code = 0;
  if (o.launchers !== false) {
    for (const name of ["mission", "mission-hook"] as const) {
      const file = join(o.binDir, name), text = launcherText(name, o.checkout), there = existsSync(file);
      if (o.remove) { if (there && isOurs(file)) { if (!dry) rmSync(file); did(`took out the launcher ${file}`); } continue; }
      if (there && isOurs(file) && readFileSync(file, "utf8") === text) { lines.push(`the launcher ${file} is up to date`); continue; }
      if (there && !isOurs(file)) {
        if (!o.replaceBash) { lines.push(`NOT written: ${file} is there and is no launcher of mission-setup. To move it aside and put the launcher there: --replace-bash`); code = 1; continue; }
        if (!dry) copyFileSync(file, `${file}.before-setup-${at}`);
        did(`kept the old ${file} as ${file}.before-setup-${at}`);
      }
      if (!dry) { mkdirSync(o.binDir, { recursive: true }); put(file, text, 0o755); }
      did(`wrote the launcher ${file}`);
    }
  }
  if (o.hooks !== false) {
    let text = "", had = false;
    try { text = readFileSync(o.settings, "utf8"); had = true; } catch { /* no settings yet */ }
    let before: unknown = {};
    if (had) { try { before = JSON.parse(text); } catch (e) { lines.push(`NOT changed: ${o.settings} is not JSON (${(e as Error).message})`); return { lines, code: 1 }; } }
    let merged: ReturnType<typeof mergeHooks>;
    try { merged = mergeHooks(before, wantedHooks(join(o.binDir, "mission-hook")), { remove: o.remove, replaceBash: o.replaceBash }); }
    catch (e) { lines.push(`NOT changed: ${o.settings}: ${(e as Error).message}`); return { lines, code: 1 }; }
    lines.push(...merged.notes);
    // the file keeps its own indent and its last line end
    const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? "  ", next = JSON.stringify(merged.settings, null, indent) + (had && !text.endsWith("\n") ? "" : "\n");
    if (had && JSON.stringify(before) === JSON.stringify(merged.settings)) lines.push(`the hooks in ${o.settings} are up to date`);
    else {
      if (had) { if (!dry) copyFileSync(o.settings, `${o.settings}.bak-${at}`); did(`kept a copy: ${o.settings}.bak-${at}`); }
      if (!dry) { mkdirSync(dirname(o.settings), { recursive: true }); put(o.settings, next, had ? statSync(o.settings).mode & 0o777 : 0o600); }
      did(`${o.remove ? "took the lead hooks out of" : "put the lead hooks into"} ${o.settings}`);
    }
  }
  return { lines, code };
}
