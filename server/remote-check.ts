// A check of a lead on another host runs there (docs/research/hosts.md, Checks, pick: a routed terminal): in a Paseo
// terminal on that host, in the lead's cwd, through Mission's daemon (server/daemon-port.ts hostLink). As `mission term`
// does (src/mission/term.ts), each line the check printed and then its exit code come with a mark of this run, so other
// output on the screen cannot pass for them. The evidence file is on that host too: its hash is taken there, and the
// ledger names it <host>:<path>. A host that cannot be reached runs nothing: that is no result, neither ok nor fail.
// Trust: commands from a ledger here then run on that host, as that lead's checks. This machine can already start agents
// there through Paseo's host link (Settings > Hosts), so this adds no trust that was not there.
import { createHash } from "node:crypto";
import type { CheckRun, Host, PaseoPort } from "mission-core/types.ts";
import { SHIM_BIN } from "./lead-shim.ts";

const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;

/** The shell of the terminal: $1 the check, $2 its seconds, $3 the mark, $4 the lead's id. As the home runs a check
 *  (server/disk.ts check): timeout, both streams, no stdin; rc 124 = timeout. The check finds the mission command of this
 *  host first on its PATH (server/lead-shim.ts), for this lead (MISSION_LEAD_ID), reading only (MISSION_IN_CHECK); when
 *  that command could not reach home, it says so in the file MISSION_NOT_RUN, and the check did not run: no result.
 *  The shell stays (30 s at most) until the caller ends it, so the last line is read before the terminal goes. */
export const REMOTE_SCRIPT = [
  'o=$(mktemp) || exit 1',
  'n=$(mktemp) || exit 1',
  "trap 'rm -f \"$o\" \"$n\"' EXIT",
  `PATH="${SHIM_BIN}:$PATH" MISSION_LEAD_ID="$4" MISSION_IN_CHECK=1 MISSION_NOT_RUN="$n" timeout "$2" bash -c "$1" >"$o" 2>&1 </dev/null; rc=$?`,
  "while IFS= read -r l || [ -n \"$l\" ]; do printf '%s %s\\n' \"$3\" \"$l\"; done <\"$o\"",
  "ev=$(grep -a '^evidence: .' \"$o\" | tail -n 1 | cut -c11-)",
  'case "$ev" in "~"*) ev="$HOME${ev#"~"}";; /*) ;; ?*) ev="$PWD/$ev";; esac',
  "if [ -n \"$ev\" ]; then printf '%s-path %s\\n' \"$3\" \"$ev\"; printf '%s-sha %s\\n' \"$3\" \"$(sha256sum -- \"$ev\" 2>/dev/null | cut -d' ' -f1)\"; fi",
  "if [ -s \"$n\" ]; then printf '%s-notrun %s\\n' \"$3\" \"$(head -c 300 \"$n\" | tr '\\n' ' ')\"; fi",
  "printf '%s-exit %s\\n' \"$3\" \"$rc\"",
  "sleep 30",
].join("\n");

export type Terminals = Pick<PaseoPort, "agents" | "openTerminal" | "followTerminal" | "killTerminal">;

/** Runs one check in a terminal of the lead (agentId) on the host P reaches; host: its name, for the lines. As a check at
 *  home: the same timeout, rc 124 a timeout. notRun: the check did not run, or its end was not seen (no lead there, the
 *  terminal went first). */
export async function runRemoteCheck(P: Terminals, a: { agentId: string; cmd: string; seconds: string; host: string; graceMs?: number }): Promise<CheckRun> {
  const { openTerminal, followTerminal, killTerminal } = P;
  if (!openTerminal || !followTerminal || !killTerminal) return { rc: 127, out: "", notRun: `host ${a.host} has no terminals, not run` };
  const lead = (await P.agents("all")).find((x) => x.id === a.agentId);
  if (!lead?.workspaceId || !lead.cwd) return { rc: 127, out: "", notRun: `the lead ${a.agentId.slice(0, 7)} is not on host ${a.host}, not run` };
  const mark = `mission-check-${crypto.randomUUID().slice(0, 8)}`;
  const secs = Number(a.seconds) > 0 ? Number(a.seconds) : 90;
  const id = await openTerminal.call(P, { cwd: lead.cwd, workspaceId: lead.workspaceId, name: `check: ${a.cmd}`.slice(0, 60), command: "bash", args: ["-c", REMOTE_SCRIPT, "mission", a.cmd, String(secs), mark, a.agentId] });
  // the whole line: a code cut between two pieces is not read short
  const exit = new RegExp(`(?:^|\\n)${mark}-exit \\d+\\n`);
  const grace = a.graceMs ?? 60_000, late = AbortSignal.timeout(secs * 1000 + grace), seen = new AbortController();
  let screen = "", tail = "", ended = "";
  try {
    ended = await followTerminal.call(P, id, (piece) => {
      screen += piece;
      // only the end of the screen is looked at, so a long output costs no more each time
      tail = (tail + piece).slice(-(mark.length + 200));
      if (exit.test(tail.replace(ESCAPES, "").replace(/\r/g, ""))) seen.abort();
    }, AbortSignal.any([late, seen.signal]));
  } finally { await killTerminal.call(P, id).catch(() => undefined); }
  const out: string[] = [];
  let rc: number | null = null, sha: string | null = null, path = "", home = "";
  for (const l of screen.replace(ESCAPES, "").replace(/\r/g, "").split("\n")) {
    if (l.startsWith(`${mark} `)) out.push(l.slice(mark.length + 1));
    else if (l.startsWith(`${mark}-path `)) path = l.slice(mark.length + 6);
    else if (l.startsWith(`${mark}-sha `)) sha = l.slice(mark.length + 5).trim();
    else if (l.startsWith(`${mark}-exit `)) rc = Number(l.slice(mark.length + 6));
    else if (l.startsWith(`${mark}-notrun `)) home = l.slice(mark.length + 8).trim();
  }
  const text = out.join("\n").replace(/\n+$/, "");
  const evidence = path !== "" ? { evidence: { path: `${a.host}:${path}`, sha256: sha !== null && sha !== "" ? sha : null } } : {};
  // the check asked home and got no answer: what it read is not known, so no result
  if (rc !== null && home !== "") return { rc: 127, out: text, notRun: `host ${a.host}: the check's mission command did not reach home (${home}), not run` };
  if (rc !== null) return { rc, out: text, ...evidence };
  // no exit line in the check's time and a minute more: the far timeout would have said 124 itself, so the link stalled;
  // what the check did is not known (Fable 12-15)
  if (late.aborted) return { rc: 127, out: text, notRun: `host ${a.host}: no exit code from the terminal within ${secs + Math.round(grace / 1000)} s (the link stalled), not run` };
  return { rc: 127, out: text, notRun: `host ${a.host}: the terminal ended before the check did${ended && ended !== "stopped" ? ` (${ended})` : ""}, not run` };
}

/** not an answer of the far host's mission (its errors start "mission: "): the route closed, was cut or timed out, or the
 *  plugin behind it stopped. The client's words for that vary, so every other error counts as a cut. */
const cutRoute = (e: unknown): boolean => !(e instanceof Error ? e.message : String(e)).startsWith("mission: ");
/** close a route, waiting ms at most: a cut route may never answer its close */
const closeWithin = async (l: { close: () => Promise<void> }, ms: number): Promise<void> => {
  let t: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([l.close().catch(() => {}), new Promise<void>((r) => { t = setTimeout(() => r(), ms); })]).finally(() => clearTimeout(t));
};

type Link = { pluginCheck?: (plugin: string, request: unknown) => Promise<unknown>; port: Terminals; close: () => Promise<void> };

/** The host of every command, with checkOn: a check of a lead on another host, run there (ledger.checkRoute says when).
 *  open: a way to that host (a new one for each check, closed after it); one that fails or does not open in time is "host
 *  offline, not run". */
export function remoteChecks(base: Host, open: (serverId: string) => Promise<Link>, env: NodeJS.ProcessEnv = {},
  again: { ms: number; pauseMs: number; open?: (serverId: string) => Promise<Link> } = { ms: 90_000, pauseMs: 1000 }): Host {
  // a retry must not skip a host that a failed ask marked down a moment ago (server/host-start.ts linkWithin)
  const reopen = again.open ?? open;
  return {
    ...base,
    checkOn: async (far, cmd, seconds) => {
      // undefined: no answer in time, or the host no longer holds the call (it restarted): the check may have run
      const askAgain = async (serverId: string, ask: (l: Link) => Promise<unknown>): Promise<unknown> => {
        // a fresh route that answers with B's own error (not a cut) gives that error: asking again cannot change it
        const until = Date.now() + again.ms;
        const left = <T>(p: Promise<T>) => {
          let t: ReturnType<typeof setTimeout> | undefined;
          return Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Error("out of time")), Math.max(0, until - Date.now())); })])
            .finally(() => clearTimeout(t));
        };
        while (Date.now() < until) {
          await new Promise((r) => setTimeout(r, again.pauseMs));
          let l: Link;
          const opening = reopen(serverId);
          try { l = await left(opening); }
          catch { opening.then((late) => late.close().catch(() => {}), () => {}); continue; } // a route that opens too late is closed
          try { if (l.pluginCheck) return await left(ask(l)); }
          catch (e) { if (String(e).includes("no pending check")) return undefined; if (!cutRoute(e)) throw e; }
          finally { await closeWithin(l, 2000); }
        }
        return undefined;
      };
      const name = far.name || far.serverId.slice(0, 12);
      let link: Link;
      try { link = await open(far.serverId); } catch { return { rc: 127, out: "", notRun: `host ${name} offline, not run` }; }
      try {
        const { MISSION_CHECK_ID: id, MISSION_CHECK_PLUGIN: plugin } = env;
        if (id && plugin) {
          if (far.agentId !== env.PASEO_AGENT_ID || far.serverId !== env.MISSION_FAR_HOST || !link.pluginCheck) {
            return { rc: 127, out: "", notRun: "mission: no matching host for the linked check" };
          }
          const { checks } = await import("./mission-link.ts");
          const sha = createHash("sha256").update(cmd).digest("hex");
          const request = { agent: far.agentId, id, seconds, sha };
          let answer: unknown;
          try { answer = await link.pluginCheck(plugin, request); }
          catch (first) {
            // b-cut: the route was cut during the check. The host keeps the check's one run by this id: ask again on a
            // new route (inside the host's hold of the call), and say "may have run" when no route comes back.
            if (String(first).includes("no pending check") || !cutRoute(first)) throw first;
            answer = await askAgain(far.serverId, (l) => l.pluginCheck!(plugin, request));
            if (answer === undefined) return { rc: 127, out: "", notRun: `host ${name}: the route was cut during the check; it may have run` };
          }
          const result = checks.output.parse(answer);
          if (result.evidence) result.evidence.path = name + ":" + result.evidence.path;
          return result;
        }
        return await runRemoteCheck(link.port, { agentId: far.agentId, cmd, seconds, host: name });
      }
      catch (e) { return { rc: 127, out: "", notRun: `host ${name}: ${e instanceof Error ? e.message : String(e)}, not run` }; }
      // a route cut during the check may never answer its close: wait 5 s at most
      finally { await closeWithin(link, 5000); }
    },
  };
}
