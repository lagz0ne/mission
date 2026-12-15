// A lead started on another host (docs/research/hosts.md, picks: the ledger stays here, reached over MCP with a token
// per lead through the ssh tunnel; the human clones each repo once per host). What mission start needs for it: the
// host's serverId and its clone of the project (the config file), the tunnel's port there (the running lead MCP's state
// file), and a token for the new lead. The lead's session has the mission tools as an HTTP MCP server at that port.
import { readFileSync } from "node:fs";

import type { Config, FarLeadInfo, Host, HostLeadPlan } from "../src/mission/types.ts";
import { hostLink } from "./daemon-port.ts";
import { readLeadState } from "./lead-mcp.ts";
import { leadTokensFile, tokenStore } from "./lead-tokens.ts";
import { installShim, removeLeadFiles, SHIM_PATH, type SshRun, sshRun } from "./lead-shim.ts";
import type { Lead } from "./lead-tokens.ts";
import { hostsOf } from "./lead-tunnel.ts";
import type { Member } from "./many-port.ts";

/** The MCP entry of a lead on another host: the lead MCP through the tunnel, with its token. */
export interface HttpMcp { type: "http"; url: string; headers: Record<string, string> }

export type HostLead = HostLeadPlan & { mcp: HttpMcp };

/** Everything mission start needs to make the lead of mission on host name; an Error that says what to do when a piece is
 *  missing. taken: this machine's agent ids (a token's id must not read as one of them). The token is minted last; revoke
 *  takes it back when the start fails after. */
export function hostLead(o: { ledgerDir: string; configFile: string; mission: string; project: string; host: string; taken: string[]; agentId?: string; ssh?: SshRun }): HostLead {
  const h = hostsOf(o.configFile).find((x) => x.name === o.host);
  if (!h) throw new Error(`no host ${o.host} in the config: add hosts.${o.host} with ssh, serverId and projects`);
  const repo = h.projects?.[o.project];
  if (!repo) throw new Error(`host ${o.host} has no clone of ${o.project} in the config: clone it there once, then add hosts.${o.host}.projects.${o.project} = "<its path there>"`);
  const st = readLeadState(o.ledgerDir);
  if (!st) throw new Error("the lead MCP does not run here: start it (mission lead-mcp), then start the lead again");
  // the lead's url holds the port: a tunnel that came back on another port would leave it without its tools
  if (!h.port) throw new Error(`host ${o.host} needs a fixed tunnel port for its leads: add hosts.${o.host}.port (a free port there, such as 47100), restart mission lead-mcp, then start the lead again`);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(o.host)) throw new Error(`a host name is letters, digits, . _ - (not ${o.host})`);
  const port = st.hosts[o.host]?.remotePort ?? 0;
  if (port === 0) throw new Error(`the tunnel to ${o.host} is down (the lead MCP is trying again): check ssh ${h.ssh}, then start the lead again`);
  const agentId = o.agentId ?? crypto.randomUUID();
  const store = tokenStore(leadTokensFile(o.ledgerDir));
  const token = store.mint({ mission: o.mission, agentId, serverId: h.serverId, name: o.host }, { taken: o.taken });
  const url = `http://127.0.0.1:${port}/mcp`, ssh = o.ssh ?? sshRun;
  let put = false;
  return {
    name: o.host, serverId: h.serverId, repo, agentId,
    mcp: { type: "http", url, headers: { Authorization: `Bearer ${token}` } },
    install: (cwd) => { put = true; installShim(ssh, h.ssh, { agentId, url, token, mission: o.mission, cwd }); return SHIM_PATH; },
    revoke: () => { store.revoke((l) => l.agentId === agentId && l.mission === o.mission); if (put) removeLeadFiles(ssh, h.ssh, [agentId]); },
  };
}

/** The serverIds of hosts with a lead now (a token), for the many port: a command opens a route only to those. */
export function hostsWithLeads(ledgerDir: string): string[] {
  const ids = new Set<string>();
  tokenStore(leadTokensFile(ledgerDir)).has((l) => { ids.add(l.serverId); return false; });
  return [...ids];
}

/** The host words of the commands (Host farLeadOf, revokeLeads, hostLead) over the tokens file of ledgerDir and the
 *  hosts of the config file. */
export function hostLeads(base: Host, ledgerDir: string, configFile: string, reach?: (serverId: string) => Promise<boolean>, ssh: SshRun = sshRun): Host {
  const store = (): ReturnType<typeof tokenStore> => tokenStore(leadTokensFile(ledgerDir));
  return {
    ...base,
    farLeadOf: (mission): FarLeadInfo | null => {
      const l = store().has((x) => x.mission === mission);
      return l ? { agentId: l.agentId, serverId: l.serverId, name: l.name || l.serverId.slice(0, 12) } : null;
    },
    // the tokens first (home stops answering them), then their files on each host, best effort: a file left behind gets
    // 401 and the mission command there removes it
    revokeLeads: (mission) => {
      const gone: Lead[] = [];
      store().has((x) => { if (x.mission === mission) gone.push(x); return false; });
      const n = store().revoke((x) => x.mission === mission);
      for (const h of hostsOf(configFile)) {
        const ids = gone.filter((x) => x.serverId === h.serverId).map((x) => x.agentId);
        if (ids.length > 0) removeLeadFiles(ssh, h.ssh, ids);
      }
      return n;
    },
    hostLead: (o) => hostLead({ ledgerDir, configFile, ...o, ssh }),
    ...(reach ? { reachable: reach } : {}),
  };
}

/** The host of a mission, by the last "host: <name>" line of its ledger's note ("" for none or here). */
function hostOfLedger(ledgerDir: string, key: string): string {
  let name = "";
  try {
    for (const raw of readFileSync(`${ledgerDir}/${key}.jsonl`, "utf8").split("\n")) {
      if (!raw.includes('"host: ')) continue;
      const l: unknown = JSON.parse(raw);
      const text = l !== null && typeof l === "object" && "stream" in l && l.stream === "-" && "kind" in l && l.kind === "step" && "text" in l && typeof l.text === "string" ? l.text : "";
      const m = /^host: (\S+)/.exec(text);
      if (m) name = m[1] === "here" ? "" : m[1] ?? "";
    }
  } catch { /* no ledger */ }
  return name;
}

/** How long a host's link may take to open before the command goes on without it. */
const LINK_MS = 8000;

/** The hosts a command's Paseo port takes beside the home (server/many-port.ts): those with a lead now (a token), and the
 *  one a start goes to (--host <name>, else the mission's host note). Each a lenient member, by a link of its own; a host
 *  whose link does not open in time is left out and named. A command with none of these opens no route. */
export async function hostMembers(cfg: Config, env: Record<string, string | undefined>, o: { ledgerDir: string; configFile: string; argv: string[] }): Promise<{ members: Member[]; offline: string[]; close: () => Promise<void> }> {
  const conf = hostsOf(o.configFile), want = new Set(hostsWithLeads(o.ledgerDir));
  if (o.argv[0] === "start" && o.argv[1]) {
    const at = o.argv.indexOf("--host"), named = at > 0 ? o.argv[at + 1] ?? "" : hostOfLedger(o.ledgerDir, o.argv[1]);
    const h = conf.find((x) => x.name === named && named !== "here");
    if (h) want.add(h.serverId);
  }
  const members: Member[] = [], offline: string[] = [], closers: (() => Promise<void>)[] = [];
  await Promise.all([...want].map(async (sid) => {
    const name = conf.find((h) => h.serverId === sid)?.name ?? sid.slice(0, 12);
    const link = hostLink({ ...cfg, socket: "" }, sid, env);
    const late = new Promise<null>((done) => { setTimeout(() => done(null), LINK_MS); });
    try {
      const l = await Promise.race([link, late]);
      if (l === null) { offline.push(name); void link.then((x) => x.close(), () => {}); return; }
      members.push({ name: `host ${name}`, port: l.port, strict: false, serverId: sid });
      closers.push(l.close);
    } catch { offline.push(name); }
  }));
  return { members, offline, close: async () => { await Promise.all(closers.map((c) => c().catch(() => {}))); } };
}
