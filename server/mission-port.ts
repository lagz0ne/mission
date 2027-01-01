// The one Paseo port a mission command finds a lead on, for the command line (cmds/mission.ts host.daemon) and the
// mediator (server/mediator.ts): the home's daemon with the other daemon of this machine when it runs (server/both-port.ts),
// and each host with a lead now (server/host-start.ts hostMembers), over one port (server/many-port.ts). Reads give all;
// each change goes to the daemon that holds its id.
import type { PaseoPort } from "./core/port.ts";
import { halfWrite } from "./both-port.ts";
import { bothDaemons } from "./daemon-port.ts";
import { hostMembers, hostsWithLeads } from "./host-start.ts";
import { hostWordsOf, joinHosts } from "./host-list.ts";
import { readLeadState } from "./lead-state.ts";
import { manyPort, type Member, withUnopened } from "./many-port.ts";

type Cfg = Parameters<typeof hostMembers>[0];
/** port: all of them; hosts: the hosts in it, each with its serverId; offline: the hosts with a lead whose link did not
 *  open (their leads are not in the reads). owner: the daemon the last read of port's agents listed an id on: "home",
 *  "beside" (the other daemon of this machine) or a host's serverId; undefined when not known (never a guess). at: that
 *  daemon alone, when it is in. */
export interface MissionPort { port: PaseoPort; hosts: Member[]; offline: string[];
  /** the serverIds of offline: what is on them is not known, also when such a host answers later in the same command */
  missed: string[]; owner: (id: string) => string | undefined; at: (daemon: string) => PaseoPort | undefined;
  /** a host with a lead's token now (server/host-start.ts hostsWithLeads): one with none has no lead of Mission's */
  tokened: (serverId: string) => boolean; close: () => Promise<void>;
  /** the name that port.silent gives for the host with this serverId; undefined: that host is not one of this port's */
  hostOf: (serverId: string) => string | undefined;
  /** whether a name that port.silent gave is a host's, not a daemon's of this machine */
  isHost: (name: string) => boolean;
  /** the serverIds of the hosts with a lead's token of this mission now */
  leadHosts: (mission: string) => string[];
  /** the serverId of the linked host that listed this id, also when a copy on this machine is the one shown */
  linked: (id: string) => string | undefined;
  /** what the config and Paseo's links say of this host */
  knows: (serverId: string) => Known }

/** yes: the config or Paseo's links name this host. later: this cannot be said yet, as Paseo's hosts are not listed, or a host
 *  that the config names by its label is on no row of them. no: it is gone from both. */
export type Known = "yes" | "later" | "no";
export function hostKnown(ledgerDir: string, configFile: string): (serverId: string) => Known {
  const words = hostWordsOf(configFile), rows = readLeadState(ledgerDir)?.paseo;
  const known = new Set(joinHosts(words, rows ?? []).map((h) => h.serverId));
  const open = !rows || words.some((w) => !w.serverId && !rows.some((r) => r.label === w.key || r.serverId === w.key));
  return (serverId) => (known.has(serverId) ? "yes" : open ? "later" : "no");
}

/** argv: the command (a start opens the host it goes to). say: the line when the other daemon runs but does not answer.
 *  refused: why the command may not go on with what answered, and nothing more is opened: a command that makes or ends a
 *  lead (server/both-port.ts halfWrite), or any when strict (the mediator: a lead there would not be seen). */
export async function missionPort(cfg: Cfg, otherHome: string, env: Record<string, string | undefined>, o: {
  ledgerDir: string; configFile: string; argv: string[]; say?: (line: string) => void; strict?: boolean; also?: string[]; remembered?: string[]; unanswered?: Set<string>;
  /** for the tests: how one daemon, this machine's daemons and the hosts open */
  open?: { one?: Parameters<typeof bothDaemons>[3]; daemons?: typeof bothDaemons; hosts?: typeof hostMembers };
}): Promise<MissionPort | { refused: string }> {
  let slow = false;
  const d = await (o.open?.daemons ?? bothDaemons)({ ...cfg, socket: "" }, otherHome, env, o.open?.one, (line) => { slow = true; o.say?.(line); });
  const half = o.strict && slow ? `the Paseo daemon in ${otherHome} runs but does not answer, so its leads are not seen` : halfWrite(o.argv[0] ?? "", slow ? otherHome : "", d.double);
  if (half !== "") { await d.close(); return { refused: half }; }
  const knows = hostKnown(o.ledgerDir, o.configFile);
  const also = [...(o.also ?? []), ...(o.remembered ?? []).filter((sid) => knows(sid) === "yes")];
  const hm = await (o.open?.hosts ?? hostMembers)(cfg, env, { ledgerDir: o.ledgerDir, configFile: o.configFile, argv: o.argv, unanswered: o.unanswered, ...(also.length ? { also } : {}) });
  const withLeads = new Set(hostsWithLeads(o.ledgerDir)), tokened = (sid: string): boolean => withLeads.has(sid);
  // Saved deliveries go directly to the named daemon, bypassing the joined roster.
  const at = (daemon: string): PaseoPort | undefined => {
    if (daemon === "home") return hm.active(d.daemons.home);
    if (daemon === "beside") return d.daemons.beside && hm.active(d.daemons.beside);
    return hm.members.find((m) => m.serverId === daemon)?.port;
  };
  const hostOf = (serverId: string): string | undefined => {
    const i = hm.missed.indexOf(serverId);
    return hm.members.find((m) => m.serverId === serverId)?.name ?? (i < 0 ? undefined : `host ${hm.offline[i]}`);
  };
  const hostNames = new Set([...hm.members.map((m) => m.name), ...hm.offline.map((n) => `host ${n}`)]);
  const isHost = (name: string): boolean => hostNames.has(name), leadHosts = (mission: string): string[] => hostsWithLeads(o.ledgerDir, mission);
  if (hm.members.length === 0) return { port: withUnopened(hm.active(d.port), hm.offline), hosts: [], offline: hm.offline, missed: hm.missed, owner: d.daemons.owner, at, tokened, hostOf, isHost, leadHosts, knows, linked: () => undefined, close: d.close };
  // a host's agent by its serverId; one of this machine by its daemon
  const many = manyPort(hm.active(d.port), hm.members);
  return { port: withUnopened(many.port, hm.offline), hosts: hm.members, offline: hm.offline, missed: hm.missed, owner: (id) => { const o = many.owner(id); return o === "home" ? d.daemons.owner(id) : o; }, at, tokened, hostOf, isHost, leadHosts, knows, linked: many.linked,
    close: async () => { await hm.close(); await d.close(); } };
}
