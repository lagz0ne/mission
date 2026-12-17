// The one Paseo port a mission command finds a lead on, for the command line (cmds/mission.ts host.daemon) and the
// mediator (server/mediator.ts): the home's daemon with the other daemon of this machine when it runs (server/both-port.ts),
// and each host with a lead now (server/host-start.ts hostMembers), over one port (server/many-port.ts). Reads give all;
// each change goes to the daemon that holds its id.
import type { PaseoPort } from "./core/port.ts";
import { halfWrite } from "./both-port.ts";
import { bothDaemons } from "./daemon-port.ts";
import { hostMembers } from "./host-start.ts";
import { manyPort, type Member } from "./many-port.ts";

type Cfg = Parameters<typeof hostMembers>[0];
/** port: all of them; local: the daemons of this machine only; hosts: the hosts in it, each with its serverId; offline: the
 *  hosts with a lead whose link did not open (their leads are not in the reads). owner: where the last read of port's
 *  agents listed an id: "local", or a host's serverId; undefined when not known (never a guess). */
export interface MissionPort { port: PaseoPort; local: PaseoPort; hosts: Member[]; offline: string[]; owner: (id: string) => string | undefined; close: () => Promise<void> }

/** argv: the command (a start opens the host it goes to). say: the line when the other daemon runs but does not answer.
 *  refused: why the command may not go on with what answered, and nothing more is opened: a command that makes or ends a
 *  lead (server/both-port.ts halfWrite), or any when strict (the mediator: a lead there would not be seen). */
export async function missionPort(cfg: Cfg, otherHome: string, env: Record<string, string | undefined>, o: {
  ledgerDir: string; configFile: string; argv: string[]; say?: (line: string) => void; strict?: boolean;
}): Promise<MissionPort | { refused: string }> {
  let slow = false;
  const d = await bothDaemons({ ...cfg, socket: "" }, otherHome, env, undefined, (line) => { slow = true; o.say?.(line); });
  const half = o.strict && slow ? `the Paseo daemon in ${otherHome} runs but does not answer, so its leads are not seen` : halfWrite(o.argv[0] ?? "", slow ? otherHome : "", d.double);
  if (half !== "") { await d.close(); return { refused: half }; }
  const hm = await hostMembers(cfg, env, { ledgerDir: o.ledgerDir, configFile: o.configFile, argv: o.argv });
  // with no host in it, the port reaches only this machine's daemons
  if (hm.members.length === 0) return { port: d.port, local: d.port, hosts: [], offline: hm.offline, owner: () => "local", close: d.close };
  const many = manyPort(d.port, hm.members);
  return { port: many.port, local: d.port, hosts: hm.members, offline: hm.offline, owner: (id) => { const o = many.owner(id); return o === "home" ? "local" : o; },
    close: async () => { await hm.close(); await d.close(); } };
}
