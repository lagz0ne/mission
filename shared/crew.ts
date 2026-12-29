// The places of a mission's doers (mission/mediator-2 crew): one file beside the ledger, .<slug>.crew, changed only under the
// mission lock and by a whole-file rename. A place is written before anything is made for it, with the id its agent will have
// and the key the daemon keeps that one creation by. So a second start, a lost reply or a crash goes on with the same place and
// makes no second agent. No file: a mission from before it, and the rules of that time hold.
import type { Creation, LaunchStore } from "./home-launch.ts";
import { bornAs, doerSince, MAX_DOERS, slots, uniqueDoers } from "./doer-slots.ts";
import { noneMade } from "./home-launch.ts";

/** taken: nothing is made yet. making: its worktree may be there. placed: its worktree is there. starting: its agent may be
 *  there. live: its agent is there, also at rest. */
export type PlaceState = "taken" | "making" | "placed" | "starting" | "live";
/** request: the key of its creation. agentId: the id it will have, then the one it has. serverId: its host, "" for this
 *  machine. branch, dir, workspaceId: its own worktree, "" for the mission's. how: "old" was there before the file; "adopt" worked without a place until then.
 *  runs: the provider for doers only (config doerOnly) that it was started on; no other place has it. */
export interface Place { request: string; agentId: string; state: PlaceState; serverId: string; workspaceId: string; dir: string; branch: string; reason: string; how: "start" | "old" | "adopt"; by: string; at: string; runs?: string; selected?: { provider: string; mode: string; thinking: string } }
export type Places = readonly Place[];
/** Whose places a file holds. The reviewer has a file of its own, .<slug>.reviewer, in the same form with one place at most: it
 *  counts as no doer, and an unfinished start of one never stands in the way of the other. */
export type Hand = "doer" | "reviewer";

/** What the birth tag of a doer with a place says besides its mission: when its file is gone, this tells that there was one. */
export const PLACED = { place: true } as const;
/** An agent as a daemon lists it. */
export interface Listed { id: string; workspaceId: string | null; createdAt: string; labels?: Record<string, string>; metadata?: Record<string, unknown> }
/** The label Paseo gives an agent that another one started. */
export const PARENT = "paseo.parent-agent-id";
/** How far up its parents an agent's mission is looked for. */
export const STEPS = 8;
/** The mission of an agent: its birth tag, that only Mission writes, else what its labels say. "" for none. */
export const ownKey = (a: Listed): string => {
  const { project, mission } = a.labels ?? {}, tag = bornAs(a).key;
  return typeof tag === "string" && tag !== "" ? tag : project && mission ? `${project}/${mission}` : "";
};
export const parentOf = (a: Listed): string => { const p = a.labels?.[PARENT] ?? bornAs(a).by; return typeof p === "string" ? p : ""; };
/** The mission of the nearest agent, up the parents of this one, that has one. "" for none, or when that one is retired. */
export function madeFor(all: readonly Listed[], a: Listed): string {
  let at = all.find((x) => x.id === parentOf(a));
  for (let i = 1; at !== undefined && i < STEPS; i++) {
    const key = ownKey(at), up: string = parentOf(at);
    if (key !== "") return at.labels?.role === "retired" ? "" : key;
    at = all.find((x) => x.id === up);
  }
  return "";
}
/** Mission's word that it made this agent as a lead: its tag names the mission, and no other role. */
export function bornLead(a: Pick<Listed, "metadata">): boolean {
  const tag = a.metadata?.mission;
  return !!tag && typeof tag === "object" && "key" in tag && typeof tag.key === "string" && (!("role" in tag) || (tag.role ?? "lead") === "lead");
}
const byAge = (x: Listed, y: Listed): number => (Date.parse(doerSince(x)) || 0) - (Date.parse(doerSince(y)) || 0) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
/** Did Mission give this agent a doer's place: by its birth tag, which an adopt writes too, or by the page's Doer: line (named). What
 *  its labels say is its own word, and who made it is no word at all: they give no place (crew-door). */
export function placedDoer(a: Pick<Listed, "id" | "metadata">, key: string, named: readonly string[]): boolean {
  // Self-contained so the linked Stop hook can use it too.
  const tag = a.metadata?.mission;
  return (!!tag && typeof tag === "object" && "key" in tag && tag.key === key && "role" in tag && tag.role === "doer")
    || named.some((n) => n.length >= 7 && a.id.startsWith(n));
}
/** The agents labelled as doers of a mission, the oldest first: what a stop, a set or a retire finds. Those with a place: placedDoer. */
export const doersIn = <A extends Listed>(all: readonly A[], key: string): A[] => uniqueDoers(all.filter((a) => labelled(a, "doer", key) && (bornAs(a).key ?? key) === key)).sort(byAge);
/** The reviewers of a mission, the oldest first: by the birth tag, which only Mission gives. A label alone makes none. */
export const reviewersIn = <A extends Listed>(all: readonly A[], key: string): A[] =>
  uniqueDoers(all.filter((a) => bornAs(a).key === key && bornAs(a).role === "reviewer" && a.labels?.role !== "retired")).sort(byAge);
/** Another mission's live claim wins over a stale place, including an adoption
 *  interrupted before it could update the agent's birth tag. */
function otherPlaces(store: LaunchStore, list: (dir: string) => string[] | null, dir: string, key: string) {
  const ids = new Set<string>();
  for (const p of list(dir) ?? []) {
    if (p.startsWith(".")) continue;
    for (const file of list(dir + "/" + p) ?? []) {
      const [, s, kind] = /^\.(.+)\.(crew|reviewer)$/.exec(file) ?? [];
      if (!s || p + "/" + s === key) continue;
      const places = crewBook(store, dir, { p, s }, line => { throw new Error(line); }, kind === "crew" ? "doer" : "reviewer").look();
      if (typeof places !== "string") for (const place of places) ids.add(place.agentId);
    }
  }
  return ids;
}

export interface RetireFacts {
  elsewhere: ReadonlySet<string>;
  spaces: readonly { id: string; metadata: Record<string, unknown> }[];
}

/** Look up only the saved workspaces on ports that route to several daemons.
 *  If the daemon cannot be confirmed, leave that agent running. */
export async function retireFacts(port: { workspaces(view: "all"): Promise<RetireFacts["spaces"]>; workspaceHost?(id: string): Promise<string> },
  store: LaunchStore, list: (dir: string) => string[] | null, dir: string, key: string, places: Places | "gone" | "bad"): Promise<RetireFacts> {
  const elsewhere = otherPlaces(store, list, dir, key), spaces = await port.workspaces("all");
  if (port.workspaceHost && typeof places !== "string") for (const p of places) {
    if (!p.workspaceId) continue;
    const host = await port.workspaceHost(p.workspaceId).catch(() => null);
    if (host !== (p.serverId || "home")) elsewhere.add(p.agentId);
  }
  return { spaces, elsewhere };
}

/** A place names an exact agent. Check its current ownership before archiving,
 *  even if the page and the place still agree. */
export function retireCrew<A extends Listed & { labels: Record<string, string>; status: string }>(
  all: readonly A[], m: { p: string; s: string }, named: A | undefined, handoff: string, places: Places | "gone" | "bad",
  leads: readonly string[], ours: (parent: string) => boolean, facts: RetireFacts,
) {
  const key = m.p + "/" + m.s, crew = typeof places === "string" ? [] : places;
  // A page name alone warrants a warning, even without a reason. It grants no right to archive.
  const names = slots(handoff).map(s => s.id).filter(Boolean);
  const archive = new Map<string, A>(), running: string[] = [];
  const child = (parent: string) => !!parent && (leads.includes(parent) || ours(parent));
  const agrees = (t: Record<string, unknown>) => (!t.key || t.key === key) && (!t.project || t.project === m.p) && (!t.slug || t.slug === m.s);
  const eligible = (a: A, place: Place | undefined) => {
    const l = a.labels, t = bornAs(a), parent = parentOf(a);
    if (leads.includes(a.id) || l.role === "lead" || l.role === "retired" || t.role === "lead" || facts.elsewhere.has(a.id)) return false;
    if ((l.project && l.project !== m.p) || (l.mission && l.mission !== m.s) || !agrees(t)) return false;
    if (parent && !child(parent)) return false;
    if ((place?.workspaceId && place.workspaceId !== a.workspaceId) || (t.workspace && t.workspace !== a.workspaceId)) return false;
    return facts.spaces.filter(w => w.id === a.workspaceId).every(w => {
      const host = w.metadata["mission.host"], owner = w.metadata["mission.onHost"];
      const tree = w.metadata.doerTree;
      if (tree && typeof tree === "object" && "key" in tree && tree.key && tree.key !== key) return false;
      return agrees(bornAs(w)) && (!owner || owner === key) && (!place || !host || host === place.serverId);
    });
  };
  for (const a of all) {
    const l = a.labels, parent = parentOf(a), place = placeOf(crew, a.id);
    const labelledHere = l.project === m.p && l.mission === m.s;
    const birth = bornAs(a), reviewer = birth.key === key && birth.role === "reviewer";
    const bornHere = birth.key === key && birth.role === "doer";
    const verified = bornHere && a.workspaceId && (birth.workspace === a.workspaceId ||
      facts.spaces.some(w => w.id === a.workspaceId && (bornAs(w).key === key || w.metadata["mission.onHost"] === key)));
    const page = named === a && (labelledHere || (!l.project && !l.mission && child(parent)));
    const candidate = place || page || reviewer || verified || (labelledHere && l.role === "doer");
    if (candidate && eligible(a, place)) archive.set(a.id, a);
    else if (a.status === "running" && (candidate || bornHere || child(parent) || names.some(id => a.id.startsWith(id))))
      running.push(`still running: agent ${a.id}` + (parent ? ` (parent ${parent})` : ""));
  }
  return { archive: [...archive.values()], running };
}

/** The agents that hold a doer's place of the mission, as who.ts lets them write, whatever their labels say now. The oldest first. */
export const holders = <A extends Listed>(all: readonly A[], key: string, named: readonly string[]): A[] =>
  all.filter((a) => {
    const l = a.labels ?? {}, other = (l.project !== undefined && l.mission !== undefined && `${l.project}/${l.mission}` !== key) || l.role === "lead" || l.role === "retired" || bornAs(a).role === "reviewer";
    return !other && placedDoer(a, key, named);
  })
    .sort(byAge);

/** The agents whose adopt was cut between its place and its birth tag: they hold that place all the same, until the adopt is run again. */
export const cutAdopts = <A extends Listed>(all: readonly A[], places: Places | "gone" | "bad"): A[] => (typeof places === "string" ? []
  : all.filter((a) => bornAs(a).key === undefined && a.labels?.role !== "retired" && a.labels?.role !== "lead" && places.some((p) => p.agentId === a.id && p.how === "adopt")));
/** The places without those that an older start gave for the labels alone ("old"), when their agent is found to have no more than that. */
export const standing = (all: Places, bare: (agentId: string) => boolean): Places => all.filter((p) => p.how !== "old" || !bare(p.agentId));

/** The place an agent holds. */
export const placeOf = (all: Places, agentId: string): Place | undefined => all.find((p) => p.agentId === agentId);
/** The place a start left unfinished; a next start goes on with it, so there is one at most. */
export const openPlace = (all: Places): Place | undefined => all.find((p) => p.state !== "live");
/** A new place, when there is room and no other is unfinished; else the places as they are. */
export const take = (all: Places, p: Place, most: number): Places => (all.length >= most || openPlace(all) || placeOf(all, p.agentId) ? all : [...all, p]);
export const change = (all: Places, request: string, x: Partial<Place>): Places => all.map((p) => (p.request === request ? { ...p, ...x } : p));
export const leave = (all: Places, request: string): Places => all.filter((p) => p.request !== request);

/** Paseo's word that it has no such agent: "Agent <id> not found" (the end of a turn), "Agent not found: <id>" (a change), "Unknown agent
 *  '<id>'" (an archive). The first it says too of one it keeps a record of and has not loaded, so the word alone does not say that the agent is gone. */
export const noAgent = (e: unknown): boolean => /\bAgent (?:\S+ )?not found\b|\bUnknown agent '/.test(e instanceof Error ? e.message : String(e));

/** What Paseo lists an agent as that has no turn to end. One of these that a daemon says it does not have has not been loaded since that
 *  daemon started; an archive takes its record. */
export const REST: readonly string[] = ["closed", "idle", "error"];

/** What the daemon says of a creation. none: surely no agent was made; over: it was made; runs: it is being made; unknown: the
 *  daemon has no record of it, so it never came there. */
export type Word = "none" | "over" | "runs" | "unknown";
export const wordOf = (c: Creation | null | undefined): Word =>
  !c ? "unknown" : noneMade(c) ? "none" : c.phase === "completed" || (c.phase === "failed" && !c.outcomeUnknown) ? "over" : "runs";

/** A place after a look at its daemon. listed: the daemon lists its agent; the list was read after the word. */
export function seen(p: Place, listed: boolean, word: Word): "live" | "free" | "open" | "again" {
  if (listed) return "live";
  // taken: nothing was made for it. live: its agent was archived
  if (p.state === "live" || p.state === "taken") return "free";
  if (p.state !== "starting") return "open";
  // made and not listed: archived since. Refused by the daemon: it needs a new key
  return word === "over" ? "free" : word === "none" ? "again" : "open";
}

/** "" when an agent of the mission may write by its place; else the line that refuses it. No file, or one that does not read:
 *  the older rules say, so the doers there are go on with their work; not one that the controller saw work without a place
 *  (strays), nor who has only the labels, nor the reviewer it saw. doers: the ones it saw then. */
export const placeSays = (all: Places | "gone" | "bad", agentId: string, key: string, look: { strays: readonly { id: string }[]; doers: readonly { id: string }[]; reviewer?: readonly { id: string }[] } | null = null): string => {
  const stray = [...look?.strays ?? [], ...look?.reviewer ?? []].some((s) => s.id === agentId), p = typeof all === "string" ? undefined : placeOf(all, agentId);
  // a place that a start before the crew door gave for labels alone is "old", and its agent a stray now
  if (typeof all === "string" ? !stray : p !== undefined && !(stray && p.how === "old")) return "";
  const ids = (typeof all === "string" ? look?.doers.map((d) => d.id) ?? [] : all.map((x) => x.agentId)).filter((i) => i !== agentId);
  return `${key} gave agent ${agentId.slice(0, 7)} no place: it writes nothing here. Its doers: ${ids.map((i) => i.slice(0, 7)).join(", ") || "none"}. Ask the lead`;
};

export const VERDICT_USE = "mission verdict <project>/<slug> <leg> pass|return <sha> \"<why>\"";
/** "" when a mission may get a reviewer: it has none. places: its file; one that is tagged as a reviewer and has no place there gives no verdict. */
export const reviewerRefusal = (key: string, live: readonly Listed[], places: Places): string => {
  const has = live.find((a) => placeOf(places, a.id)), id = (has ?? live[0])?.id.slice(0, 7);
  return id === undefined ? "" : has ? `${key} has a reviewer (${id}): one at most. Give that one the work, or stop it first: mission doer stop ${key} --id ${id}`
    : `${id} was made as the reviewer of ${key} and has no place: it gives no verdict. ${key} has one at most: stop it first: mission doer stop ${key} --id ${id}`;
};
/** The one line for a reviewer that does anything but read and give its verdict. */
export const onlyVerdict = (key: string): string => `the reviewer of ${key} writes only its verdict: the mission tool mission_verdict, or on a linked host mission verdict ${key} <leg> pass|return <sha> "<why>"`;
/** Who may give a verdict, for all but the reviewer. */
export const noVerdict = (key: string, who: string): string => `only the reviewer of ${key} gives a verdict; ${who}`;
/** Is an agent that calls from a linked host, by its lead's token, the reviewer? Its record is there, so its place here says it, and
 *  only one that reads: a torn file makes no reviewer, and takes no right from a doer. said: its host's command read the reviewer's
 *  label there (x-mission-role). That gives no right: it only takes a doer's writes from it when its place is lost. */
export const farReviewer = (reviewer: Places | "gone" | "bad", agentId: string, said = false): boolean => said || (typeof reviewer !== "string" && placeOf(reviewer, agentId) !== undefined);
/** The file of the reviewer's place is lost: no verdict, for no one, and what the lead runs. */
export const reviewerLost = (key: string, how: "gone" | "bad"): string =>
  `the reviewer's place of ${key} ${how === "bad" ? "does not read" : "is gone"}: no verdict until the lead runs mission doer start ${key} "<brief>" --reviewer, which writes it anew from its live reviewer and starts none`;
/** "" when an agent may give the reviewer's verdict: it has the place, in a file that reads. */
export const verdictPlace = (places: Places | "gone" | "bad", agentId: string, key: string): string => (typeof places === "string" ? reviewerLost(key, places) : placeOf(places, agentId) ? ""
  : `${key} gave agent ${agentId.slice(0, 7)} no place as its reviewer: it writes nothing here. The lead gives it one, when there is no other: mission doer adopt ${key} "<why>" --id ${agentId.slice(0, 7)} --reviewer. Or it ends it: mission doer stop ${key} --id ${agentId.slice(0, 7)}`);
/** The reviewers of a mission, the one that keeps the place first when its file is written anew: the last that the ledger says was started or
 *  adopted (one that came after its place was given back is not in there), else the oldest. */
export const reviewersBy = <A extends Listed>(all: readonly A[], lines: readonly { text?: unknown }[]): A[] => {
  const said = (a: A): number => lines.findLastIndex((l) => typeof l.text === "string" && ["start", "adopt"].some((verb) => String(l.text).startsWith(`decided: reviewer ${a.id} ${verb}: `)));
  return [...all].sort((x, y) => said(y) - said(x));
};

const text = (x: unknown): x is string => typeof x === "string";
const STATES: readonly string[] = ["taken", "making", "placed", "starting", "live"];
const isPlace = (x: Place | null): boolean => x !== null && typeof x === "object" && [x.request, x.agentId].every((v) => text(v) && v !== "")
  && (x.selected === undefined || (!!x.selected && [x.selected.provider, x.selected.mode, x.selected.thinking].every(text)))
  && STATES.includes(x.state) && [x.serverId, x.workspaceId, x.dir, x.branch, x.reason, x.how, x.by, x.at].every(text);

/** A doer may start its first turn before the lead learns its id. Only a start in
 *  this mission on this host can supply the missing reason on the page. */
export function startReasons(store: LaunchStore, dir: string, m: { p: string; s: string }): Record<string, string> {
  const places = crewBook(store, dir, m, line => { throw new Error(line); }).look();
  if (typeof places === "string") return {};
  return Object.fromEntries(places.filter(p => !p.serverId && p.how === "start" &&
    (p.state === "starting" || p.state === "live")).map(p => [p.agentId, p.reason]));
}

/** The file of one mission. refuse: how a file that does not read ends the command. */
export function crewBook(store: Pick<LaunchStore, "read" | "replace" | "remove">, dir: string, m: { p: string; s: string }, refuse: (line: string) => never, hand: Hand = "doer") {
  const key = `${m.p}/${m.s}`, file = `${dir}/${m.p}/.${m.s}.${hand === "doer" ? "crew" : hand}`;
  /** gone: no file; bad: one that does not read. Neither says that no doer is there */
  const look = (): Places | "gone" | "bad" => {
    const raw = store.read(file);
    if (raw === null) return "gone";
    let r: { version?: unknown; mission?: unknown; places?: unknown } | null = null;
    try { r = JSON.parse(raw); } catch { /* bad */ }
    return r?.version !== 1 || r.mission !== key || !Array.isArray(r.places) || !r.places.every(isPlace) ? "bad" : r.places;
  };
  const read = (): Places => {
    const all = look();
    return all === "gone" ? [] : all === "bad" ? refuse(`${hand === "doer" ? `the places of ${key} do` : `the reviewer's place of ${key} does`} not read (${file}): nothing starts now`) : all;
  };
  const save = (all: Places): Places => { store.replace(file, JSON.stringify({ version: 1, mission: key, places: all }) + "\n"); return all; };
  return {
    look, read, save, key, file, hand,
    /** a file that does not read, kept beside the new one */
    aside: (): void => { const raw = store.read(file); if (raw !== null) store.replace(file + ".bad", raw); },
    there: (): boolean => store.read(file) !== null,
    change: (request: string, x: Partial<Place>): Places => save(change(read(), request, x)),
    /** the place of a request, or of an agent, comes free */
    leave(id: string): void { const all = read(), left = all.filter((p) => p.request !== id && p.agentId !== id); if (left.length < all.length) save(left); },
    /** the mission is over: no places */
    end: (): void => { if (store.read(file) !== null) store.remove(file); },
  };
}
export type CrewBook = ReturnType<typeof crewBook>;

const labelled = (a: Listed, role: string, key: string): boolean => a.labels?.role === role && `${a.labels.project}/${a.labels.mission}` === key;
/** The leads of the mission that a daemon lists. A label is an agent's own word: one that Mission did not tag as a lead is none when
 *  an agent of the same mission made it (a helper that calls itself a lead). */
export const leadsIn = (all: readonly Listed[], key: string): string[] =>
  all.filter((a) => labelled(a, "lead", key) && ownKey(a) === key && (bornLead(a) || (bornAs(a).key === undefined && madeFor(all, a) !== key))).map((a) => a.id);
/** The places with the doers that an older command started while the file was there: the doer's labels and birth tag of the
 *  mission, made by a lead of it, and no word of a place, as every start of this one has. While there is room. */
export const older = (all: Places, at: string, has: readonly Listed[], key: string, leads: readonly string[]): Places => {
  const theirs = (a: Listed): boolean => labelled(a, "doer", key) && bornAs(a).key === key && bornAs(a).role === "doer" && bornAs(a).place !== true
    && [bornAs(a).by, a.labels?.[PARENT]].some((x) => typeof x === "string" && leads.includes(x));
  return has.reduce<Places>((now, a) => (now.length < MAX_DOERS && !placeOf(now, a.id) && theirs(a) ? [...now, old(a, at)] : now), all);
};

/** The file is lost (it does not read, or it is gone and a live doer's birth tag says it had a place): written anew from the
 *  holders the daemon lists and the worktrees the ledger names. The line that says so, for a start to refuse with; "" when
 *  nothing is wrong. A start that was not finished is not in the new file: its doer, when it comes after all, has no
 *  place. A reviewer's file gets the first one of has (reviewersBy) and never two: the line names the others. */
export function mend(book: CrewBook, at: string, has: readonly Listed[], trees: ReadonlyMap<string, { br: string; id: string }>, leads: readonly string[] = []): string {
  const now = book.look();
  if (typeof now !== "string") { const all = book.hand === "reviewer" ? now : older(now, at, has, book.key, leads); if (all !== now) book.save(all); return ""; }
  if (now !== "bad" && !has.some((a) => bornAs(a).place === true)) return "";
  if (now === "bad") book.aside();
  const one = book.hand === "reviewer", kept = one ? has.slice(0, 1) : has, rest = has.slice(kept.length);
  book.save(kept.map((a) => {
    const t = [...trees].find(([, x]) => x.id === a.id);
    return { ...old(a, at), dir: t?.[0] ?? "", branch: t?.[1].br ?? "" };
  }));
  const who = kept.map((a) => a.id.slice(0, 7)).join(", "), more = rest.map((a) => ` ${a.id.slice(0, 7)} was made as its reviewer too and gets no place: mission doer stop ${book.key} --id ${a.id.slice(0, 7)}.`).join("");
  return `${one ? `the reviewer's place of ${book.key}` : `the places of ${book.key}`} ${now === "bad" ? `did not read (kept as ${book.file}.bad)` : `${one ? "was" : "were"} gone (${book.file})`}: written anew from its live ${book.hand}${one ? "" : "s"} (${who || "none"}), which ${one ? "goes" : "go"} on.${more} A start that was not finished is no longer known`;
}

/** The places after a look at their daemon. at: the host the mission's doers are on; a place on another host is from before the
 *  lead moved: its doer went by the old lead's token. has: the holders the daemon lists, read after the words. came: the places
 *  whose agent came though no start said so; busy: the unfinished one is being made now. An agent the file does not name gets no
 *  place here, not even a free one: it came after its place was given back, or Mission did not start it. gone: the places
 *  that came free with a worktree there: the ledger may not name it yet. */
export function looked(before: Places, at: string, has: readonly Listed[], word: (p: Place) => Word, fresh: () => string): { all: Places; came: Place[]; gone: Place[]; busy: boolean } {
  let all = before, busy = false;
  const came: Place[] = [], gone: Place[] = [];
  for (const p of before) {
    const says = word(p), now = p.serverId !== at ? "free" : seen(p, has.some((a) => a.id === p.agentId), says);
    if (now === "free") { all = leave(all, p.request); if (p.serverId === at && p.dir !== "") gone.push(p); }
    else if (now === "again") all = change(all, p.request, { request: fresh(), agentId: fresh(), state: p.dir === "" ? "taken" : "placed" });
    else if (now === "live" && p.state !== "live") { all = change(all, p.request, { state: "live" }); came.push(p); }
    else if (now === "open" && says === "runs") busy = true;
  }
  return { all, came, gone, busy };
}

/** The last word of the ledger on a start of a doer that did not come (config "doerOnly": its line is there before it is). */
export const NONE_CAME = (hand: Hand): string => `its start made no ${hand}`;
/** It is there after all: the text of its start to write once more, as it was, or "" when the last word on it is another. */
export function cameAfterAll(lines: readonly { text?: unknown }[], hand: Hand, id: string): string {
  const its = lines.flatMap((l) => (typeof l.text === "string" && l.text.startsWith(`decided: ${hand} ${id} `) ? [l.text] : [])), word = (v: string): string => `decided: ${hand} ${id} ${v}: `;
  const last = its.findLast((t) => ["start", "adopt", "stop"].some((v) => t.startsWith(word(v))));
  return last === word("stop") + NONE_CAME(hand) ? its.find((t) => t.startsWith(word("start"))) ?? "" : "";
}

/** What a start finds: the unfinished place, those that came, and those that came free. hear: each place whose doer came, and each that has another agent or none now, but for one that the daemon made. Throws when the daemon does not say what became of a creation. */
export async function settle(book: CrewBook, at: string, has: readonly Listed[], ask: (p: Place) => Promise<Creation | null | undefined>, relist: () => Promise<readonly Listed[]>, leads: readonly string[] = [], hear: (p: Place, came: boolean) => void = () => {}): Promise<{ open: Place | undefined; came: Place[]; gone: Place[]; busy: boolean }> {
  const before = book.read(), words = new Map<string, Word>();
  for (const p of before) if (p.state === "starting" && p.serverId === at && !has.some((a) => a.id === p.agentId)) words.set(p.request, wordOf(await ask(p)));
  const list = words.size > 0 ? await relist() : has, { all: left, came, gone, busy } = looked(before, at, list, (p) => words.get(p.request) ?? "unknown", () => crypto.randomUUID());
  // no file: a mission from before it. Its first start takes in all its doers (base), also those that only the page names
  const all = book.there() && book.hand !== "reviewer" ? older(left, at, list, book.key, leads) : left;
  // said before the places are written: nothing names the old id after that, and no start looks again at one that is live
  for (const p of came) hear(p, true);
  for (const p of before) if (words.get(p.request) !== "over" && !all.some((x) => x.agentId === p.agentId)) hear(p, false);
  if (JSON.stringify(all) !== JSON.stringify(before)) book.save(all);
  return { open: openPlace(all), came, gone, busy };
}
/** The places a first start of a mission from before the file begins with: its doers of that time; later the file's own. */
export const base = (now: Places | "gone" | "bad", at: string, has: readonly Listed[]): Places => (typeof now === "string" ? has.map((a) => old(a, at)) : now);
/** The place of the reviewer: its file's word, else the reviewers a daemon lists. */
export const reviewerPlace = (now: Places | "gone" | "bad", all: readonly Listed[], key: string): Places =>
  (typeof now === "string" ? reviewersIn(all, key).map((a) => old(a, "host" in a && typeof a.host === "string" ? a.host : "")) : now);
/** The place of a doer that was there before the file, or whose file was lost. Its birth tag still says that it runs on a provider for doers only. */
export const old = (a: Omit<Listed, "labels">, at: string): Place => {
  const runs = bornAs(a).runs;
  return { request: a.id, agentId: a.id, state: "live", serverId: at, workspaceId: a.workspaceId ?? "", dir: "", branch: "", reason: "", how: "old", by: "", at: a.createdAt, ...(text(runs) && runs !== "" ? { runs } : {}) };
};
