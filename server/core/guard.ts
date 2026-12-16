// The lead guard: a chat becomes the lead of a mission only through the mission tool (start, adopt), which takes the
// lock and points to a lead that holds the mission. A lead made by hand with the paseo CLI is refused. And a lead types
// into a terminal only through mission terms --keys, which checks the hand-over (the human 12-16): Paseo's own
// send_terminal_keys, as a tool or as the paseo CLI, checks nothing, so a lead's is refused (mission/terminal paseo-keys).
// This file stands alone and loads nothing: Claude runs the guard before each shell command.

/** Does this shell command make a lead by hand? As the bash guard asks: a line with "paseo run" or "paseo agent update", and "role=lead" in the command. */
export function makesLead(command: string): boolean {
  // [^\S\n]: each space but the line end, also the wide ones that grep counts as a space in a UTF-8 locale
  return /paseo[^\S\n]+(?:agent[^\S\n]+update|run)(?![\p{L}\p{N}_])/u.test(command) && command.includes("role=lead");
}

export const GUARD_REASON = "A lead is made only by the mission tool. To make this chat the lead of a mission that has no lead: mission adopt <project>/<slug>. To start a new lead: mission start <project>/<slug>. Both point to the lead that holds the mission, if one does.";

/** Paseo's MCP tool that types into any terminal. */
export const KEYS_TOOL = "mcp__paseo__send_terminal_keys";
export const KEYS_REASON = "A lead types into a terminal only with mission terms --keys <terminal> <text> [--enter] (the terms tool of the mission server): it checks that the terminal is your mission's or that the human handed it to you in the Mission app. Paseo's send_terminal_keys checks nothing. For the human's password or yes: mission term -- <command>.";

/** Does this shell command type into a terminal with the paseo CLI (paseo [options] terminal [options] send-keys)? Only
 *  the options of paseo that take a value (--host, --home, -o, --format) take the word after them. paseo must be the
 *  command (at the start, after ; & | ( or $(, behind VAR=x, sudo, env, exec or command with their options): quoted text is data, such as a mission
 *  send or note that names the words, so it is blanked first (mission/migrate-to-smith 12-16: two sends were refused). */
export function sendsKeys(command: string): boolean {
  const bare = command.replace(/'[^']*'|"(?:[^"\\]|\\[\s\S])*"/g, "''");
  return /(?:^|[;&|(`])[^\S\n]*(?:(?:[A-Za-z_]\w*=\S*|(?:sudo|env|exec|command)(?:[^\S\n]+-\S+(?:[^\S\n]+[^\s-]\S*)?)*)[^\S\n]+)*(?:[^\s;&|()`]*\/)?paseo(?![\p{L}\p{N}_-])[^\n;&|()`]*?[^\S\n]terminal(?:[^\S\n]+(?:(?:--host|--home|-o|--format)[^\S\n]+\S+|-\S*))*[^\S\n]+send-keys(?![\p{L}\p{N}_-])/mu.test(bare);
}

/** Does this PreToolUse event type into a terminal through Paseo (its tool, or its CLI in a shell)? Then the hook asks
 *  whether the session is a lead (bin/mission-hook.ts): that read is only made for these. An event it cannot read: no. */
export function keysAsked(input: string): boolean {
  let ev: any;
  try { ev = JSON.parse(input); } catch { return false; }
  if (ev?.tool_name === KEYS_TOOL) return true;
  const cmd = ev?.tool_input?.command;
  return typeof cmd === "string" && sendsKeys(cmd);
}

/** The answer that refuses a lead's keys. */
export const keysDeny = (): string => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: KEYS_REASON } }) + "\n";

/** The PreToolUse hook of Claude Code for Bash: gets the event as JSON, gives the answer to print ("" lets the command pass). An event it cannot read passes. */
export function guardHook(input: string): string {
  let cmd: unknown;
  try { cmd = JSON.parse(input)?.tool_input?.command; } catch { return ""; }
  if (cmd === undefined || cmd === null || cmd === false) return "";
  if (!makesLead(typeof cmd === "string" ? cmd : JSON.stringify(cmd))) return "";
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: GUARD_REASON } }) + "\n";
}
