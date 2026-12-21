// The lead guard: a chat becomes the lead of a mission only through the mission tool (start, adopt), which takes the
// lock and points to a lead that holds the mission. A lead made by hand with the paseo CLI is refused. And a lead types
// into a terminal only through mission terms --keys, which checks the hand-over (the human 12-16): Paseo's own
// send_terminal_keys, as a tool or as the paseo CLI, checks nothing, so a lead's is refused (mission/terminal paseo-keys).
// This file stands alone and loads nothing: Claude runs the guard before each shell command.

/** All of the guard in one function that names nothing outside it, so its source also runs alone: Mission writes it
 *  into the private home of a lead (leadGuardScript, server/isolated.ts), where no personal mission-hook is. */
function guardKit() {
  /** Does this shell command make a lead by hand? As the bash guard asks: a line with "paseo run" or "paseo agent update", and "role=lead" in the command. */
  function makesLead(command: string): boolean {
    const lead = command.includes("role=lead");
    // [^\S\n]: each space but the line end, also the wide ones that grep counts as a space in a UTF-8 locale
    if (lead && /paseo[^\S\n]+(?:agent[^\S\n]+update|run)(?![\p{L}\p{N}_])/u.test(command)) return true;
    if (!command.includes("role=")) return false;
    // paseo's global options may stand before the command (paseo --host h run, paseo -qo json run), and agent's
    // before its own (paseo agent --host h update); paseo agent run is run too. Read in shell words, in one pass.
    // role=lead may be quoted (role="lead"): then a word of that command holds it.
    // A line joined by a backslash stays two lines, as the bash guard read it (golden: paseo and run on two lines).
    return command.split("\n").some(line => optionsBeforeRun(line, lead, 0));
  }

  /** One line in shell words, quotes taken off; a shell control character ends a command. Then, from the end, the
   *  first word after each one that is no option: an option that takes a value skips that value too. */
  function optionsBeforeRun(line: string, lead: boolean, depth: number): boolean {
    let inner = false;
    // A command substitution at j ($(...) or a backquote) runs: read it on its own, up to 8 deep, so the cost stays
    // linear. Gives the index of its end.
    const substitution = (j: number): number => {
      const tick = line[j] === "`";
      let k = j + (tick ? 1 : 2), open = 1;
      if (tick) { k = line.indexOf("`", k); if (k < 0) k = line.length; }
      else for (; k < line.length; k++) { if (line[k] === "(") open++; else if (line[k] === ")" && --open === 0) break; }
      if (depth < 8 && optionsBeforeRun(line.slice(j + (tick ? 1 : 2), k), lead, depth + 1)) inner = true;
      return k;
    };
    const commands: string[][] = [[]];
    let word: string | null = null;
    let skip = false;
    const end = () => { if (word !== null) { if (skip) skip = false; else commands[commands.length - 1]!.push(word); } word = null; };
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!;
      if (c === "'") { const j = line.indexOf("'", i + 1); word = (word ?? "") + line.slice(i + 1, j < 0 ? line.length : j); i = j < 0 ? line.length : j; }
      else if (c === '"') {
        let j = i + 1, text = "";
        // A command inside the quotes ($(...) or a backquote) runs: read it on its own, then go on in the quotes.
        for (; j < line.length && line[j] !== '"'; j++) {
          if (line[j] === "$" && line[j + 1] === "(" || line[j] === "`") { j = substitution(j); text += "$"; }
          else text += line[j] === "\\" && j + 1 < line.length ? line[++j] : line[j];
        }
        word = (word ?? "") + text; i = j;
      }
      else if (c === "\\") { word = (word ?? "") + (line[i + 1] ?? ""); i++; }
      // Unquoted, a substitution is part of the word it stands in (--host $(hostname):6767).
      else if (c === "$" && line[i + 1] === "(" || c === "`") { i = substitution(i); word = (word ?? "") + "$"; }
      // A redirection (2>/dev/null, >>log, >&2, <in) is no word of the command: drop it and its target.
      else if (c === "<" || c === ">" || c === "&" && line[i + 1] === ">") {
        if (word !== null && /^\d+$/.test(word)) word = null; else end();
        while (line[i + 1] === ">" || line[i + 1] === "&" || line[i + 1] === "|") i++;
        skip = true;
      }
      else if (";&|()`".includes(c)) { end(); commands.push([]); }
      else if (/\s/u.test(c)) end();
      else word = (word ?? "") + c;
    }
    end();
    const option = (w: string) => w.length > 1 && w.startsWith("-");
    const takes = (w: string) => w === "--host" || w === "--home" || w === "--format" || /^-[A-Za-z]*o$/.test(w);
    const is = (w: string | undefined, name: string) => w !== undefined && new RegExp("^" + name + "(?![\\p{L}\\p{N}_])", "u").test(w);
    if (inner) return true;
    for (const words of commands) {
      if (!lead && !words.some(w => w.includes("role=lead"))) continue;
      const next: number[] = new Array(words.length + 2).fill(words.length);
      for (let i = words.length - 1; i >= 0; i--) {
        next[i] = !option(words[i]!) ? i : next[Math.min(i + (takes(words[i]!) ? 2 : 1), words.length)]!;
      }
      for (let i = 0; i < words.length; i++) {
        if (!words[i]!.endsWith("paseo")) continue;
        const cmd = next[i + 1]!;
        if (is(words[cmd], "run")) return true;
        if (words[cmd] === "agent" && (is(words[next[cmd + 1]!], "update") || is(words[next[cmd + 1]!], "run"))) return true;
      }
    }
    return false;
  }

  const GUARD_REASON = "A lead is made only by the mission tool. To make this chat the lead of a mission that has no lead: mission adopt <project>/<slug>. To start a new lead: mission start <project>/<slug>. Both point to the lead that holds the mission, if one does.";

  /** Paseo's MCP tool that types into any terminal. */
  const KEYS_TOOL = "mcp__paseo__send_terminal_keys";
  const KEYS_REASON = "A lead types into a terminal only with mission terms --keys <terminal> <text> [--enter] (the terms tool of the mission server): it checks that the terminal is your mission's or that the human handed it to you in the Mission app. Paseo's send_terminal_keys checks nothing. For the human's password or yes: mission term -- <command>.";

  /** Does this shell command type into a terminal with the paseo CLI (paseo [options] terminal [options] send-keys)? Only
   *  the options of paseo that take a value (--host, --home, -o, --format) take the word after them. paseo must be the
   *  command (at the start, after ; & | ( or $(, behind VAR=x, sudo, env, exec or command with their options): quoted text is data, such as a mission
   *  send or note that names the words, so it is blanked first (mission/migrate-to-smith 12-16: two sends were refused). */
  function sendsKeys(command: string): boolean {
    const bare = command.replace(/'[^']*'|"(?:[^"\\]|\\[\s\S])*"/g, "''");
    return /(?:^|[;&|(`])[^\S\n]*(?:(?:[A-Za-z_]\w*=\S*|(?:sudo|env|exec|command)(?:[^\S\n]+-\S+(?:[^\S\n]+[^\s-]\S*)?)*)[^\S\n]+)*(?:[^\s;&|()`]*\/)?paseo(?![\p{L}\p{N}_-])[^\n;&|()`]*?[^\S\n]terminal(?:[^\S\n]+(?:(?:--host|--home|-o|--format)[^\S\n]+[^\s-]\S*|-\S*))*[^\S\n]+send-keys(?![\p{L}\p{N}_-])/mu.test(bare);
  }

  /** Does this PreToolUse event type into a terminal through Paseo (its tool, or its CLI in a shell)? Then the hook asks
   *  whether the session is a lead (bin/mission-hook.ts): that read is only made for these. An event it cannot read: no. */
  function keysAsked(input: string): boolean {
    let ev: any;
    try { ev = JSON.parse(input); } catch { return false; }
    if (ev?.tool_name === KEYS_TOOL) return true;
    const cmd = ev?.tool_input?.command;
    return typeof cmd === "string" && sendsKeys(cmd);
  }

  /** The answer that refuses a lead's keys. */
  const keysDeny = (): string => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: KEYS_REASON } }) + "\n";

  /** The PreToolUse hook of Claude Code for Bash: gets the event as JSON, gives the answer to print ("" lets the command pass). An event it cannot read passes. */
  function guardHook(input: string): string {
    let cmd: unknown;
    try { cmd = JSON.parse(input)?.tool_input?.command; } catch { return ""; }
    if (cmd === undefined || cmd === null || cmd === false) return "";
    if (!makesLead(typeof cmd === "string" ? cmd : JSON.stringify(cmd))) return "";
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: GUARD_REASON } }) + "\n";
  }

  return { makesLead, GUARD_REASON, KEYS_TOOL, KEYS_REASON, sendsKeys, keysAsked, keysDeny, guardHook };
}

export const { makesLead, GUARD_REASON, KEYS_TOOL, KEYS_REASON, sendsKeys, keysAsked, keysDeny, guardHook } = guardKit();

/** The guard of a lead in a private home, as a script that loads nothing: Claude runs it before each shell command and
 *  each Paseo send_terminal_keys. It is a lead by its launch, so keys are refused with no config read. An event it
 *  cannot read passes, as in mission-hook. */
export const leadGuardScript = (): string => `"use strict";
const g = (${guardKit.toString()})();
let input = "", out = "";
try { input = require("node:fs").readFileSync(0, "utf8"); } catch {}
try { out = g.guardHook(input) || (g.keysAsked(input) ? g.keysDeny() : ""); } catch {}
if (out !== "") process.stdout.write(out);
`;
