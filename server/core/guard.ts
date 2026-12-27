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

  /** The commands of one line in shell words, quotes taken off; a shell control character ends a command. */
  function commandsOf(line: string, depth = 0): string[][] {
    const inner: string[][] = [];
    // A command substitution at j ($(...) or a backquote; a process substitution, <(...) or >(...), is read by the same way) runs: read it on its own, up to 8 deep, so the cost stays
    // linear. Gives the index of its end.
    const substitution = (j: number): number => {
      const tick = line[j] === "`";
      let k = j + (tick ? 1 : 2), open = 1;
      if (tick) { k = line.indexOf("`", k); if (k < 0) k = line.length; }
      else for (; k < line.length; k++) { if (line[k] === "(") open++; else if (line[k] === ")" && --open === 0) break; }
      if (depth < 8) inner.push(...commandsOf(line.slice(j + (tick ? 1 : 2), k), depth + 1));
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
    for (const words of commandsOf(line)) {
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

  /** The commands that a shell runs for this text, each in its words with the quotes taken off: also those in $(...), in backquotes, in
   *  <(...) and in a here-document that is read by the shell. What only is text (a quote, a comment, another here-document, the
   *  elements of an array, a pattern of case) is none. It throws when it cannot say for sure what the text is. */
  function commandsRun(text: string): string[][] {
    const out: string[][] = [], open = /^(?:if|then|elif|else|while|until|do|!|\{)$/;
    const unsure = (): never => { throw new Error("not read for sure"); };
    // what is read twice costs; a text made to be read again and again is given up
    let left = 100_000 + 20 * text.length;
    const again = (s: string): string => { left -= s.length; return left < 0 ? unsure() : s; };
    const reader = (s: string) => {
      let i = 0;
      const at = (x: string): boolean => s.startsWith(x, i), char = (): string => s[i] ?? unsure();
      const until = (x: string, from: number): number => { const j = s.indexOf(x, from); return j < 0 ? unsure() : j; };
      const single = (): string => { const j = until("'", i + 1), t = s.slice(i + 1, j); i = j + 1; return t; };
      const ansi = (): string => { let t = ""; for (i += 2; char() !== "'"; i++) { if (char() === "\\") i++; t += char(); } i++; return t; };
      const double = (): string => {
        let t = "";
        for (i++; char() !== '"';) {
          if (char() === "\\") { i++; t += '$`"\\'.includes(char()) ? char() : char() === "\n" ? "" : "\\" + char(); i++; }
          else if (expands(true)) t += "$";
          else { t += char(); i++; }
        }
        i++; return t;
      };
      /** $((...)) or ((...)) from its first bracket: a sum, and no command but in a $(...) of its own. false: it is none. */
      const sum = (): boolean => {
        let j = i, depth = 0, second = 0;
        do { depth += s[j] === "(" ? 1 : s[j] === ")" ? -1 : 0; j++; if (second === 0 && s[j - 1] === ")" && depth === 1) second = j; } while (depth > 0 && j < s.length);
        const inner = again(s.slice(i + 2, j - 2));
        // its two last brackets stand together: else it is a command in brackets in a $(...)
        if (depth > 0 || second !== j - 1) return false;
        reader(inner).textOnly(); i = j; return true;
      };
      /** What the shell puts in at i, also in double quotes: read, with the commands in it. false: nothing. */
      const expands = (quoted: boolean): boolean => {
        if (at("`")) {
          let t = "";
          for (i++; char() !== "`"; i++) { if (char() === "\\" && "$`\\".includes(s[i + 1] ?? " ")) i++; t += char(); }
          i++; reader(again(t)).commands(false, false);
        }
        else if (at("$(")) { i++; if (!(at("((") && sum())) { i++; commands(true, false); } }
        else if (at("${")) {
          for (i += 2; char() !== "}";) {
            if (at("\\")) i += 2;
            else if (at('"')) double();
            // in double quotes it is a sign or a quote, by what stands before it
            else if (at("'")) { if (quoted) unsure(); single(); }
            else if (!quoted && at("$'")) ansi();
            else if (!expands(quoted)) i++;
          }
          i++;
        }
        else return false;
        return true;
      };
      /** A text that the shell reads but does not run: a here-document, a sum. */
      const textOnly = (): void => { while (i < s.length) { if (at("\\")) i += 2; else if (!expands(true)) i++; } };
      /** Commands up to the end, or up to the bracket that closes them. data: words of an array or a pattern, no commands. */
      const commands = (closed: boolean, data: boolean): void => {
        let words: string[] = [], word: string | null = null, target = false;
        const docs: { end: string; tabs: boolean; plain: boolean }[] = [], cases: ("pattern" | "body")[] = [];
        // Bash's time can prefix a compound command. Keep ordinary time options for paseoOf.
        const timed = () => words[0] === "time" && (words.length === 1 || words.length === 2 && words[1] === "-p");
        const endWord = (): void => {
          if (word === null) return;
          if (!target && timed() && open.test(word)) words = [];
          if (target) target = false; else words.push(word);
          word = null;
          // a word that opens a command stands before one
          if (words.length === 1 && open.test(words[0]!)) words = [];
          if (words.length === 3 && words[0] === "case" && words[2] === "in") { cases.push("pattern"); words = []; }
        };
        const endCommand = (): void => {
          endWord();
          if (cases.length > 0 && words[0] === "esac") cases.pop();
          else if (words.length > 0 && !data && cases.at(-1) !== "pattern") out.push(words);
          words = []; target = false;
        };
        const redirect = (): void => { if (word !== null && /^\d+$/.test(word)) word = null; else endWord(); };
        for (;;) {
          const c = s[i];
          if (c === undefined) { endCommand(); if (closed || cases.length > 0) unsure(); return; }
          if (c === "\n") {
            endCommand(); i++;
            for (const d of docs.splice(0)) {
              const from = i;
              for (let last = i;; last = i) {
                const j = s.indexOf("\n", i), line = s.slice(i, j < 0 ? s.length : j), end = (d.tabs ? line.replace(/^\t+/, "") : line) === d.end;
                i = j < 0 ? s.length : j + 1;
                if (end || j < 0) { if (!d.plain) reader(again(s.slice(from, end ? last : i))).textOnly(); break; }
              }
            }
          }
          else if (c === "\\") { if (s[i + 1] !== "\n") word = (word ?? "") + (s[i + 1] ?? ""); i += 2; }
          else if (c === "#" && word === null) { const j = s.indexOf("\n", i); i = j < 0 ? s.length : j; }
          else if (c === "'") word = (word ?? "") + single();
          else if (at("$'")) word = (word ?? "") + ansi();
          else if (c === '"' || at('$"')) { if (c === "$") i++; const t: string = double(); word = (word ?? "") + t; }
          // what the shell puts in is part of the word it stands in (--host $(hostname):6767)
          else if (expands(false)) word = (word ?? "") + "$";
          else if (at("<(") || at(">(")) { i += 2; commands(true, false); word = (word ?? "") + "$"; }
          else if (at("<<<")) { redirect(); i += 3; target = true; }
          else if (at("<<")) {
            redirect(); i += 2;
            const tabs = at("-"); if (tabs) i++;
            while (at(" ") || at("\t")) i++;
            const from = i; let end = "";
            while (i < s.length && !/[\s;&|<>()]/.test(char())) end += at("'") ? single() : at('"') ? double() : at("\\") ? s[++i, i++] ?? "" : s[i++]!;
            if (i === from) unsure();
            docs.push({ end, tabs, plain: /['"\\]/.test(s.slice(from, i)) });
          }
          // a redirection (2>/dev/null, >>log, >&2, <in) is no word of the command: it goes, with its target
          else if (c === "<" || c === ">" || at("&>")) { redirect(); i++; while (s[i] === ">" || s[i] === "&" || s[i] === "|") i++; target = true; }
          else if (c === ";" || c === "&" || c === "|") {
            endCommand(); i++;
            if (c === ";" && (at(";") || at("&"))) { if (cases.length === 0) unsure(); cases[cases.length - 1] = "pattern"; i++; if (at("&")) i++; }
          }
          else if (c === "(") {
            if (word !== null && open.test(word)) endWord();
            if (word === null && timed()) words = [];
            const fn = /\(\s*\)/y; fn.lastIndex = i;
            if (cases.at(-1) === "pattern" && word === null && words.length === 0) i++;
            else if (fn.test(s)) { i = fn.lastIndex; word = null; words = []; }
            else if (word === null && at("((") && sum()) { /* read */ }
            else { i++; commands(true, data || word !== null || words.length > 0); if (word !== null) word += "$"; }
          }
          else if (c === ")") {
            endWord();
            if (cases.at(-1) === "pattern" && words[0] !== "esac") { cases[cases.length - 1] = "body"; words = []; i++; continue; }
            endCommand();
            if (!closed || cases.length > 0 || docs.length > 0) unsure();
            i++; return;
          }
          else if (/\s/u.test(c)) { endWord(); i++; }
          else { word = (word ?? "") + c; i++; }
        }
      };
      return { commands, textOnly };
    };
    reader(text).commands(false, false);
    return out;
  }

  /** The words of a command from its paseo on, when that is what it runs: maybe behind VAR=x, and behind programs that run another
   *  one (sudo, env, timeout 60, xargs) with their options. null: it runs something else. */
  function paseoOf(words: string[]): string[] | null {
    // the short options of each that take the word after them; the long ones are of one list
    const takers: Record<string, string> = { sudo: "ughpCTUrtDR", env: "uCS", exec: "a", command: "", builtin: "", nohup: "", setsid: "", time: "fo", nice: "n", ionice: "cnpPu", stdbuf: "ioe", timeout: "ks", xargs: "adEILnPs" };
    const long = /^--(?:user|group|host|prompt|chdir|chroot|role|type|close-from|other-user|command-timeout|unset|split-string|format|output|adjustment|class|classdata|input|error|signal|kill-after|arg-file|delimiter|max-lines|max-args|max-procs|max-chars)$/;
    for (let i = 0;;) {
      while (/^[A-Za-z_]\w*\+?=/.test(words[i] ?? "")) i++;
      const name = (words[i] ?? "").replace(/^[\s\S]*\//, ""), short = Object.hasOwn(takers, name) ? takers[name]! : null;
      if (name === "paseo") return words.slice(i);
      if (short === null) return null;
      for (i++; i < words.length && words[i]!.startsWith("-"); i++) {
        const w = words[i]!;
        if (w === "--") { i++; break; }
        // command -v paseo: it only says where that is
        if (name === "command" && /^-[^-]*[vV]/.test(w)) return null;
        const first = w.startsWith("--") ? -1 : [...w].findIndex((c, k) => k > 0 && short.includes(c));
        if (long.test(w) || (first > 0 && first === w.length - 1)) i++;
      }
      // its time
      if (name === "timeout") i++;
    }
  }

  /** Does this shell command make an agent with the paseo CLI: paseo [options] run, or paseo [options] agent [options] run?
   *  Text that only names the words passes, and so does a call for its help. A text that cannot be read for sure passes too. */
  function startsAgent(command: string): boolean {
    if (!command.includes("paseo") || !command.includes("run")) return false;
    let all: string[][];
    try { all = commandsRun(command); } catch { return false; }
    return all.some(line => {
      const words = paseoOf(line);
      if (words === null) return false;
      let i = 0;
      const after = (): string | undefined => { for (i++; i < words.length && option(words[i]!); i++) if (takes(words[i]!)) i++; return words[i]; };
      const first = after(), cmd = first === "agent" ? after() : first;
      if (cmd !== "run") return false;
      // after -- stand the words for the agent. --help anywhere before it starts nothing
      const stop = words.indexOf("--"), opts = stop < 0 ? words : words.slice(0, stop);
      if (opts.some(w => w === "--help" || w === "-h")) return false;
      return !forHuman(opts.flatMap((w, j) => (j > i && opts[j - 1] === "--label" ? [w] : j > i && w.startsWith("--label=") ? [w.slice(8)] : [])));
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

/** The same functions as text, for a script that loads nothing: the hooks on a linked host (server/lead-shim.ts), and the next one. */
export const guardText = (): string => `(${guardKit.toString()})()`;

/** The guard of a lead in a private home, as a script that loads nothing: Claude runs it before each shell command and
 *  each Paseo send_terminal_keys, create_agent and get_agent_activity. It is a lead by its launch, so these are refused with no config read. An event it
 *  cannot read passes, as in mission-hook. */
export const leadGuardScript = (): string => `"use strict";
const g = ${guardText()};
let input = "", out = "";
try { input = require("node:fs").readFileSync(0, "utf8"); } catch {}
try { out = g.guardHook(input) || (g.keysAsked(input) ? g.keysDeny() : g.activityAsked(input) ? g.activityDeny() : g.doorAsked(input) ? g.doorDeny() : ""); } catch {}
if (out !== "") process.stdout.write(out);
`;
