// Recovery is a continuation of an existing assignment. Nothing here creates agents,
// changes a grant, chooses a workspace or issues a lead instruction.
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { launchStore } from "./core/launch-store.ts";
import { RecoveryRefused } from "./recovery-receipt.ts";
import type { Config, Line, PaseoPort, PortAgent, PortUsage } from "mission-core/types.ts";
import { GO_LIMIT, LIMIT, MODEL_LIMIT, REFUSED, type Move, type Resume } from "mission-core/accounts.ts";
import { assigned, doerSince, exactRoster, MAX_DOERS, ordered, slots as onPage } from "../shared/doer-slots.ts";
import { dependencies, isParked, latest } from "../shared/review.ts";
import { crewBook, PARENT, placeOf, reviewersIn } from "../shared/crew.ts";
import { spaceKey } from "../shared/far-lead.ts";
import { providerFamily } from "../shared/provider-mode.ts";
import { DOER_MODES } from "./core/config.ts";
import { flock } from "./core/lock.ts";
import { pageHands } from "./core/ctx.ts";
import { pageHand, pageText } from "./core/pair.ts";
import { MISSION, leadTokensFile, tokenStore, type Lead } from "./lead-tokens.ts";
import { doerCredentials } from "./remote-doer.ts";
import { type AccountMemory, PERSONS } from "./account-memory.ts";
import { moveHolds } from "./move-holds.ts";
import { rowOf } from "./go-stop.ts";

type Route = { name: string; id?: string; port: PaseoPort } | { name: string; error: string };
type Seen = PortAgent & { host: string };
type Plan = Move | Resume;
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const keyOf = (a: PortAgent) => a.labels.project + "/" + a.labels.mission;
const tagOf = (a?: PortAgent) => a?.metadata?.mission as Record<string, unknown> | undefined;
/** Why a doer stays where it is for this look, in words: the keeper says each once (server/rotation.ts). */
export class Stays extends Error {}
/** The same, of one whose move is asked for already: it is on its way. */
export class Asked extends Stays {}
const blocked = (why: string): never => { throw new Stays(why); };
const locked = () => blocked("its mission is being changed now");
const short = (id: string) => id.slice(0, 7);

/** Do its labels name a mission? Before anything makes a path of them. */
export const ofMission = (a: PortAgent) => !!a.labels.project && !!a.labels.mission && MISSION.test(keyOf(a));
export const named = (a: PortAgent) => a.labels.role === "doer" && ofMission(a);
/** A reviewer of a mission. It is told to go on after a usage limit, and never moved. */
export const reads = (a: PortAgent) => a.labels.role === "reviewer" && ofMission(a);
const tagged = (a: PortAgent) => {
  const tag = tagOf(a);
  return !!a.workspaceId && tag?.workspace === a.workspaceId && tag.key === keyOf(a) && tag.role === a.labels.role;
};

/** A recovery refusal about the doer itself, unlike a wait for room or a turn. */
export class Unplaced extends Stays {}
const refused = (why: string): never => { throw new Unplaced(why); };
const unfit = (a: PortAgent) => "its mode " + (a.mode || "(none)") + " is not one that is allowed for doers";

/** Only leads on the same daemon and pages readable at home are covered.
 *  The current lead hears it, even after adoption or a change of lead.
 *  Each look checks the latest failure only. A deferred warning expires
 *  when the doer recovers or a newer failure replaces it.
 *  A warning has its own delivery id. Neither a switch nor its replay can deliver it. */
export function missedDoers(c: Config, name: string, host: string, port: PaseoPort, memory: AccountMemory,
  leads: PortAgent[], plans: Plan[], once: (a: PortAgent, line: string, reason?: string) => void) {
  return async (a: PortAgent, why: string): Promise<boolean> => {
    // no page names a reviewer: the lead of its own mission hears it, when only its mode keeps it from going on after the end
    const his = reads(a) && limitStop(a) && why === unfit(a);
    if (!his && !stoppedOnAccount(a)) return false;
    // Delivery is per host, doer and failure. Only an unsent warning needs
    // the current lead, whose page lookup can read an entire ledger.
    const failure = hash([a.lastUserMessageAt ?? "", a.lastError]), state = memory.warning(host, a.id, failure);
    if (state === "sent") return true;
    const lead = leads.find(l => {
      const { project: p, mission: s } = l.labels;
      return l.status !== "closed" && !!p && !!s && s !== "reporter" && (his ? keyOf(l) === keyOf(a) : pageHand(a, p, s, pageHands(c, p, s), true));
    });
    if (!lead) return false;
    const text = (reads(a) ? "Reviewer " : "Doer ") + short(a.id) + " stopped on its account. Account recovery cannot resume it because " + why + ".";
    const prefix = "accounts: " + keyOf(lead) + " on " + name + ": ";
    if (state === "new") {
      once(lead, prefix + text, a.id + "/" + failure);
      memory.markWarning(host, a.id, failure, false);
    }
    if (plans.some(m => m.id === lead.id) || (lead.status !== "idle" && lead.status !== "running")) return true;
    try {
      if (await port.switching?.(lead.id) || memory.personOpen(host, lead.id)) return true;
      await port.send(lead.id, text, { steer: false, from: "", messageId: hash([host, lead.id, a.id, failure]) });
      memory.markWarning(host, a.id, failure, true);
    } catch (e) {
      once(lead, prefix + "could not tell the lead about stopped doers: " + (e instanceof Error ? e.message : String(e)));
    }
    return true;
  };
}

const cancelled = (a: PortAgent) => /\b(?:cancelled|canceled|interrupted|stopped by|aborted)\b/i.test(a.lastError ?? "");
const limitStop = (a: PortAgent) => !cancelled(a) && [LIMIT, MODEL_LIMIT].some(re => re.test(a.lastError ?? ""));
/** It stopped on a usage limit while a background job of it runs on. A word to go on leaves that job alone; a move to another account ends it. On 12-31
 *  a doer with a watcher of two hours got no word at the end of its limit: it did not count as at rest. */
export const jobAtLimit = (a: PortAgent) => a.jobOnly === true && (a.status === "error" || a.status === "idle") && limitStop(a);
/** Only told to go on where it is, never moved: a reviewer, one that Paseo closed after an idle hour, which keeps the error of its last turn, and one whose background job runs. */
export const resumesOnly = (a: PortAgent) => a.status === "closed" || reads(a) || jobAtLimit(a);
/** It stopped on OpenCode Go's limit, on a provider for doers only: that one has no modes, is in no rotation and is never moved. */
export const goStop = (a: PortAgent, c: Config) => GO_LIMIT.test(a.lastError ?? "") && !a.mode && Object.hasOwn(c.doerOnly ?? {}, a.provider ?? "");
const accountStop = (a: PortAgent) => !cancelled(a) && [LIMIT, MODEL_LIMIT, REFUSED].some(re => re.test(a.lastError ?? ""));

export const stoppedOnAccount = (a: PortAgent) => (a.status === "error" || a.status === "idle") && a.busy === false && !a.asks?.length && accountStop(a);

/** The planning decision separates a refusal of this agent from a wait. */
export function resting(a: PortAgent): string | Unplaced {
  if (a.asks?.length) return "it waits on an answer to a permission or a question";
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(a.id)) return new Unplaced("its id does not read");
  if (!named(a) && !reads(a)) return new Unplaced("its labels do not name it as a doer of a mission");
  if (keyOf(a).endsWith("/reporter")) return new Unplaced("the project chat has no doers");
  if (!tagged(a)) return new Unplaced("its birth tag does not say that it is a doer of " + keyOf(a) + " in the workspace it has");
  if ((!a.mode && !GO_LIMIT.test(a.lastError ?? "")) || !a.provider) return new Unplaced("its mode or its account is not known");
  if (a.status === "running") return reads(a) ? "it works" : "";
  if (a.status !== "error" && a.status !== "idle" && !(a.status === "closed" && limitStop(a))) return "its state is " + a.status;
  if (a.busy !== false && !jobAtLimit(a)) return "its daemon does not say that it is at rest";
  if (cancelled(a)) return "its last turn was cancelled, so it does not go on by itself";
  if (!accountStop(a)) return "it is at rest, and its last turn did not stop on its account: it moves when a turn of it runs, or stops on that";
  if (reads(a) && !limitStop(a)) return "its last turn did not stop on a usage limit";
  return Number.isFinite(Date.parse(a.updatedAt ?? "")) ? "" : "when its last turn stopped is not known";
}
/** What a doer that was moved goes on with. A doer without a leg has its lead's last order (server/interrupt.ts says the same). */
export const YOURS = "Continue only unfinished, unblocked work still assigned to your id, by a leg or by your lead's last order. Stop if ownership changed. Report blockers and proof to your lead.";
/** Why one whose background job runs is not moved. */
export const JOB = "a background job of it runs still, and a move would end that: it goes on here when its limit ends";
const CHECKS = "Finish only the check that your lead gave you, when its leg still waits for a check. Stop if that leg was cut, went back or is accepted. Give your verdict to your lead.";
export const candidate = (a: PortAgent) => resting(a) === "";

/** The live leads of a mission. For a word to go on (stays) one that Paseo closed after an idle hour is its lead still, when no other is there: it opens again at the next message. */
const leadsOf = (ours: Seen[], stays: boolean) => {
  const all = ours.filter(r => r.labels.role === "lead" && r.status !== "archived"), live = all.filter(r => r.status !== "closed");
  return stays && !live.length ? all : live;
};

/** The proof that this agent is a doer of its mission that may go on now, or no: what is missing. Who its doers are is
 *  proven by what is current at home, beside labels, birth tags and credentials: the book of places (shared/crew.ts) when the
 *  mission has one, else the ledger's own lines (a start, an adopt, a worktree). A page is read only for a doer from before both:
 *  the clone at home of a lead on a host is as old as its last pull, and no start writes the Doer line. */
function assignment(c: Config, a: Seen, rows: Seen[], lines: Line[], stays = false): { stamp: string; space: "" | "lead" | "own" | "book" } | { no: string; wait: boolean } {
  const no = (why: string, wait = false) => ({ no: why, wait });
  const key = keyOf(a), p = a.labels.project!, s = a.labels.mission!;
  const project = c.projects[p];
  if (!project) return no("the config names no project " + p);
  if (rows.filter(r => r.id.slice(0,7) === a.id.slice(0,7)).length !== 1) return no("an agent with its id is listed more than once");
  const ours = rows.filter(r => keyOf(r) === key);
  const leads = leadsOf(ours, stays);
  const lead = leads[0], birth = tagOf(lead);
  if (!lead) return no(key + " has no live lead", true);
  if (leads.length !== 1 || rows.filter(r => r.id === lead.id).length !== 1) return no(key + " has more than one live lead", true);
  if (!["idle", "running", ...(stays ? ["closed"] : [])].includes(lead.status)) return no("the state of its lead " + short(lead.id) + " is " + lead.status, true);
  if (birth?.key !== key || (birth.role ?? "lead") !== "lead" || !lead.workspaceId || birth.workspace !== lead.workspaceId) return no("the birth tag of its lead " + short(lead.id) + " is not that of the lead of " + key + " in the workspace it has");
  const tokens = tokenStore(leadTokensFile(c.ledgerDir)), far: Lead[] = [];
  tokens.has(b => { if (b.mission === key) far.push(b); return false; });
  const remote = far[0];
  if (tokens.held(b => b.mission === key).length) return no("a start or a move of its lead is not finished", true);
  if (far.length > 1 || (remote ? (remote.agentId !== lead.id || remote.serverId !== lead.host || lead.host === "home") : lead.host !== "home")) return no("the token of its lead does not name the lead that is there");
  const grants = doerCredentials(c.ledgerDir).assignments(key);
  const team = ours.filter(r => r.labels.role === "doer" && (r.host === "home" || r.status !== "closed" || r === a));
  const slots = ordered(team.map(r => ({ id: r.id, created: doerSince(r) })));
  if (!team.includes(a) || slots.length !== team.length) return no("a doer of " + key + " is listed more than once");
  if (team.length > MAX_DOERS) return no(key + " has more than " + MAX_DOERS + " doers");
  if (new Set(team.map(r => r.host + "/" + r.workspaceId)).size !== team.length) return no("two doers of " + key + " have one workspace");
  const folder = (r: Seen) => r.host + ":" + (r.cwd ?? "").replace(/\/+$/, "");
  if (new Set(team.map(folder)).size !== team.length) return no("two doers of " + key + " have one folder");
  const matches = (r: Seen, b: typeof grants[number]) => b.agentId === r.id && b.serverId === r.host
    && Date.parse(b.at) === Date.parse(doerSince(r));
  if (remote && a.host !== lead.host) return no("it is on another host than its lead");
  const lost = grants.find(b => !team.some(r => matches(r,b)));
  if (lost) return no("a credential of doer " + short(lost.agentId) + " is for an agent that is not there");
  for (const r of team) {
    const m = tagOf(r), who = r === a ? "it" : "doer " + short(r.id);
    if (!["running","idle","closed","error"].includes(r.status)) return no("the state of " + who + " is " + r.status, true);
    if (!r.workspaceId || m?.workspace !== r.workspaceId || m.key !== key || m.role !== "doer" ||
      !Number.isFinite(Date.parse(r.createdAt)) || (m.project && m.project !== p) || (m.slug && m.slug !== s)) return no("the birth tag of " + who + " is not that of a doer of " + key + " in the workspace it has");
    if (r.host !== lead.host && !grants.some(b => matches(r,b))) return no(who + " is on another host than its lead and has no credential");
  }
  // A local checkout, a sibling tree and a lead placed on a linked host each have
  // different ledger evidence. Never open a linked checkout on this machine.
  let hd = project, host = "", tree = "", retired = -1, ended = -1;
  const siblings = new Map<string,string>(), said = new Map<string, { stop: boolean; at: number }>();
  for (const [i,l] of lines.entries()) {
    if (l.kind !== "step" || l.stream !== "-" || typeof l.text !== "string") continue;
    const t = l.text;
    if (t.startsWith("host: ")) host = t;
    if (t.startsWith("retired: ")) retired = i;
    // the last word of a doer holds: an adopt after a stop gives it its place again
    const word = /^decided: doer (\S+) (start|adopt|stop):/.exec(t);
    if (word) said.set(word[1]!, { stop: word[2] === "stop", at: i });
    if (word?.[1] === a.id && word[2] === "stop") ended = i;
    if (t.startsWith("worktree: ")) hd = /^worktree: (.+) on \S+$/.exec(t)?.[1] ?? "";
    if (t.startsWith("worktree gone: ")) hd = project;
    const sibling = /^doer worktree: (.+) on \S+ for (\S+)$/.exec(t);
    if (sibling) siblings.set(sibling[1]!, sibling[2]!);
    if (t.startsWith("doer worktree gone: ")) siblings.delete(t.slice("doer worktree gone: ".length));
  }
  const stopped = team.find(r => said.get(r.id)?.stop);
  if (stopped) return no(stopped === a ? "the ledger says it was stopped" : "the ledger says doer " + short(stopped.id) + " was stopped, and it is still there");
  if (remote) {
    const m = /^host: (\S+) \((?:worktree|main folder) (.+) there; gen (\d+)\)$/.exec(host);
    // a start writes the host as it was given: its name, or its id
    if (!m || ![remote.name || remote.serverId.slice(0,8), remote.serverId].includes(m[1]!) || (birth.gen && Number(m[3]) !== Number(birth.gen))
      || (remote.checkout && remote.checkout.dir !== m[2])) return no("the ledger's last host line is not that of its lead there");
    tree = m[2]!;
  } else {
    if (host && host !== "host: here") return no("the ledger puts its lead on a host, and its lead is at home");
    tree = hd;
  }
  // a start and an adopt there set it to the lead of then: one that went away and came back is another
  if (remote && a.labels[PARENT] !== lead.id) return no("the lead it was started or adopted by is not the lead that is there now");
  const places = crewBook(launchStore, c.ledgerDir, { p, s }, blocked).look();
  if (places === "bad") return no("the book of " + key + "'s doers does not read");
  const granted = (r: Seen) => grants.some(b => matches(r,b)), theirs = (r: Seen) => (r === a ? "it" : "doer " + short(r.id));
  // its own writes need the page's word there (server/remote-doer.ts): one that the page left out is not to go on
  if (!remote && a.host !== "home" && !(hd && exactRoster(slots, pageText({ hd, s })))) return no("its lead is at home, and the page's Doer line is not the list of its doers");
  if (places !== "gone") {
    for (const r of team) {
      const own = placeOf(places, r.id), its = r === a ? "its" : "doer " + short(r.id) + ": its";
      // one with a credential of its own is not in the book of its lead's host
      if (!own && r.host !== lead.host && granted(r)) continue;
      if (!own) return no(theirs(r) + " has no place in the book of " + key + "'s doers");
      if (own.serverId !== (r.host === "home" ? "" : r.host)) return no(its + " place is on another host");
      if (own.state !== "live") return no(its + " start is not finished", true);
      if (own.workspaceId !== r.workspaceId) return no(its + " place is in another workspace");
    }
  } else {
    // a mission from before the book
    const old = (r: Seen) => !said.has(r.id) && ![...siblings.values()].includes(r.id) && !granted(r);
    const bare = team.filter(old);
    if (bare.length) {
      const page = hd && pageText({ hd, s }), of = bare.includes(a) ? a : bare[0]!;
      // with a newer doer beside it, that one needs no word there: each old one stands in its own place
      if (!page || !(bare.length === team.length ? exactRoster(slots, page) : bare.every(r => assigned(page, slots, slots.findIndex(x => x.id === r.id))))) {
        return no("the ledger names no start of " + theirs(of) + " and the page" + (remote ? " at home" : "")
          + (page && onPage(page).some(x => x.id) ? "'s Doer line is not the list of its doers" : " names no doer"));
      }
    }
  }
  // Its folder: its lead's, or one of its own. That is the one of its place or of the ledger's worktree line; one that was
  // adopted keeps the folder it had, and its place's workspace is the proof (its folder is checked against that)
  const place = typeof places === "string" ? undefined : placeOf(places, a.id), own = a.host === lead.host && a.workspaceId !== lead.workspaceId, given = siblings.get(a.cwd ?? "");
  const fits = !own ? a.cwd === tree : folder(a) !== folder({ ...a, cwd: tree }) && (given === undefined || given === a.id) && (place?.dir ? place.dir === a.cwd : place?.how === "adopt" || given === a.id);
  if (a.host === lead.host && !fits) return no("its folder is not the one it was given");
  const by = "paseo-" + a.id.slice(0,7) + (a.host === "home" ? "" : "@" + (remote?.name || (remote ? a.host.slice(0,8) : a.host)));
  // A turn that runs is work, whatever the legs say: the switch waits for its end and takes the same agent on. One that
  // stopped is started again by its move, so a leg given since it was last stopped must say that it still has work. So must
  // one of a doer from before the mission was parked: its place alone does not say when it came (shared/crew.ts mend)
  const turns = a.status === "running", current = (said.get(a.id)?.at ?? -1) > retired || retired === -1;
  const task = turns && current ? [] : legs(lines.slice(retired + 1), ended - retired, a.id, by);
  if (typeof task === "string") return no(task || (turns ? "it is from before its mission was parked, and no start, adopt or leg since names it" : "its turn has ended, and no leg that is worked on now names it"), true);
  return { stamp: hash([slots, task, lead.id, host, a.cwd, a.workspaceId, remote?.at, grants, place]), space: !remote || a.host !== lead.host ? "" : !own ? "lead" : place ? "book" : "own" };
}

/** The proof that this reviewer has its place in the mission, and that a leg which waited for a check when it stopped waits still. No line
 *  says which leg it checks: with one of those cut since, it may be that one, and its lead decides. */
function checking(c: Config, a: Seen, rows: Seen[], lines: Line[]): ReturnType<typeof assignment> {
  const no = (why: string, wait = false) => ({ no: why, wait }), key = keyOf(a), p = a.labels.project!, s = a.labels.mission!;
  if (!c.projects[p]) return no("the config names no project " + p);
  if (rows.filter(r => r.id === a.id).length !== 1) return no("an agent with its id is listed more than once");
  const leads = leadsOf(rows.filter(r => keyOf(r) === key), true), lead = leads[0];
  if (!lead || leads.length > 1 || tagOf(lead)?.key !== key) return no(key + (leads.length > 1 ? " has more than one lead" : " has no lead"), true);
  if (isParked(lines)) return no("its mission is parked", true);
  const said = lines.findLast(l => l.kind === "step" && l.stream === "-" && String(l.text).startsWith("decided: reviewer " + a.id + " "));
  if (said && String(said.text).startsWith("decided: reviewer " + a.id + " stop:")) return no("the ledger says it was stopped");
  const places = crewBook(launchStore, c.ledgerDir, { p, s }, blocked, "reviewer").look(), place = typeof places === "string" ? undefined : placeOf(places, a.id);
  if (!place || place.state !== "live" || place.workspaceId !== a.workspaceId || place.serverId !== (a.host === "home" ? "" : a.host)) return no("it has no place as the reviewer of " + key);
  const waits = (l?: Line) => l?.state === "now" && (l.review === "ready" || /^ready for check [a-f0-9]{7,64}\b/i.test(String(l.text)));
  const stop = Date.parse(a.updatedAt ?? ""), then = lines.filter(l => !(Date.parse(String(l.t)) > stop)), names = new Set(lines.flatMap(l => (l.kind === "leg" && typeof l.leg === "string" ? [l.leg] : [])));
  const had = [...names].filter(n => waits(latest(then, n))), cut = had.find(n => latest(lines, n)?.state === "cut");
  if (cut) return no("leg " + cut + " was cut, and it may be the one that it checks", true);
  const still = had.filter(n => waits(latest(lines, n)));
  return still.length ? { stamp: hash([still, lead.id, a.cwd, place]), space: "" } : no("no leg that waited for a check when it stopped waits for one now", true);
}

/** The legs that say this doer has work now, each with its line; a string: why none does, "" when none names it. from: only a
 *  line after the doer's last stop gives it a leg; what a leg waits on, and whether that is done, is of the whole road. */
function legs(work: Line[], from: number, id: string, by: string): [string, number][] | string {
  const pending = new Map<string, string[]>();
  for (const l of work) {
    if (l.kind !== "leg" || typeof l.leg !== "string") continue;
    if (l.waits != null && typeof l.waits !== "string" && !Array.isArray(l.waits)) return "what leg " + l.leg + " waits on does not read";
    if (l.waits != null) pending.set(l.leg, dependencies(l.waits as string | string[]));
    else if (!pending.has(l.leg)) pending.set(l.leg, []);
  }
  const tasks: [string, number][] = [];
  for (const [leg, waits] of pending) {
    const l = latest(work, leg);
    if (l?.worker !== id || work.lastIndexOf(l) < from || l.state !== "now" || !["building","shipping"].includes(String(l.review))) continue;
    if (l.owner !== by) return "its leg " + leg + " is owned by " + String(l.owner);
    if (waits.some(w => !["done","cut"].includes(String(latest(work,w)?.state)))) return "its leg " + leg + " waits on another";
    tasks.push([leg, work.lastIndexOf(l)]);
  }
  return tasks.length ? tasks : "";
}

/** Why this plan is not safe for a doer; "" when it is. */
export function unsafe(a: PortAgent, plan: Plan, c: Config, bases: Record<string,string>, modes: Record<string,string[]>, usage: PortUsage[]): string {
  const cap = c.doerModes ?? DOER_MODES;
  // its text says the end, and nothing else is to be read of it
  if (!("to" in plan) && goStop(a, c)) return "";
  if (!a.mode || !cap.includes(a.mode)) return refused(unfit(a));
  const next = "to" in plan ? plan.to : plan.account;
  if (!a.provider || usage.filter(u => u.id === a.provider).length > 1) return "the usage of its account does not read";
  const reports = usage.filter(u => u.id === next);
  if (reports.length !== 1 || reports[0]?.status !== "available" || !reports[0].windows.some(w =>
    w.usedPct !== null && Number.isFinite(w.usedPct) && w.usedPct >= 0 && w.usedPct <= 100)) return "the usage of " + next + " does not read";
  const from = providerFamily(a.provider, bases), to = providerFamily(next, bases);
  if (!from || !to) return "the kind of account " + (from ? next : a.provider) + " is not known";
  if (!("to" in plan)) return "";
  const wanted = from === to ? a.mode : from === "claude" && a.mode === "auto" ? "auto-review"
    : from === "codex" && a.mode === "auto-review" ? "auto" : null;
  if (!wanted) return refused("its mode " + a.mode + " has no equal on " + next);
  if (!cap.includes(wanted)) return refused("the mode " + wanted + " that it needs on " + next + " is not one that is allowed for doers");
  if (!modes[next]?.includes(wanted)) return refused(modes[next]?.length ? next + " does not list the mode " + wanted : "the modes of " + next + " do not read");
  return plan.mode === wanted ? "" : "the move to " + next + " is planned with another mode than " + wanted;
}

// A .tmp left by the previous keeper also represents a possible dispatch.
// It has no target information, so only an operator can resolve it.
const receiptPath = (c: Config, a: PortAgent) => c.ledgerDir + "/" + keyOf(a) + ".heal-" + hash(a.id);
const binding = (a: PortAgent, host: string) => hash([host, keyOf(a), a.id, a.createdAt, a.workspaceId, a.cwd]);
const turn = (a: PortAgent) => a.activeTurnId || a.lastUserMessageAt || null;
const finish = (marker: string, accepted: boolean) => {
  if (accepted) renameSync(marker + ".tmp", marker);
  else launchStore.remove(marker + ".tmp");
  const dir = openSync(dirname(marker), "r");
  try { fsyncSync(dir); } finally { closeSync(dir); }
};

/** A move this controller gave up knowing that the daemon does not have it (server/interrupt.ts): its intent goes, so the
 *  doer is planned again. */
export async function releaseRecovery(c: Config, a: PortAgent, event: string) {
  const marker = receiptPath(c, a), text = launchStore.read(marker + ".tmp");
  if (text !== null && JSON.parse(text).event === event) finish(marker, false);
}

// Observe even when the new provider has plenty of room and the planner is idle.
// An unrelated queue item or a later turn cannot prove that a switch failed.
// Confirmation reads the agent again from its owning daemon under the mission lock;
// the caller's listing may be stale. A resume is confirmed only by its message id.
export async function observeRecovery(c: Config, host: string, port: PaseoPort, a: PortAgent, say: (s: string, over: boolean) => void) {
  if (!MISSION.test(keyOf(a)) || !born(a)) return false;
  const marker = receiptPath(c,a), pending = marker + ".tmp";
  const info = "accounts: " + a.labels.role + " " + a.id.slice(0,7) + " of " + keyOf(a) + " on " + host;
  let why = "recovery unconfirmed. Check the original daemon's provider and queue against " + pending + " before any retry.";
  try {
    const text = launchStore.read(pending);
    if (text === null) return false;
    const record = JSON.parse(text);
    if (record.version === 1 && record.binding === binding(a, host) && typeof record.event === "string" && record.event) {
      const resume = record.target === null;
      if (resume) why = "resume unconfirmed: message " + record.event.slice(0,12) + " is not in the daemon's queue or timeline"
        + (port.messageSeen ? "" : " (this daemon cannot show it)") + "; holding without a resend. Intent: " + pending;
      const release = await flock(c.ledgerDir + "/" + a.labels.project + "/." + a.labels.mission + ".lock", 0, locked);
      try {
        if (launchStore.read(pending) !== text) return true;
        const rows = (await port.agents("all")).filter(r => r.id === a.id), fresh = rows.length === 1 ? rows[0]! : undefined;
        const ok = !!fresh && born(fresh) && fresh.status !== "archived" && binding(fresh, host) === record.binding && (resume
          ? !!port.messageSeen && await port.messageSeen(a.id, record.event, typeof record.at === "string" ? record.at : undefined) === true
          : !!record.target && fresh.provider === record.target && fresh.mode === record.mode);
        if (ok) {
          finish(marker, true);
          say(info + (resume ? " resume confirmed by message id" : " switch confirmed by provider and mode"), true);
          return true;
        }
      } finally { await release(); }
    }
  } catch { /* malformed or legacy intent, an unreadable daemon, or a concurrent keeper still dispatching */ }
  say(info + " " + why, false);
  return true;
}

/** A receipt that is written again: by a name of its own. A crash leaves that file, and the .tmp means a dispatch that may have gone out. */
const rewrite = (marker: string, receipt: object) => launchStore.replace(marker, JSON.stringify(receipt), marker + ".new");

/** Takes a switch of this keeper that failed inside the daemon out of its queue, and gives the account it was for; "" when none stands there.
 *  The receipt says that it was sent, and the doer rests on its old account: left there, any later message would try the old
 *  switch again first, and wait while it fails. Only the very one of the receipt, by its message id. Fails when it stands
 *  there and does not come out. The receipt says so, and the doer is planned again: failed
 *  hears it before it is taken out, first only once, and keeps when (server/account-memory.ts). */
export async function takeBack(c: Config, host: string, port: PaseoPort, a: PortAgent, now: number, failed: (to: string, first: boolean) => void): Promise<string> {
  const rests = (x: PortAgent) => x.status !== "running" && x.status !== "initializing";
  if (!named(a) || !born(a) || !rests(a) || !port.failedSwitch || !port.withdrawQueued) return "";
  const marker = receiptPath(c, a), text = launchStore.read(marker);
  if (text === null || !text.startsWith("{")) return "";
  const receipt = JSON.parse(text), left = (x: PortAgent) => rests(x) && born(x) && binding(x, host) === receipt.binding
    // a receipt of before the update does not say where it was
    && (typeof receipt.from === "string" ? x.provider === receipt.from : x.provider !== receipt.target);
  const stands = async () => (await port.failedSwitch!(a.id))?.id === receipt.event;
  if (receipt.version !== 1 || !receipt.target || !receipt.event || !left(a) || !await stands()) return "";
  const release = await flock(c.ledgerDir + "/" + a.labels.project + "/." + a.labels.mission + ".lock", 0, locked);
  try {
    const rows = (await port.agents("all")).filter(r => r.id === a.id);
    if (launchStore.read(marker) !== text || launchStore.read(marker + ".tmp") !== null || rows.length !== 1 || !left(rows[0]!) || !await stands()) return "";
    // before the call: a controller that stops between the two finds it in the queue again, and takes it out then
    failed(receipt.target, !receipt.taken);
    rewrite(marker, { ...receipt, taken: new Date(now).toISOString() });
    if (!await port.withdrawQueued(a.id, receipt.event)) throw Error("Paseo says that it is not there");
    return receipt.target;
  } finally { await release(); }
}

/** A move that stopped the doer's turn (server/interrupt.ts) failed inside the daemon: its receipt says so, as after takeBack. */
export function didNotGo(c: Config, host: string, a: PortAgent, x: { event: string; from: string; to: string; mode: string | null }, now: number) {
  const at = new Date(now).toISOString();
  rewrite(receiptPath(c, a), { version: 1, event: x.event, binding: binding(a, host), at, from: x.from, target: x.to, mode: x.mode, taken: at });
}

/** Why a doer whose turn this controller stopped may not be moved or told to go on now; "" when it may: its place may have been
 *  taken from it since (server/interrupt.ts asks at each later look). */
export async function standing(c: Config, routes: Route[], host: string, id: string): Promise<string> {
  const { all, a } = await everywhere(routes, host, id);
  if (!a || !named(a)) return "it is no doer that is listed there";
  // its turn ran when it was stopped: that was its work, also when no leg names it
  const me: Seen = { ...a, status: "running" }, proof = assignment(c, me, all.map(r => r === a ? me : r), linesOf(c, a));
  return "no" in proof ? proof.no : "";
}

function born(a: PortAgent) {
  const tag = tagOf(a);
  return (a.labels.role === "doer" || a.labels.role === "reviewer") && tag?.role === a.labels.role && tag.key === keyOf(a) &&
    !!a.workspaceId && tag.workspace === a.workspaceId;
}

/** Every host must answer: one that does not may have another agent in the doer's place. */
function allThere(routes: Route[], host: string) {
  const dead = routes.find(r => !("port" in r));
  if (dead) return blocked("host " + dead.name + " does not answer, so nobody can say that no other agent has its place");
  if (!host || !routes.some(r => "port" in r && r.id === "home") || routes.some(r => !("port" in r) || !r.id)
    || new Set(routes.map(r => "id" in r && r.id)).size !== routes.length) return blocked("the hosts are not all known");
}
const rowsOf = async (routes: Route[]): Promise<Seen[]> => (await Promise.all(routes.map(async r => {
  if (!("port" in r) || !r.id) return blocked("the hosts are not all known");
  return (await r.port.agents("all")).map(a => ({ ...a, host: r.id! }));
}))).flat();
const everywhere = async (routes: Route[], host: string, id: string) => {
  allThere(routes, host);
  const all = await rowsOf(routes);
  return { all, a: all.find(r => r.id === id && r.host === host) };
};
const linesOf = (c: Config, a: PortAgent) => readFileSync(c.ledgerDir + "/" + keyOf(a) + ".jsonl", "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l) as Line);

/** Moves the doer, or tells it to go on. It gives the plan that was sent; Stays when nothing was, with the reason.
 *  shares: the one of these that works in its checkout (server/same-tree.ts). */
export async function recover(c: Config, routes: Route[], host: string, port: PaseoPort, original: PortAgent,
  proposal: Plan, refresh: (rows: Seen[]) => Promise<Plan>, current: () => boolean,
  now: () => number, againMs: number, shares: (a: PortAgent, others: readonly PortAgent[]) => Promise<PortAgent | undefined>, stop?: (a: PortAgent, plan: Move, event: string) => Promise<string>): Promise<Plan> {
  const ready = (row: PortAgent) => {
    const why = resting(row);
    if (why instanceof Unplaced) throw why;
    if (why) blocked(why);  };
  ready(original);
  allThere(routes, host);
  const key = keyOf(original), base = c.ledgerDir + "/" + key, id = original.id;
  const file = base + ".jsonl", marker = receiptPath(c, original);
  const snapshot = () => rowsOf(routes);
  const read = () => linesOf(c, original);
  // Token counts and update times can change on every running turn.
  const identity = (r: PortAgent) => hash([r.id, r.createdAt, r.workspaceId, r.cwd, r.status, r.labels, tagOf(r),
    r.provider, r.mode, r.model, r.thinking, turn(r), r.status === "running" ? null : [r.lastError, r.updatedAt]]);
  const find = (all: Seen[]) => {
    const a = all.find(r => r.id === id && r.host === host);
    if (a) ready(a);
    return a && identity(a) === identity(original) ? a : blocked("it changed while it was looked at");
  };
  const proof = (a: Seen, all: Seen[]) => {
    const task = reads(a) ? checking(c, a, all, read()) : assignment(c, a, all, read(), !("to" in proposal));
    if ("no" in task) return task.wait ? blocked(task.no) : refused(task.no);
    return task;
  };
  const all = await snapshot(), a = find(all), task = proof(a, all);
  const episode = hash([key, host, id, a.createdAt, a.provider, a.workspaceId,
    // An out episode ends when a turn takes a message; a refreshed update time alone is the same episode.
    // Paseo counts no message of an agent there, so the same words on a later day are told apart by the end that they state.
    a.status === "running" ? turn(a) : [a.lastError, a.lastUserMessageAt ?? null, ...("end" in proposal && proposal.end ? [proposal.end] : [])]]);
  // The message id of a move: Paseo takes each id once, so another account in the same turn has another one, and so has each try after
  // one that failed (that one's id is in it). Asked again with nothing sent between, it is the same. A word to go on: one for each episode
  const eventOf = (receipt: string | null) => {
    if (!("to" in proposal)) return episode;
    const prior = receipt?.startsWith("{") ? JSON.parse(receipt) : null;
    return hash([episode, proposal.to, prior?.taken ? prior.event : null]);
  };
  // The end that a Go text states hangs on the time of its stop, and that can read differently at each look: then it tells no two stops apart
  const said = !("to" in proposal) && goStop(a, c) ? hash([a.lastError, a.lastUserMessageAt ?? null]) : "";
  const failed = said ? rowOf((await port.timeline?.(id, 8).catch(() => null))?.entries ?? [], a.lastError ?? "") : 0;
  const minute = (t: number) => (Number.isFinite(t) ? new Date(t).toISOString().slice(0, 16) + "Z" : "a time that does not read");
  /** Nothing goes out twice: not for one turn, and not again soon after. */
  const unsent = () => {
    // read again under the mission's lock, which a person's request is saved under too
    const persons = moveHolds(c.ledgerDir, now);
    if (persons.agent(host, id)) return blocked(PERSONS);
    if (!current()) return blocked("the rotation's settings changed while it was looked at");
    if (launchStore.read(marker + ".tmp") !== null) return blocked("what was sent to it before is not confirmed");
    const receipt = launchStore.read(marker);
    if (receipt === null) return;
    if (/^[0-9a-f]{64}$/.test(receipt)) return receipt === episode ? blocked("its move was asked for before, in this same turn") : undefined;
    const prior = JSON.parse(receipt);
    if (prior.version !== 1 || !prior.event) return blocked("the receipt of its last move does not read");
    // it was taken out of the queue (takeBack), so it was never made: the same turn may ask again. Where it failed is not proposed for a while
    if (prior.taken) return;
    const at = Date.parse(prior.at), asked = prior.target ? "its move to " + prior.target + " was asked for at " + minute(at) : "it was told to go on at " + minute(at);
    if ((prior.episode ?? prior.event) === episode) throw new Asked(asked + (a.status !== "running" ? ", and no turn of it ran since" : prior.target ? ": it goes when its turn ends" : ", in this same turn"));
    // the same words again are another stop only when a turn failed after it was told
    if (said && prior.said === said && !(failed > at)) throw new Asked(asked + ", and no turn of it is seen to fail since");
    // Each resume is itself a message, so a turn that fails at once looks like a new episode. The receipt's time
    // holds the next resume back, over a restart too. A move waits as long after another move: when both accounts fail
    // at once, with no reset time, the doer went to and fro at each look. It does not wait after a resume.
    if (Math.abs(now() - at) < againMs && (!("to" in proposal) || prior.target)) {
      return blocked((prior.target ? "it moved to " + prior.target + " at " + minute(at) : asked) + ": no " + ("to" in proposal ? "second move" : "word to go on") + " before " + minute(at + againMs));
    }
  };
  unsent();
  const plan = await refresh(all.filter(r => r.host === host));
  if ("to" in plan ? !("to" in proposal) || plan.to !== proposal.to : "to" in proposal) return blocked("the accounts changed while it was looked at");
  const ws = (await port.workspaces("all")).filter(w => w.id === a.workspaceId);
  if (ws.length !== 1 || !a.cwd || ws[0]!.dir !== a.cwd) return refused("its workspace is not listed with its folder");
  if (!port.queued) return blocked("its queue does not read");
  if (await port.queued(id)) return blocked("a message or a switch waits in its queue: a switch that Paseo could not do stays there and is tried again at its next message");
  // A workspace of another mission too is that one's: a doer has one of its own (as mission doer adopt looks at it). Its lead's
  // there has the mission's tag, and a worktree of its own the tag of its start; the book names the workspace itself
  const meta = ws[0]!.metadata ?? {}, m = meta.mission as { project?: unknown; slug?: unknown } | undefined;
  const tree = spaceKey({ metadata: { doerTree: meta.doerTree } }), there = String(meta["mission.onHost"] ?? "");
  const other = [m?.project && m.slug ? m.project + "/" + m.slug : "", tree, there].find(k => k !== "" && k !== key);
  if (other) return refused("its workspace is of " + (MISSION.test(other) ? other : "another mission"));
  if (task.space === "lead" ? there !== key || meta["mission.host"] !== host : task.space === "own" && tree !== key) return refused("its workspace there is not marked as this mission's");
  const besides = all.filter(r => r.host === host && r.id !== id), reviewers = reviewersIn(besides, key).filter(r => r.status !== "closed");
  const beside = [...besides.filter(r => r.labels.role === "doer" && keyOf(r) === key && (host === "home" || r.status !== "closed")), ...reviewers];
  let near: PortAgent | undefined;
  try { near = beside.length ? await shares(a, beside) : undefined; }
  catch (e) { throw Error("whether it shares its checkout with another does not read: " + (e instanceof Error ? e.message : String(e))); }
  if (near) return refused("it works in one checkout with " + (reviewers.some(r => r.id === near.id) ? "the reviewer " : "doer ") + short(near.id));
  const free = await flock(c.ledgerDir + "/" + a.labels.project + "/." + a.labels.mission + ".lock", 0, locked);
  try {
    const fresh = await snapshot(), me = find(fresh);
    const unlock = await flock(file + ".road.lock", 0, locked);
    try {
      unsent();
      if (task.stamp !== proof(me, fresh).stamp) return blocked("its work changed while it was looked at");
      const text = "Mission " + a.labels.role + " account recovery for " + key + ". Recheck your road, ledger, current instructions and worktree. "
        + (reads(a) ? CHECKS : YOURS);
      if ("to" in plan && !port.switchProvider) return blocked("its daemon gives no switch");
      // Exclusive create and fsync of both file and directory before the RPC.
      // If the process dies anywhere up to receipt commit, the intent remains.
      const event = eventOf(launchStore.read(marker));
      const intent = { version: 1, event, episode, binding: binding(a, host), at: new Date(now()).toISOString(), from: a.provider,
        target: "to" in plan ? plan.to : null, mode: "to" in plan ? plan.mode : null, ...(said ? { said } : {}) };
      launchStore.create(marker + ".tmp", JSON.stringify(intent));
      try {
        // a strategy that does not wait for the turn: its stop moves the doer too, under this same intent (server/interrupt.ts)
        if ("to" in plan && me.status === "running" && stop && await stop(me, plan, event) === "") { /* moved */ }
        else if ("to" in plan) {
          await port.switchProvider!(id, { provider: plan.to, model: plan.model, thinking: plan.thinking, mode: plan.mode }, text, event);
        } else {
          const receipt = await port.send(id, text, { steer: false, from: "", messageId: event });
          if (receipt?.deliveryStatus === "rejected") throw new RecoveryRefused("resume declined");
          if (receipt?.deliveryStatus === "failed") throw Error("resume outcome unknown");
        }
      } catch (e) {
        if (e instanceof RecoveryRefused) finish(marker, false);
        throw e;
      }
      finish(marker, true);
      return { ...plan, text };
    } finally { await unlock(); }
  } finally { await free(); }
}
