// One port over two Paseo daemons: the live one and Mission's own (cmds/daemon.ts), while the missions move from one to
// the other. Reads give both, the home first; each change goes to the daemon that holds its agent, workspace, schedule
// or terminal. A new agent, workspace or worktree goes to the home, but a lead goes to the daemon of its workspace. An
// id that neither holds goes to the home, so the failure is the one the home alone gives; an id on both goes to the home.
import type { PaseoPort } from "./core/port.ts";
import { manyPort } from "./many-port.ts";

/** The end of a lead's first prompt in place of its rules, when the rules are in its system prompt (src/mission/lead-cmds.ts
 *  spawnLead). A run on a daemon that takes no session puts the rules back (server/daemon-port.ts). */
export const LEAD_POINTER = 'Your lead rules are in your system prompt; the mission tools are on the MCP server "mission".';

/** home and other: the two ports; otherName: how a failure of the other names it (its home folder). The other is strict:
 *  a list that misses its leads could start a second lead, so a read fails with it (server/many-port.ts). Neither is a
 *  host: a new workspace or worktree that names one is refused, not made at the home. */
export function bothPort(home: PaseoPort, other: PaseoPort, otherName = "the other Paseo daemon"): PaseoPort {
  return manyPort(home, [{ name: otherName, port: other, strict: true }]).port;
}
