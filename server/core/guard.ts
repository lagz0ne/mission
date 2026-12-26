// The lead guard: a chat becomes the lead of a mission only through the mission tool (start, adopt), which takes the
// lock and points to a lead that holds the mission. A lead made by hand with the paseo CLI is refused. And a lead types
// into a terminal only through mission terms --keys, which checks the hand-over (the human 12-16): Paseo's own
// send_terminal_keys, as a tool or as the paseo CLI, checks nothing, so a lead's is refused (mission/terminal paseo-keys).
// And an agent that works for a mission gets its place from Mission (mission/mediator-2 crew-door): a lead's, a doer's or a
// reviewer's own start of an agent (Paseo's create_agent, paseo run, paseo agent run) is refused, but for a chat for the human.
// And none of them reads a whole chat with Paseo's get_agent_activity, which stops the daemon for everybody on a long one.
// It reads what a command says: a script, bash -c or a program that starts an agent is not seen here (the controller sees it).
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
    return command.split("\n").some(line => optionsBeforeRun(line, lead));
  }

  const option = (w: string) => w.length > 1 && w.startsWith("-");
  /** The options of paseo that take a value. */
  const takes = (w: string) => w === "--host" || w === "--home" || w === "--format" || /^-[A-Za-z]*o$/.test(w);
  const is = (w: string | undefined, name: string) => w !== undefined && new RegExp("^" + name + "(?![\\p{L}\\p{N}_])", "u").test(w);

  /** The commands of a text in shell words, quotes taken off; a shell control character ends a command. script: the text is
   *  a whole command of the shell tool, so a line end ends a command too, a line joined by a backslash is one, and a comment is none. */
  function commandsOf(line: string, script: boolean, depth = 0): string[][] {
    const inner: string[][] = [];
    // A command substitution at j ($(...) or a backquote; a process substitution, <(...) or >(...), is read by the same way) runs: read it on its own, up to 8 deep, so the cost stays
    // linear. Gives the index of its end.
    const substitution = (j: number): number => {
      const tick = line[j] === "`";
      let k = j + (tick ? 1 : 2), open = 1;
      if (tick) { k = line.indexOf("`", k); if (k < 0) k = line.length; }
      else for (; k < line.length; k++) { if (line[k] === "(") open++; else if (line[k] === ")" && --open === 0) break; }
      if (depth < 8) inner.push(...commandsOf(line.slice(j + (tick ? 1 : 2), k), script, depth + 1));
      return k;
    };
    const commands: string[][] = [[]];
    let word: string | null = null;
    let skip = false;
    const end = () => { if (word !== null) { if (skip) skip = false; else commands[commands.length - 1]!.push(word); } word = null; };
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!;
      if (script && c === "\n") { end(); commands.push([]); }
      else if (script && c === "\\" && line[i + 1] === "\n") i++;
      else if (script && c === "#" && word === null) { const j = line.indexOf("\n", i); i = j < 0 ? line.length : j - 1; }
      else if (c === "'") { const j = line.indexOf("'", i + 1); word = (word ?? "") + line.slice(i + 1, j < 0 ? line.length : j); i = j < 0 ? line.length : j; }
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
      // A process substitution (cat <(...), tee >(...)) runs too: read it on its own; its name is part of a word.
      else if ((c === "<" || c === ">") && line[i + 1] === "(") { i = substitution(i); word = (word ?? "") + "$"; }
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
    return [...inner, ...commands];
  }

  /** For each word of a line, from the end, the first word after it that is no option: an option that takes a value skips
   *  that value too. */
  function optionsBeforeRun(line: string, lead: boolean): boolean {
    for (const words of commandsOf(line, false)) {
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

  /** Paseo's MCP tool that gives the last messages of an agent. It reads the whole chat first and cuts it to its limit after that, so on a
   *  long one it stops the daemon for everybody (mission/mediator-2 standstill). */
  const ACTIVITY_TOOL = "mcp__paseo__get_agent_activity";
  const ACTIVITY_REASON = "Paseo's get_agent_activity reads the whole chat, whatever its limit: on a long one Paseo stands still for everybody. The last lines of an agent: paseo logs <id> --tail 20 --json (with --json, and with no --filter, --since or --follow: else it reads the whole chat too). It asks the Paseo of ~/.paseo or PASEO_HOME: an agent of Mission's own daemon needs --home ~/.local/share/mission-daemon/home too. What a doer did is in its stream lines: mission ledger <project>/<slug>.";

  /** Is this PreToolUse event that tool? Then the hook asks whether the session is a lead or works for a mission. An event it cannot read: no. */
  function activityAsked(input: string): boolean {
    try { return JSON.parse(input)?.tool_name === ACTIVITY_TOOL; } catch { return false; }
  }

  /** The answer that refuses it. */
  const activityDeny = (): string => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: ACTIVITY_REASON } }) + "\n";

  /** Paseo's MCP tool that makes an agent. */
  const DOOR_TOOL = "mcp__paseo__create_agent";
  const DOOR_REASON = "An agent that works for a mission gets its place from Mission, not from Paseo's create_agent or paseo run. A lead starts a doer with the doer tool of the mission server (mission_doer), action start, and its one reviewer with reviewer true; an agent's shell cannot. Your session has no such tool: put an ask leg for the human, who can run mission doer start <project>/<slug> \"<brief>\" in a terminal at home. A doer or a reviewer asks its lead. A chat for the human that does no mission work may start with the label for=human and no project, mission or role label.";

  /** Labels of a chat for the human: for=human, and nothing that names a mission. It holds no place, so it writes nothing. */
  const forHuman = (labels: readonly string[]): boolean => labels.includes("for=human") && !labels.some(l => /^(?:project|mission|role)=/.test(l));

  /** Does this shell command make an agent with the paseo CLI: paseo [options] run, or paseo [options] agent [options] run?
   *  paseo must be the command, maybe behind VAR=x or a word that runs one (sudo, env, timeout 60, xargs, do, if ...). Text in
   *  quotes, in a comment or in a here-document only names the words, so it passes, and so does a call for its help. */
  function startsAgent(command: string): boolean {
    if (!command.includes("paseo") || !command.includes("run")) return false;
    const text = command.replace(/(?<!<)<<-?[^\S\n]*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n(?:[\s\S]*?\n)?[^\S\n]*\2(?=[^\S\n]*(?:\n|$))/g, "$3");
    const runs = /^(?:.*\/)?(?:sudo|env|exec|command|builtin|time|nohup|nice|ionice|setsid|stdbuf|timeout|xargs|if|then|elif|else|while|until|do|!|\{)$/;
    return commandsOf(text, true).some(words => {
      let i = 0;
      for (let behind = false; i < words.length && !/^(?:.*\/)?paseo$/.test(words[i]!); i++) {
        if (runs.test(words[i]!)) behind = true;
        // behind such a word stand its options, their values and a count or a time
        else if (!/^[A-Za-z_]\w*=/.test(words[i]!) && !(behind && (option(words[i]!) || option(words[i - 1]!) || /^\d+(?:\.\d+)?[smhd]?$/.test(words[i]!)))) return false;
      }
      const from = i, after = (): string | undefined => { for (i++; i < words.length && option(words[i]!); i++) if (takes(words[i]!)) i++; return words[i]; };
      const first = i < words.length ? after() : undefined, cmd = first === "agent" ? after() : first;
      if (cmd !== "run") return false;
      // --help anywhere among its options starts nothing; after -- it is the text for the agent
      const opts = words.slice(from), stop = opts.indexOf("--");
      if ((stop < 0 ? opts : opts.slice(0, stop)).some(w => w === "--help" || w === "-h")) return false;
      return !forHuman(words.flatMap((w, j) => (j > i && words[j - 1] === "--label" ? [w] : j > i && w.startsWith("--label=") ? [w.slice(8)] : [])));
    });
  }

  /** Does this PreToolUse event make an agent past Mission, by Paseo's tool or its CLI? Then the hook asks whether the session
   *  works for a mission (bin/mission-hook.ts). An event it cannot read: no. */
  function doorAsked(input: string): boolean {
    let ev: any;
    try { ev = JSON.parse(input); } catch { return false; }
    if (ev?.tool_name === DOOR_TOOL) {
      // labels go as an object; a client may write one as its JSON text
      let labels: any = ev.tool_input?.labels;
      if (typeof labels === "string") { try { labels = JSON.parse(labels); } catch { labels = null; } }
      return !(labels && typeof labels === "object" && forHuman(Object.entries(labels).map(([k, v]) => k + "=" + v)));
    }
    const cmd = ev?.tool_input?.command;
    return typeof cmd === "string" && startsAgent(cmd);
  }

  /** The answer that refuses it. */
  const doorDeny = (): string => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: DOOR_REASON } }) + "\n";

  /** The PreToolUse hook of Claude Code for Bash: gets the event as JSON, gives the answer to print ("" lets the command pass). An event it cannot read passes. */
  function guardHook(input: string): string {
    let cmd: unknown;
    try { cmd = JSON.parse(input)?.tool_input?.command; } catch { return ""; }
    if (cmd === undefined || cmd === null || cmd === false) return "";
    if (!makesLead(typeof cmd === "string" ? cmd : JSON.stringify(cmd))) return "";
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: GUARD_REASON } }) + "\n";
  }

  return { makesLead, GUARD_REASON, KEYS_TOOL, KEYS_REASON, sendsKeys, keysAsked, keysDeny, ACTIVITY_TOOL, ACTIVITY_REASON, activityAsked, activityDeny, DOOR_TOOL, DOOR_REASON, startsAgent, doorAsked, doorDeny, guardHook };
}

export const { makesLead, GUARD_REASON, KEYS_TOOL, KEYS_REASON, sendsKeys, keysAsked, keysDeny, ACTIVITY_TOOL, ACTIVITY_REASON, activityAsked, activityDeny, DOOR_TOOL, DOOR_REASON, startsAgent, doorAsked, doorDeny, guardHook } = guardKit();

/** The guard of a lead in a private home, as a script that loads nothing: Claude runs it before each shell command and
 *  each Paseo send_terminal_keys, create_agent and get_agent_activity. It is a lead by its launch, so these are refused with no config read. An event it
 *  cannot read passes, as in mission-hook. */
export const leadGuardScript = (): string => `"use strict";
const g = (${guardKit.toString()})();
let input = "", out = "";
try { input = require("node:fs").readFileSync(0, "utf8"); } catch {}
try { out = g.guardHook(input) || (g.keysAsked(input) ? g.keysDeny() : g.activityAsked(input) ? g.activityDeny() : g.doorAsked(input) ? g.doorDeny() : ""); } catch {}
if (out !== "") process.stdout.write(out);
`;
