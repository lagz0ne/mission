// Which provider for doers only (config "doerOnly", such as Pi) Mission started a doer on, by what it wrote before it asked Paseo for the agent:
// the place of the doer (shared/crew.ts), or the request of a first doer (shared/first-doer.ts). So it holds from the agent's first
// breath, before the ledger has the line of its start. The guard of such a provider opens for nobody else (server/pi-guard.ts).
import { crewBook } from "./crew.ts";
import { firstDoer } from "./first-doer.ts";
import type { LaunchStore } from "./home-launch.ts";

export interface StartedOn { id: string; on: string }
/** The doers of one mission that have a place now and a provider named with it. Throws when a file does not read. */
export function startedOn(store: LaunchStore, dir: string, m: { p: string; s: string }): StartedOn[] {
  const no = (line: string): never => { throw new Error(line); };
  const r = firstDoer(store, dir, m, no).read(), on = r?.model?.split("/")[0] ?? "";
  return [...crewBook(store, dir, m, no).read().flatMap((p) => (p.runs ? [{ id: p.agentId, on: p.runs }] : [])),
    ...(r === null || on === "" ? [] : r.attempts.filter((a) => a.requestId === r.requestId && (a.end === null || a.end === "confirmed")).map((a) => ({ id: a.agentId, on })))];
}

/** Only the revision probe follows the caller's place. The check itself still
 *  starts in the mission folder, so existing commands with cd keep working. */
export function checkTree(store: LaunchStore, dir: string, m: { p: string; s: string; wt?: string }, caller: string): string {
  try {
    const places = crewBook(store, dir, m, line => { throw new Error(line); }).read();
    const place = places.find(p => p.agentId === caller);
    return place?.serverId ? "" : place?.dir || m.wt || "";
  } catch { return ""; } // An unreadable place cannot attest to the mission's worktree.
}
