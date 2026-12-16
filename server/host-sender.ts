// mission sender: a plain process on another host (a hub's timer script, not a lead) gets a token that only sends, to
// the missions it names. Home mints the token (server/lead-tokens.ts kind "sender"), and puts it on the host with the
// mission command (server/lead-shim.ts), as a start puts a lead's: by ssh when the config gives the host ssh, else
// through a Paseo terminal there (server/term-run.ts). The token goes on stdin, never in a command line or a log. There,
// `mission send <project>/<slug> "<text>"` goes home through the tunnel; the lead gets it as "From <name> on host <host>: ".
import type { Config } from "../src/mission/types.ts";
import { daemonClient, hostLink, portOn } from "./daemon-port.ts";
import { knownHosts, termOpener } from "./host-start.ts";
import { findHost } from "./host-list.ts";
import { readLeadState } from "./lead-mcp.ts";
import { installSender, installSenderVia, removeSenderFile, removeSenderFileVia, SHIM_PATH, type SshRun, sshRun } from "./lead-shim.ts";
import { leadTokensFile, MISSION, SENDER, tokenStore } from "./lead-tokens.ts";
import { hostsOf } from "./lead-tunnel.ts";
import type { TermRun } from "./term-run.ts";

/** A terminal on the host by serverId (none: the host has no workspace this command can use). */
export type SenderTerm = (serverId: string) => Promise<{ run: TermRun; close: () => Promise<void> }>;

const USAGE = "usage: mission sender <host> <name> --to <project>/<slug>[,<project>/<slug>] | mission sender <host> <name> --revoke";

/** The words of mission sender, or what is wrong with them. */
export function senderArgs(argv: string[]): { host: string; name: string; to: string[]; revoke: boolean } | string {
  const pos: string[] = [];
  let to: string[] | null = null, revoke = false;
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i] ?? "";
    if (w === "--to") { const v = argv[++i]; if (v === undefined) return USAGE; to = v.split(",").map((x) => x.trim()).filter((x) => x !== ""); }
    else if (w === "--revoke") revoke = true;
    else if (w.startsWith("--")) return `mission sender has no ${w}. ${USAGE}`;
    else pos.push(w);
  }
  const [host = "", name = ""] = pos;
  if (pos.length !== 2 || revoke === (to !== null)) return USAGE;
  if (!SENDER.test(name)) return `a sender's name is a-z, 0-9 and -, at most 40 (not ${name})`;
  if (to !== null && (to.length === 0 || !to.every((m) => MISSION.test(m)))) return "--to takes missions, each <project>/<slug>, split by commas";
  return { host, name, to: to ?? [], revoke };
}

/** mission sender: the exit code; say: stdout, err: stderr. */
export async function senderCmd(argv: string[], o: { ledgerDir: string; configFile: string; say: (s: string) => void; err: (s: string) => void; ssh?: SshRun; term?: SenderTerm }): Promise<number> {
  const a = senderArgs(argv);
  if (typeof a === "string") { o.err(`mission: ${a}\n`); return 2; }
  const st = readLeadState(o.ledgerDir), ssh = o.ssh ?? sshRun;
  let h;
  try { h = findHost(knownHosts(o.ledgerDir, o.configFile), a.host, st?.paseo !== undefined); }
  catch (e) { o.err(`mission: ${e instanceof Error ? e.message : String(e)}\n`); return 1; }
  const store = tokenStore(leadTokensFile(o.ledgerDir)), agentId = `sender-${a.name}`;
  const mine = (l: { kind?: string; agentId: string; serverId: string }): boolean => l.kind === "sender" && l.agentId === agentId && l.serverId === h.serverId;
  // the file on the host, by ssh or a terminal there; false: not done
  const viaTerm = async (f: (run: TermRun) => Promise<unknown>): Promise<void> => {
    if (!o.term) throw new Error("this command line has no way to the host's terminals");
    const t = await o.term(h.serverId);
    try { await f(t.run); } finally { await t.close(); }
  };
  if (a.revoke) {
    const n = store.revoke(mine);
    let gone = false;
    try { gone = h.ssh !== "" ? removeSenderFile(ssh, h.ssh, a.name) : await (async () => { let ok = false; await viaTerm(async (run) => { ok = await removeSenderFileVia(run, a.name); }); return ok; })(); }
    catch { /* best effort */ }
    o.say(`Sender ${a.name} on host ${h.name}: ${n > 0 ? "token revoked" : "no token to revoke"}; ${gone ? "its file there is removed" : "its file there is not removed (the host did not answer): the mission command there removes it at home's 401"}.\n`);
    return 0;
  }
  if (!st) { o.err("mission: the controller does not run here: mission daemon start (or mission lead-mcp), then run this again\n"); return 1; }
  if (h.ssh !== "" && !hostsOf(o.configFile).some((x) => x.name === h.name && x.port)) { o.err(`mission: host ${h.name} has ssh in the config, but no tunnel with a fixed port (hosts.${h.name}.port)\n`); return 1; }
  const port = st.hosts[h.name]?.remotePort ?? 0;
  if (port === 0) { o.err(`mission: the link to ${h.name} is down (the controller is trying again): run this again soon\n`); return 1; }
  // a new token for this name on this host takes the place of the old one
  store.revoke(mine);
  const token = store.mint({ kind: "sender", to: a.to, mission: "", agentId, serverId: h.serverId, name: h.name });
  const file = { name: a.name, url: `http://127.0.0.1:${port}/mcp`, token, to: a.to };
  try {
    if (h.ssh !== "") installSender(ssh, h.ssh, file);
    else await viaTerm((run) => installSenderVia(run, file));
  } catch (e) {
    store.revoke(mine);
    o.err(`mission: could not put the sender on host ${h.name}: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
  o.say(`Sender ${a.name} on host ${h.name}: it sends to ${a.to.join(", ")}.\nOn host ${h.name}, run: ${SHIM_PATH} send ${a.to[0]} "<text>"\n(With more than one sender on that host, set MISSION_SENDER=${a.name}.)\n`);
  return 0;
}

/** A terminal on a host with no ssh: in a workspace that home made there for a lead (its metadata names the host). A
 *  start --host makes that workspace on the host's own daemon (server/many-port.ts createWorkspace), so the host's list is
 *  asked first; home's list is the fallback for a workspace made before. */
export function senderTerm(cfg: Config, env: Record<string, string | undefined> = process.env): SenderTerm {
  const open = termOpener(cfg, env);
  const homeMade = (serverId: string) => (x: { metadata: Record<string, unknown> }): boolean => x.metadata["mission.host"] === serverId;
  return async (serverId) => {
    let w;
    try {
      const l = await hostLink({ ...cfg, socket: "" }, serverId, env);
      try { w = (await l.port.workspaces("all")).find(homeMade(serverId)); } finally { await l.close().catch(() => {}); }
    } catch { /* the host's list did not come: home's list next */ }
    if (!w) {
      const c: any = await daemonClient({ ...cfg, socket: "" }, env, 10_000);
      try { w = (await portOn(c).workspaces("all")).find(homeMade(serverId)); }
      finally { await Promise.resolve().then(() => c.close()).catch(() => {}); }
    }
    if (!w) throw new Error("no workspace that home made on that host for a terminal (neither the host nor home lists one): start a lead there once, or give the host ssh in the config");
    return open(serverId, w.dir, w.id);
  };
}
