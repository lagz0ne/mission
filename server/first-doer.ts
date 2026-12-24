// The controller starts the first doer the human asked for with its mission (shared/first-doer.ts), with no app and no
// browser. It is the one owner of that launch. Under the mission lock it finds the mission's one lead, writes down the ids
// it will use, sends one creation to the lead's daemon and confirms the doer from that daemon's own listing. Then it tells
// the lead, once. An answer that was lost is never repeated: only the daemon's final word that it made none, or a refusal
// before the call, ends an attempt. While a request is open it writes what each look found, so the human can retry, cancel
// or release only on what is true now; a doer that comes late is confirmed once, or reported, never given work beside
// another. Everything it needs is on disk, so a restart goes on from there.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { Line, PaseoPort, PortAgent } from "mission-core/types.ts";
import { DOER_ROLE } from "../shared/doer-brief.ts";
import { MAX_DOERS, remoteSlots } from "../shared/doer-slots.ts";
import { type Attempt, type FirstDoer, firstBrief, firstDoer, firstNotice, isDue, madeNone, type Reason } from "../shared/first-doer.ts";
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
/** Every daemon of this look and every agent it lists. */
interface Net { open: { id: string; port: PaseoPort; serverId: string | null }[]; rows: Seen[] }
/** The mission's one lead as its own daemon shows it now, and that daemon. */
interface Place extends Net { lead: Seen; port: PaseoPort; serverId: string | null; far: boolean }
/** What the attempts of a mission became. doer: the one doer that came, of this attempt; none: surely none was made;
 *  why: still unknown, or wrong (clear: nothing is being made, so the human may take the risk); null: nothing is open. */
type Found = { doer: Seen; attempt: Attempt } | { none: string; attempt: Attempt } | { why: string; clear: boolean } | null;
interface Work { key: string; p: string; s: string }

const tagOf = (a: PortAgent | undefined) => a?.metadata?.mission as Record<string, string> | undefined;
/** The first line of an error, short: it goes into a record the app shows. */
const words = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 300);
/** Starts the keeper. look: one look now, at every open request. close: no look starts after it; it waits a little for the last. */
export function keepFirstDoers(o: KeepFirstDoers): { look: () => Promise<void>; close: () => Promise<void> } {
  const now = o.now ?? Date.now, iso = (): string => new Date(now()).toISOString();
  const say = (line: string): void => o.say?.("first doer: " + line);
  // a request that does not move is looked at less and less often, up to a minute; it is in memory only, so a restart looks at once
  const slow = new Map<string, { n: number; at: number; line: string; mark: string }>();
  let busy: Promise<void> | null = null, closed = false;

  const record = (c: Config, w: Work) => firstDoer(launchStore, c.ledgerDir, w, (line) => { throw new Error(line); });
  const worksOf = (c: Config): Work[] => readdirSync(c.ledgerDir, { withFileTypes: true }).filter((d) => d.isDirectory() && c.projects[d.name] !== undefined)
    .flatMap((d) => readdirSync(`${c.ledgerDir}/${d.name}`).flatMap((f) => { const s = /^\.(.+)\.first-doer$/.exec(f)?.[1]; return s ? [{ key: `${d.name}/${s}`, p: d.name, s }] : []; }));

  /** Every daemon and its agents; else which one did not answer. */
  async function netOf(listed: boolean, routes: Route[]): Promise<Net | string> {
    if (!listed) return "the list of linked hosts did not come";
    const down = routes.find((x) => "error" in x);
    if (down && "error" in down) return `${down.name} does not answer: ${down.error}`;
    const known = routes.flatMap((x) => ("port" in x && x.id ? [{ id: x.id, port: x.port }] : []));
    if (!known.some((x) => x.id === "home") || known.length !== routes.length || new Set(known.map((x) => x.id)).size !== known.length) return "the daemons are not all known by name";
    const open = await Promise.all(known.map(async (x) => ({ ...x, serverId: (await x.port.serverId?.()) ?? (x.id === "home" ? null : x.id) })));
    return { open, rows: await readAll(open) };
  }
  const readAll = async (open: Net["open"]): Promise<Seen[]> => (await Promise.all(open.map(async (x) => (await x.port.agents("all")).map((a) => ({ ...a, host: x.id }))))).flat();

  /** The lead of the mission, when nothing speaks against it; else why it is not sure. */
  async function placeOf(c: Config, w: Work, r: FirstDoer, net: Net): Promise<Place | string> {
    const { open } = net;
    let { rows } = net;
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
    const { port, serverId } = open.find((x) => x.id === lead!.host)!;
    if (tagOf(lead) === undefined && !far && lead.labels.launch && lead.workspaceId) {
      await port.setAgentMetadata(lead.id, { mission: { key: w.key, project: w.p, slug: w.s, gen: lead.labels.gen ?? "", prev: lead.labels.prev ?? "", workspace: lead.workspaceId } });
      rows = await readAll(open);
      lead = rows.find((a) => a.id === lead!.id && a.host === "home") ?? lead;
    }
    const tag = tagOf(lead);
    if (tag?.key !== w.key || (tag.role ?? "lead") !== "lead" || !lead.workspaceId || tag.workspace !== lead.workspaceId) return "its lead has no birth tag for this workspace";
    const ws = (await port.workspaces("all")).filter((x) => x.id === lead!.workspaceId);
    if (ws.length !== 1 || (far && (ws[0]!.metadata["mission.onHost"] !== w.key || ws[0]!.metadata["mission.host"] !== far.serverId))) return "its lead's workspace is not the mission's";
    return { lead, port, open, rows, far: !!far, serverId };
  }

  /** What every attempt became, from the daemons themselves. at: the lead's place, or why it is not sure (then no doer is confirmed). */
  async function found(w: Work, r: FirstDoer, net: Net, at: Place | string): Promise<Found> {
    // (one of an earlier request that has its end is a doer like any other: plan counts it)
    const there = r.attempts.filter((a) => a.end !== "stopped" && a.requestId === r.requestId && net.rows.some((x) => x.id === a.agentId)), lost = r.attempts.filter((a) => a.end === null);
    const id7 = (a: Attempt): string => a.agentId.slice(0, 7), a = there[0];
    if (there.length > 1) return { clear: false, why: `two doers of this mission are there: ${there.map(id7).join(" and ")}. Neither is given work. Stop one: mission doer stop ${w.key} --id <id>` };
    if (a !== undefined) {
      const it = net.rows.filter((x) => x.id === a.agentId), one = it[0]!, tag = tagOf(one);
      if (typeof at !== "string" && it.length === 1 && one.host === at.lead.host && a.serverId === at.serverId && one.workspaceId === a.workspaceId && a.workspaceId === at.lead.workspaceId
        && one.labels.role === "doer" && one.labels.project === w.p && one.labels.mission === w.s && tag?.key === w.key && tag.role === "doer" && tag.workspace === a.workspaceId) return { doer: one, attempt: a };
      return { clear: false, why: `agent ${id7(a)} is there, but not in the place of this mission's doer` };
    }
    let clear = true;
    for (const x of lost) {
      const at0 = net.open.find((y) => y.serverId === x.serverId);
      if (!at0) return { clear: false, why: "the host its launch was sent to is not linked now" };
      const said = await at0.port.creation?.(x.id).catch(() => undefined);
      if (madeNone(said, x)) return { none: said?.error ?? "the daemon made no agent", attempt: x };
      // null: that daemon knows of no such creation; failed or completed: it works on it no more. All else may still make one.
      if (said === undefined || (said !== null && said.phase !== "failed" && said.phase !== "completed")) clear = false;
    }
    return lost.length === 0 ? null : { clear, why: "the launch was sent and its answer was lost. It is not sent again: the doer counts when its daemon lists it" };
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
    if (!at.rows.some((a) => a.id === r.doerId)) return F.lost(iso());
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
      if (!isDue(r, now())) return;
      const open = r.state === "pending" || r.state === "blocked", lost = r.attempts.some((a) => a.end === null);
      const unsure = (message: string): void => { if (r.state === "pending") F.wait({ code: lost ? "launch_unknown" : "lead_unconfirmed", message }, iso()); };
      const net = await netOf(listed, routes).catch((e) => words(e));
      if (typeof net === "string") { F.look({ at: iso(), ok: false, clear: false }); return unsure(net); }
      const at = await placeOf(c, w, r, net).catch((e) => words(e));
      if (open && typeof at !== "string") F.placed({ leadId: at.lead.id, serverId: at.serverId, workspaceId: at.lead.workspaceId! });
      // a launch of a request that was taken back since: what became of it is only written down, so its place comes free
      const past = (a: Attempt): boolean => r.state === "cancelled" || a.requestId !== r.requestId;
      const came = r.attempts.find((a) => a.end === null && past(a) && net.rows.some((x) => x.id === a.agentId));
      if (came) {
        const id7 = came.agentId.slice(0, 7);
        say(`${w.key}: a doer of a request that was taken back is there: ${id7}`);
        F.look({ at: iso(), ok: true, clear: false });
        return F.settle(came.id, "late", open ? r.reason : { code: "late_doer", message: `doer ${id7} came after this request was taken back. It has no work from Mission. Stop it: mission doer stop ${w.key} --id ${id7}` }, iso());
      }
      let got = r.state === "confirmed" ? null : await found(w, r, typeof at === "string" ? net : at, at);
      F.look({ at: iso(), ok: true, clear: got === null || ("why" in got && got.clear) });
      if (got !== null && "none" in got && past(got.attempt)) return F.settle(got.attempt.id, "no_create", r.reason, iso());
      if (r.state === "cancelled") return;
      if (r.state === "confirmed") {
        // a released launch that made its doer after all: said, and neither doer gets word from here
        const late = r.attempts.filter((a) => a.end === "released" && net.rows.some((x) => x.id === a.agentId)).map((a) => a.agentId.slice(0, 7));
        if (late.length > 0 && r.reason?.code !== "late_doer") say(`${w.key} has a late doer ${late.join(", ")} beside ${r.doerId?.slice(0, 7)}`);
        F.wait(late.length > 0 ? { code: "late_doer", message: `the released launch made its doer after all: ${late.join(", ")}, beside ${r.doerId?.slice(0, 7)}. It has no work from Mission. Stop the one you do not want: mission doer stop ${w.key} --id <id>` } : null, iso());
        return late.length > 0 || r.notified || typeof at === "string" ? undefined : await tell(c, w, at);
      }
      let chosen: { provider: string; thinking: string; mode: string } | undefined;
      if (got === null) {
        if (r.state === "blocked") return r.reason?.code === "late_doer" ? F.wait({ code: "released_unknown", message: "the doer that came late is gone again" }, iso()) : undefined;
        if (typeof at === "string") return unsure(at);
        const go = await plan(c, w, r, at).catch((e) => ({ wait: { code: "lead_unconfirmed", message: `the lead's daemon did not say what it can start: ${words(e)}` } }));
        if ("no" in go) { say(`${w.key} is blocked: ${go.no.message}`); return F.block(go.no, iso()); }
        if ("wait" in go) return F.wait(go.wait, iso());
        chosen = go;
        const a = F.begin({ serverId: at.serverId, workspaceId: at.lead.workspaceId! }, iso());
        const labels = { project: w.p, mission: w.s, role: "doer", ...(at.far ? { "paseo.parent-agent-id": at.lead.id } : {}) };
        const birth = { agentId: a.agentId, key: a.id, metadata: { mission: { key: w.key, project: w.p, slug: w.s, role: "doer", by: at.lead.id, workspace: a.workspaceId } } };
        let late: ReturnType<typeof setTimeout> | undefined;
        try {
          // a client whose connection went may never answer: the lock is not held for it
          await Promise.race([
            at.port.run({ workspace: a.workspaceId, provider: go.provider, mode: go.mode, thinking: go.thinking, title: `d: ${w.key}`, labels, prompt: DOER_ROLE + firstBrief(w, r.goal), birth }),
            new Promise((_, gone) => { late = setTimeout(() => gone(new Error("no answer in time")), o.launchMs ?? LAUNCH_MS); }),
          ]);
        } catch (e) {
          say(`${w.key}: ${words(e)}`);
          if (e instanceof BeforeCreate) return F.block({ code: e instanceof OldHost ? "place_unsupported" : "launch_refused", message: words(e) }, iso(), a.id);
        } finally { clearTimeout(late); }
        at.rows = [...at.rows.filter((x) => x.host !== at.lead.host), ...(await at.port.agents("all")).map((x) => ({ ...x, host: at.lead.host }))];
        got = await found(w, F.read()!, at, at);
        F.look({ at: iso(), ok: true, clear: got !== null && "why" in got && got.clear });
        if (got === null) return;
      }
      if ("none" in got) { say(`${w.key} is blocked: ${got.none}`); return F.block({ code: "launch_refused", message: words(got.none) }, iso(), got.attempt.id); }
      if ("why" in got) return F.wait({ code: r.state === "blocked" ? "late_doer" : "launch_unknown", message: got.why }, iso());
      if (typeof at === "string") return;
      const { doer, attempt } = got, file = `${c.ledgerDir}/${w.p}/${w.s}.jsonl`, line = `decided: doer ${doer.id} start:`;
      const lines: Line[] = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
      const model = chosen?.provider ?? (doer.model ? `${doer.provider}/${doer.model}` : doer.provider ?? "?");
      // the ledger line first: a stop between the two writes finds it there and does not write it again
      if (!lines.some((l) => typeof l.text === "string" && l.text.startsWith(line)))
        append(file, { t: iso(), by: "mission", stream: "-", kind: "step", text: `${line} model ${model}, effort ${chosen?.thinking ?? doer.thinking ?? "?"}, mode ${chosen?.mode ?? doer.mode ?? "?"}: asked by the human with the mission` });
      F.confirm(attempt.id, iso());
      say(`${w.key} has its doer ${doer.id.slice(0, 7)}`);
      await tell(c, w, at);
    } finally { await free(); }
  }

  async function lookOnce(all: boolean): Promise<void> {
    const c = o.cfg();
    if (!existsSync(c.ledgerDir)) return;
    // what a look can move, without the note of the look itself
    const mark = (w: Work): string => { try { return JSON.stringify({ ...record(c, w).read(), seen: null }); } catch { return ""; } };
    const failed = (w: Work, e: unknown): void => {
      const line = `${w.key}: ${words(e)}`, was = slow.get(w.key);
      if (was?.line !== line) say(line);
      slow.set(w.key, { n: was?.n ?? 0, at: was?.at ?? 0, line, mark: was?.mark ?? "" });
    };
    const works = worksOf(c).filter((w) => {
      const was = slow.get(w.key);
      // the human's retry, or any other change since, is looked at at once
      if (!all && was && was.at > now() && was.mark === mark(w)) return false;
      try { return isDue(record(c, w).read(), now()); } catch (e) { failed(w, e); return false; }
    });
    if (works.length === 0) return;
    const { ports, close, listed } = await o.ports();
    try {
      for (const w of works) {
        const before = mark(w);
        try { await step(c, w, listed !== false, ports); } catch (e) { failed(w, e); }
        const after = mark(w), n = after === before ? Math.min((slow.get(w.key)?.n ?? 0) + 1, 10) : 0;
        slow.set(w.key, { n, at: n === 0 ? 0 : now() + Math.min(EVERY_MS * 2 ** (n - 1), SLOW_MS), line: slow.get(w.key)?.line ?? "", mark: after });
      }
    } finally { await close().catch(() => {}); }
  }
  const start = (all: boolean): Promise<void> => (busy ??= lookOnce(all).catch((e) => say(words(e))).finally(() => { busy = null; }));
  const every = o.everyMs ?? EVERY_MS, timer: any = every > 0 ? setInterval(() => { if (!closed) void start(false); }, every) : undefined;
  timer?.unref?.();
  // a stop waits only a little for a launch that runs: what it sent is on disk
  return { look: () => start(true), close: async () => { closed = true; clearInterval(timer); if (busy) await Promise.race([busy, new Promise<void>((done) => { setTimeout(done, CLOSE_MS); })]); } };
}
