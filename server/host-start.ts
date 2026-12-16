// A lead started on another host (docs/research/hosts.md, picks: the ledger stays here, reached over MCP with a token
// per lead through the ssh tunnel; the human clones each repo once per host). What mission start needs for it: the
// host's serverId and its clone of the project (the config file), the tunnel's port there (the running lead MCP's state
// file), and a token for the new lead. The lead's session has the mission tools as an HTTP MCP server at that port.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

import type { Config, FarLeadInfo, Host, HostLeadPlan } from "../src/mission/types.ts";
import { daemonClient, hostLink } from "./daemon-port.ts";
import { readLeadState } from "./lead-mcp.ts";
import { leadTokensFile, tokenStore } from "./lead-tokens.ts";
import { installShim, installShimVia, removeLeadFiles, removeLeadFilesVia, SHIM_PATH, type SshRun, sshRun } from "./lead-shim.ts";
import { type TermRun, termRunOn } from "./term-run.ts";
import { routedClient } from "./tunnel-client.ts";

/** A terminal run on a host (by serverId) in a workspace there, through Mission's daemon; close ends the link. */
/** A terminal on a host by its serverId alone, in a workspace that home made there (server/host-sender.ts senderTerm). */
export type HostTerm = (serverId: string) => Promise<{ run: TermRun; close: () => Promise<void> }>;
/** How long a retire waits for a host's terminal to remove token files: a file left behind gets home's 401. */
const TERM_REMOVE_MS = 15_000;
/** p, or nothing after ms; never fails (a best-effort step). */
async function within(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([p, new Promise<void>((done) => { timer = setTimeout(done, ms); })]).catch(() => {}).finally(() => clearTimeout(timer));
}
/** The token files of ids on a host, by a terminal there, TERM_REMOVE_MS at most; past that its terminal is closed (one
 *  that opens late is closed unused), so no run or link is left behind (codex review). */
async function removeVia(hostTerm: HostTerm, serverId: string, ids: string[]): Promise<void> {
  let t: Awaited<ReturnType<HostTerm>> | null = null, late = false, shut = false;
  const close = async (): Promise<void> => { if (t !== null && !shut) { shut = true; await t.close(); } };
  const work = hostTerm(serverId).then(async (x) => { t = x; if (!late) await removeLeadFilesVia(x.run, ids); }).finally(close);
  await within(work, TERM_REMOVE_MS);
  late = true;
  await within(close(), 2_000);
}
export type TermOpen = (serverId: string, cwd: string, workspaceId: string) => Promise<{ run: TermRun; close: () => Promise<void> }>;
/** TermOpen through the daemon cfg names: a client of it, a route to the host, a terminal there. */
export function termOpener(cfg: Config, env: Record<string, string | undefined> = process.env): TermOpen {
  return async (serverId, cwd, workspaceId) => {
    const origin: any = await daemonClient({ ...cfg, socket: "" }, env, 10_000);
    const shut = async (): Promise<void> => { await Promise.resolve().then(() => origin.close()).catch(() => {}); };
    try {
      const r = await routedClient(origin, serverId);
      return { run: termRunOn(r.c, { cwd, workspaceId }), close: async () => { await r.close().catch(() => {}); await shut(); } };
    } catch (e) { await shut(); throw e; }
  };
}
import type { Lead } from "./lead-tokens.ts";
import { findHost, type HostEntry, hostWordsOf, joinHosts } from "./host-list.ts";
import { hostsOf } from "./lead-tunnel.ts";
import { grantedTo, mcpServersOf } from "./mcp-list.ts";
import type { Member } from "./many-port.ts";

/** Where the handoff of $1 is, run in the worktree on the host: the file in it, else origin/main or main of the clone. */
export const HANDOFF_PROBE = [
  'f="docs/handoff/$1.md"; at=""; remote=no',
  'git rev-parse --verify --quiet origin/main >/dev/null 2>&1 && remote=yes',
  'if [ -f "$f" ]; then at=file',
  'elif git cat-file -e "origin/main:$f" 2>/dev/null; then at=origin/main',
  'elif git cat-file -e "main:$f" 2>/dev/null; then at=main; fi',
  'echo "mission-handoff at=$at remote=$remote"',
].join("\n");
const q = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;
/** What HANDOFF_PROBE said; an Error with its output when it said nothing that reads. */
export function handoffOf(out: string): { at: "" | "file" | "origin/main" | "main"; remote: boolean } {
  const m = /mission-handoff at=(file|origin\/main|main|) remote=(yes|no)/.exec(out);
  if (!m) throw new Error(out.trim() || "no answer");
  return { at: (m[1] ?? "") as "" | "file" | "origin/main" | "main", remote: m[2] === "yes" };
}

/** The MCP entry of a lead on another host: the lead MCP through the tunnel, with its token. */
export interface HttpMcp { type: "http"; url: string; headers: Record<string, string> }

export type HostLead = HostLeadPlan & { mcp: HttpMcp };

/** Everything mission start needs to make the lead of mission on host name; an Error that says what to do when a piece is
 *  missing. taken: this machine's agent ids (a token's id must not read as one of them). The token is minted last; revoke
 *  takes it back when the start fails after. */
export function hostLead(o: { ledgerDir: string; configFile: string; mission: string; project: string; host: string; taken: string[]; agentId?: string; ssh?: SshRun; term?: TermOpen }): HostLead {
  const st = readLeadState(o.ledgerDir);
  if (!st) throw new Error("the controller does not run here: mission daemon start (or mission lead-mcp), then start the lead again");
  // the hosts Paseo links, by label, joined with the config's words (server/host-list.ts)
  const h = findHost(knownHosts(o.ledgerDir, o.configFile), o.host, st.paseo !== undefined);
  const repo = h.projects[o.project];
  if (!repo) throw new Error(`host ${h.name} has no clone of ${o.project} in the config: clone it there once, then add hosts.${h.name}.projects.${o.project} = "<its path there>"`);
  // the lead's url holds the port: an ssh tunnel that came back on another port would leave it without its tools (a
  // broker host takes the config's port, else LEAD_PORT)
  const viaSsh = h.ssh !== "" ? hostsOf(o.configFile).find((x) => x.name === h.name) : undefined;
  if (h.ssh !== "" && !viaSsh) throw new Error(`host ${h.name} has ssh in the config, but the controller does not tunnel to it: give hosts.${h.name} its serverId (${h.serverId}) and an ssh destination that does not start with -, or drop ssh to reach it through Paseo`);
  if (viaSsh && !viaSsh.port) throw new Error(`host ${h.name} needs a fixed tunnel port for its leads: add hosts.${h.name}.port (a free port there, such as 47100), restart the controller (mission daemon stop, then start), then start the lead again`);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(h.name)) throw new Error(`a host name is letters, digits, . _ - (not ${h.name}): name it so in the config (hosts.<name>.serverId = its serverId)`);
  const port = st.hosts[h.name]?.remotePort ?? 0;
  if (port === 0) throw new Error(h.ssh !== "" ? `the tunnel to ${h.name} is down (the controller is trying again): check ssh ${h.ssh}, then start the lead again` : `the link to ${h.name} is down (the controller is trying again; mission daemon status shows the hosts it holds): start the lead again soon`);
  const agentId = o.agentId ?? crypto.randomUUID();
  const store = tokenStore(leadTokensFile(o.ledgerDir));
  const token = store.mint({ mission: o.mission, agentId, serverId: h.serverId, name: h.name }, { taken: o.taken });
  const url = `http://127.0.0.1:${port}/mcp`, ssh = o.ssh ?? sshRun;
  let put = false;
  // the mission command and the token: by ssh to an ssh host, else through a terminal there (no ssh); none when this
  // command line has no way to the host's terminals (the lead has the MCP tools only)
  const term = o.term;
  let termAt: { cwd: string; workspaceId: string } | null = null;
  const lead = (cwd: string) => ({ agentId, url, token, mission: o.mission, cwd });
  const install = h.ssh !== ""
    ? { install: (cwd: string) => { put = true; installShim(ssh, h.ssh, lead(cwd)); return SHIM_PATH; } }
    : term ? { install: async (cwd: string, workspaceId?: string) => {
      if (!workspaceId) throw new Error("no workspace on the host for its terminal");
      const t = await term(h.serverId, cwd, workspaceId);
      // where, before it runs: a run that fails half-way may have left the token file, and revoke removes it
      termAt = { cwd, workspaceId };
      try { put = true; await installShimVia(t.run, lead(cwd)); } finally { await t.close(); }
      return SHIM_PATH;
    } } : {};
  // the handoff on the host, for a start whose home has no clone of the project (the human's yes 12-16)
  const handoff = h.ssh !== ""
    ? { handoff: async (cwd: string, _w: string, slug: string) => handoffOf(ssh(h.ssh, `cd ${q(cwd)} && sh -s -- ${q(slug)}`, HANDOFF_PROBE).out) }
    : term ? { handoff: async (cwd: string, workspaceId: string, slug: string) => {
      const t = await term(h.serverId, cwd, workspaceId);
      try { return handoffOf((await t.run(HANDOFF_PROBE, [slug], "")).out); } finally { await t.close(); }
    } } : {};
  // each MCP server of the config granted to the mission, at the controller's door with the same token (part 6)
  const servers: Record<string, HttpMcp> = {};
  for (const sv of grantedTo(mcpServersOf(o.configFile), o.mission)) servers[sv.name] = { type: "http", url: `http://127.0.0.1:${port}/s/${sv.name}`, headers: { Authorization: `Bearer ${token}` } };
  return {
    name: h.name, serverId: h.serverId, repo, agentId,
    mcp: { type: "http", url, headers: { Authorization: `Bearer ${token}` } },
    servers,
    ...install,
    ...handoff,
    revoke: () => {
      store.revoke((l) => l.agentId === agentId && l.mission === o.mission);
      if (!put) return;
      if (h.ssh !== "") { removeLeadFiles(ssh, h.ssh, [agentId]); return; }
      // best effort, 15 s at most: a file left behind gets home's 401, and the command there removes it
      const at = termAt;
      if (!term || !at) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        term(h.serverId, at.cwd, at.workspaceId).then(async (t) => { try { await removeLeadFilesVia(t.run, [agentId]); } finally { await t.close(); } }),
        new Promise<void>((done) => { timer = setTimeout(done, 15_000); }),
      ]).catch(() => {}).finally(() => clearTimeout(timer));
    },
  };
}

/** The hosts Paseo linked at the controller's last look, joined with the config's words; with no controller, the
 *  config's entries that name a serverId. */
export function knownHosts(ledgerDir: string, configFile: string): HostEntry[] {
  return joinHosts(hostWordsOf(configFile), readLeadState(ledgerDir)?.paseo ?? []);
}

/** The serverIds of hosts with a lead now (a token), or one a retire could not archive (parked), for the many port: a
 *  command opens a route only to those. */
export function hostsWithLeads(ledgerDir: string): string[] {
  const ids = new Set<string>(), store = tokenStore(leadTokensFile(ledgerDir));
  // a sender is a plain process there, with no lead to read
  store.has((l) => { if (l.kind !== "sender") ids.add(l.serverId); return false; });
  for (const l of store.parked((x) => x.kind !== "sender")) ids.add(l.serverId);
  return [...ids];
}

/** How long a host that did not answer is taken as offline without asking again: each command would else wait for it. */
const OFFLINE_MS = 60_000;
/** The hosts that did not answer lately, beside the ledgers (serverId: until when, ms). */
const offlineFile = (ledgerDir: string): string => `${ledgerDir}/.hosts-offline.json`;
function offlineMarks(ledgerDir: string): { down: (sid: string) => boolean; mark: (sid: string) => void; clear: (sid: string) => void } {
  const read = (): Record<string, number> => {
    try { const v: unknown = JSON.parse(readFileSync(offlineFile(ledgerDir), "utf8")); return v !== null && typeof v === "object" ? (v as Record<string, number>) : {}; } catch { return {}; }
  };
  const save = (x: Record<string, number>): void => {
    try { const tmp = `${offlineFile(ledgerDir)}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(x), { mode: 0o600 }); renameSync(tmp, offlineFile(ledgerDir)); } catch { /* a hint only */ }
  };
  return {
    down: (sid) => (read()[sid] ?? 0) > Date.now(),
    mark: (sid) => { const x = read(); x[sid] = Date.now() + OFFLINE_MS; save(x); },
    clear: (sid) => { const x = read(); if (sid in x) { delete x[sid]; save(x); } },
  };
}

/** A link to a host's daemon through the home's (hostLink) that opens within LINK_MS, else fails, and a host that did not
 *  answer lately fails at once (fresh: ask it anyway, as a start to that host and a retire do: the human said it is back). */
export function linkWithin(cfg: Config, env: Record<string, string | undefined>, ledgerDir: string, o: { fresh?: (serverId: string) => boolean } = {}): (serverId: string) => Promise<Awaited<ReturnType<typeof hostLink>>> {
  const marks = offlineMarks(ledgerDir);
  return async (sid) => {
    if (!(o.fresh?.(sid) ?? false) && marks.down(sid)) throw new Error(`host ${sid} did not answer in the last minute`);
    const link = hostLink({ ...cfg, socket: "" }, sid, env);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), LINK_MS); });
    const l = await Promise.race([link, late]).catch(() => null);
    clearTimeout(timer);
    if (l === null) { marks.mark(sid); void link.then((x) => x.close(), () => {}); throw new Error(`host ${sid} does not answer`); }
    marks.clear(sid);
    return l;
  };
}

/** The host words of the commands (Host farLeadOf, revokeLeads, hostLead) over the tokens file of ledgerDir and the
 *  hosts of the config file. */
export function hostLeads(base: Host, ledgerDir: string, configFile: string, reach?: (serverId: string) => Promise<boolean>, ssh: SshRun = sshRun, term?: TermOpen, hostTerm?: HostTerm): Host {
  const store = (): ReturnType<typeof tokenStore> => tokenStore(leadTokensFile(ledgerDir));
  const info = (l: Lead): FarLeadInfo => ({ agentId: l.agentId, serverId: l.serverId, name: l.name || l.serverId.slice(0, 12) });
  return {
    ...base,
    farLeadOf: (mission): FarLeadInfo | null => {
      const l = store().has((x) => x.mission === mission);
      return l ? info(l) : null;
    },
    parkedOf: (mission) => store().parked((x) => x.mission === mission).map(info),
    park: (mission, far) => { store().park({ mission, agentId: far.agentId, serverId: far.serverId, name: far.name }); },
    unpark: (agentId) => { store().unpark(agentId); },
    // the tokens first (home stops answering them), then their files on each host, best effort: a file left behind gets
    // 401 and the mission command there removes it. A host with ssh in the config: by ssh; one with none: by a terminal
    // there (hostTerm), 15 s at most
    revokeLeads: (mission) => {
      const gone: Lead[] = [];
      store().has((x) => { if (x.mission === mission) gone.push(x); return false; });
      const n = store().revoke((x) => x.mission === mission);
      const marks = offlineMarks(ledgerDir), bySsh = hostsOf(configFile), byTerm: [string, string[]][] = [];
      for (const sid of new Set(gone.map((x) => x.serverId))) {
        const ids = gone.filter((x) => x.serverId === sid).map((x) => x.agentId);
        // a host whose daemon did not answer lately: no wait; its file gets 401 later. An ssh failure marks nothing:
        // the marks are of the daemon link, another way in (Fable 12-15)
        if (marks.down(sid)) continue;
        const h = bySsh.find((x) => x.serverId === sid);
        if (h) removeLeadFiles(ssh, h.ssh, ids);
        else if (hostTerm) byTerm.push([sid, ids]);
      }
      // the terminals after every ssh removal (those block), so a slow ssh host takes none of their time (codex review)
      return byTerm.length === 0 ? n : Promise.all(byTerm.map(([sid, ids]) => removeVia(hostTerm!, sid, ids))).then(() => n);
    },
    hostLead: (o) => hostLead({ ledgerDir, configFile, ...o, ssh, ...(term ? { term } : {}) }),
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
  const conf = knownHosts(o.ledgerDir, o.configFile), want = new Set(hostsWithLeads(o.ledgerDir));
  // a retire asks each host again: it is how the human archives a lead on a host that is back
  let fresh = (_sid: string): boolean => o.argv[0] === "retire";
  if (o.argv[0] === "start" && o.argv[1]) {
    const at = o.argv.indexOf("--host"), named = at > 0 ? o.argv[at + 1] ?? "" : hostOfLedger(o.ledgerDir, o.argv[1]);
    const h = named === "" || named === "here" ? undefined : conf.find((x) => x.name === named) ?? conf.find((x) => x.serverId === named);
    if (h) { want.add(h.serverId); fresh = (sid) => sid === h.serverId; }
  }
  const members: Member[] = [], offline: string[] = [], closers: (() => Promise<void>)[] = [];
  const open = linkWithin(cfg, env, o.ledgerDir, { fresh });
  await Promise.all([...want].map(async (sid) => {
    const name = conf.find((h) => h.serverId === sid)?.name ?? sid.slice(0, 12);
    try {
      const l = await open(sid);
      members.push({ name: `host ${name}`, port: l.port, strict: false, serverId: sid });
      closers.push(l.close);
    } catch { offline.push(name); }
  }));
  return { members, offline, close: async () => { await Promise.all(closers.map((c) => c().catch(() => {}))); } };
}
