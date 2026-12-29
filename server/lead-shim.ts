import { bornLead, placedDoer } from "../shared/crew.ts";
import { doerLineParser, ORDINALS } from "../shared/doer-slots.ts";
import { readPage, handReader } from "./core/pair.ts";
import { CHILD_TOOLS, HTTP_TOOLS, listedTool } from "../shared/lead-tools.ts";
// The mission command on other hosts (docs/research/hosts-shim.md, the human's yes 12-15): a lead on another host runs
// `mission` there, and its token is beside it. Both go to that host through a Paseo terminal there (server/term-run.ts)
// when mission start --host makes the lead, the token on the terminal's stdin, never in a command line there or here
// (other users see those). The command sends the lead commands to the mission tools at home (server/lead-mcp.ts)
// through the broker there (server/broker.ts). Retire takes the token back first, then removes the file, best effort
// (a file left behind gets home's 401, and the command removes it).
import { HIDDEN_PREFIX } from "../shared/hidden-lines.ts";
import { guardText } from "./core/guard.ts";
import { hookFiles } from "./hook-files.ts";
import type { TermRun } from "./term-run.ts";

/** Where the command lives on the host (the checks of server/remote-check.ts put it first on their PATH). */
export const SHIM_BIN = "$HOME/.local/share/mission/bin";
/** The same, as a lead reads it. */
export const SHIM_PATH = "~/.local/share/mission/bin/mission";
/** The tokens of the leads on that host: one file a lead, by its agent id, 0600 in a 0700 folder. A fixed folder: a terminal
 *  session and an agent there may see other XDG words. */
const LEADS_DIR = "$HOME/.local/state/mission/leads";
/** The tokens of the senders on that host (mission sender): one file a sender, by its name, as the leads'. */
const SENDERS_DIR = "$HOME/.local/state/mission/senders";
/** An agent id as Mission makes it (a UUID): the only word of a script here that comes from outside it. */
const ID = /^[A-Za-z0-9-]{1,80}$/;
/** The end of the launcher in the install script (a heredoc). */
const EOF = "MISSION_SHIM_EOF";

/** The end of the hook launcher in the scripts (a heredoc). */
const HOOK_EOF = "MISSION_HOOK_EOF";
/** The lines that put the command's code (stdin, after the token line if any), its launcher and the hook launcher in $b. */
const BIN_LINES = (): string[] => [
  'cat > "$b/.mission.cjs.$$.tmp" && mv -f "$b/.mission.cjs.$$.tmp" "$b/mission.cjs" || exit 1',
  `cat > "$b/.mission.$$.tmp" <<'${EOF}'`,
  LAUNCHER,
  EOF,
  'chmod 755 "$b/.mission.$$.tmp" && mv -f "$b/.mission.$$.tmp" "$b/mission" || exit 1',
  // the hooks of Claude Code there (docs/research/mediator-2/far-hold.md): a file only; nothing runs it until the
  // settings name it (mission-setup --host)
  `cat > "$b/.mission-hook.$$.tmp" <<'${HOOK_EOF}'`,
  HOOK_LAUNCHER,
  HOOK_EOF,
  'chmod 755 "$b/.mission-hook.$$.tmp" && mv -f "$b/.mission-hook.$$.tmp" "$b/mission-hook" || exit 1',
];

/** The script that puts the command and a lead's token file on the host: the first line of stdin is the token file, the
 *  rest the command's code. Temp names per process, so two starts at once do not write one file. */
export function installScript(agentId: string, into: "leads" | "senders" = "leads"): string {
  if (!ID.test(agentId)) throw new Error(`not an agent id: ${agentId}`);
  return [
    "umask 077",
    `d="${into === "senders" ? SENDERS_DIR : LEADS_DIR}"; b="${SHIM_BIN}"`,
    'mkdir -p "$d" "$b" && chmod 700 "$d" || exit 1',
    "IFS= read -r t || exit 1",
    `printf '%s\\n' "$t" > "$d/.${agentId}.$$.tmp" && mv -f "$d/.${agentId}.$$.tmp" "$d/${agentId}.json" || exit 1`,
    ...BIN_LINES(),
    "echo mission-shim-ok",
  ].join("\n");
}

/** The script that puts the command, its launcher and the hook launcher on the host again, with no token: stdin is the
 *  command's code alone. Home keeps only the hashes of the tokens (server/lead-tokens.ts), so a refresh never writes one. */
export function refreshScript(): string {
  return ["umask 077", `b="${SHIM_BIN}"`, 'mkdir -p "$b" || exit 1', ...BIN_LINES(), "echo mission-shim-ok"].join("\n");
}

/** Puts the command and this lead's token file on the host, through a terminal there (server/term-run.ts). Throws an
 *  Error that says what failed. */
export async function installShimVia(term: TermRun, lead: { agentId: string; url: string; token: string; mission: string; cwd: string }): Promise<void> {
  const file = JSON.stringify({ url: lead.url, token: lead.token, mission: lead.mission, cwd: lead.cwd });
  const r = await term(installScript(lead.agentId), [], `${file}\n${SHIM}`);
  if (r.code !== 0 || !r.out.includes("mission-shim-ok")) throw new Error(`a terminal there: ${r.out || `exit ${r.code}`}`);
}

/** A sender's token file (mission sender): where the shim finds it, what it says. */
export interface SenderFile { name: string; url: string; token: string; to: string[] }
const senderJson = (s: SenderFile): string => JSON.stringify({ url: s.url, token: s.token, name: s.name, to: s.to });

/** Puts the command and a sender's token file on the host, through a terminal there (the token on stdin). Throws an
 *  Error that says what failed. */
export async function installSenderVia(term: TermRun, s: SenderFile): Promise<void> {
  const r = await term(installScript(s.name, "senders"), [], `${senderJson(s)}\n${SHIM}`);
  if (r.code !== 0 || !r.out.includes("mission-shim-ok")) throw new Error(`a terminal there: ${r.out || `exit ${r.code}`}`);
}

/** The script that removes a sender's token file. */
export function removeSenderScript(name: string): string {
  if (!ID.test(name)) throw new Error(`not a sender name: ${name}`);
  return `rm -f "${SENDERS_DIR}/${name}.json" && echo mission-shim-ok`;
}

/** Removes a sender's token file from the host, through a terminal there; false when it did not answer. */
export async function removeSenderFileVia(term: TermRun, name: string): Promise<boolean> {
  const r = await term(removeSenderScript(name), [], "");
  return r.code === 0 && r.out.includes("mission-shim-ok");
}

/** Removes the token files of these leads from the host, through a terminal there; false when it did not answer (the
 *  command there removes a file when home answers 401). */
export async function removeLeadFilesVia(term: TermRun, agentIds: string[]): Promise<boolean> {
  const ids = agentIds.filter((x) => ID.test(x));
  if (ids.length === 0) return true;
  const r = await term(`d="${LEADS_DIR}"; rm -f ${ids.map((x) => `"$d/${x}.json"`).join(" ")} && echo mission-shim-ok`, [], "");
  return r.code === 0 && r.out.includes("mission-shim-ok");
}

/** The launcher, `mission` on the host. */
export const LAUNCHER = String.raw`#!/bin/sh
# The mission command on this host (mission/hosts): node 18 or later, else bun without its .env loading, runs
# mission.cjs beside this file with the words given. A link to this file (from ~/.local/bin, say) is followed to it.
p="$0"
n=0
while [ -h "$p" ]; do
  n=$((n + 1)); if [ "$n" -gt 40 ]; then echo "mission: $0 is a loop of links" >&2; exit 127; fi
  l=$(readlink "$p"); case "$l" in /*) p="$l" ;; *) p="$(dirname "$p")/$l" ;; esac
done
d=$(dirname "$p")
if command -v node >/dev/null 2>&1 && node -e 'process.exit(typeof fetch === "function" ? 0 : 1)' 2>/dev/null; then exec node "$d/mission.cjs" "$@"; fi
if command -v bun >/dev/null 2>&1; then exec bun --no-env-file "$d/mission.cjs" "$@"; fi
echo "mission: this host needs node 18 or later, or bun, on PATH for the mission command" >&2
exit 127`;

/** The hook launcher, `mission-hook` on the host: the hooks of Claude Code there (docs/research/mediator-2/far-hold.md). As
 *  the launcher, but with no node or bun it says nothing and ends with 0: a hook never fails a turn. */
export const HOOK_LAUNCHER = String.raw`#!/bin/sh
# The mission hooks of Claude Code on this host (mission/hosts): bun without its .env loading, else node, runs
# mission.cjs beside this file as a hook (mission-hook guard | stop | session-start). A hook never fails a turn: exit 0.
p="$0"
n=0
while [ -h "$p" ]; do
  n=$((n + 1)); if [ "$n" -gt 40 ]; then exit 0; fi
  l=$(readlink "$p") || exit 0; case "$l" in /*) p="$l" ;; *) p="${"${"}p%/*}/$l" ;; esac
done
# no dirname: a hook must need nothing but sh
case "$p" in */*) d="${"${"}p%/*}" ;; *) d=. ;; esac
MISSION_SHIM_AS=hook
export MISSION_SHIM_AS
# bun first: it always has fetch; a node older than 18 has none, and the hook would say nothing (codex review)
if command -v bun >/dev/null 2>&1; then exec bun --no-env-file "$d/mission.cjs" "$@"; fi
if command -v node >/dev/null 2>&1; then exec node "$d/mission.cjs" "$@"; fi
exit 0`;

/** The hook commands the settings of Claude Code on a host name (docs/research/mediator-2/far-hold.md section 4). The guard is home's
 *  (bin/setup-lib.ts wantedHooks): the same matcher, and one that is late lets the call go on. */
export const FAR_HOOKS = [
  { event: "Stop", command: '"$HOME/.local/share/mission/bin/mission-hook" stop', timeout: 15 },
  { event: "SessionStart", matcher: "compact", command: '"$HOME/.local/share/mission/bin/mission-hook" session-start', timeout: 60 },
  { event: "PreToolUse", matcher: "Bash|mcp__paseo__send_terminal_keys|mcp__paseo__create_agent|mcp__paseo__get_agent_activity", command: '"$HOME/.local/share/mission/bin/mission-hook" guard', timeout: 10, onFailure: "continue" },
] as const;

/** The program that puts the hooks into each settings.json of Claude Code on the host, or takes them out ($1: add,
 *  remove, dry-add or dry-remove): ~/.claude and each CLAUDE_CONFIG_DIR the Paseo config there names. A copy of a file
 *  before it changes; a file that is no JSON object, or that has the mission-hook of a checkout, is left alone and
 *  counted. The text of a settings file stays on the host: only its path and what was done come back. */
export const SETTINGS_MERGE = String.raw`"use strict";
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const SPECS = JSON.parse(process.argv[3] || "[]"), mode = process.argv[2] || "", dry = mode.startsWith("dry-"), remove = mode.endsWith("remove");
const home = os.homedir();
const tilde = (p) => (p === "~" || p === "$HOME" ? home : p.startsWith("~/") ? path.join(home, p.slice(2)) : p.startsWith("$HOME/") ? path.join(home, p.slice(6)) : p);
const show = (f) => (f.startsWith(home + "/") ? "~" + f.slice(home.length) : f);
const store = (${hookFiles.toString()})(fs, path, require("node:crypto"), require("node:child_process").spawnSync);
const config = process.env.MISSION_CONFIG || path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "mission", "config.json");
const say = (l) => console.log(l);
let bad = 0;
const list = path.join(home, ".local", "share", "mission", ".claude-host-hooks.json");
function apply() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(config, "utf8")); }
  catch (e) { if (e.code !== "ENOENT") throw new Error("config"); }
  const live = tilde(cfg.paseoHome || "~/.paseo");
  const own = tilde(process.env.MISSION_DAEMON_HOME || cfg.daemonHome || path.join(process.env.XDG_DATA_HOME || path.join(home, ".local", "share"), "mission-daemon", "home"));
  const main = tilde(cfg.claudeHome || "~/.claude");
  const homes = [tilde(process.env.PASEO_HOME || live), live, own];
  const batch = store.batch(list, "", dry, remove);
  const files = [path.join(main, "settings.json"), ...store.accountSettings(homes, main, home)];
  if (remove) files.push(...Object.keys(batch.files));
  const seen = new Set();
  for (const file of files) {
    if (!fs.existsSync(path.dirname(file))) { say(show(file) + ": no such folder, left alone"); continue; }
    const key = store.key(file);
    if (seen.has(key)) continue;
    seen.add(key);
    try { change(file, batch, batch.files[key]); }
    catch { say(show(file) + ": changed or could not be written, left alone"); bad++; }
  }
  batch.finish();
  return { code: 0, lines: [] };
}
// ours: the hook launcher of this folder, by $HOME, ~ or a full path, with stop, session-start or guard and nothing else
const ours = (c) => typeof c === "string" && /^\s*(["']?)(\$HOME|~|\/[^\s"']*)\/\.local\/share\/mission\/bin\/mission-hook\1\s+(stop|session-start|guard)\s*$/.test(c);
const anyMissionHook = (c) => typeof c === "string" && /(^|[\s\/'"])mission-hook['"]?\s+(stop|session-start|guard)\b/.test(c);
const EVENTS = ["Stop", "SessionStart", "PreToolUse"];
function change(file, batch, previous) {
  const old = store.snapshot(file), text = old.text;
  if (!store.writable(old)) { say(show(file) + ": read-only, left alone"); bad++; return; }
  let s = {};
  if (text !== null) { try { s = JSON.parse(text); } catch (e) { say(show(file) + ": not JSON, left alone"); bad++; return; } }
  if (!s || typeof s !== "object" || Array.isArray(s)) { say(show(file) + ": not a JSON object, left alone"); bad++; return; }
  if (s.hooks !== undefined && (!s.hooks || typeof s.hooks !== "object" || Array.isArray(s.hooks))) { say(show(file) + ": hooks is not an object, left alone"); bad++; return; }
  const hooks = s.hooks || {};
  let why = "";
  for (const ev of EVENTS) {
    const g = hooks[ev];
    if (g === undefined) continue;
    if (!Array.isArray(g) || g.some((x) => !x || typeof x !== "object" || !Array.isArray(x.hooks))) { why = "hooks." + ev + " is not a list of hook groups"; break; }
    for (const x of g) for (const h of x.hooks) if (h && anyMissionHook(h.command) && !ours(h.command)) why = "it has the mission-hook of a checkout; that one stays";
  }
  if (why !== "") { say(show(file) + ": " + why + ", left alone"); bad++; return; }
  const present = EVENTS.filter(ev => (hooks[ev] || []).some(g => g.hooks.some(h => h && ours(h.command))));
  const out = store.removed(previous, present, mode.endsWith("again"));
  if (!remove && out.length) say(show(file) + ": left out by hand: " + out.join(", "));
  const next = JSON.parse(JSON.stringify(s)), nh = next.hooks || {};
  for (const ev of EVENTS) {
    const spec = remove || out.includes(ev) ? undefined : SPECS.find((x) => x.event === ev), groups = nh[ev] || [];
    const own = [];
    for (const g of groups) for (const h of g.hooks) if (h && ours(h.command)) own.push({ g, h });
    const right = spec !== undefined && own.length === 1 && own[0].g.matcher === spec.matcher && own[0].h.type === "command" && own[0].h.command === spec.command && own[0].h.timeout === spec.timeout && own[0].h.onFailure === spec.onFailure;
    if (right) continue;
    const kept = groups.map((g) => Object.assign({}, g, { hooks: g.hooks.filter((h) => !(h && ours(h.command))) })).filter((g) => g.hooks.length > 0);
    if (spec !== undefined) kept.push(Object.assign(spec.matcher ? { matcher: spec.matcher } : {}, { hooks: [Object.assign({ type: "command", command: spec.command, timeout: spec.timeout }, spec.onFailure ? { onFailure: spec.onFailure } : {})] }));
    if (kept.length > 0) nh[ev] = kept; else delete nh[ev];
  }
  if (Object.keys(nh).length > 0) next.hooks = nh; else delete next.hooks;
  const same = JSON.stringify(next) === JSON.stringify(s);
  const entry = remove && !out.length ? undefined : { events: remove ? [] : EVENTS.filter(ev => !out.includes(ev)),
    made: previous?.made ?? text === null, ...(out.length ? { removed: out } : {}) };
  const copy = batch.write(file, old, { next: same ? text : JSON.stringify(next, null, 2) + "\n", entry }, new Date().toISOString().replace(/[:.]/g, "-"));
  if (same) { say(show(file) + ": as is"); return; }
  const did = remove ? "took out the mission hooks" : "put in the mission hooks";
  if (dry) say(show(file) + ": would have " + did.replace(/^(took|put)/, (w) => (w === "took" ? "taken" : "put")) + (text === null ? " (a new file)" : " (a copy first)"));
  else say(show(file) + ": " + did + (copy !== null ? "; copy: " + show(copy) : " (a new file)"));
}
try {
  const result = store.locked(list, dry, apply);
  for (const line of result.lines) say(line);
  bad += result.code;
} catch { say(show(list) + ": cannot read the account configuration or update the hook list"); bad++; }
if (!remove) {
  // the guard's word onFailure came with 2.1.295
  let v = null;
  try { v = /(\d+)\.(\d+)\.(\d+)/.exec(require("node:child_process").spawnSync("claude", ["--version"], { encoding: "utf8", timeout: 10000 }).stdout || ""); } catch (e) { /* none here */ }
  if (v && (Number(v[1]) - 2 || Number(v[2]) - 1 || Number(v[3]) - 295) < 0) say("Claude Code there is " + v[0] + ": before 2.1.295 a guard that is late may stop a call. Update it");
}
say("mission-settings-ok " + bad);`;

/** The script that runs SETTINGS_MERGE on the host: $1 the mode; node, else bun. */
export function settingsScript(): string {
  return [
    'f=$(mktemp "${TMPDIR:-/tmp}/mission-settings.XXXXXX") || exit 1',
    "trap 'rm -f \"$f\"' EXIT",
    "cat > \"$f\" <<'MISSION_SETTINGS_EOF'",
    SETTINGS_MERGE,
    "MISSION_SETTINGS_EOF",
    `s='${JSON.stringify(FAR_HOOKS)}'`,
    'if command -v node >/dev/null 2>&1; then node "$f" "$1" "$s"; elif command -v bun >/dev/null 2>&1; then bun --no-env-file "$f" "$1" "$s"; else echo "this host needs node or bun to change the settings"; exit 127; fi',
  ].join("\n");
}

/** mission-setup --host: the command and both launchers again (no token), then the hooks in each settings file there; or
 *  with remove, the hooks out and the hook launcher gone. dryRun: says what it would do and changes nothing (it reads the
 *  settings there). Lines to show; code 1 when a settings file was left alone or not written. Throws when the host
 *  did not answer as asked. */
export async function hostSetup(term: TermRun, o: { dryRun?: boolean; remove?: boolean; hooks?: boolean; hooksAgain?: boolean } = {}): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [], hooks = o.hooks !== false;
  let code = 0;
  if (o.remove && !hooks) throw new Error("--remove takes the hooks out: it does not go with --no-hooks");
  if (!o.remove) {
    if (o.dryRun) lines.push(`would write ${SHIM_PATH}, mission.cjs and mission-hook beside it (no token file)`);
    else {
      const r = await term(refreshScript(), [], SHIM);
      if (r.code !== 0 || !r.out.includes("mission-shim-ok")) throw new Error(`a terminal there: ${r.out || `exit ${r.code}`}`);
      lines.push(`wrote ${SHIM_PATH}, mission.cjs and mission-hook beside it (no token file)`);
    }
  }
  if (hooks) {
    const r = await term(settingsScript(), [`${o.dryRun ? "dry-" : ""}${o.remove ? "remove" : o.hooksAgain ? "again" : "add"}`], "");
    const m = /mission-settings-ok (\d+)/.exec(r.out);
    if (!m) throw new Error(`the settings there: ${r.out || `exit ${r.code}`}`);
    for (const l of r.out.split("\n")) if (l.trim() !== "" && !l.startsWith("mission-settings-ok")) lines.push(l);
    if (Number(m[1]) > 0) code = 1;
  }
  if (o.remove && code !== 0) lines.push(`kept ${SHIM_BIN.replace("$HOME", "~")}/mission-hook: a settings file left alone may still name it`);
  else if (o.remove) {
    if (o.dryRun) lines.push(`would remove ${SHIM_BIN.replace("$HOME", "~")}/mission-hook`);
    else {
      const r = await term(`rm -f "${SHIM_BIN}/mission-hook" && echo mission-shim-ok`, [], "");
      if (r.code !== 0 || !r.out.includes("mission-shim-ok")) throw new Error(`a terminal there: ${r.out || `exit ${r.code}`}`);
      lines.push(`removed ${SHIM_BIN.replace("$HOME", "~")}/mission-hook`);
    }
  }
  return { code, lines };
}

/** Shared by the broker launcher and the socket launcher. */
export const SHIM_PARSE = String.raw`const READS = ["road", "ledger", "rules"];
const WRITES = ["leg", "open", "log", "close", "note", "pin", "unpin", "verdict", "send", "term", "terms"];
/** What a doer writes (server/lead-mcp.ts DOER_TOOLS, with the reads): its mission's ledger, not a send or a terminal. */
const DOER_WRITES = ["leg", "open", "log", "close", "note"];
class Stop extends Error { constructor(msg, code) { super(msg); this.code = code; } }
const stop = (msg, code) => { throw new Stop(msg, code); };
/** No answer from home: 75, and the mark a check reads (server/remote-check.ts), so the check is "not run". */
const notRun = (msg) => {
  if (process.env.MISSION_NOT_RUN) { try { writeFileSync(process.env.MISSION_NOT_RUN, msg + "\n"); } catch { /* the check reads no mark */ } }
  return stop(msg + ", not run", 75);
};

/** The text of a card, from a file here or the input (-): as home reads it (server/disk.ts readUpTo), at most 32 KB. */
function cardText(from) {
  const max = 32768, buf = Buffer.alloc(max + 1);
  let fd = -1, n = 0, size = 0;
  try {
    fd = from === "-" ? 0 : openSync(from, constants.O_RDONLY | constants.O_NONBLOCK);
    const s = fstatSync(fd);
    if (from !== "-" && !s.isFile()) throw new Error("no file");
    if (s.isFile()) size = s.size;
    for (let got = -1; got !== 0 && n < buf.length; n += got) got = readSync(fd, buf, n, buf.length - n, null);
  } catch { stop("the card cannot be read: " + from, 1); } finally { if (fd > 0) closeSync(fd); }
  if (size > max) stop("the card is " + size + " bytes: at most " + max + " (32 KB)", 1);
  if (n > max) stop("the card is over " + max + " bytes (32 KB)", 1);
  const text = buf.toString("utf8", 0, n);
  if (text.trim() === "") stop("the card is empty", 1);
  return text;
}
/** pin: its name and its line by their place, as home takes them (src/mission/pins.ts pinWords): a line may start with --. */
function parsePin(rest) {
  const use = "usage: mission pin <project>/<slug> [<pin> \"<one line>\" [--card <file>|-] [--leg <leg>]] (quote a text with spaces)";
  const [mission, pin, text, ...flags] = rest;
  if (mission === undefined || mission.startsWith("--") || rest.length === 2 || /^--(card|leg)$/.test(text || "")) stop(use, 2);
  if (pin === undefined) return { mission };
  const a = { mission, pin, text };
  for (let i = 0; i < flags.length; i += 2) {
    const k = flags[i], v = flags[i + 1];
    if (k !== "--card" && k !== "--leg") stop(k.startsWith("--") ? "pin has no " + k + " on this host" : use, 2);
    if (v === undefined) stop(k + " needs a value", 2);
    if (k === "--card") a.card = cardText(v); else a.leg = v;
  }
  return a;
}
/** Whether these words write: the list of the pins is a read (shared/lead-tools.ts changes). */
const writing = (cmd, args) => WRITES.includes(cmd) && !(cmd === "pin" && args.pin === undefined);

/** The tool's arguments for these words, as cmds/mcp.ts mcp.argv makes the words from them. */
function parse(argv) {
  const [cmd = "", ...rest] = argv;
  // terms by position, as home reads it: the text to type may start with -- (codex review)
  if (cmd === "terms") {
    const [v, id, text, e] = rest;
    if (rest.length === 0) return {};
    if (v === "--read" && rest.length === 2) return { read: id };
    if (v === "--keys" && (rest.length === 3 || (rest.length === 4 && e === "--enter"))) return { keys: id, text, ...(e ? { enter: true } : {}) };
    stop("usage: mission terms [--read <terminal> | --keys <terminal> \"<text>\" [--enter]] (quote a text with spaces)", 2);
  }
  if (cmd === "pin") return parsePin(rest);
  const takes = { leg: ["--after", "--under", "--waits"], open: ["--check", "--leg", "--baseline-ok"], term: ["--name", "--wait"] }[cmd] || [];
  const bools = { road: ["--all", "--memory"], ledger: ["--all"], send: ["--ask", "--fyi", "--now"] }[cmd] || [];
  const f = {}, p = [];
  let words = false;
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    if (words) p.push(w);
    else if (w === "--") words = true;
    else if (takes.includes(w)) { if (i + 1 >= rest.length) stop(w + " needs a value", 2); f[w] = rest[++i]; }
    else if (bools.includes(w)) f[w] = true;
    else if (w.startsWith("--")) stop(cmd + " has no " + w + " on this host", 2);
    else p.push(w);
  }
  const n = (lo, hi, use) => { if (p.length < lo || p.length > hi) stop("usage: mission " + cmd + " " + use + " (quote a text with spaces)", 2); };
  switch (cmd) {
    case "ledger":
    case "road": n(1, 1, "<project>/<slug> [--all]"); return { mission: p[0], ...(f["--all"] ? { all: true } : {}), ...(f["--memory"] ? { memory: true } : {}) };
    case "leg": {
      n(3, 4, "<project>/<slug> <leg> done|now|next|ask|cut [\"<what>\"] [--after <leg>] [--under <leg>] [--waits <leg>,<leg>]");
      const a = { mission: p[0], leg: p[1], state: p[2], what: p[3] === undefined ? "" : p[3] };
      if ("--after" in f) a.after = f["--after"];
      if ("--under" in f) a.under = f["--under"];
      if ("--waits" in f) a.waits = f["--waits"].split(",").filter((x) => x !== "");
      return a;
    }
    case "open": {
      n(3, 3, "<project>/<slug> <stream> \"<what>\" [--check \"<cmd>\"] [--leg <leg>] [--baseline-ok \"<why>\"]");
      const a = { mission: p[0], stream: p[1], text: p[2] };
      if (f["--check"]) a.check = f["--check"];
      if (f["--leg"]) a.leg = f["--leg"];
      if (f["--baseline-ok"]) a.baseline_ok = f["--baseline-ok"];
      return a;
    }
    case "log": case "close": n(3, 3, "<project>/<slug> <stream> \"<text>\""); return { mission: p[0], stream: p[1], text: p[2] };
    case "note": n(3, 3, "<project>/<slug> <leg> \"<kind>: <fact>\""); return { mission: p[0], leg: p[1], text: p[2] };
    case "verdict": n(5, 5, "<project>/<slug> <leg> pass|return <sha> \"<why>\""); return { mission: p[0], leg: p[1], verdict: p[2], sha: p[3], why: p[4] };
    // the pins of the chat: one tool for the list, a pin and an unpin
    case "unpin": n(2, 2, "<project>/<slug> <pin>"); return { mission: p[0], pin: p[1], off: true };
    case "rules": n(1, 1, "<project>/<slug>"); return { mission: p[0] };
    // a terminal on this host for the human (home opens it in the lead's workspace here, through Paseo's link)
    case "term": {
      n(1, Infinity, "[--name \"<title>\"] [--wait <minutes>] -- <command> [<arg>...]");
      const a = { command: p };
      if (f["--name"]) a.name = f["--name"];
      if (f["--wait"]) a.wait = f["--wait"];
      return a;
    }
    case "send": n(2, 2, "<project>/<slug> \"<text>\" [--ask] [--fyi|--now]"); return { mission: p[0], text: p[1], ...(f["--ask"] ? { ask: true } : {}), ...(f["--fyi"] ? { fyi: true } : {}), ...(f["--now"] ? { now: true } : {}) };
    default: return stop((cmd === "" ? "a command" : cmd) + " runs at home only. On this host: " + READS.concat(WRITES).join(", "), 1);
  }
}

`;

/** The command's code, `mission.cjs` beside the launcher. */
export const SHIM = String.raw`// The mission command on another host (mission/hosts, docs/research/hosts-shim.md): the lead commands of a lead that
// runs here, sent to the mission tools at home through the tunnel, with that lead's token; home keeps the one ledger.
// CommonJS (.cjs), so node runs it so under any package.json; no dependencies: node 18 or bun (the sh launcher beside it).
"use strict";
const { closeSync, constants, fstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

const VERSION = "1";
/** A doer's call: version 1 and the doer word (x-mission-doer). A home before it refuses the call, never runs it as the lead. */
const DOER_VERSION = "2";
/** How long a read waits for home, each of its two tries: well inside a check's time, so a home that hangs is "not run". */
const READ_MS = Number(process.env.MISSION_SHIM_READ_MS) || 10000;
${SHIM_PARSE}function paseoHomes() {
  return new Set([process.env.PASEO_HOME, join(homedir(), ".paseo"), join(homedir(), ".local", "share", "mission-daemon", "home")].filter(Boolean));
}
/** A saved child server need not inherit PASEO_HOME. Only a unique record can name its lead. */
function recordOf(id) {
  const found = [], seen = new Set();
  for (const home of paseoHomes()) {
    let root, dirs;
    try {
      root = realpathSync(join(home, "agents"));
      if (seen.has(root)) continue;
      seen.add(root);
      dirs = readdirSync(root);
    } catch { continue; }
    for (const d of dirs) {
      if (d.startsWith(".")) continue;
      try { const r = JSON.parse(readFileSync(join(root, d, id + ".json"), "utf8")); if (r && typeof r === "object") found.push(r); } catch { /* none here */ }
    }
    // The configured home is first. A copy in another home cannot override its answer.
    if (home === process.env.PASEO_HOME && found.length) break;
  }
  return found.length === 1 ? found[0] : null;
}

const labelsOf = (r) => (r && r.labels && typeof r.labels === "object" && r.labels) || {};
/** The mission a record's labels name (project/mission), "" for none. */
const missionOf = (r) => { const l = labelsOf(r); return typeof l.project === "string" && typeof l.mission === "string" && l.project !== "" && l.mission !== "" ? l.project + "/" + l.mission : ""; };
/** The agent this call is for, by its words: MISSION_LEAD_ID (a check), else PASEO_AGENT_ID; "" for a plain shell. */
const agentIdOf = () => process.env.MISSION_LEAD_ID || process.env.PASEO_AGENT_ID || "";

/** An agent with an id and no token file of its own: it goes as its lead only when Paseo's record of it runs, names a
 *  mission (labels project and mission) and a parent (paseo.parent-agent-id) whose token file is of that same mission.
 *  A doer or the reviewer (role=doer, role=reviewer) then writes as itself, and the reviewer's word goes with it; any other child reads. Else it goes as nobody: never by its folder. */
function childOf(id, read, soft) {
  const r = recordOf(id), l = labelsOf(r), mine = missionOf(r);
  const parent = typeof l["paseo.parent-agent-id"] === "string" ? l["paseo.parent-agent-id"] : "";
  const runs = r !== null && !r.archivedAt && (r.lastStatus === "running" || r.lastStatus === "initializing");
  const p = mine !== "" && runs && /^[A-Za-z0-9-]{1,80}$/.test(parent) && parent !== id ? read(parent + ".json") : null;
  if (p && p.mission === mine) return l.role === "doer" || l.role === "reviewer" ? { lead: p, byId: false, doer: id, role: l.role } : { lead: p, byId: false };
  return soft ? null : stop("agent " + id.slice(0, 8) + " has no lead token on this host: a lead goes by its own token file, a doer by its lead's (Paseo labels role=doer, project and mission of that lead, paseo.parent-agent-id, running)", 1);
}

/** The lead this call is for: by its id (MISSION_LEAD_ID in a check, PASEO_AGENT_ID in its own shell), else as its doer
 *  or child (childOf), else, for a shell with no id, the one whose worktree holds this folder (reads only: a shell with no
 *  lead's id is not that lead), when the leads that work there are of one mission. */
function leadOf(soft) {
  // a fixed folder, as the install writes it (its terminal and the agent may see other XDG words)
  const dir = join(homedir(), ".local", "state", "mission", "leads");
  const read = (name) => {
    try {
      const v = JSON.parse(readFileSync(join(dir, name), "utf8"));
      return v && typeof v.url === "string" && typeof v.token === "string" ? { ...v, file: join(dir, name) } : null;
    } catch { return null; }
  };
  const id = agentIdOf();
  if (id !== "") { const l = read(id + ".json"); return l ? { lead: l, byId: true } : childOf(id, read, soft); }
  let here = process.cwd();
  try { here = realpathSync(here); } catch { /* as it is */ }
  let names = [];
  try { names = readdirSync(dir).filter((x) => x.endsWith(".json")); } catch { /* none */ }
  const at = names.map(read).filter((l) => l && typeof l.cwd === "string" && (here === l.cwd || here.startsWith(l.cwd.replace(/\/+$/, "") + "/")));
  // a file left by a retire while this host was down, beside the new lead's: the newest is the lead here now
  const age = (l) => { try { return statSync(l.file).mtimeMs; } catch { return 0; } };
  at.sort((a, b) => age(b) - age(a));
  if (at.length === 0) return soft ? null : stop("no lead of this host works here. The mission command on this host is for a lead started from home (mission start <project>/<slug> --host <name>), in its worktree", 1);
  // the leads of two missions work in this folder (the main checkout): no pick between them, the newest is not this one's
  const missions = [...new Set(at.map((l) => String(l.mission)))].sort();
  if (missions.length > 1) return soft ? null : stop("the leads of " + missions.join(", ") + " work in this folder: run it in a lead's own worktree, or as that lead (its PASEO_AGENT_ID)", 1);
  return { lead: at[0], byId: false };
}

/** The folder of the senders' tokens (mission sender at home), as the install writes it. */
const sendersDir = () => join(homedir(), ".local", "state", "mission", "senders");
const senderNames = () => { try { return readdirSync(sendersDir()).filter((x) => /^[a-z0-9-]{1,40}\.json$/.test(x)).map((x) => x.slice(0, -5)).sort(); } catch { return []; } };

/** The sender token this send goes with: the one MISSION_SENDER names, else the only one here; null when there is none. */
function senderOf() {
  const read = (name) => {
    const file = join(sendersDir(), name + ".json");
    try {
      const v = JSON.parse(readFileSync(file, "utf8"));
      return v && typeof v.url === "string" && typeof v.token === "string" ? { ...v, name, file } : null;
    } catch { return null; }
  };
  const want = process.env.MISSION_SENDER || "";
  if (want !== "") {
    if (!/^[a-z0-9-]{1,40}$/.test(want)) stop("MISSION_SENDER is a sender's name: a-z, 0-9 and -", 2);
    return read(want) || stop("no sender " + want + " on this host: at home, mission sender <host> " + want + " --to <project>/<slug> puts it here", 1);
  }
  const names = senderNames();
  if (names.length > 1) stop("this host has the senders " + names.join(", ") + ": say which with MISSION_SENDER=<name>", 2);
  return names.length === 1 ? read(names[0]) : null;
}

/** Who this call goes as: the lead by its id; else, for send, a sender token; else the lead whose worktree holds this
 *  folder (reads only). With only a sender token here, a command other than send is refused in one line. */
function callerOf(cmd) {
  const id = agentIdOf();
  if (id !== "" && !/^[A-Za-z0-9-]{1,80}$/.test(id)) stop("not an agent id: " + id.slice(0, 40) + " (MISSION_LEAD_ID or PASEO_AGENT_ID: letters, digits, -)", 2);
  const found = leadOf(true);
  if (found && (found.byId || found.doer)) return found;
  // an agent of a mission (its Paseo labels name one) asks its lead to send: the host's sender token is not its way out.
  const rec = id === "" ? null : recordOf(id);
  // an agent that Paseo here does not know (no record, or two) is not taken for a plain process either
  if (cmd === "send" && (id === "" || (rec !== null && missionOf(rec) === ""))) { const s = senderOf(); if (s) return { lead: s, byId: false, sender: true }; }
  if (found) return found;
  if (cmd !== "send" && (process.env.MISSION_SENDER || senderNames().length > 0)) stop("this host has only a sender token: it sends, nothing else (mission send <project>/<slug> \"<text>\")", 1);
  return leadOf(false);
}

/** One POST to home with node's http (bun has it too): it has no headers timeout of its own. Node's fetch gives up when
 *  no headers come in 300 s, and a term waits for the human up to 9 min (b-term-300). ms ends it, as a TimeoutError. */
function post(url, headers, body, ms) {
  return new Promise((done, fail) => {
    let over = false, heard = false, timer;
    // a fault after home's headers: home has the call, and a write may have run (after)
    const end = (f, v) => { if (over) return; over = true; clearTimeout(timer); if (heard && v instanceof Error) v.after = true; f(v); };
    const u = new URL(url);
    const req = require(u.protocol === "https:" ? "node:https" : "node:http").request(u, { method: "POST", headers: { ...headers, "content-length": Buffer.byteLength(body) } }, (res) => {
      heard = true;
      const parts = [];
      res.on("data", (b) => parts.push(b));
      res.on("end", () => end(done, { status: res.statusCode || 0, text: Buffer.concat(parts).toString("utf8") }));
      res.on("error", (e) => end(fail, e));
      res.on("close", () => end(fail, new Error("the answer was cut")));
    });
    timer = setTimeout(() => { const e = new Error("no answer in " + ms + " ms"); e.name = "TimeoutError"; req.destroy(e); end(fail, e); }, ms);
    req.on("error", (e) => end(fail, e));
    req.end(body);
  });
}

async function main(argv) {
  const cmd = argv[0] || "";
  const args = parse(argv);
  const { lead, byId, sender, doer, role } = callerOf(cmd);
  const writes = writing(cmd, args);
  if (writes && process.env.MISSION_IN_CHECK === "1") stop("a check only reads: " + cmd + " writes the ledger", 1);
  // a doer works its lead's road: the ledger, yes; send, term and terms are the lead's
  // verdict is the reviewer's, which goes as a doer does: home knows it by its place, and by this role
  if (doer && writes && cmd !== "verdict" && !DOER_WRITES.includes(cmd)) stop("a doer does not " + cmd + ": its lead does. A doer runs " + READS.concat(DOER_WRITES).join(", "), 1);
  if (writes && !byId && !sender && !doer) stop(cmd + " writes the ledger: only the lead does (its MISSION_LEAD_ID or PASEO_AGENT_ID). From this shell: " + READS.join(", ") + ", or run it at home", 1);
  const body = JSON.stringify({ jsonrpc: "2.0", id: "shim-" + process.pid + "-" + Date.now(), method: "tools/call", params: { name: cmd === "unpin" ? "pin" : cmd, arguments: args } });
  if (typeof fetch !== "function") stop("this host's node has no fetch: the mission command needs node 18 or later, or bun", 127);
  const read = !writes, ms = read ? READ_MS : 900000;
  let res;
  for (let tries = 0; ; tries++) {
    try {
      res = await post(lead.url, { "content-type": "application/json", accept: "application/json", authorization: "Bearer " + lead.token, "mcp-protocol-version": "2025-06-18", "x-mission-shim": doer ? DOER_VERSION : VERSION, ...(doer ? { "x-mission-doer": doer } : {}), ...(role === "reviewer" ? { "x-mission-role": role } : {}) }, body, ms);
      break;
    } catch (e) {
      const why = (e && e.code) || (e && e.name) || String(e);
      if (read && tries === 0) continue;
      const late = (why === "TimeoutError" || (e && e.after === true)) && !read;
      return notRun(late ? "no answer from home within " + ms / 1000 + " s (" + cmd + " may have run: read the road before you run it again)" : "home not reached (" + why + ")");
    }
  }
  const text = res.text;
  if (res.status === 401) {
    // only home's own answer: another program on that port (the tunnel down) is not home, and the file stays
    if (!text.includes("no lead has this token")) return notRun("the port of home answered 401, not as home does (is the tunnel up?)");
    try { rmSync(lead.file, { force: true }); } catch { /* gone */ }
    if (sender) return stop("the token of sender " + lead.name + " is taken back at home: its file here is removed", 1);
    return stop("this lead's token is taken back at home (the lead is retired): its file here is removed", 1);
  }
  if (res.status >= 500) return notRun("home answered " + res.status);
  // a mission command home does not speak: no answer to the question, so a check did not run
  if (res.status === 400 && text.includes("start the lead again")) return notRun(text.slice(0, 300));
  let j = null;
  try { j = JSON.parse(text); } catch { /* below */ }
  if (res.status !== 200 || !j) return stop("home answered " + res.status + ": " + text.slice(0, 300), 1);
  if (j.error) return stop(String(j.error.message || "error"), 1);
  const r = j.result || {}, m = r._meta && r._meta.mission;
  if (m && typeof m.out === "string") {
    process.stdout.write(m.out);
    if (m.err) process.stderr.write(m.err.endsWith("\n") ? m.err : m.err + "\n");
    return typeof m.exit === "number" ? m.exit : 1;
  }
  const said = (r.content || []).map((c) => c.text || "").join("\n");
  if (said !== "") (r.isError ? process.stderr : process.stdout).write(said + "\n");
  return r.isError ? 1 : 0;
}

/** The hooks of Claude Code on this host (mission-hook, docs/research/mediator-2/far-hold.md). stop: the hold and the
 *  road nudge of a lead's turn, asked of home with the facts of the turn only, never its text; session-start (after a
 *  compaction): the road, the ledger and the rules again, as home's hook gives them. A hook never fails a turn: each
 *  fault ends with exit 0 and no output, and home gets one try within MISSION_SHIM_HOOK_MS. */
const HOOK_MS = Number(process.env.MISSION_SHIM_HOOK_MS) || 3000;
const HOOK_READ_MS = Number(process.env.MISSION_SHIM_HOOK_READ_MS) || 10000;
/** The lead this session is, by its id and the token file its start put here; null for any other session. */
function hookLead() {
  const id = process.env.PASEO_AGENT_ID || "";
  if (!/^[A-Za-z0-9-]{1,80}$/.test(id)) return null;
  try {
    const v = JSON.parse(readFileSync(join(homedir(), ".local", "state", "mission", "leads", id + ".json"), "utf8"));
    return v && typeof v.url === "string" && typeof v.token === "string" && typeof v.mission === "string" && /^[^/]+\/[^/]+$/.test(v.mission) ? v : null;
  } catch { return null; }
}
/** One JSON-RPC call to home, one try within ms: its result, or null for any fault (no answer, not 200, an error). */
async function homeCall(lead, method, params, ms) {
  if (typeof fetch !== "function") return null;
  try {
    const res = await fetch(lead.url, { method: "POST", signal: AbortSignal.timeout(ms), body: JSON.stringify({ jsonrpc: "2.0", id: "hook-" + process.pid + "-" + Date.now() + "-" + method, method, params }),
      headers: { "content-type": "application/json", accept: "application/json", authorization: "Bearer " + lead.token, "mcp-protocol-version": "2025-06-18", "x-mission-shim": VERSION } });
    if (res.status !== 200) return null;
    const j = JSON.parse(await res.text());
    return j && !j.error && j.result ? j.result : null;
  } catch { return null; }
}
/** Read this host's own checkout and records with the same rules as home. */
const pageIds = (${doerLineParser.toString()})(${JSON.stringify(ORDINALS)}).pageIds;
const readPage = ${readPage.toString()};
const { runningHand } = (${handReader.toString()})(${placedDoer.toString()}, ${bornLead.toString()});
function workerHere(mission, cwd) {
  const at = mission.indexOf("/"), p = mission.slice(0, at), s = mission.slice(at + 1);
  const ids = pageIds(readPage({ hd: cwd || "", s }, readFileSync, require("node:path").posix));
  const root = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "agents");
  let dirs = [];
  try { dirs = readdirSync(root); } catch { return false; }
  for (const d of dirs) {
    if (d.startsWith(".")) continue;
    let names = [];
    try { names = readdirSync(join(root, d)); } catch { continue; }
    for (const n of names) {
      if (n.startsWith(".") || !n.endsWith(".json")) continue;
      try {
        const text = readFileSync(join(root, d, n), "utf8");
        if (runningHand(JSON.parse(text), p, s, ids)) return true;
      } catch { /* a record that does not read is no worker */ }
    }
  }
  return false;
}
/** What home needs of the text of a turn, as home reads it of a lead there (server/core/hooks.ts turnFacts): no word of it
 *  goes out but the time in the header of a road of this mission that is there whole. */
function factsIn(msg, key) {
  msg = msg.replace(${HIDDEN_PREFIX}, "");
  const lines = msg.split("\n"), full = lines.filter((x) => x.trim() !== "");
  const w = /^\W*WAITING:\s*(human|jobs|workers)/i.exec((full[full.length - 1] || "").trim());
  const facts = { end: w ? w[1] : null, road: key.endsWith("/reporter") && msg.includes("· road ·"), board: msg.includes("· board ·"), worker: false };
  let open = "";
  for (const line of lines) {
    const head = /^(.*) · road · (\d\d-\d\d \d\d:\d\d) UTC\W*$/.exec(line), name = (head ? head[1] : "").replace(/^[^\p{L}\p{N}]+/u, "");
    if (head) open = name === key || name.endsWith(" (" + key + ")") ? head[2] : "";
    if (open === "") continue;
    facts.road = true;
    if (/^\W*◎/.test(line)) { facts.shown = open; open = ""; }
  }
  if (w && full.length === 1) facts.alone = true;
  return facts;
}
async function hookStop() {
  const lead = hookLead();
  if (!lead) return "";
  const h = JSON.parse(typeof Bun !== "undefined" ? await Bun.stdin.text() : readFileSync(0, "utf8"));
  // a helper inside the session: as home's hook
  if (!h || h.agent_id) return "";
  const facts = factsIn(String(h.last_assistant_message || ""), lead.mission);
  // home keeps the road this chat showed last, by the time in its header, for this session (server/core/hooks.ts keepShown)
  if (typeof h.session_id === "string" && /^[\w.-]{1,80}$/.test(h.session_id)) facts.session = h.session_id;
  // sent back once already: not held again, but the road it shows counts as shown
  if (h.stop_hook_active) { if (facts.shown) await homeCall(lead, "mission/hold", { ...facts, again: true }, HOOK_MS); return ""; }
  // jobs or workers: the hold is off whatever runs; else a doer or worker that runs here ends it
  if (facts.end === null || facts.end.toLowerCase() === "human") facts.worker = workerHere(lead.mission, lead.cwd);
  // no end line: no road nudge, and a worker here ends the hold: nothing to ask home, and no road to keep there
  if (facts.end === null && facts.worker && !facts.shown) return "";
  const r = await homeCall(lead, "mission/hold", facts, HOOK_MS);
  return r && typeof r.reason === "string" && r.reason !== "" ? JSON.stringify({ decision: "block", reason: r.reason }) : "";
}
async function hookStart() {
  const lead = hookLead();
  if (!lead) return "";
  const k = lead.mission;
  if (k.endsWith("/reporter")) return "";
  const read = async (name) => {
    const r = await homeCall(lead, "tools/call", { name, arguments: { mission: k } }, HOOK_READ_MS), x = r && r._meta && r._meta.mission;
    return x && typeof x.out === "string" ? { code: typeof x.exit === "number" ? x.exit : 1, out: x.out } : { code: 1, out: "" };
  };
  const [ledger, road, rules] = await Promise.all([read("ledger"), read("road"), read("rules")]);
  // the memory of the mission (memory-build), as home's hook shows it; a home without the flag: none
  const mr = await homeCall(lead, "tools/call", { name: "road", arguments: { mission: k, memory: true } }, HOOK_READ_MS), mx = mr && mr._meta && mr._meta.mission;
  const mo = mx && typeof mx.out === "string" && mx.exit === 0 ? mx.out.replace(/\n+$/, "") : "";
  const po = await read("pin"), pinned = po.code === 0 ? po.out.replace(/\n+$/, "") : "", pins = /^Pins of \S+: \d/.test(pinned) ? pinned + "\n\n" : "";
  const memory = mo.startsWith("Memory of ") && !/^Memory of \S+: none yet/.test(mo) ? mo + "\n\n" : "";
  if (ledger.code !== 0) return "";
  const cut = (t) => t.replace(/\n+$/, "");
  // word for word as home's hook (server/core/hooks.ts sessionStartHook)
  return "Your context was just compacted. The ledger is the source of truth for open work and the road, not the summary.\n" + (road.code === 0 ? cut(road.out) : "") + "\n\n" + pins + memory + cut(ledger.out)
    + "\nBefore you act on a stream, run: mission ledger " + k + " --verify\nYour next report to the human starts with: mission road " + k + "\n"
    + "\nOnly a registered Mission doer builds, validates and fixes. If dispatch fails, record the blocker and ask for access. Never take over or use session subagents.\n\nYour mission rules (the summary can drop them):\n" + cut(rules.out) + "\n";
}
/** Does this session work for a mission here with no lead's token: a doer or a reviewer, by the record its Paseo keeps of it, as
 *  home reads one (server/core/hooks.ts crewAgent). Mission's own daemon here keeps its records in a folder of its own. */
function crewHere() {
  const id = process.env.PASEO_AGENT_ID || "";
  if (!/^[A-Za-z0-9-]{1,80}$/.test(id)) return false;
  for (const home of paseoHomes()) {
    let dirs = [];
    try { dirs = readdirSync(join(home, "agents")); } catch { continue; }
    for (const d of dirs) {
      try {
        const r = JSON.parse(readFileSync(join(home, "agents", d, id + ".json"), "utf8")), tag = r.metadata && r.metadata.mission, l = r.labels || {}, born = tag && typeof tag.key === "string";
        const key = born ? tag.key : (l.project || "") + "/" + (l.mission || ""), role = born ? tag.role || "lead" : l.role;
        if (/^[^/]+\/[^/]+$/.test(key) && !key.endsWith("/reporter") && ["lead", "doer", "reviewer"].includes(role)) return true;
      } catch { /* not in this folder, or it does not read */ }
    }
  }
  return false;
}
/** The guard, home's own functions: no lead made by hand, for any session; no keys to a terminal, for a lead; no agent started past
 *  Mission and no whole chat read, for one that works for a mission. It asks home nothing. */
function hookGuard() {
  const input = readFileSync(0, "utf8"), g = ${guardText()}, said = g.guardHook(input);
  if (said !== "") return said;
  const keys = g.keysAsked(input), chat = g.activityAsked(input), door = g.doorAsked(input);
  if (!keys && !chat && !door) return "";
  const lead = hookLead(), crew = (chat || door) && ((lead !== null && !lead.mission.endsWith("/reporter")) || crewHere());
  return keys && lead ? g.keysDeny() : chat && (lead || crew) ? g.activityDeny() : door && crew ? g.doorDeny() : "";
}
async function hookMain(argv) {
  let out = "";
  try { out = argv[0] === "guard" ? hookGuard() : argv[0] === "stop" ? await hookStop() : argv[0] === "session-start" ? await hookStart() : ""; } catch { out = ""; }
  if (out !== "") await new Promise((ok) => { process.stdout.write(out, () => ok()); });
}

// Child-only stdio. Discovery can precede the first running record. On every
// call re-read that record and the parent binding, just like the shell.
async function childMcp() {
  const role = process.env.MISSION_TOOL_ROLE, id = process.env.PASEO_AGENT_ID;
  if (!id || !/^[A-Za-z0-9-]{1,80}$/.test(id) || (role !== "reviewer" && role !== "doer")) stop("expected a Mission child id and role", 1);
  const tools = ${JSON.stringify(HTTP_TOOLS.map(listedTool))}
    .filter(t => (${JSON.stringify(CHILD_TOOLS)})[role].includes(t.name) || t.name === "ledger");
  const lines = require("node:readline").createInterface({ input: process.stdin });
  for await (const line of lines) {
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (!m || m.id === undefined) continue;
    const answer = data => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...data }) + "\n");
    if (m.method === "initialize") { answer({ result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "mission", version: DOER_VERSION } } }); continue; }
    if (m.method === "ping") { answer({ result: {} }); continue; }
    if (m.method === "tools/list") { answer({ result: { tools } }); continue; }
    if (m.method !== "tools/call" || !tools.some(t => t.name === m.params?.name)) { answer({ error: { code: -32602, message: "no such Mission tool for this role" } }); continue; }
    try {
      const child = leadOf(false);
      if (!child || child.doer !== id || child.role !== role || process.env.MISSION_IN_CHECK === "1") stop("not a running " + role + " of this lead", 1);
      const r = await post(child.lead.url, { "content-type": "application/json", accept: "application/json", authorization: "Bearer " + child.lead.token,
        "mcp-protocol-version": "2025-06-18", "x-mission-shim": DOER_VERSION, "x-mission-doer": id, "x-mission-role": role },
        JSON.stringify({ jsonrpc: "2.0", id: "child-" + id + "-" + process.pid + "-" + m.id, method: m.method, params: m.params }), 900000);
      if (r.status !== 200) stop("home answered " + r.status, 1);
      const response = JSON.parse(r.text);
      answer(response.error ? { error: response.error } : { result: response.result });
    } catch (e) { answer({ result: { isError: true, content: [{ type: "text", text: "mission: " + (e instanceof Stop ? e.message : "no answer from home, check the road before retrying") }] } }); }
  }
}

if (process.env.MISSION_SHIM_AS === "hook") hookMain(process.argv.slice(2)).then(() => process.exit(0), () => process.exit(0));
else (process.argv[2] === "mcp" ? childMcp() : main(process.argv.slice(2))).then(
  (code) => { process.exitCode = code; },
  (e) => { process.stderr.write("mission: " + (e instanceof Stop ? e.message : String(e)) + "\n"); process.exitCode = e instanceof Stop ? e.code : 1; },
);
`;
