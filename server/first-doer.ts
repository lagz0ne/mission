import { selectRole } from "./start-role.ts";
import { roleStart, startSays as roleSays } from "../shared/role-starts.ts";
import { hostChildSession, ownHome, toolSession } from "../shared/tool-session.ts";
// The controller starts the first doer the human asked for with its mission (shared/first-doer.ts), with no app and no
// browser. It is the one owner of that launch. Under the mission lock it finds the mission's one lead, writes down the ids
// it will use, sends one creation to the lead's daemon and confirms the doer from that daemon's own listing. Then it tells
// the lead, once. An answer that was lost is never repeated: only the daemon's final word that it made none, or a refusal
// before the call, ends an attempt. While a request is open it writes what each look found, so the human can retry, cancel
// or release only on what is true now; a doer that comes late is confirmed once, or reported, never given work beside
// another. Everything it needs is on disk, so a restart goes on from there.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { Limit } from "mission-core/accounts.ts";
import { configAnswer } from "mission-core/answer.ts";
import { assignedTo, profileGate, rowsNow } from "mission-core/profile.ts";
import type { Line, PaseoPort, PortAgent, PortUsage } from "mission-core/types.ts";
import { cameAfterAll, crewBook, NONE_CAME, old, PLACED, placedDoer, placeOf as holds, standing } from "../shared/crew.ts";
import { DOER_ROLE } from "../shared/doer-brief.ts";
import { MAX_DOERS, pageIds, remoteSlots } from "../shared/doer-slots.ts";
import { type Attempt, type FirstDoer, firstBrief, firstDoer, firstNotice, isDue, isPast, madeNone, type Reason } from "../shared/first-doer.ts";
import { BeforeCreate, coldRetry, coldSays, homeLaunch, OldHost, Unheard } from "../shared/home-launch.ts";
import { limitCounts, sameModel, windowCounts } from "../shared/model-window.ts";
import { NO_MODE } from "../shared/boxed-check.ts";
import { isLayer } from "../shared/profile.ts";
import { noAnswer, SILENT } from "../shared/no-answer.ts";
import { doerMode, doerOnlyRefusal, guardSays } from "../shared/provider-mode.ts";
import { doerWords } from "../shared/role-defaults.ts";
import { startGate, type Wanted } from "../shared/start-gate.ts";
import { type Config, DOER_MODES } from "./core/config.ts";
import { worktreeOf } from "./core/ctx.ts";
import { launchStore } from "./core/launch-store.ts";
import { append } from "./core/ledger-cmds.ts";
import { tryFlock } from "./core/lock.ts";
import { runProgram } from "./run-program.ts";
import { pageText } from "./core/pair.ts";
import { leadTokensFile, tokenStore } from "./lead-tokens.ts";

type Route = { name: string; id?: string; port: PaseoPort } | { name: string; error: string };
export interface KeepFirstDoers {
  /** the config, read at each look */
  cfg: () => Config;
  /** Mission's daemon ("home") and each online host linked to it, for one look (server/lead-mcp.ts) */
  ports: () => Promise<{ listed?: boolean; ports: Route[]; close: () => Promise<void> }>;
  /** the limits of one model that hold on a host, by its id (server/account-memory.ts); none: not known */
  models?: (host: string) => Limit[];
  /** the accounts' windows that hold full on a host although usage, asked for at asked, does not say so (the same); none: not known */
  full?: (host: string, usage: PortUsage[], asked: number) => Limit[];
  say?: (line: string) => void;
  now?: () => number;
  /** runs a program: the login kit's launcher for a profile (src/mission/profile.ts) */
  exec?: typeof runProgram;
  /** 0: no clock of its own (the tests) */
  everyMs?: number;
  /** how long one creation may take before its answer counts as lost */
  launchMs?: number;
}
const EVERY_MS = 5_000, SLOW_MS = 60_000, LAUNCH_MS = 90_000, CLOSE_MS = 3_000;
/** With rotation a usage read with no answer holds a first doer this long; then it goes as it does without rotation. */
const USAGE_MS = 10 * 60_000;
type Seen = PortAgent & { host: string };
/** Every daemon of this look and every agent it lists. */
interface Net { open: { id: string; port: PaseoPort; serverId: string | null }[]; rows: Seen[] }
/** The mission's one lead as its own daemon shows it now, and that daemon. */
interface Place extends Net { lead: Seen; port: PaseoPort; serverId: string | null; far: boolean }
/** What the attempts of a mission became. doer: the one doer that came, of this attempt; none: surely none was made;
 *  why: still unknown, or wrong; "": nothing is open. clear: nothing is being made, so the human may take the risk. */
type Found = { doer: Seen; attempt: Attempt; clear: boolean } | Made;
type Made = { none: string; attempt: Attempt; clear: boolean } | { why: string; clear: boolean };
interface Work { key: string; p: string; s: string }

const tagOf = (a: PortAgent | undefined) => a?.metadata?.mission as Record<string, string> | undefined;
/** The first line of an error, short: it goes into a record the app shows. */
const words = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 300);
/** Starts the keeper. look: one look now, at every open request. close: no look starts after it; it waits a little for the last. */
export function keepFirstDoers(o: KeepFirstDoers): { look: () => Promise<void>; close: () => Promise<void> } {
  const now = o.now ?? Date.now, iso = (): string => new Date(now()).toISOString();
  const exec = o.exec ?? runProgram, readText = (path: string): string | null => { try { return readFileSync(path, "utf8"); } catch { return null; } };
  const say = (line: string): void => o.say?.("first doer: " + line);
  // a request that does not move is looked at less and less often, up to a minute; it is in memory only, so a restart looks at once
  const slow = new Map<string, { n: number; at: number; line: string; mark: string }>();
  let busy: Promise<void> | null = null, closed = false;

  const record = (c: Config, w: Work) => firstDoer(launchStore, c.ledgerDir, w, (line) => { throw new Error(line); });
  const places = (c: Config, w: Work) => crewBook(launchStore, c.ledgerDir, w, (line) => { throw new Error(line); });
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
    // The mission's own word says which agent it is, at rest or not: the token of a lead that is on a host, the lead its
    // own command wrote here, else the label that lead was sent with. The labels of an agent alone say nothing.
    const named = far ? far.agentId : r.leadId, leads = rows.filter((a) => a.labels.role === "lead" && a.labels.project === w.p && a.labels.mission === w.s
      && (named !== null ? a.id === named : r.launch !== null && a.labels.launch === r.launch));
    let lead = leads[0];
    if (!lead) return "no daemon lists its lead";
    if (leads.length !== 1 || rows.filter((a) => a.id === lead!.id).length !== 1) return "two agents are listed as its lead";
    if (far ? far.agentId !== lead.id || far.serverId !== lead.host : lead.host !== "home") return "its lead is not where the mission runs";
    const { port, serverId } = open.find((x) => x.id === lead!.host)!;
    if (tagOf(lead) === undefined && !far && r.launch !== null && lead.labels.launch === r.launch && lead.workspaceId) {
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

  /** What the daemons say of the creations nobody saw the doer of, the released ones too. */
  async function made(net: Net, all: Attempt[]): Promise<Made> {
    let clear = true, why = "", none: { none: string; attempt: Attempt } | null = null;
    for (const x of all.filter((a) => a.end === null || a.end === "released")) {
      const at = net.open.find((y) => y.serverId === x.serverId), said = await at?.port.creation?.(x.id).catch(() => undefined);
      // the one nobody has given up counts first
      if (madeNone(said, x)) { if (none === null || x.end === null) none = { none: said?.error ?? "the daemon made no agent", attempt: x }; continue; }
      // null: that daemon knows of no such creation; failed or completed: it works on it no more. All else may still make one.
      // Not for good: after a day neither a host that is linked no more nor a creation that never ends keeps a lost launch
      // from the human's release. A launch that was released is asked about as long as its daemon says it runs.
      const runs = !at || said === undefined || (said !== null && said.phase !== "failed" && said.phase !== "completed");
      if (runs && !(isPast(x, now()) && (!at || x.end === null))) clear = false;
      if (x.end === null) why = at ? "the launch was sent and its answer was lost. It is not sent again: the doer counts when its daemon lists it" : "the host its launch was sent to is not linked now";
    }
    return none ? { ...none, clear } : { why, clear };
  }

  /** What every attempt of an open request became, from the daemons themselves. at: the lead's place, or why it is not sure (then no doer is confirmed). */
  async function found(w: Work, r: FirstDoer, net: Net, at: Place | string): Promise<Found> {
    // (one of an earlier request that has its end is a doer like any other: plan counts it)
    const there = r.attempts.filter((a) => a.end !== "stopped" && a.requestId === r.requestId && net.rows.some((x) => x.id === a.agentId));
    const id7 = (a: Attempt): string => a.agentId.slice(0, 7), a = there[0];
    if (there.length > 1) return { clear: false, why: `two doers of this mission are there: ${there.map(id7).join(" and ")}. Neither is given work. Stop one: mission doer stop ${w.key} --id <id>` };
    if (a !== undefined) {
      const it = net.rows.filter((x) => x.id === a.agentId), one = it[0]!, tag = tagOf(one);
      if (typeof at !== "string" && it.length === 1 && one.host === at.lead.host && a.serverId === at.serverId && one.workspaceId === a.workspaceId && a.workspaceId === at.lead.workspaceId
        && one.labels.role === "doer" && one.labels.project === w.p && one.labels.mission === w.s && tag?.key === w.key && tag.role === "doer" && tag.workspace === a.workspaceId) return { doer: one, attempt: a, clear: false };
      return { clear: false, why: `agent ${id7(a)} is there, but not in the place of this mission's doer` };
    }
    return made(net, r.attempts);
  }

  /** what stands now says whether a profile doer still may start (src/mission/profile.ts) */
  interface Held { still(): Promise<Reason | null> }

  /** Why no doer can be started here now, or what to start. */
  async function plan(c: Config, w: Work, r: FirstDoer, at: Place, usageHeard: (answered: boolean) => void): Promise<({ provider: string; thinking: string; mode: string; said: string[]; runs?: string; asked: Wanted } & Held) | { no: Reason } | { wait: Reason }> {
    const no = (code: string, message: string) => ({ no: { code, message } });
    const tokens = `${c.ledgerDir}/.doer-tokens.json`, held = remoteSlots(existsSync(tokens) ? readFileSync(tokens, "utf8") : null, w.key);
    const named = pageIds(pageText({ hd: worktreeOf({ cfg: c }, w).dir || c.projects[w.p]!, s: w.s }));
    const team = new Set([...at.rows.filter((a) => a.labels.role === "doer" && a.labels.project === w.p && a.labels.mission === w.s && placedDoer(a, w.key, named)).map((a) => a.id), ...held.map((a) => a.id),
      ...standing(places(c, w).read(), (i) => !at.rows.some((a) => a.id === i && placedDoer(a, w.key, named))).map((a) => a.agentId)]);
    if (team.size > 0) return no("slot_full", `${w.key} already has ${team.size} of at most ${MAX_DOERS} doers (${[...team].map((x) => x.slice(0, 7)).join(", ")}): the first place is taken`);
    // on a host: the account its lead runs on there (the config's doer may be an account of this machine only)
    const { lead, port } = at, own = at.far && lead.provider ? (lead.model ? `${lead.provider}/${lead.model}` : lead.provider) : "";
    const requestedAt = now();
    const holds = !!c.rotation && !(r.silentSince !== undefined && requestedAt - Date.parse(r.silentSince) >= USAGE_MS);
    const choice = c.roleStarts ? await selectRole(c, { key: w.key, role: "doer", given: r, port, workspace: lead.workspaceId ?? "", server: lead.host,
      dir: lead.cwd ?? c.projects[w.p] ?? "", now: requestedAt, late: !holds, usageHeard, home: at.far ? at.open.find((x) => x.id === "home")?.port : undefined,
      extra: (usage) => [...(o.models?.(lead.host) ?? []), ...(o.full?.(lead.host, usage, requestedAt) ?? [])] }) : null;
    // what was asked for, before any pick: the request, else the row of roleStarts, else the config's words (shared/start-gate.ts)
    // on a host the doer runs on its lead's login: that is a pick too, so the config's word stays what was asked
    const word = r.model ?? choice?.row?.model ?? c.doer ?? c.lead, home0 = at.far ? at.open.find((x) => x.id === "home")?.port : undefined;
    const wants: Wanted = { provider: word, ...(c.doerOnly?.[word.split("/")[0] ?? ""] ? {} : { mode: r.mode ?? choice?.row?.mode ?? c.doerMode ?? (c.doerModes ?? DOER_MODES)[0] ?? "auto" }),
      ...(r.model !== null ? { named: true } : {}), ...(r.mode !== null ? { modeNamed: true } : {}), ...(home0 ? { from: home0, leads: own.split("/")[0] ?? "" } : {}) };
    const fresh = (): unknown => rowsNow(c, readText);
    // every way out of here that starts something goes through this
    const gated = async <G extends { provider: string; thinking: string; mode: string }>(go: G): Promise<(G & Held) | { no: Reason }> => {
      const gate = await profileGate({ key: w.key, fresh, loaded: c, provider: go.provider, effort: go.thinking, ...(r.model !== null ? { named: r.model } : {}), far: at.far, host: at.lead.host, on: at.port, workspace: lead.workspaceId ?? "", dir: lead.cwd ?? c.projects[w.p] ?? "", exec });
      return "no" in gate ? { no: gate.no } : { ...go, still: gate.still };
    };
    if (choice?.start) {
      const go = { ...choice.start, said: [roleSays("doer", choice.why, choice.start.provider)], asked: wants };
      return gated(go);
    }
    if (choice?.why) say(w.key + ": " + roleSays("doer", choice.why));
    const provider = r.model ?? (own || (c.doer ?? c.lead)), account = provider.split("/")[0]!, cap = c.doerModes ?? DOER_MODES;
    // a profile of the login layer is judged by its own gate (src/mission/profile.ts): what it holds and how full it is are
    // the layer's to say
    const assigned = assignedTo(fresh() ?? c, w.key), layered = isLayer(provider) || assigned !== "";
    // something else than the assigned profile would run: the gate says so, before the checks of that account
    if (assigned !== "" && account !== assigned) return gated({ provider, thinking: r.effort ?? c.thinking, mode: "", said: [], asked: wants });
    // a provider for doers only: named by the human, at its own effort, with no mode, on this machine and with its guard
    const only = c.doerOnly?.[account];
    if (only) {
      const shut = doerOnlyRefusal(only, { provider, hand: "doer", named: r.model !== null, effort: r.effort ?? undefined, mode: r.mode ?? undefined });
      if (shut !== "") return no("permission_refused", shut);
      if (at.far) return no("place_unsupported", `${account} starts only on this machine for now: the lead of ${w.key} runs on another host`);
    }
    const have = layered ? undefined : await port.providers?.();
    if (have && !have.includes(account)) return no("account_out", `the account ${account} is not on this host, or is turned off there`);
    const model = provider.split("/").slice(1).join("/"), hit = layered ? undefined : o.models?.(lead.host).find((l) => l.id === account && sameModel(l.model ?? "", model));
    if (hit) return no("account_out", `the account ${account} is at its ${hit.model} limit until ${new Date(hit.until).toISOString()}`);
    // with rotation a usage read with no answer is not "room": the request waits, for so long (shared/no-answer.ts)
    const asked = now(), read = layered ? undefined : port.usage?.(holds);
    read?.then(() => usageHeard(true), (e: unknown) => { if (noAnswer(e)) usageHeard(false); });
    const usage = read ? await read.catch((e: unknown) => (holds && noAnswer(e) ? null : [])) : [];
    if (!usage) return { wait: { code: "lead_unconfirmed", message: SILENT } };
    // full now, or kept as full: the last that ends says until when. One with no reset time runs, one whose reset has passed is over
    const full = [...(usage.find((u) => u.id === account)?.windows ?? []).filter((x) => (x.usedPct ?? 0) >= 100 && windowCounts(x.id, model) && !(Date.parse(x.resetsAt) <= now()))
      .map((x) => ({ until: Date.parse(x.resetsAt) || 0, says: x.id + (x.resetsAt ? ", back at " + x.resetsAt : "") })),
    ...(layered ? [] : o.full?.(lead.host, usage, asked) ?? []).filter((l) => l.id === account && (l.model === undefined || limitCounts(l.model, model)))
      .map((l) => ({ until: l.until, says: `${l.why}, back at ${new Date(l.until).toISOString()}` }))].toSorted((a, b) => b.until - a.until)[0];
    if (full) return no("account_out", `the account ${account} has no room left (${full.says})`);
    if (only) {
      const dir = (await port.workspaces("all")).find((x) => x.id === lead.workspaceId)?.dir ?? "", shut = guardSays(provider, await port.providerModels?.(account, dir).catch(() => undefined));
      return shut !== "" ? no("launch_refused", shut) : gated({ provider, mode: "", thinking: only.effort, said: [], runs: account, asked: wants });
    }
    // a profile named with no row: its mode waits for the daemon's config, as with a row (src/mission/role-pick.ts)
    if (layered) await configAnswer(port);
    const { thinking, firstMode, said } = await doerWords(c, provider, r, port, at.far ? at.open.find((x) => x.id === "home")!.port : undefined);
    try {
      const mode = await doerMode(port, "", { provider, firstMode, explicit: r.mode ?? undefined, cap, key: w.key }, (line) => { throw new Error(line); });
      if (choice) said.push(roleSays("doer", "", provider));
      return gated({ provider, mode, thinking: r.effort ?? thinking, said, asked: wants });
    } catch (e) {
      const why = words(e);
      return why.startsWith("cannot check") ? { wait: { code: "permission_refused", message: why } } : no("permission_refused", why);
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

  const startSays = (x: { provider: string; thinking: string; mode: string; said: string[] }): string => `model ${x.provider}, effort ${x.thinking}, mode ${x.mode || NO_MODE}: asked by the human with the mission${x.said.map((y) => "; " + y).join("")}`;
  /** A line of the ledger that says one thing of a doer, once. after: only when that is there. */
  const lineOf = (c: Config, w: Work, id: string, verb: "start" | "stop", text: string, after = ""): void => {
    const file = `${c.ledgerDir}/${w.p}/${w.s}.jsonl`, has = (v: string): boolean => lines.some((l) => typeof l.text === "string" && l.text.startsWith(`decided: doer ${id} ${v}:`));
    const lines: Line[] = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    const anew = verb === "start" ? cameAfterAll(lines, "doer", id) : "";
    if (anew !== "" || (!has(verb) && (after === "" || has(after)))) append(file, { t: iso(), by: "mission", stream: "-", kind: "step", text: anew || `decided: doer ${id} ${verb}: ${text}` });
  };
  /** One request, under its mission's lock. busy: a command holds that lock, so nothing was looked at. */
  async function step(c: Config, w: Work, listed: boolean, routes: Route[]): Promise<"busy" | void> {
    const free = await tryFlock(`${c.ledgerDir}/${w.p}/.${w.s}.lock`, 0);
    if (free === "busy") return free;
    let ends = (): void => {};
    try {
      const F = record(c, w);
      let r = F.read();
      if (!isDue(r, now())) return;
      ends = () => { for (const x of F.read()?.attempts ?? []) if (x.end === "no_create") { lineOf(c, w, x.agentId, "stop", NONE_CAME("doer"), "start"); } };
      const open = r.state === "pending" || r.state === "blocked", lost = r.attempts.some((a) => a.end === null), requestId = r.requestId;
      const unsure = (message: string): void => { if (F.read()?.state === "pending") F.wait({ code: lost ? "launch_unknown" : "lead_unconfirmed", message }, iso()); };
      const net = await netOf(listed, routes).catch((e) => words(e));
      if (typeof net === "string") { F.look({ at: iso(), ok: false, clear: false }); return unsure(net); }
      const at = await placeOf(c, w, r, net).catch((e) => words(e)), here = (a: Attempt): boolean => net.rows.some((x) => x.id === a.agentId), id7 = (a: Attempt): string => a.agentId.slice(0, 7);
      if (typeof at !== "string") F.placed({ leadId: at.lead.id, serverId: at.serverId, workspaceId: at.lead.workspaceId! });
      // a launch nobody waits for now: of a request that was taken back since, or beside the doer that was confirmed. What
      // became of it is written down, so its place comes free
      const past = (a: Attempt): boolean => !open || a.requestId !== requestId;
      const came = r.attempts.filter((a) => (a.end === null || (a.end === "released" && !open)) && past(a) && here(a));
      for (const a of came) { say(`${w.key}: a doer nobody waits for came late: ${id7(a)}`); F.settle(a.id, "late", r.reason, iso()); }
      if (came.length > 0 && open) return F.look({ at: iso(), ok: true, clear: false });
      r = F.read()!;
      if (!open) {
        const got = await made(net, r.attempts);
        F.look({ at: iso(), ok: true, clear: got.clear });
        if ("none" in got) return F.settle(got.attempt.id, "no_create", r.reason, iso());
        // a launch that made its doer after all: said while it is there, and neither doer gets word from here
        const late = r.attempts.filter((a) => a.end === "late" && here(a)).map(id7).join(", "), first = r.attempts.find((a) => a.agentId === r!.doerId && here(a));
        F.wait(late !== "" ? { code: "late_doer", message: first ? `a lost launch made its doer after all: ${late}, beside ${id7(first)}. It has no work from Mission. Stop the one you do not want: mission doer stop ${w.key} --id <id>`
          : `doer ${late} came after this request was over. It has no work from Mission. Stop it: mission doer stop ${w.key} --id <id>` } : r.reason?.code === "late_doer" ? null : r.reason, iso());
        return late !== "" || r.state !== "confirmed" || r.notified || typeof at === "string" ? undefined : await tell(c, w, at);
      }
      let got = await found(w, r, typeof at === "string" ? net : at, at);
      F.look({ at: iso(), ok: true, clear: got.clear });
      if ("none" in got && (past(got.attempt) || got.attempt.end === "released"))
        return F.settle(got.attempt.id, "no_create", r.state === "blocked" && !past(got.attempt) ? { code: "launch_refused", message: words(got.none) } : r.reason, iso());
      let chosen: { provider: string; thinking: string; mode: string; said: string[]; runs?: string } | undefined;
      const blocked = (no: Reason, attempt?: string): void => { say(`${w.key} is blocked: ${no.message}`); F.block(no, iso(), attempt); };
      if ("why" in got && got.why === "") {
        if (r.state === "blocked") return r.reason?.code === "late_doer" ? F.wait({ code: "released_unknown", message: "the doer that came late is gone again" }, iso()) : undefined;
        if (typeof at === "string") return unsure(at);
        // the human asked again and an old launch runs after all: its doer is the one, so none is sent beside it
        if (!got.clear) return F.wait({ code: "launch_unknown", message: "a launch that was released may still run: no other is sent beside it" }, iso());
        let heard: boolean | undefined;
        const go = await plan(c, w, r, at, (answered) => { heard = answered; }).catch((e) => ({ wait: { code: "lead_unconfirmed", message: `the lead's daemon did not say what it can start: ${words(e)}` } }));
        if ("no" in go) { say(`${w.key} is blocked: ${go.no.message}`); return F.block(go.no, iso()); }
        // only the usage read has a wait with an end: what else is silent holds the start for as long as it is silent
        if (heard !== undefined) F.silent(heard ? null : iso());
        if ("wait" in go) {
          // a silent daemon is said when it begins, not at each look
          if (go.wait.message.endsWith(SILENT) && !r.reason?.message.endsWith(SILENT)) say(`${w.key}: ${SILENT}`);
          return F.wait(go.wait, iso());
        }
        if (c.rotation && heard === false) say(`${w.key}: 10 minutes with no usage reading: its start no longer waits for one`);
        for (const x of go.said) say(`${w.key}: ${x}`);
        // a profile takes no other model: none is named as the way on
        const refused = await startGate({ role: "doer", wanted: isLayer(go.provider) ? { ...go.asked, ways: { model: "change the assignment, or start it again" } } : go.asked, run: go, on: at.port, workspace: at.lead.workspaceId ?? "", dir: at.lead.cwd ?? c.projects[w.p] ?? "" });
        // read again right before the place is booked, and right before the run call. What is wrong with a profile is said first
        const moved = await go.still();
        if (moved) return moved.message === SILENT ? F.wait({ code: "lead_unconfirmed", message: SILENT }, iso()) : blocked(moved);
        if (refused !== "") { say(`${w.key} is blocked: ${refused}`); return F.block({ code: "launch_refused", message: refused }, iso()); }
        chosen = go;
        const home = go.runs || at.far ? "" : ownHome(c, existsSync);
        if (home && !c.self?.length) return F.block({ code: "launch_refused", message: "cannot name the doer's Mission MCP server: set the config word self to the installed command" }, iso());
        const a = F.begin({ serverId: at.serverId, workspaceId: at.lead.workspaceId! }, iso());
        // that its checks run in a box is in the ledger before there is a doer: nothing that is cut can lose it
        if (go.runs) lineOf(c, w, a.agentId, "start", startSays(go));
        const labels = { project: w.p, mission: w.s, role: "doer", ...(roleStart(c, w.key, "doer") ? { startLogin: go.provider.split("/")[0]! } : {}), ...(at.far ? { "paseo.parent-agent-id": at.lead.id } : {}) };
        const birth = { agentId: a.agentId, key: a.id, metadata: { mission: { key: w.key, project: w.p, slug: w.s, role: "doer", by: at.lead.id, workspace: a.workspaceId, ...PLACED, ...(go.runs ? { runs: go.runs } : {}) } } };
        const session = go.runs ? undefined : at.far ? hostChildSession(a.agentId, "doer") : toolSession(c, home, a.agentId, "doer");
        const since = await go.still();
        if (since) return blocked(since, a.id);
        // a client whose connection went may never answer: the lock is not held for it
        const send = async (): Promise<unknown> => {
          let late: ReturnType<typeof setTimeout> | undefined;
          try {
            return await Promise.race([
              at.port.run({ workspace: a.workspaceId, provider: go.provider, mode: go.mode, thinking: go.thinking, title: `d: ${w.key}`, labels, prompt: DOER_ROLE + firstBrief(w, r.goal), birth, ...(session ? { session } : {}) }),
              new Promise((_, gone) => { late = setTimeout(() => gone(new Error("no answer in time")), o.launchMs ?? LAUNCH_MS); }),
            ]);
          } finally { clearTimeout(late); }
        };
        let unheard = false;
        try { await coldRetry(send, () => Promise.resolve(at.port.creation?.(a.id)), (why) => say(`${w.key}: ${coldSays("the doer", why)}`)); }
        catch (e) {
          say(`${w.key}: ${words(e)}`);
          if (e instanceof BeforeCreate) return F.block({ code: e instanceof OldHost ? "place_unsupported" : "launch_refused", message: words(e) }, iso(), a.id);
          unheard = e instanceof Unheard;
        }
        at.rows = [...at.rows.filter((x) => x.host !== at.lead.host), ...(await at.port.agents("all")).map((x) => ({ ...x, host: at.lead.host }))];
        got = await found(w, F.read()!, at, at);
        // a second try with no answer, and no doer listed: "none made" would be the first try's record. A later look reads it
        if (unheard && "none" in got) got = { why: "the second try of the doer's start had no answer", clear: false };
        F.look({ at: iso(), ok: true, clear: got.clear });
      }
      if ("none" in got && got.attempt.end !== null) return F.settle(got.attempt.id, "no_create", r.reason, iso());
      if ("none" in got) { say(`${w.key} is blocked: ${got.none}`); return F.block({ code: "launch_refused", message: words(got.none) }, iso(), got.attempt.id); }
      if ("why" in got) return F.wait({ code: r.state === "blocked" ? "late_doer" : "launch_unknown", message: got.why }, iso());
      if (typeof at === "string") return;
      const { doer, attempt } = got, model = chosen?.provider ?? (doer.model ? `${doer.provider}/${doer.model}` : doer.provider ?? "?");
      // the ledger line first: a stop between the two writes finds it there and does not write it again
      lineOf(c, w, doer.id, "start", startSays(chosen ?? { provider: model, thinking: doer.thinking ?? "?", mode: doer.mode ?? (c.doerOnly?.[doer.provider ?? ""] ? "" : "?"), said: [] }));
      // a file that does not read is written anew by the next start (shared/crew.ts mend)
      const book = places(c, w), look = book.look(), all = look === "gone" ? [] : look;
      if (all !== "bad" && !holds(all, doer.id)) book.save([...all, { ...old(doer, at.far ? at.serverId ?? "" : ""), how: "start", ...((x) => (c.doerOnly?.[x] ? { runs: x } : {}))(model.split("/")[0]!) }]);
      F.confirm(attempt.id, iso());
      say(`${w.key} has its doer ${doer.id.slice(0, 7)}`);
      await tell(c, w, at);
    } finally { try { ends(); } finally { await free(); } }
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
        // a retry whose command still holds the lock is on disk already: it is no look that found nothing new
        try { if (await step(c, w, listed !== false, ports) === "busy") continue; } catch (e) { failed(w, e); }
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
