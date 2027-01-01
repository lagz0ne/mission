// A lead started on another host (docs/research/hosts.md, picks: the ledger stays here, reached over MCP with a token
// per lead through Paseo's host link and a broker there; the human clones each repo once per host). What mission start
// needs for it: the host's serverId and its clone of the project (the config file), the broker's port there (the
// running lead MCP's state file), and a token for the new lead. The lead's session has the mission tools as an HTTP MCP server at that port.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

import type { Config, FarLeadInfo, Host, HostLeadPlan } from "mission-core/types.ts";
import { BRANCH_MS, BRANCH_SYNC, branchNow } from "../shared/branch.ts";
import { crewBook } from "../shared/crew.ts";
import type { PaseoPort } from "./core/port.ts";
import { launchStore } from "./core/launch-store.ts";
import { daemonClient, HomeSilent, OfflineRoute, hostLink } from "./daemon-port.ts";
import { readLeadState } from "./lead-mcp.ts";
import { activeRoster, leadInfo, leadTokensFile, tokenStore } from "./lead-tokens.ts";
import { installShimVia, removeLeadFilesVia, SHIM_PATH } from "./lead-shim.ts";
import { type TermRun, termRunOn } from "./term-run.ts";
import { routedClient } from "./tunnel-client.ts";
import { verifyPeers } from "./host-ready.ts";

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
export type TermOpen = (serverId: string, cwd: string, workspaceId: string) => Promise<{ run: TermRun; plugin?: () => Promise<string>; close: () => Promise<void> }>;
/** TermOpen through the daemon cfg names: a client of it, a route to the host, a terminal there. */
export function termOpener(cfg: Config, env: Record<string, string | undefined> = process.env): TermOpen {
  return async (serverId, cwd, workspaceId) => {
    const origin: any = await daemonClient({ ...cfg, socket: "" }, env, 10_000);
    const shut = async (): Promise<void> => { await Promise.resolve().then(() => origin.close()).catch(() => {}); };
    try {
      const r = await routedClient(origin, serverId);
      const plugin = async (): Promise<string> => {
        const active = (await r.c.listPlugins()).filter((p: { id: string; status: string }) =>
          (p.id === "mission" || p.id === "mission-test") && p.status === "running");
        if (active.length !== 1) return "";
        const id = active[0].id;
        return await r.c.invokePluginRpc(id, "mission.tools", {}) === 1 ? id : "";
      };
      return { run: termRunOn(r.c, { cwd, workspaceId }), plugin, close: async () => { await r.close().catch(() => {}); await shut(); } };
    } catch (e) { await shut(); throw e; }
  };
}
import type { Lead } from "./lead-tokens.ts";
import { findHost, type HostEntry, hostWordsOf, joinHosts } from "./host-list.ts";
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
/** What HANDOFF_PROBE said; an Error with its output when it said nothing that reads. */
export function handoffOf(out: string): { at: "" | "file" | "origin/main" | "main"; remote: boolean } {
  const m = /mission-handoff at=(file|origin\/main|main|) remote=(yes|no)/.exec(out);
  if (!m) throw new Error(out.trim() || "no answer");
  return { at: (m[1] ?? "") as "" | "file" | "origin/main" | "main", remote: m[2] === "yes" };
}

/** The MCP entry of a lead on another host: the lead MCP through the broker there, with its token. */
export interface HttpMcp { type: "http"; url: string; headers: Record<string, string> }

export type HostLead = HostLeadPlan & { mcp: HttpMcp };

type Verify = (serverId: string) => Promise<string>;
export function managedVerifier(cfg: Config, env: Record<string, string | undefined>): Verify | undefined {
  if (env.MISSION_MANAGED_PEERS === undefined) return undefined;
  return async serverId => {
    if (env.MISSION_MANAGED_PEERS !== "1") throw new Error("set MISSION_MANAGED_PEERS to 1 or unset it");
    const home = await daemonClient({ ...cfg, socket: "" }, env, 5000)
      .catch(() => { throw new Error("home: cannot reach Mission daemon"); });
    try { return await verifyPeers(home, serverId); }
    finally { await home.close().catch(() => {}); }
  };
}

type StartOptions = { ledgerDir: string; configFile: string; mission: string; project: string; host: string; taken: string[]; agentId?: string; term?: TermOpen };

/** Resolve before minting, then pin the verified server even if the label changes hands. */
export async function managedHostLead(o: StartOptions, verify: Verify): Promise<HostLead> {
  const { serverId } = findHost(knownHosts(o.ledgerDir, o.configFile), o.host, readLeadState(o.ledgerDir)?.paseo !== undefined);
  const plugin = await verify(serverId);
  return hostLead({ ...o, managed: { serverId, plugin, verify } });
}

/** Where a lead of project on host o.host would go, with no token: the host as Paseo links it, its clone of the project,
 *  and the broker's port there. An Error that says what to do when a piece is missing (hostLead's checks; migrate's
 *  preflight runs them before it takes anything). */
export function hostTarget(o: { ledgerDir: string; configFile: string; project: string; host: string; managed?: { serverId: string } }): { h: HostEntry; repo: string; port: number; st: NonNullable<ReturnType<typeof readLeadState>> } {
  const st = readLeadState(o.ledgerDir);
  if (!st) throw new Error("the controller does not run here: mission daemon start (or mission lead-mcp), then start the lead again");
  // the hosts Paseo links, by label, joined with the config's words (server/host-list.ts)
  const h = findHost(knownHosts(o.ledgerDir, o.configFile), o.host, st.paseo !== undefined);
  const managed = o.managed;
  if (managed && h.serverId !== managed.serverId) throw new Error("host changed during Mission peer verification");
  if (managed && !st.linked) throw new Error("home: controller lacks Mission plugin links");
  const repo = h.projects[o.project];
  if (!repo) throw new Error(`host ${h.name} has no clone of ${o.project} in the config: clone it there once, then add hosts.${h.name}.projects.${o.project} = "<its path there>"`);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(h.name)) throw new Error(`a host name is letters, digits, . _ - (not ${h.name}): name it so in the config (hosts.<name>.serverId = its serverId)`);
  // the lead's url holds the port: the broker there takes the config's port, else LEAD_PORT
  const port = st.hosts[h.name]?.remotePort ?? 0;
  if (!managed && port === 0) throw new Error(`the link to ${h.name} is down (the controller is trying again; mission daemon status shows the hosts it holds): start the lead again soon. If it stays down, port ${h.port} may be taken there: give it another one in the config (hosts.${h.name}.port)`);
  return { h, repo, port, st };
}

/** Everything mission start needs to make the lead of mission on host name; an Error that says what to do when a piece is
 *  missing. taken: this machine's agent ids (a token's id must not read as one of them). The token is minted last; revoke
 *  takes it back when the start fails after. */
export function hostLead(o: StartOptions & { managed?: { serverId: string; plugin: string; verify: Verify } }): HostLead {
  const { h, repo, port, st } = hostTarget(o);
  const managed = o.managed;
  const agentId = o.agentId ?? crypto.randomUUID();
  const store = tokenStore(leadTokensFile(o.ledgerDir));
  const token = store.mint({ mission: o.mission, agentId, serverId: h.serverId, name: h.name }, { taken: o.taken });
  const url = `http://127.0.0.1:${port}/mcp`;
  let put = false, linked = false;
  // the mission command and the token: through a terminal there; none when this command line has no way to the host's
  // terminals (the lead has the MCP tools only)
  const term = o.term;
  let termAt: { cwd: string; workspaceId: string } | null = null;
  const lead = (cwd: string) => ({ agentId, url, token, mission: o.mission, cwd });
  const subscribe = async (plugin: string) => {
    store.setPlugin(token, plugin);
    for (let i = 0; i < 50; i++) {
      if (readLeadState(o.ledgerDir)?.linked?.includes(agentId)) { linked = true; return; }
      await new Promise(done => setTimeout(done, 100));
    }
  };
  // A checkout can take time. Recheck the pair before subscribing and never
  // install a broker token or offer broker tools for a managed launch.
  const install = managed ? { install: async () => {
    if (await managed.verify(h.serverId) !== managed.plugin) throw new Error("host: Mission plugin changed during start");
    await subscribe(managed.plugin);
    if (!linked) throw new Error("home: managed Mission link did not connect");
    return "";
  } } : term ? { install: async (cwd: string, workspaceId?: string) => {
    if (!workspaceId) throw new Error("no workspace on the host for its terminal");
    const t = await term(h.serverId, cwd, workspaceId);
    // where, before it runs: a run that fails half-way may have left the token file, and revoke removes it
    termAt = { cwd, workspaceId };
    try {
      put = true;
      await installShimVia(t.run, lead(cwd));
      // An older controller, plugin or host keeps the broker. Start with one tool source only.
      if (st.linked && t.plugin) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const plugin = await Promise.race([t.plugin().catch(() => ""), new Promise<string>(done => {
          timer = setTimeout(() => done(""), 2500);
        })]).finally(() => clearTimeout(timer));
        if (plugin) {
          await subscribe(plugin);
          if (!linked) store.setPlugin(token);
        }
      }
    } finally { await t.close(); }
    return SHIM_PATH;
  } } : {};
  // the handoff on the host, for a start whose home has no clone of the project (the human's yes 12-16)
  const handoff = term ? { handoff: async (cwd: string, workspaceId: string, slug: string) => {
    const t = await term(h.serverId, cwd, workspaceId);
    try { return handoffOf((await t.run(HANDOFF_PROBE, [slug], "")).out); } finally { await t.close(); }
  }, branch: async (cwd: string, workspaceId: string, branch: string, how: "made" | "there") => {
    const t = await term(h.serverId, cwd, workspaceId);
    try { return branchNow((await t.run(BRANCH_SYNC, [branch, how], "", BRANCH_MS)).out); } finally { await t.close(); }
  } } : {};
  // each MCP server of the config granted to the mission, at the controller's door with the same token (part 6)
  const servers: Record<string, HttpMcp> = {};
  for (const sv of grantedTo(mcpServersOf(o.configFile), o.mission)) servers[sv.name] = { type: "http", url: `http://127.0.0.1:${port}/s/${sv.name}`, headers: { Authorization: `Bearer ${token}` } };
  return {
    name: h.name, serverId: h.serverId, repo, agentId,
    setCheckout: checkout => store.setCheckout(token, checkout),
    get linked() { return linked; },
    mcp: { type: "http", url, headers: { Authorization: `Bearer ${token}` } },
    servers: managed ? {} : servers,
    ...install,
    ...handoff,
    revoke: () => {
      store.revoke((l) => l.agentId === agentId && l.mission === o.mission);
      if (!put) return;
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
 *  command opens a route only to those. mission: of that mission alone. */
export function hostsWithLeads(ledgerDir: string, mission = ""): string[] {
  const ids = new Set<string>(), store = tokenStore(leadTokensFile(ledgerDir));
  // a sender is a plain process there, with no lead to read
  const its = (l: { kind?: string; mission: string }): boolean => l.kind !== "sender" && (!mission || l.mission === mission);
  store.has((l) => { if (its(l)) ids.add(l.serverId); return false; });
  // held: a migrate stopped in its cutover, whose old lead may still run there
  for (const l of [...store.parked(its), ...store.held(its)]) ids.add(l.serverId);
  return [...ids];
}

/** How long a host that did not answer is taken as offline without asking again: each command would else wait for it. */
const OFFLINE_MS = 60_000;
/** The hosts that did not answer lately, beside the ledgers (serverId: until when, ms; "slow <serverId>": when a link to a host that is
 *  up last took too long). */
const offlineFile = (ledgerDir: string): string => `${ledgerDir}/.hosts-offline.json`;
function offlineMarks(ledgerDir: string): { down: (sid: string) => boolean; mark: (sid: string) => void; slow: (sid: string, began: number) => void; clear: (sid: string) => void } {
  const read = (): Record<string, number> => {
    try { const v: unknown = JSON.parse(readFileSync(offlineFile(ledgerDir), "utf8")); return v !== null && typeof v === "object" ? (v as Record<string, number>) : {}; } catch { return {}; }
  };
  const save = (x: Record<string, number>): void => {
    try { const tmp = `${offlineFile(ledgerDir)}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(x), { mode: 0o600 }); renameSync(tmp, offlineFile(ledgerDir)); } catch { /* a hint only */ }
  };
  return {
    down: (sid) => (read()[sid] ?? 0) > Date.now(),
    mark: (sid) => { const x = read(); x[sid] = Date.now() + OFFLINE_MS; save(x); },
    // once is slow; a second time within a minute, with no answer between, is a host that did not answer. An open that began before the
    // first one was written is of the same slow moment (commands side by side): it does not count
    slow: (sid, began) => {
      const x = read(), k = `slow ${sid}`, first = x[k] ?? 0;
      if (Date.now() - first >= OFFLINE_MS) x[k] = Date.now(); else if (began >= first) { x[sid] = Date.now() + OFFLINE_MS; delete x[k]; } else return;
      save(x);
    },
    clear: (sid) => { const x = read(); if (sid in x || `slow ${sid}` in x) { delete x[sid]; delete x[`slow ${sid}`]; save(x); } },
  };
}

/** Does the running controller hold its tunnel to this host, and did Paseo list the host online at the controller's last look? A host that
 *  goes away is still "up" here until its tunnel misses three pings (45 s) or the next look (60 s), so this only softens a mark. */
function tunnelUp(ledgerDir: string, sid: string): boolean {
  const st = readLeadState(ledgerDir);
  return Object.values(st?.hosts ?? {}).some((t) => t.serverId === sid && t.remotePort > 0) && st?.paseo?.find((h) => h.serverId === sid)?.online !== false;
}

/** What a caller of linkWithin says of its hosts. fresh: ask it also when it did not answer lately, as a start to that host and a retire
 *  do: the human said it is back. alone: the command is about this one host (a send to its lead, a start there), not a read over all: when
 *  the controller's tunnel to it is up, it is asked in any case and may take ALONE_MS. missed: the hosts that did not open for this command
 *  already, each to fail at once; one that does not open now goes in. open: hostLink, or a test's. */
export interface LinkWords { confirm?: boolean; fresh?: (serverId: string) => boolean; alone?: (serverId: string) => boolean; missed?: Set<string>; open?: typeof hostLink }

/** A link to a host's daemon through the home's (hostLink) that opens within LINK_MS, else fails, and a host that did not
 *  answer lately fails at once. A slow open is not a host that is down: while the controller's tunnel to it is up, one that took too long
 *  marks it only when the one before it, in the same minute, did too. Paseo ends an open itself after 15 s, so a no that comes after
 *  LINK_MS is a slow open, not a refusal. When Mission's own daemon did not answer, nothing is known of the host: no mark. */
export function linkWithin(cfg: Config, env: Record<string, string | undefined>, ledgerDir: string, o: LinkWords = {}): (serverId: string) => Promise<Awaited<ReturnType<typeof hostLink>>> {
  const marks = offlineMarks(ledgerDir);
  return async (sid) => {
    if (o.missed?.has(sid)) throw new Error(`host ${sid} does not answer`);
    const alone = (o.alone?.(sid) ?? false) && tunnelUp(ledgerDir, sid), began = Date.now();
    if (!alone && !(o.fresh?.(sid) ?? false) && marks.down(sid)) throw new Error(`host ${sid} did not answer in the last minute`);
    const link = (o.open ?? hostLink)({ ...cfg, socket: "" }, sid, env, o.confirm);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"slow">((done) => { timer = setTimeout(() => done("slow"), alone ? ALONE_MS : LINK_MS); });
    // when it said no, taken as it says it
    let after = 0;
    link.catch(() => { after = Date.now() - began; });
    const l = await Promise.race([link, late]).catch((err: unknown) => (err instanceof OfflineRoute ? err : err instanceof HomeSilent ? "home" : after < LINK_MS ? "refused" : "slow"));
    clearTimeout(timer);
    if (typeof l === "string" || l instanceof OfflineRoute) {
      if (l === "slow" && tunnelUp(ledgerDir, sid)) marks.slow(sid, began); else if (l !== "home") marks.mark(sid);
      o.missed?.add(sid);
      // one that opens after this is closed, unused
      void link.then((x) => x.close(), () => {});
      if (l instanceof OfflineRoute) throw l;
      throw new Error(`host ${sid} does not answer`);
    }
    marks.clear(sid);
    return l;
  };
}

/** linkWithin for what is about one host: a check there, or whether it answers. missed (LinkWords): checks one after another on a host
 *  that hangs wait for it once. */
export function linkAlone(cfg: Config, env: Record<string, string | undefined>, ledgerDir: string, missed: Set<string>): ReturnType<typeof linkWithin> {
  return linkWithin(cfg, env, ledgerDir, { alone: () => true, missed });
}

/** linkWithin for a check asked again after its route was cut (server/remote-check.ts): it asks a host marked down too. */
export function linkAgain(cfg: Config, env: Record<string, string | undefined>, ledgerDir: string): ReturnType<typeof linkWithin> {
  return linkWithin(cfg, env, ledgerDir, { fresh: () => true, alone: () => true });
}

/** A review must not pick the first of two active records, even if one host answers. */
export function moveOwner(dir: string): Pick<Host, "farLeadOf"> {
  return { farLeadOf(mission) {
    const matches: FarLeadInfo[] = [];
    tokenStore(leadTokensFile(dir)).has(l => {
      if (l.mission === mission && l.kind !== "sender") matches.push(leadInfo(l));
      return false;
    });
    if (matches.length > 1) throw new Error("More than one lead");
    return matches[0] ?? null;
  } };
}

/** The host words of the commands (Host farLeadOf, revokeLeads, hostLead) over the tokens file of ledgerDir and the
 *  hosts of the config file. missed: the hosts that did not open for this command: no wait for a terminal there. */
export function hostLeads(base: Host, ledgerDir: string, configFile: string, term?: TermOpen, hostTerm?: HostTerm, verify?: Verify, missed: ReadonlySet<string> = new Set(), unanswered: ReadonlySet<string> = new Set()): Host {
  const store = (): ReturnType<typeof tokenStore> => tokenStore(leadTokensFile(ledgerDir));
  const silent = (sid: string): boolean => missed.has(sid) || offlineMarks(ledgerDir).down(sid);
  return {
    ...base,
    farLeadOf: (mission): FarLeadInfo | null => {
      const l = store().has((x) => x.mission === mission);
      return l ? leadInfo(l) : null;
    },
    parkedOf: (mission) => store().parked((x) => x.mission === mission).map(leadInfo),
    // a migrate's cutover holds the old lead's tokens (they stop working, and are kept); a failed start gives them back,
    // a good one drops them and removes their files on the old host as revokeLeads does
    holdLeads: (mission) => store().hold((x) => x.mission === mission),
    heldOf: (mission) => store().held((x) => x.mission === mission).map(leadInfo),
    releaseLeads: (mission) => store().release((x) => x.mission === mission),
    dropHeld: async (mission, far) => {
      const ids = store().held((x) => x.mission === mission).map((x) => x.agentId);
      const n = store().drop((x) => x.mission === mission);
      if (hostTerm && !silent(far.serverId)) await removeVia(hostTerm, far.serverId, [...new Set([far.agentId, ...ids])]);
      return n;
    },
    park: (mission, far) => { store().park({ mission, agentId: far.agentId, serverId: far.serverId, name: far.name, ...(far.launched ? { launched: far.launched } : {}), ...(far.archived ? { archived: far.archived } : {}), ...(far.crew ? { crew: far.crew } : {}) }); },
    missedHost: (sid) => missed.has(sid),
    unanswered: (sid) => unanswered.has(sid),
    leaveBehind: (mission, far) => store().leaveBehind(mission, far.agentId, far.serverId),
    unpark: (agentId) => { store().unpark(agentId); },
    // the tokens first (home stops answering them), then their files on each host, best effort: a file left behind gets
    // 401 and the mission command there removes it. By a terminal there (hostTerm), 15 s at most
    revokeLeads: (mission) => {
      const gone: Lead[] = [];
      store().has((x) => { if (x.mission === mission) gone.push(x); return false; });
      const n = store().revoke((x) => x.mission === mission);
      const byTerm: [string, string[]][] = [];
      for (const sid of new Set(gone.map((x) => x.serverId))) {
        const ids = gone.filter((x) => x.serverId === sid).map((x) => x.agentId);
        // a host whose daemon did not answer lately: no wait; its file gets 401 later
        if (silent(sid)) continue;
        if (hostTerm) byTerm.push([sid, ids]);
      }
      return byTerm.length === 0 ? n : Promise.all(byTerm.map(([sid, ids]) => removeVia(hostTerm!, sid, ids))).then(() => n);
    },
    hostServer: (name) => findHost(knownHosts(ledgerDir, configFile), name, readLeadState(ledgerDir)?.paseo !== undefined).serverId,
    hostLead: (o) => {
      const options = { ledgerDir, configFile, ...o, ...(term ? { term } : {}) };
      return verify ? managedHostLead(options, verify) : hostLead(options);
    },
    // migrate's preflight: hostLead's checks with no token; a managed pair is verified as a start does
    hostTarget: async (o) => {
      const base0 = { ledgerDir, configFile, ...o };
      let managed: { serverId: string } | undefined;
      if (verify) {
        const { serverId } = findHost(knownHosts(ledgerDir, configFile), o.host, readLeadState(ledgerDir)?.paseo !== undefined);
        await verify(serverId);
        managed = { serverId };
      }
      const t = hostTarget({ ...base0, ...(managed ? { managed } : {}) });
      return { name: t.h.name, serverId: t.h.serverId, repo: t.repo };
    },
    ...(term ? { termOn: (serverId: string, cwd: string, workspaceId: string) => term(serverId, cwd, workspaceId) } : {}),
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
/** The same for a command about that one host, while the controller's tunnel to it is up: there is nothing to go on with, and under load an
 *  open took up to 15 s. Nothing comes good after it: 5 s to get into Mission's own daemon (hostLink), then the 15 s after which Paseo
 *  ends a route's handshake itself (the first word over an open route takes little). */
const ALONE_MS = 20_000;
/** The commands about one mission, whose host they need: every other one reads over all hosts. */
const ONE_HOST = ["send", "start", "new", "migrate", "retire", "doer", "verdict"];

export function placementHosts(cfg: Pick<Config, "lead" | "place">, argv: readonly string[], hosts: readonly { serverId: string; projects: Record<string, string> }[]): string[] {
  if (cfg.place === "home" || !["start", "new"].includes(argv[0] ?? "") || argv.includes("--host")) return [];
  if (["claude", "codex", "opencode", "omp", "pi"].includes(cfg.lead.split("/")[0] ?? "")) return [];
  const project = argv[1]?.split("/")[0] ?? "";
  return hosts.filter(h => h.projects[project]).map(h => h.serverId);
}

/** The hosts a command's Paseo port takes beside the home (server/many-port.ts): those with a lead now (a token), and the
 *  one a start goes to (--host <name>, else the mission's host note). Each a lenient member, by a link of its own; a host
 *  whose link does not open in time is left out and named. A command with none of these opens no route. */
export async function hostMembers(cfg: Config, env: Record<string, string | undefined>, o: { ledgerDir: string; configFile: string; argv: string[]; also?: string[]; unanswered?: Set<string>; open?: typeof hostLink }): Promise<{ active: (port: PaseoPort) => PaseoPort; members: Member[]; offline: string[]; missed: string[]; close: () => Promise<void> }> {
  // also: hosts a caller must read though no lead there has a token now (the mediator: a host its unfinished deliveries name)
  const conf = knownHosts(o.ledgerDir, o.configFile), want = new Set([...hostsWithLeads(o.ledgerDir), ...(o.also ?? [])]);
  const alone = new Set<string>(), key = o.argv[o.argv[0] === "doer" ? 2 : 1] ?? "";
  if (ONE_HOST.includes(o.argv[0] ?? "")) {
    const store = tokenStore(leadTokensFile(o.ledgerDir)), its = (l: { mission: string }): boolean => l.mission === key;
    store.has((l) => { if (its(l)) alone.add(l.serverId); return false; });
    for (const l of [...store.parked(its), ...store.held(its)]) alone.add(l.serverId);
  }
  if (o.argv[0] === "doer") {
    const store = tokenStore(o.ledgerDir + "/.doer-tokens.json");
    store.has(b => { if (b.mission === o.argv[2]) { want.add(b.serverId); alone.add(b.serverId); } return false; });
    // a stop asks the host of each place: a lead that has moved left it on a host that may have no token now
    const [p = "", s = ""] = key.split("/");
    if (o.argv[1] === "stop" && s !== "") for (const hand of ["doer", "reviewer"] as const) {
      const all = crewBook(launchStore, o.ledgerDir, { p, s }, (line) => { throw new Error(line); }, hand).look();
      if (typeof all !== "string") for (const x of all) if (x.serverId !== "") { want.add(x.serverId); alone.add(x.serverId); }
    }
  }
  // An unpinned profile needs the candidate daemons before the first token exists. The command
  // keeps one port, so include them on its first open for placement and for the eventual start.
  for (const id of placementHosts(cfg, o.argv, conf)) want.add(id);
  // a retire asks each host again: it is how the human archives a lead on a host that is back
  let fresh = (_sid: string): boolean => o.argv[0] === "retire";
  // a migrate goes to its --host too (the host it leaves has the lead's token, so it is in want already)
  if ((o.argv[0] === "start" || ((o.argv[0] === "new" || o.argv[0] === "migrate") && o.argv.includes("--host"))) && o.argv[1]) {
    const at = o.argv.indexOf("--host"), named = at > 0 ? o.argv[at + 1] ?? "" : hostOfLedger(o.ledgerDir, o.argv[1]);
    const h = named === "" || named === "here" ? undefined : conf.find((x) => x.name === named) ?? conf.find((x) => x.serverId === named);
    if (h) { want.add(h.serverId); alone.add(h.serverId); fresh = (sid) => sid === h.serverId; }
  }
  const active = (port: PaseoPort): PaseoPort => activeRoster(o.ledgerDir, port);
  const members: Member[] = [], offline: string[] = [], missed: string[] = [], closers: (() => Promise<void>)[] = [];
  const confirm = o.argv[0] === "retire" && o.argv.includes("--accept-late-risk");
  const open = linkWithin(cfg, env, o.ledgerDir, { confirm, fresh, alone: (sid) => alone.has(sid), ...(o.open ? { open: o.open } : {}) });
  await Promise.all([...want].map(async (sid) => {
    const name = conf.find((h) => h.serverId === sid)?.name ?? sid.slice(0, 12);
    try {
      const l = await open(sid);
      members.push({ name: `host ${name}`, port: active(l.port), strict: false, serverId: sid });
      closers.push(l.close);
    } catch (err) {
      offline.push(name); missed.push(sid);
      if (confirm && err instanceof OfflineRoute && alone.has(sid)) {
        // Resolve in both directions. A label may also name another row in this very list.
        const rowsFor = (w: { serverId: string; key: string }) => err.hosts.filter((row) =>
          w.serverId ? row.serverId === w.serverId : row.serverId === w.key || row.label === w.key);
        const matches = hostWordsOf(o.configFile).map(rowsFor).filter((rows) => rows.some((row) => row.serverId === sid));
        if (matches.length === 1 && matches[0]?.length === 1) o.unanswered?.add(sid);
      }
    }
  }));
  return { active, members, offline, missed, close: async () => { await Promise.all(closers.map((c) => c().catch(() => {}))); } };
}
