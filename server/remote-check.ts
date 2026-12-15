// A check of a lead on another host runs there (docs/research/hosts.md, Checks, pick: a routed terminal): in a Paseo
// terminal on that host, in the lead's cwd, through Mission's daemon (server/daemon-port.ts hostLink). As `mission term`
// does (src/mission/term.ts), each line the check printed and then its exit code come with a mark of this run, so other
// output on the screen cannot pass for them. The evidence file is on that host too: its hash is taken there.
import type { Host, PaseoPort } from "../src/mission/types.ts";

const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;

/** The shell of the terminal: $1 the check, $2 its seconds, $3 the mark. As the home runs a check (cmds/host.ts check):
 *  timeout, both streams, no stdin; rc 124 = timeout. The shell stays (10 min at most) until the caller ends it. */
export const REMOTE_SCRIPT = [
  'o=$(mktemp) || exit 1',
  'timeout "$2" bash -c "$1" >"$o" 2>&1 </dev/null; rc=$?',
  "while IFS= read -r l || [ -n \"$l\" ]; do printf '%s %s\\n' \"$3\" \"$l\"; done <\"$o\"",
  "ev=$(grep '^evidence: .' \"$o\" | tail -n 1 | cut -c11-); rm -f \"$o\"",
  'case "$ev" in "~"*) ev="$HOME${ev#"~"}";; esac',
  "if [ -n \"$ev\" ]; then printf '%s-sha %s\\n' \"$3\" \"$(sha256sum -- \"$ev\" 2>/dev/null | cut -d' ' -f1)\"; fi",
  "printf '%s-exit %s\\n' \"$3\" \"$rc\"",
  "sleep 600",
].join("\n");

export type Terminals = Pick<PaseoPort, "agents" | "openTerminal" | "followTerminal" | "killTerminal">;

/** Runs one check in a terminal of the lead (agentId) on the host P reaches. sha: the evidence file's hash there; null
 *  when the check named none, "" when it is not there. */
export async function runRemoteCheck(P: Terminals, a: { agentId: string; cmd: string; seconds: string }): Promise<{ rc: number; out: string; sha: string | null }> {
  const { openTerminal, followTerminal, killTerminal } = P;
  if (!openTerminal || !followTerminal || !killTerminal) return { rc: 127, out: "the way to that host has no terminals", sha: null };
  const lead = (await P.agents("all")).find((x) => x.id === a.agentId);
  if (!lead?.workspaceId || !lead.cwd) return { rc: 127, out: `the lead ${a.agentId.slice(0, 7)} is not on its host (no agent or no workspace there)`, sha: null };
  const mark = `mission-check-${crypto.randomUUID().slice(0, 8)}`;
  const secs = Number(a.seconds) > 0 ? Number(a.seconds) : 90;
  const id = await openTerminal.call(P, { cwd: lead.cwd, workspaceId: lead.workspaceId, name: `check: ${a.cmd}`.slice(0, 60), command: "bash", args: ["-c", REMOTE_SCRIPT, "mission", a.cmd, String(secs), mark] });
  const exit = new RegExp(`^${mark}-exit (\\d+)$`, "m");
  const late = AbortSignal.timeout((secs + 60) * 1000), seen = new AbortController();
  let screen = "";
  try {
    await followTerminal.call(P, id, (piece) => {
      screen += piece;
      if (exit.test(screen.replace(ESCAPES, "").replace(/\r/g, ""))) seen.abort();
    }, AbortSignal.any([late, seen.signal]));
  } finally { await killTerminal.call(P, id).catch(() => undefined); }
  const lines = screen.replace(ESCAPES, "").replace(/\r/g, "").split("\n");
  const out: string[] = [];
  let rc: number | null = null, sha: string | null = null;
  for (const l of lines) {
    if (l.startsWith(`${mark} `)) out.push(l.slice(mark.length + 1));
    else if (l.startsWith(`${mark}-sha `)) sha = l.slice(mark.length + 5).trim();
    else if (l.startsWith(`${mark}-exit `)) rc = Number(l.slice(mark.length + 6));
  }
  const text = out.join("\n").replace(/\n+$/, "");
  if (rc === null) return { rc: 124, out: text || `no exit code from the terminal on the host within ${secs + 60} s`, sha };
  return { rc, out: text, sha };
}

/** The host of a command a lead on another host gave: as the disk, but its checks run on that host, and the hash of the
 *  evidence is the one taken there. open: a way to that host (a new one for each check; closed after it). */
export function remoteCheckHost(base: Host, open: () => Promise<{ port: Terminals; close: () => Promise<void> }>, agentId: string): Host {
  let lastSha: string | null = null;
  return {
    ...base,
    check: async (_dir, cmd, seconds) => {
      lastSha = null;
      let link: { port: Terminals; close: () => Promise<void> };
      try { link = await open(); } catch (e) { return { rc: 127, out: `the check runs on the lead's host, out of reach: ${e instanceof Error ? e.message : String(e)}` }; }
      try {
        const r = await runRemoteCheck(link.port, { agentId, cmd, seconds });
        lastSha = r.sha;
        return { rc: r.rc, out: r.out };
      } catch (e) { return { rc: 127, out: e instanceof Error ? e.message : String(e) }; }
      finally { await link.close(); }
    },
    // the evidence of the check that ran last is on the host: its hash from there, taken once
    sha256: () => { const s = lastSha; lastSha = null; return s !== null && s !== "" ? s : null; },
  };
}
