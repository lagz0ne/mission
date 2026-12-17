// The one Paseo port a mission command finds a lead on, for the command line (cmds/mission.ts host.daemon) and the
// mediator (server/mediator.ts): the home's daemon with the other daemon of this machine when it runs (server/both-port.ts),
// and each host with a lead now (server/host-start.ts hostMembers), over one port (server/many-port.ts). Reads give all;
// each change goes to the daemon that holds its id.
import type { PaseoPort } from "./core/port.ts";
import { bothDaemons } from "./daemon-port.ts";
import { hostMembers } from "./host-start.ts";
import { manyPort, type Member } from "./many-port.ts";

type Cfg = Parameters<typeof hostMembers>[0];
/** port: all of them; local: the daemons of this machine only; hosts: the hosts in it, each with its serverId; offline: the
 *  hosts with a lead whose link did not open (their leads are not in the reads). */
export interface MissionPort { port: PaseoPort; local: PaseoPort; hosts: Member[]; offline: string[]; close: () => Promise<void> }

/** argv: the command (a start opens the host it goes to). slow: the line when the other daemon runs but does not answer.
 *  gate: why the command may not go on with what answered ("" when it may); then nothing more is opened. */
export async function missionPort(cfg: Cfg, otherHome: string, env: Record<string, string | undefined>, o: {
  ledgerDir: string; configFile: string; argv: string[]; slow?: (line: string) => void; gate?: (slow: boolean, double: boolean) => string;
}): Promise<MissionPort | { refused: string }> {
  let slow = false;
  const d = await bothDaemons({ ...cfg, socket: "" }, otherHome, env, undefined, (line) => { slow = true; o.slow?.(line); });
  const half = o.gate?.(slow, d.double) ?? "";
  if (half !== "") { await d.close(); return { refused: half }; }
  const hm = await hostMembers(cfg, env, { ledgerDir: o.ledgerDir, configFile: o.configFile, argv: o.argv });
  if (hm.members.length === 0) return { port: d.port, local: d.port, hosts: [], offline: hm.offline, close: d.close };
  return { port: manyPort(d.port, hm.members).port, local: d.port, hosts: hm.members, offline: hm.offline, close: async () => { await hm.close(); await d.close(); } };
}
