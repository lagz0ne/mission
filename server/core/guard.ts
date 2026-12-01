// The lead guard: a chat becomes the lead of a mission only through the mission tool (start, adopt), which takes the
// lock and points to a lead that holds the mission. A lead made by hand with the paseo CLI is refused.
// This file stands alone and loads nothing: Claude runs the guard before each shell command.

/** Does this shell command make a lead by hand? As the bash guard asks: a line with "paseo run" or "paseo agent update", and "role=lead" in the command. */
export function makesLead(command: string): boolean {
  // [^\S\n]: each space but the line end, also the wide ones that grep counts as a space in a UTF-8 locale
  return /paseo[^\S\n]+(?:agent[^\S\n]+update|run)(?![\p{L}\p{N}_])/u.test(command) && command.includes("role=lead");
}

export const GUARD_REASON = "A lead is made only by the mission tool. To make this chat the lead of a mission that has no lead: mission adopt <project>/<slug>. To start a new lead: mission start <project>/<slug>. Both point to the lead that holds the mission, if one does.";

/** The PreToolUse hook of Claude Code for Bash: gets the event as JSON, gives the answer to print ("" lets the command pass). An event it cannot read passes. */
export function guardHook(input: string): string {
  let cmd: unknown;
  try { cmd = JSON.parse(input)?.tool_input?.command; } catch { return ""; }
  if (cmd === undefined || cmd === null || cmd === false) return "";
  if (!makesLead(typeof cmd === "string" ? cmd : JSON.stringify(cmd))) return "";
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: GUARD_REASON } }) + "\n";
}
