// The mission command on other hosts (docs/research/hosts-shim.md, the human's yes 12-15): a lead on another host runs
// `mission` there, and its token is beside it. Both go to that host over ssh when mission start --host makes the lead,
// the token on ssh's stdin, never in a command line there or here (other users see those). The command sends the lead
// commands to the mission tools at home (server/lead-mcp.ts) through the tunnel. Retire takes the token back first, then
// removes the file, best effort (a file left behind gets home's 401, and the command removes it).
import { spawnSync } from "node:child_process";

import type { TermRun } from "./term-run.ts";

/** Where the command lives on the host (the checks of server/remote-check.ts put it first on their PATH). */
export const SHIM_BIN = "$HOME/.local/share/mission/bin";
/** The same, as a lead reads it. */
export const SHIM_PATH = "~/.local/share/mission/bin/mission";
/** The tokens of the leads on that host: one file a lead, by its agent id, 0600 in a 0700 folder. A fixed folder: an ssh
 *  session and an agent there may see other XDG words. */
const LEADS_DIR = "$HOME/.local/state/mission/leads";
/** The tokens of the senders on that host (mission sender): one file a sender, by its name, as the leads'. */
const SENDERS_DIR = "$HOME/.local/state/mission/senders";
/** An agent id as Mission makes it (a UUID): the only word of a script here that comes from outside it. */
const ID = /^[A-Za-z0-9-]{1,80}$/;
/** The end of the launcher in the install script (a heredoc). */
const EOF = "MISSION_SHIM_EOF";

/** Runs a command on a host by ssh (the host's login shell reads it): the command, the stdin it gets; the exit code and
 *  what it said. */
export type SshRun = (dest: string, command: string, input: string) => { code: number | null; out: string };

/** ssh as the tunnel runs it (server/lead-tunnel.ts): no prompt, no shared connection, a short wait for a host that is down. */
export const sshRun: SshRun = (dest, command, input) => {
  const r = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "LogLevel=ERROR", "--", dest, command], { input, encoding: "utf8", timeout: 15_000 });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? String(r.error) : ""}`.trim() };
};

/** A script for sh, whatever the login shell of the host is (fish, csh). */
const viaSh = (script: string): string => `sh -c '${script.replace(/'/g, "'\\''")}'`;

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
    'cat > "$b/.mission.cjs.$$.tmp" && mv -f "$b/.mission.cjs.$$.tmp" "$b/mission.cjs" || exit 1',
    `cat > "$b/.mission.$$.tmp" <<'${EOF}'`,
    LAUNCHER,
    EOF,
    'chmod 755 "$b/.mission.$$.tmp" && mv -f "$b/.mission.$$.tmp" "$b/mission" || exit 1',
    "echo mission-shim-ok",
  ].join("\n");
}

/** Puts the command and this lead's token file on the host. Throws an Error that says what failed. */
export function installShim(ssh: SshRun, dest: string, lead: { agentId: string; url: string; token: string; mission: string; cwd: string }): void {
  const file = JSON.stringify({ url: lead.url, token: lead.token, mission: lead.mission, cwd: lead.cwd });
  const r = ssh(dest, viaSh(installScript(lead.agentId)), `${file}\n${SHIM}`);
  if (r.code !== 0 || !r.out.includes("mission-shim-ok")) throw new Error(`ssh ${dest}: ${r.out || `exit ${r.code}`}`);
}

/** The same, through a terminal on the host (server/term-run.ts): for a host with no ssh. */
export async function installShimVia(term: TermRun, lead: { agentId: string; url: string; token: string; mission: string; cwd: string }): Promise<void> {
  const file = JSON.stringify({ url: lead.url, token: lead.token, mission: lead.mission, cwd: lead.cwd });
  const r = await term(installScript(lead.agentId), [], `${file}\n${SHIM}`);
  if (r.code !== 0 || !r.out.includes("mission-shim-ok")) throw new Error(`a terminal there: ${r.out || `exit ${r.code}`}`);
}

/** A sender's token file (mission sender): where the shim finds it, what it says. */
export interface SenderFile { name: string; url: string; token: string; to: string[] }
const senderJson = (s: SenderFile): string => JSON.stringify({ url: s.url, token: s.token, name: s.name, to: s.to });

/** Puts the command and a sender's token file on the host by ssh (the token on stdin). Throws an Error that says what
 *  failed. */
export function installSender(ssh: SshRun, dest: string, s: SenderFile): void {
  const r = ssh(dest, viaSh(installScript(s.name, "senders")), `${senderJson(s)}\n${SHIM}`);
  if (r.code !== 0 || !r.out.includes("mission-shim-ok")) throw new Error(`ssh ${dest}: ${r.out || `exit ${r.code}`}`);
}

/** The same, through a terminal on the host (server/term-run.ts). */
export async function installSenderVia(term: TermRun, s: SenderFile): Promise<void> {
  const r = await term(installScript(s.name, "senders"), [], `${senderJson(s)}\n${SHIM}`);
  if (r.code !== 0 || !r.out.includes("mission-shim-ok")) throw new Error(`a terminal there: ${r.out || `exit ${r.code}`}`);
}

/** The script that removes a sender's token file. */
export function removeSenderScript(name: string): string {
  if (!ID.test(name)) throw new Error(`not a sender name: ${name}`);
  return `rm -f "${SENDERS_DIR}/${name}.json" && echo mission-shim-ok`;
}

/** Removes a sender's token file from the host by ssh; false when the host did not answer. */
export function removeSenderFile(ssh: SshRun, dest: string, name: string): boolean {
  const r = ssh(dest, viaSh(removeSenderScript(name)), "");
  return r.code === 0 && r.out.includes("mission-shim-ok");
}

/** The same, through a terminal on the host. */
export async function removeSenderFileVia(term: TermRun, name: string): Promise<boolean> {
  const r = await term(removeSenderScript(name), [], "");
  return r.code === 0 && r.out.includes("mission-shim-ok");
}

/** removeLeadFiles through a terminal on the host. */
export async function removeLeadFilesVia(term: TermRun, agentIds: string[]): Promise<boolean> {
  const ids = agentIds.filter((x) => ID.test(x));
  if (ids.length === 0) return true;
  const r = await term(`d="${LEADS_DIR}"; rm -f ${ids.map((x) => `"$d/${x}.json"`).join(" ")} && echo mission-shim-ok`, [], "");
  return r.code === 0 && r.out.includes("mission-shim-ok");
}

/** Removes the token files of these leads from the host; false when the host did not answer (the command there removes
 *  a file when home answers 401). */
export function removeLeadFiles(ssh: SshRun, dest: string, agentIds: string[]): boolean {
  const ids = agentIds.filter((x) => ID.test(x));
  if (ids.length === 0) return true;
  const script = `d="${LEADS_DIR}"; rm -f ${ids.map((x) => `"$d/${x}.json"`).join(" ")} && echo mission-shim-ok`;
  const r = ssh(dest, viaSh(script), "");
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

/** The command's code, `mission.cjs` beside the launcher. */
export const SHIM = String.raw`// The mission command on another host (mission/hosts, docs/research/hosts-shim.md): the lead commands of a lead that
// runs here, sent to the mission tools at home through the tunnel, with that lead's token; home keeps the one ledger.
// CommonJS (.cjs), so node runs it so under any package.json; no dependencies: node 18 or bun (the sh launcher beside it).
"use strict";
const { readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

const VERSION = "1";
/** How long a read waits for home, each of its two tries: well inside a check's time, so a home that hangs is "not run". */
const READ_MS = Number(process.env.MISSION_SHIM_READ_MS) || 10000;
const READS = ["road", "who", "rules"];
const WRITES = ["leg", "open", "log", "close", "note", "claim", "free", "send", "term", "terms"];
class Stop extends Error { constructor(msg, code) { super(msg); this.code = code; } }
const stop = (msg, code) => { throw new Stop(msg, code); };
/** No answer from home: 75, and the mark a check reads (server/remote-check.ts), so the check is "not run". */
const notRun = (msg) => {
  if (process.env.MISSION_NOT_RUN) { try { writeFileSync(process.env.MISSION_NOT_RUN, msg + "\n"); } catch { /* the check reads no mark */ } }
  return stop(msg + ", not run", 75);
};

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
  const takes = { leg: ["--after", "--under", "--waits"], open: ["--check", "--leg", "--baseline-ok"], term: ["--name", "--wait"] }[cmd] || [];
  const bools = { road: ["--all"], free: ["--all"], send: ["--ask"] }[cmd] || [];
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
    case "road": n(1, 1, "<project>/<slug> [--all]"); return { mission: p[0], ...(f["--all"] ? { all: true } : {}) };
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
    case "claim": n(2, Infinity, "<project>/<slug> <file or folder>..."); return { mission: p[0], paths: p.slice(1) };
    case "free":
      if (f["--all"]) { n(1, 1, "<project>/<slug> --all"); return { mission: p[0], all: true }; }
      n(2, Infinity, "<project>/<slug> <file or folder>... | --all"); return { mission: p[0], paths: p.slice(1) };
    case "who": return p.length > 0 ? { paths: p } : {};
    case "rules": n(1, 1, "<project>/<slug>"); return { mission: p[0] };
    // a terminal on this host for the human (home opens it in the lead's workspace here, through Paseo's link)
    case "term": {
      n(1, Infinity, "[--name \"<title>\"] [--wait <minutes>] -- <command> [<arg>...]");
      const a = { command: p };
      if (f["--name"]) a.name = f["--name"];
      if (f["--wait"]) a.wait = f["--wait"];
      return a;
    }
    case "send": n(2, 2, "<project>/<slug> \"<text>\" [--ask]"); return { mission: p[0], text: p[1], ...(f["--ask"] ? { ask: true } : {}) };
    default: return stop((cmd === "" ? "a command" : cmd) + " runs at home only. On this host: " + READS.concat(WRITES).join(", "), 1);
  }
}

/** The lead this call is for: by its id (MISSION_LEAD_ID in a check, PASEO_AGENT_ID in its own shell), else the one whose
 *  worktree holds this folder (reads only: a shell with no lead's id is not that lead). */
function leadOf(soft) {
  // a fixed folder, as the install over ssh writes it (an ssh session and the agent may see other XDG words)
  const dir = join(homedir(), ".local", "state", "mission", "leads");
  const read = (name) => {
    try {
      const v = JSON.parse(readFileSync(join(dir, name), "utf8"));
      return v && typeof v.url === "string" && typeof v.token === "string" ? { ...v, file: join(dir, name) } : null;
    } catch { return null; }
  };
  const id = process.env.MISSION_LEAD_ID || process.env.PASEO_AGENT_ID || "";
  if (/^[A-Za-z0-9-]{1,80}$/.test(id)) { const l = read(id + ".json"); if (l) return { lead: l, byId: true }; }
  let here = process.cwd();
  try { here = realpathSync(here); } catch { /* as it is */ }
  let names = [];
  try { names = readdirSync(dir).filter((x) => x.endsWith(".json")); } catch { /* none */ }
  const at = names.map(read).filter((l) => l && typeof l.cwd === "string" && (here === l.cwd || here.startsWith(l.cwd.replace(/\/+$/, "") + "/")));
  // a file left by a retire while this host was down, beside the new lead's: the newest is the lead here now
  const age = (l) => { try { return statSync(l.file).mtimeMs; } catch { return 0; } };
  at.sort((a, b) => age(b) - age(a));
  if (at.length === 0) return soft ? null : stop("no lead of this host works here. The mission command on this host is for a lead started from home (mission start <project>/<slug> --host <name>), in its worktree", 1);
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
  const found = leadOf(true);
  if (found && found.byId) return found;
  if (cmd === "send") { const s = senderOf(); if (s) return { lead: s, byId: false, sender: true }; }
  if (found) return found;
  if (cmd !== "send" && (process.env.MISSION_SENDER || senderNames().length > 0)) stop("this host has only a sender token: it sends, nothing else (mission send <project>/<slug> \"<text>\")", 1);
  return leadOf(false);
}

async function main(argv) {
  const cmd = argv[0] || "";
  const args = parse(argv);
  const { lead, byId, sender } = callerOf(cmd);
  if (WRITES.includes(cmd) && process.env.MISSION_IN_CHECK === "1") stop("a check only reads: " + cmd + " writes the ledger", 1);
  if (WRITES.includes(cmd) && !byId && !sender) stop(cmd + " writes the ledger: only the lead does (its MISSION_LEAD_ID or PASEO_AGENT_ID). From this shell: road, who and rules, or run it at home", 1);
  const body = JSON.stringify({ jsonrpc: "2.0", id: "shim-" + process.pid + "-" + Date.now(), method: "tools/call", params: { name: cmd, arguments: args } });
  if (typeof fetch !== "function") stop("this host's node has no fetch: the mission command needs node 18 or later, or bun", 127);
  const read = READS.includes(cmd), ms = read ? READ_MS : 900000;
  let res;
  for (let tries = 0; ; tries++) {
    try {
      res = await fetch(lead.url, { method: "POST", body, signal: AbortSignal.timeout(ms), headers: { "content-type": "application/json", accept: "application/json", authorization: "Bearer " + lead.token, "mcp-protocol-version": "2025-06-18", "x-mission-shim": VERSION } });
      break;
    } catch (e) {
      const why = (e && e.cause && e.cause.code) || (e && e.name) || String(e);
      if (read && tries === 0) continue;
      const late = why === "TimeoutError" && !read;
      return notRun(late ? "no answer from home within " + ms / 1000 + " s (" + cmd + " may have run: read the road before you run it again)" : "home not reached (" + why + ")");
    }
  }
  const text = await res.text();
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

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e) => { process.stderr.write("mission: " + (e instanceof Stop ? e.message : String(e)) + "\n"); process.exitCode = e instanceof Stop ? e.code : 1; },
);
`;
