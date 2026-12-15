// The mission command on other hosts (docs/research/hosts-shim.md, the human's yes 12-15): a file that a lead on
// another host runs as `mission`, and the lead's token beside it. Both go to that host over ssh when mission start
// --host makes the lead, the token on ssh's stdin, never in a command line there or here (other users see those). The
// shim sends the lead commands to the mission tools at home (server/lead-mcp.ts) through the tunnel. Retire takes the
// token back first, then removes the file, best effort (a file left behind gets 401, and the shim removes it).
import { spawnSync } from "node:child_process";

/** Where the shim lives on the host (the checks of server/remote-check.ts put it first on their PATH). */
export const SHIM_BIN = "$HOME/.local/share/mission/bin";
/** The same, as a lead reads it. */
export const SHIM_PATH = "~/.local/share/mission/bin/mission";
/** The tokens of the leads on that host: one file a lead, by its agent id, 0600 in a 0700 folder. */
const LEADS_DIR = '"${XDG_STATE_HOME:-$HOME/.local/state}/mission/leads"';
/** An agent id as Mission makes it (a UUID): the only word of a script here that comes from outside it. */
const ID = /^[A-Za-z0-9-]{1,80}$/;

/** Runs a script on a host by ssh: its text, the stdin it gets; the exit code and what it said. */
export type SshRun = (dest: string, script: string, input: string) => { code: number | null; out: string };

/** ssh as the tunnel runs it (server/lead-tunnel.ts): no prompt, no shared connection, a short wait for a host that is down. */
export const sshRun: SshRun = (dest, script, input) => {
  const r = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "LogLevel=ERROR", "--", dest, script], { input, encoding: "utf8", timeout: 30_000 });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? String(r.error) : ""}`.trim() };
};

/** Puts the shim and this lead's token file on the host. The first line of stdin is the token file; the rest, the shim.
 *  Throws an Error that says what failed. */
export function installShim(ssh: SshRun, dest: string, lead: { agentId: string; url: string; token: string; mission: string; cwd: string }): void {
  if (!ID.test(lead.agentId)) throw new Error(`not an agent id: ${lead.agentId}`);
  const script = [
    "umask 077",
    `d=${LEADS_DIR}; b="${SHIM_BIN}"`,
    'mkdir -p "$d" "$b" && chmod 700 "$d" || exit 1',
    "IFS= read -r t || exit 1",
    `printf '%s\\n' "$t" > "$d/.${lead.agentId}.tmp" && mv -f "$d/.${lead.agentId}.tmp" "$d/${lead.agentId}.json" || exit 1`,
    'cat > "$b/.mission.tmp" && chmod 755 "$b/.mission.tmp" && mv -f "$b/.mission.tmp" "$b/mission" || exit 1',
    "echo mission-shim-ok",
  ].join("\n");
  const file = JSON.stringify({ url: lead.url, token: lead.token, mission: lead.mission, cwd: lead.cwd });
  const r = ssh(dest, script, `${file}\n${SHIM}`);
  if (r.code !== 0 || !r.out.includes("mission-shim-ok")) throw new Error(`ssh ${dest}: ${r.out || `exit ${r.code}`}`);
}

/** Removes the token files of these leads from the host; false when the host did not answer (the shim then removes a
 *  file when home answers 401). */
export function removeLeadFiles(ssh: SshRun, dest: string, agentIds: string[]): boolean {
  const ids = agentIds.filter((x) => ID.test(x));
  if (ids.length === 0) return true;
  const script = `d=${LEADS_DIR}; rm -f ${ids.map((x) => `"$d/${x}.json"`).join(" ")} && echo mission-shim-ok`;
  const r = ssh(dest, script, "");
  return r.code === 0 && r.out.includes("mission-shim-ok");
}

/** The shim: sh starts it with bun or node (line 2), which read line 2 as a string and a comment. */
export const SHIM = String.raw`#!/bin/sh
':' //; r=$(command -v bun || command -v node) || { echo "mission: this host needs bun or node on PATH for the mission command" >&2; exit 127; }; exec "$r" "$0" "$@"
// The mission command on another host (mission/hosts, docs/research/hosts-shim.md): the lead commands of a lead that
// runs here, sent to the mission tools at home through the tunnel, with that lead's token; home keeps the one ledger.
// Line 2 runs this file with bun or node; for them it is a string and a comment. No dependencies: node 18 or bun.
"use strict";
const { readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

const VERSION = "1";
const READS = ["road", "who", "rules"];
const WRITES = ["leg", "open", "log", "close", "note", "claim", "free", "send"];
class Stop extends Error { constructor(msg, code) { super(msg); this.code = code; } }
const stop = (msg, code) => { throw new Stop(msg, code); };

/** The tool's arguments for these words, as cmds/mcp.ts mcp.argv makes the words from them. */
function parse(argv) {
  const [cmd = "", ...rest] = argv;
  const takes = { leg: ["--after", "--under", "--waits"], open: ["--check", "--leg", "--baseline-ok"] }[cmd] || [];
  const bools = { road: ["--all"], free: ["--all"], send: ["--ask"] }[cmd] || [];
  const f = {}, p = [];
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    if (takes.includes(w)) { if (i + 1 >= rest.length) stop(w + " needs a value", 2); f[w] = rest[++i]; }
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
    case "send": n(2, 2, "<project>/<slug> \"<text>\" [--ask]"); return { mission: p[0], text: p[1], ...(f["--ask"] ? { ask: true } : {}) };
    default: return stop((cmd === "" ? "a command" : cmd) + " runs at home only. On this host: " + READS.concat(WRITES).join(", "), 1);
  }
}

/** The lead this call is for: by its id (MISSION_LEAD_ID in a check, PASEO_AGENT_ID in its own shell), else the one whose
 *  worktree holds this folder (reads only: a shell with no lead's id is not that lead). */
function leadOf() {
  const dir = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "mission", "leads");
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
  if (at.length > 1) stop("more than one lead works in this folder: set MISSION_LEAD_ID to the lead's id", 1);
  if (at.length === 0) stop("no lead of this host works here. The mission command on this host is for a lead started from home (mission start <project>/<slug> --host <name>), in its worktree", 1);
  return { lead: at[0], byId: false };
}

async function main(argv) {
  const cmd = argv[0] || "";
  const args = parse(argv);
  const { lead, byId } = leadOf();
  if (WRITES.includes(cmd) && process.env.MISSION_IN_CHECK === "1") stop("a check only reads: " + cmd + " writes the ledger", 1);
  if (WRITES.includes(cmd) && !byId) stop(cmd + " writes the ledger: only the lead does (its MISSION_LEAD_ID or PASEO_AGENT_ID). From this shell: road, who and rules, or run it at home", 1);
  const body = JSON.stringify({ jsonrpc: "2.0", id: "shim-" + process.pid + "-" + Date.now(), method: "tools/call", params: { name: cmd, arguments: args } });
  const read = READS.includes(cmd), ms = read ? 60000 : 900000;
  let res;
  for (let tries = 0; ; tries++) {
    try {
      res = await fetch(lead.url, { method: "POST", body, signal: AbortSignal.timeout(ms), headers: { "content-type": "application/json", accept: "application/json", authorization: "Bearer " + lead.token, "mcp-protocol-version": "2025-06-18", "x-mission-shim": VERSION } });
      break;
    } catch (e) {
      const why = (e && e.cause && e.cause.code) || (e && e.name) || String(e);
      if (read && tries === 0) continue;
      const late = why === "TimeoutError" && !read;
      const msg = late ? "no answer from home within " + ms / 1000 + " s (" + cmd + " may have run: read the road before you run it again)" : "home not reached (" + why + ")";
      if (process.env.MISSION_NOT_RUN) { try { writeFileSync(process.env.MISSION_NOT_RUN, msg + "\n"); } catch { /* the check reads no mark */ } }
      return stop(msg + ", not run", 75);
    }
  }
  if (res.status === 401) {
    try { rmSync(lead.file, { force: true }); } catch { /* gone */ }
    return stop("this lead's token is taken back at home (the lead is retired): its file here is removed", 1);
  }
  const text = await res.text();
  if (res.status >= 500) {
    const msg = "home answered " + res.status;
    if (process.env.MISSION_NOT_RUN) { try { writeFileSync(process.env.MISSION_NOT_RUN, msg + "\n"); } catch { /* none */ } }
    return stop(msg + ", not run", 75);
  }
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
