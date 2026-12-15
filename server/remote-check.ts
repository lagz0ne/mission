// A check of a lead on another host runs there (docs/research/hosts.md, Checks, pick: a routed terminal): in a Paseo
// terminal on that host, in the lead's cwd, through Mission's daemon (server/daemon-port.ts hostLink). As `mission term`
// does (src/mission/term.ts), each line the check printed and then its exit code come with a mark of this run, so other
// output on the screen cannot pass for them. The evidence file is on that host too: its hash is taken there.
import type { Host, PaseoPort } from "../src/mission/types.ts";

const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;

/** The shell of the terminal: $1 the check, $2 its seconds, $3 the mark. As the home runs a check (cmds/host.ts check):
 *  timeout, both streams, no stdin; rc 124 = timeout. The shell stays (30 s at most) until the caller ends it, so the
 *  last line is read before the terminal goes. */
export const REMOTE_SCRIPT = [
  'o=$(mktemp) || exit 1',
  "trap 'rm -f \"$o\"' EXIT",
  'timeout "$2" bash -c "$1" >"$o" 2>&1 </dev/null; rc=$?',
  "while IFS= read -r l || [ -n \"$l\" ]; do printf '%s %s\\n' \"$3\" \"$l\"; done <\"$o\"",
  "ev=$(grep -a '^evidence: .' \"$o\" | tail -n 1 | cut -c11-)",
  'case "$ev" in "~"*) ev="$HOME${ev#"~"}";; esac',
  "if [ -n \"$ev\" ]; then printf '%s-sha %s\\n' \"$3\" \"$(sha256sum -- \"$ev\" 2>/dev/null | cut -d' ' -f1)\"; fi",
  "printf '%s-exit %s\\n' \"$3\" \"$rc\"",
  "sleep 30",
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
  // the whole line: a code cut between two pieces is not read short
  const exit = new RegExp(`(?:^|\\n)${mark}-exit \\d+\\n`);
  const late = AbortSignal.timeout((secs + 60) * 1000), seen = new AbortController();
  let screen = "", tail = "", ended = "";
  try {
    ended = await followTerminal.call(P, id, (piece) => {
      screen += piece;
      // only the end of the screen is looked at, so a long output costs no more each time
      tail = (tail + piece).slice(-(mark.length + 200));
      if (exit.test(tail.replace(ESCAPES, "").replace(/\r/g, ""))) seen.abort();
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
  if (rc === null && late.aborted) return { rc: 124, out: text || `no exit code from the terminal on the host within ${secs + 60} s`, sha };
  if (rc === null) return { rc: 127, out: `${text ? `${text}\n` : ""}the terminal on the host ended before the check did${ended && ended !== "stopped" ? `: ${ended}` : ""}`, sha };
  return { rc, out: text, sha };
}

/** A lead of this mission on another host: its agent id there and the host's serverId (the lead MCP's tokens file). */
export interface FarLead { agentId: string; serverId: string }
type Link = { port: Terminals; close: () => Promise<void> };

/** The host of every command: as the disk, but the checks of a mission whose lead is on another host run there, whoever
 *  asks (that lead, a lead here, the human verifying); the hash of their evidence is the one taken there. leadOf: that
 *  lead, or null; open: a way to that host (a new one for each check, closed after it). */
export function routedChecks(base: Host, leadOf: (mission: string) => Promise<FarLead | null>, open: (serverId: string) => Promise<Link>): Host {
  let farSha: string | null | undefined;
  return {
    ...base,
    checkOf: async (mission, dir, cmd, seconds) => {
      farSha = undefined;
      const lead = await leadOf(mission).catch(() => null);
      if (lead === null) return base.check(dir, cmd, seconds);
      farSha = null;
      let link: Link;
      try { link = await open(lead.serverId); } catch (e) { return { rc: 127, out: `the check runs on the lead's host, out of reach: ${e instanceof Error ? e.message : String(e)}` }; }
      try {
        const r = await runRemoteCheck(link.port, { agentId: lead.agentId, cmd, seconds });
        farSha = r.sha;
        return { rc: r.rc, out: r.out };
      } catch (e) { return { rc: 127, out: e instanceof Error ? e.message : String(e) }; }
      finally { await link.close(); }
    },
    // after a check on another host, its evidence is there: the hash from there, taken once; else the disk's
    sha256: (p) => {
      if (farSha === undefined) return base.sha256(p);
      const s = farSha;
      farSha = undefined;
      return s !== null && s !== "" ? s : null;
    },
  };
}
