// The controller starts the first doer the human asked for with its mission (shared/first-doer.ts), with no app and no
// browser. It is the one owner of that launch. Under the mission lock it finds the mission's one lead, writes down the ids
// it will use, sends one creation to the lead's daemon and confirms the doer from that daemon's own listing. Then it tells
// the lead, once. An answer that was lost is never repeated: only the daemon's final word that it made none, or a refusal
// before the call, ends an attempt. Everything it needs is on disk, so a restart goes on from there.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { Line, PaseoPort, PortAgent } from "mission-core/types.ts";
import { DOER_ROLE } from "../shared/doer-brief.ts";
import { MAX_DOERS, remoteSlots } from "../shared/doer-slots.ts";
import { type Attempt, type FirstDoer, firstBrief, firstDoer, firstNotice, madeNone, type Reason } from "../shared/first-doer.ts";
import { BeforeCreate, homeLaunch, OldHost } from "../shared/home-launch.ts";
import { doerMode } from "../shared/provider-mode.ts";
import { type Config, DOER_MODES } from "./core/config.ts";
import { launchStore } from "./core/launch-store.ts";
import { append } from "./core/ledger-cmds.ts";
import { tryFlock } from "./core/lock.ts";
import { leadTokensFile, tokenStore } from "./lead-tokens.ts";

type Route = { name: string; id?: string; port: PaseoPort } | { name: string; error: string };
export interface KeepFirstDoers {
  /** the config, read at each look */
  cfg: () => Config;
  /** Mission's daemon ("home") and each online host linked to it, for one look (server/lead-mcp.ts) */
  ports: () => Promise<{ listed?: boolean; ports: Route[]; close: () => Promise<void> }>;
  say?: (line: string) => void;
  now?: () => number;
  /** 0: no clock of its own (the tests) */
  everyMs?: number;
  /** how long one creation may take before its answer counts as lost */
  launchMs?: number;
}
const EVERY_MS = 5_000, SLOW_MS = 60_000, LAUNCH_MS = 90_000, CLOSE_MS = 3_000;
type Seen = PortAgent & { host: string };
/** The mission's one lead as its own daemon shows it now, that daemon, and every agent of every daemon. */
interface Place { lead: Seen; port: PaseoPort; serverId: string | null; rows: Seen[]; far: boolean }
interface Work { key: string; p: string; s: string }

const tagOf = (a: PortAgent | undefined) => a?.metadata?.mission as Record<string, string> | undefined;
/** The first line of an error, short: it goes into a record the app shows. */
const words = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 300);
const isDue = (r: FirstDoer | null): r is FirstDoer => r !== null && (r.state === "pending" || (r.state === "confirmed" && !r.notified));

/** Starts the keeper. look: one look now, at every open request. close: no look starts after it; it waits a little for the last. */
export function keepFirstDoers(o: KeepFirstDoers): { look: () => Promise<void>; close: () => Promise<void> } {
  const now = o.now ?? Date.now, iso = (): string => new Date(now()).toISOString();
  const say = (line: string): void => o.say?.("first doer: " + line);
  // a request that does not move is looked at less and less often, up to a minute; it is in memory only, so a restart looks at once
  const slow = new Map<string, { n: number; at: number; line: string }>();
  let busy: Promise<void> | null = null, closed = false;

  const record = (c: Config, w: Work) => firstDoer(launchStore, c.ledgerDir, w, (line) => { throw new Error(line); });
  const worksOf = (c: Config): Work[] => readdirSync(c.ledgerDir, { withFileTypes: true }).filter((d) => d.isDirectory() && c.projects[d.name] !== undefined)
    .flatMap((d) => readdirSync(`${c.ledgerDir}/${d.name}`).flatMap((f) => { const s = /^\.(.+)\.first-doer$/.exec(f)?.[1]; return s ? [{ key: `${d.name}/${s}`, p: d.name, s }] : []; }));

  /** The lead of the mission, when nothing speaks against it; else why it is not sure. */
  async function placeOf(c: Config, w: Work, r: FirstDoer, listed: boolean, routes: Route[]): Promise<Place | string> {
    if (!listed) return "the list of linked hosts did not come";
    const down = routes.find((x) => "error" in x);
    if (down && "error" in down) return `${down.name} does not answer: ${down.error}`;
    const open = routes.flatMap((x) => ("port" in x && x.id ? [{ id: x.id, port: x.port }] : [])), home = open.find((x) => x.id === "home");
    if (!home || open.length !== routes.length || new Set(open.map((x) => x.id)).size !== open.length) return "the daemons are not all known by name";
    const read = async (): Promise<Seen[]> => (await Promise.all(open.map(async (x) => (await x.port.agents("all")).map((a) => ({ ...a, host: x.id }))))).flat();
    let rows = await read();
    // mission new may have lost the answer to its lead's launch: the launch's own label proves which one it is
    const launch = homeLaunch(launchStore, c.ledgerDir, w), at = rows.filter((a) => a.host === "home");
    if (launch.pending()) {
      if (!launch.confirm(at)) return "the lead's own launch is not confirmed";
    }
    const tokens = tokenStore(leadTokensFile(c.ledgerDir)), far = tokens.has((b) => b.mission === w.key);
    let bound = 0;
    tokens.has((b) => { if (b.mission === w.key) bound++; return false; });
    if (bound > 1 || tokens.held((b) => b.mission === w.key).length > 0) return "the lead is moving to another host";
    const leads = rows.filter((a) => a.labels.role === "lead" && a.labels.project === w.p && a.labels.mission === w.s), live = leads.filter((a) => a.status !== "closed");
    // a lead at rest between turns may show as closed: then only the one this request knows counts
    let lead = live.length === 1 ? live[0] : live.length === 0 ? leads.find((a) => a.id === r.leadId) : undefined;
    if (!lead) return live.length > 1 ? `it has ${live.length} open leads` : "no daemon lists its lead";
    if (rows.filter((a) => a.id === lead!.id).length !== 1) return "two daemons list its lead";
    if (far ? far.agentId !== lead.id || far.serverId !== lead.host : lead.host !== "home") return "its lead is not where the mission runs";
    const port = open.find((x) => x.id === lead!.host)!.port;
    if (tagOf(lead) === undefined && !far && lead.labels.launch && lead.workspaceId) {
      await port.setAgentMetadata(lead.id, { mission: { key: w.key, project: w.p, slug: w.s, gen: lead.labels.gen ?? "", prev: lead.labels.prev ?? "", workspace: lead.workspaceId } });
      rows = await read();
      lead = rows.find((a) => a.id === lead!.id && a.host === "home") ?? lead;
    }
    const tag = tagOf(lead);
    if (tag?.key !== w.key || (tag.role ?? "lead") !== "lead" || !lead.workspaceId || tag.workspace !== lead.workspaceId) return "its lead has no birth tag for this workspace";
    const ws = (await port.workspaces("all")).filter((x) => x.id === lead!.workspaceId);
    if (ws.length !== 1 || (far && (ws[0]!.metadata["mission.onHost"] !== w.key || ws[0]!.metadata["mission.host"] !== far.serverId))) return "its lead's workspace is not the mission's";
    return { lead, port, rows, far: !!far, serverId: (await port.serverId?.()) ?? (far ? far.serverId : null) };
  }

  /** What the attempt became, from its own daemon: the doer in its place, surely none, or still unknown. */
  async function outcome(w: Work, r: FirstDoer, a: Attempt, at: Place, rows: Seen[]): Promise<{ doer: Seen } | { none: string } | { why: string }> {
    const it = rows.filter((x) => x.id === a.agentId), one = it[0], tag = tagOf(one);
    if (one !== undefined) {
      const ours = it.length === 1 && one.host === at.lead.host && a.serverId === at.serverId && one.workspaceId === a.workspaceId && a.workspaceId === at.lead.workspaceId
        && one.labels.role === "doer" && one.labels.project === w.p && one.labels.mission === w.s && tag?.key === w.key && tag.role === "doer" && tag.workspace === a.workspaceId;
      const twin = r.attempts.find((x) => x.id !== a.id && rows.some((y) => y.id === x.agentId));
      if (twin) return { why: `two doers of this mission are there: ${a.agentId.slice(0, 7)} and ${twin.agentId.slice(0, 7)}. Neither is given work` };
      return ours ? { doer: one } : { why: `agent ${a.agentId.slice(0, 7)} is there, but not in the place of this mission's doer` };
    }
    if (a.serverId !== at.serverId) return { why: "it was sent to another host than the lead's" };
    const said = await at.port.creation?.(a.id).catch(() => undefined);
    if (madeNone(said, a)) return { none: said?.error ?? "the daemon made no agent" };
    return { why: "the launch was sent and its answer was lost. It is not sent again: the doer counts when its daemon lists it" };
  }

  /** Why no doer can be started here now, or what to start. */
  async function plan(c: Config, w: Work, r: FirstDoer, at: Place): Promise<{ provider: string; thinking: string; mode: string } | { no: Reason } | { wait: Reason }> {
    const no = (code: string, message: string) => ({ no: { code, message } });
    const tokens = `${c.ledgerDir}/.doer-tokens.json`, held = remoteSlots(existsSync(tokens) ? readFileSync(tokens, "utf8") : null, w.key);
    const team = new Set([...at.rows.filter((a) => a.labels.role === "doer" && a.labels.project === w.p && a.labels.mission === w.s).map((a) => a.id), ...held.map((a) => a.id)]);
    if (team.size > 0) return no("slot_full", `${w.key} already has ${team.size} of at most ${MAX_DOERS} doers (${[...team].map((x) => x.slice(0, 7)).join(", ")}): the first place is taken`);
    // on a host: the account its lead runs on there (the config's doer may be an account of this machine only)
    const { lead, port } = at, own = at.far && lead.provider ? (lead.model ? `${lead.provider}/${lead.model}` : lead.provider) : "";
    const provider = r.model ?? (own || (c.doer ?? c.lead)), account = provider.split("/")[0]!, cap = c.doerModes ?? DOER_MODES;
    const have = await port.providers?.();
    if (have && !have.includes(account)) return no("account_out", `the account ${account} is not on this host, or is turned off there`);
    const full = (await port.usage?.().catch(() => []) ?? []).find((u) => u.id === account)?.windows.find((x) => (x.usedPct ?? 0) >= 100);
    if (full) return no("account_out", `the account ${account} has no room left (${full.id}${full.resetsAt ? ", back at " + full.resetsAt : ""})`);
    try {
      const mode = await doerMode(port, "", { provider, firstMode: cap[0] ?? "auto", explicit: r.mode ?? undefined, cap, key: w.key }, (line) => { throw new Error(line); });
      return { provider, mode, thinking: r.effort ?? c.thinking };
    } catch (e) {
      const said = words(e);
      return said.startsWith("cannot check") ? { wait: { code: "permission_refused", message: said } } : no("permission_refused", said);
    }
  }

  async function tell(c: Config, w: Work, at: Place): Promise<void> {
    const F = record(c, w), r = F.read();
    if (r?.state !== "confirmed" || r.notified || r.doerId === null) return;
    const to = at.lead.id;
    if (!(await at.port.messageSeen?.(to, r.noticeId, r.since).catch(() => false))) {
      const got = await at.port.send(to, firstNotice(r.doerId), { steer: false, from: "", messageId: r.noticeId });
      if (got?.deliveryStatus === "rejected" || got?.deliveryStatus === "failed") throw new Error(`the lead's daemon did not take the notice (${got.deliveryStatus})`);
    }
    F.told();
    say(`the lead of ${w.key} (${to.slice(0, 7)}) has the notice of doer ${r.doerId.slice(0, 7)}`);
  }

  /** One request, under its mission's lock. */
  async function step(c: Config, w: Work, listed: boolean, routes: Route[]): Promise<void> {
    const free = await tryFlock(`${c.ledgerDir}/${w.p}/.${w.s}.lock`, 0);
    if (free === "busy") return;
    try {
      const F = record(c, w), r = F.read();
      if (!isDue(r)) return;
      let sent = r.attempts.find((a) => a.end === null);
      const unsure = (message: string): void => F.wait({ code: sent ? "launch_unknown" : "lead_unconfirmed", message }, iso());
      const at = await placeOf(c, w, r, listed, routes).catch((e) => words(e));
      if (typeof at === "string") return unsure(at);
      F.placed({ leadId: at.lead.id, serverId: at.serverId, workspaceId: at.lead.workspaceId! });
      if (r.state === "confirmed") return await tell(c, w, at);
      let rows = at.rows, chosen: { provider: string; thinking: string; mode: string } | undefined;
      if (!sent) {
        const go = await plan(c, w, r, at).catch((e) => ({ wait: { code: "lead_unconfirmed", message: `the lead's daemon did not say what it can start: ${words(e)}` } }));
        if ("no" in go) { say(`${w.key} is blocked: ${go.no.message}`); return F.block(go.no, iso()); }
        if ("wait" in go) return F.wait(go.wait, iso());
        chosen = go;
        const a = sent = F.begin({ serverId: at.serverId, workspaceId: at.lead.workspaceId! }, iso());
        const labels = { project: w.p, mission: w.s, role: "doer", ...(at.far ? { "paseo.parent-agent-id": at.lead.id } : {}) };
        const birth = { agentId: a.agentId, key: a.id, metadata: { mission: { key: w.key, project: w.p, slug: w.s, role: "doer", by: at.lead.id, workspace: a.workspaceId } } };
        let late: ReturnType<typeof setTimeout> | undefined;
        try {
          // a client whose connection went may never answer: the lock is not held for it
          await Promise.race([
            at.port.run({ workspace: a.workspaceId, provider: go.provider, mode: go.mode, thinking: go.thinking, title: `d: ${w.key}`, labels, prompt: DOER_ROLE + firstBrief(w, r.goal), birth }),
            new Promise((_, lost) => { late = setTimeout(() => lost(new Error("no answer in time")), o.launchMs ?? LAUNCH_MS); }),
          ]);
        } catch (e) {
          say(`${w.key}: ${words(e)}`);
          if (e instanceof BeforeCreate) return F.block({ code: e instanceof OldHost ? "place_unsupported" : "launch_refused", message: words(e) }, iso(), a.id);
        } finally { clearTimeout(late); }
        rows = [...at.rows.filter((x) => x.host !== at.lead.host), ...(await at.port.agents("all")).map((x) => ({ ...x, host: at.lead.host }))];
      }
      const got = await outcome(w, r, sent, at, rows);
      if ("none" in got) { say(`${w.key} is blocked: ${got.none}`); return F.block({ code: "launch_refused", message: words(got.none) }, iso(), sent.id); }
      if ("why" in got) return unsure(got.why);
      const { doer } = got, file = `${c.ledgerDir}/${w.p}/${w.s}.jsonl`, line = `decided: doer ${doer.id} start:`;
      const lines: Line[] = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
      const model = chosen?.provider ?? (doer.model ? `${doer.provider}/${doer.model}` : doer.provider ?? "?");
      // the ledger line first: a stop between the two writes finds it there and does not write it again
      if (!lines.some((l) => typeof l.text === "string" && l.text.startsWith(line)))
        append(file, { t: iso(), by: "mission", stream: "-", kind: "step", text: `${line} model ${model}, effort ${chosen?.thinking ?? doer.thinking ?? "?"}, mode ${chosen?.mode ?? doer.mode ?? "?"}: asked by the human with the mission` });
      F.confirm(sent.id, iso());
      say(`${w.key} has its doer ${doer.id.slice(0, 7)}`);
      await tell(c, w, at);
    } finally { await free(); }
  }

  async function lookOnce(all: boolean): Promise<void> {
    const c = o.cfg();
    if (!existsSync(c.ledgerDir)) return;
    const mark = (w: Work): string => launchStore.read(`${c.ledgerDir}/${w.p}/.${w.s}.first-doer`) ?? "";
    const failed = (w: Work, e: unknown): void => {
      const line = `${w.key}: ${words(e)}`, was = slow.get(w.key);
      if (was?.line !== line) say(line);
      slow.set(w.key, { n: was?.n ?? 0, at: was?.at ?? 0, line });
    };
    const works = worksOf(c).filter((w) => {
      if (!all && (slow.get(w.key)?.at ?? 0) > now()) return false;
      try { return isDue(record(c, w).read()); } catch (e) { failed(w, e); return false; }
    });
    if (works.length === 0) return;
    const { ports, close, listed } = await o.ports();
    try {
      for (const w of works) {
        const before = mark(w);
        try { await step(c, w, listed !== false, ports); } catch (e) { failed(w, e); }
        const n = mark(w) === before ? Math.min((slow.get(w.key)?.n ?? 0) + 1, 10) : 0;
        slow.set(w.key, { n, at: n === 0 ? 0 : now() + Math.min(EVERY_MS * 2 ** (n - 1), SLOW_MS), line: slow.get(w.key)?.line ?? "" });
      }
    } finally { await close().catch(() => {}); }
  }
  const start = (all: boolean): Promise<void> => (busy ??= lookOnce(all).catch((e) => say(words(e))).finally(() => { busy = null; }));
  const every = o.everyMs ?? EVERY_MS, timer: any = every > 0 ? setInterval(() => { if (!closed) void start(false); }, every) : undefined;
  timer?.unref?.();
  // a stop waits only a little for a launch that runs: what it sent is on disk
  return { look: () => start(true), close: async () => { closed = true; clearInterval(timer); if (busy) await Promise.race([busy, new Promise<void>((done) => { setTimeout(done, CLOSE_MS); })]); } };
}
