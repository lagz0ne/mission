// Agents that work for a mission and hold no place in it (mission/mediator-2, slice crew-see). The controller looks at every
// daemon (server/crew-see.ts) and writes what it saw to one file beside the ledger, .<slug>.strays, changed only under the
// mission lock. mission status and mission road read that file and the places (shared/crew.ts), so they wait for no daemon.
// Nothing here stops an agent: the lead adopts a stray or closes it.
import { bornLead, crewBook, holders, madeFor, older, ownKey, parentOf, placedDoer, reviewerLost, standing, STEPS, type Hand, type Listed, type Place, type Places } from "./crew.ts";
import { bornAs, MAX_DOERS } from "./doer-slots.ts";
import type { LaunchStore } from "./home-launch.ts";

/** The controller looks each minute: what is older than this is said to be old. */
export const OLD_MS = 5 * 60_000;
/** A look that saw the same as the last is written only when that one is this old, so that it does not read as old. */
export const AGAIN_MS = OLD_MS - 90_000;
/** More strays than this are counted, not listed. */
const MOST = 10;

/** An agent as the controller sees it. host: "" for Mission's daemon, else the serverId. */
export interface Row extends Listed { title: string | null; status: string; host: string }
/** What a mission's own records say of its places. places: null for no file. named: the ids on the page's Doer: line. also: ids
 *  with a place by another record (a doer's grant on a linked host, the first doer while it is made). leads: its leads now.
 *  reviewer: the reviewer's place, one at most. */
export interface Held { places: Places | null; reviewer: Places; named: readonly string[]; also: readonly string[]; leads: readonly string[] }
export interface Sight { doers: Row[]; reviewer: Row[]; strays: { row: Row; by: string }[]; chats: Row[] }

/** The agents that hold a doer's place in a mission, of those a look saw. A place that a start before the crew door gave for labels
 *  alone ("old", with no tag and not on the page) is none: who.ts lets that agent write nothing, so the lead adopts it or ends it. */
export function holdersOf(rows: readonly Row[], key: string, held: Held): Row[] {
  const ids = held.places === null ? holders(rows, key, held.named).map((a) => a.id)
    : standing(older(held.places, "", rows, key, held.leads), (i) => !rows.some((a) => a.id === i && placedDoer(a, key, held.named))).map((p) => p.agentId);
  return rows.filter((a) => ids.includes(a.id) || held.also.includes(a.id));
}

/** A role label hides an agent only where Mission's own word or its birth says the same: a lead of its mission, or a retired one that
 *  no agent of a mission made. (A heartbeat of Mission names no mission and has no parent, so it needs no rule.) */
function hides(rows: readonly Row[], held: ReadonlyMap<string, Held>, a: Row): boolean {
  const role = a.labels?.role;
  return role === "lead" ? held.get(ownKey(a))?.leads.includes(a.id) === true : role === "retired" && (bornLead(a) || bornAs(a).role === "retired" || madeFor(rows, a) === "");
}

/** Who holds a place, who works without one, and which chats a mission's agents started for the human, by mission. What such a chat
 *  started is the human's too, but for one that names a mission itself. On one agent the birth tag, which only Mission writes, goes before
 *  "for: human", and that before the labels: a chat that carries only the mission's labels is the human's. held: the
 *  missions with a ledger here; an agent of any other is another controller's. before: the strays of the last look, by id: one
 *  whose parent is gone since is still a stray, and only such a one counts while it is at rest. */
export function sightOf(rows: readonly Row[], held: ReadonlyMap<string, Held>, before: ReadonlyMap<string, string> = new Map()): Map<string, Sight> {
  const byId = new Map(rows.map((a) => [a.id, a])), out = new Map<string, Sight>([...held.keys()].map((k) => [k, { doers: [], reviewer: [], strays: [], chats: [] }])), holds = new Map<string, string>();
  for (const [key, h] of held) for (const a of holdersOf(rows, key, h)) { holds.set(a.id, key); out.get(key)?.doers.push(a); }
  for (const [key, h] of held) for (const a of rows) if (!holds.has(a.id) && h.reviewer.some((p) => p.agentId === a.id)) { holds.set(a.id, key); out.get(key)?.reviewer.push(a); }
  const whose = (a: Row): { key: string; human: boolean } => {
    let at: Row | undefined = a, human = false;
    for (let i = 0; at !== undefined && i <= STEPS; i++) {
      const key: string = holds.get(at.id) ?? ownKey(at);
      if (at.labels?.for === "human" && !holds.has(at.id) && bornAs(at).key === undefined) human = true;
      // a project's chat (mission "reporter") has no ledger, so what it starts is the human's
      if (key !== "") return { key: held.has(key) ? key : "", human };
      at = byId.get(parentOf(at));
    }
    return { key: before.get(a.id) ?? "", human };
  };
  for (const a of rows) {
    if (holds.has(a.id) || hides(rows, held, a)) continue;
    const { key, human } = whose(a), to = out.get(key);
    if (to === undefined) continue;
    if (human) { if (a.status !== "closed") to.chats.push(a); }
    else if (a.status !== "closed" || before.has(a.id)) to.strays.push({ row: a, by: parentOf(a) });
  }
  return out;
}

/** The other mission that an agent's birth tag names: this one may not take it or end it, whatever its labels say. "" for none. */
export const bornElsewhere = (a: Listed, key: string): string => { const t = bornAs(a).key; return typeof t === "string" && t !== "" && t !== key ? t : ""; };
/** An adopt wrote the place and Paseo did not take the labels: neither close nor stop can end that agent yet. */
export const cutAdopt = (key: string, id: string, hand: Hand = "doer"): string =>
  `the adopt of ${id} as ${hand === "doer" ? "a doer" : "the reviewer"} of ${key} was cut before Paseo had its labels: run it again: mission doer adopt ${key} "<why>" --id ${id}${hand === "doer" ? "" : " --reviewer"}. Then mission doer stop ${key} --id ${id} can end it`;

/** What one agent is to a mission, for the lead's word on it: a doer, its reviewer, with no place yet, a chat for the human or what it started, or
 *  nothing of this mission. It counts as if it works now, so also one at rest can be judged. known: the strays the controller saw. */
export function judged(all: readonly Omit<Row, "host">[], key: string, held: Held, id: string, known: readonly string[]): "doer" | "reviewer" | "stray" | "chat" | "other" {
  const rows = all.map((a) => ({ ...a, host: "", ...(a.id === id ? { status: "idle" } : {}) })), s = sightOf(rows, new Map([[key, held]]), new Map(known.map((i) => [i, key]))).get(key);
  return s?.doers.some((a) => a.id === id) ? "doer" : s?.reviewer.some((a) => a.id === id) ? "reviewer" : s?.strays.some((x) => x.row.id === id) ? "stray" : s?.chats.some((a) => a.id === id) ? "chat" : "other";
}

/** told: the lead heard of it. end: the lead closed it while its host did not answer; the controller does it when it does. */
export interface Stray { id: string; host: string; state: string; title: string; by: string; told: boolean; end?: { by: string; why: string; at: string } }
/** What the last look saw. hosts: the name of each host by its serverId; lost: those that did not answer. note: the message
 *  that goes to the lead now, saved before it is sent, so that it is sent once. reviewer: left out in a file from before it. */
export interface Seen {
  at: string; hosts: Record<string, string>; lost: string[];
  doers: { id: string; host: string; state: string }[]; reviewer?: { id: string; host: string; state: string }[]; strays: Stray[]; chats: { id: string; host: string }[];
  note: { id: string; at: string; ids: string[] } | null;
}
const clean = (s: string | null): string => { const t = (s ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").replaceAll('"', "'").trim(); return [...t].length > 40 ? [...t].slice(0, 39).join("") + "…" : t; };

/** The file after a look. What was on a host that did not answer stays as it was, unless it has a place now. */
export function seenNow(before: Seen | null, now: Sight, hosts: Record<string, string>, lost: readonly string[], at: string): Seen {
  const was = new Map((before?.strays ?? []).map((x) => [x.id, x])), placed = new Set([...now.doers, ...now.reviewer].map((a) => a.id)), away = (x: { id: string; host: string }): boolean => lost.includes(x.host) && !placed.has(x.id);
  const strays = [...now.strays.map(({ row, by }): Stray => {
    const old = was.get(row.id);
    return { id: row.id, host: row.host, state: row.status, title: clean(row.title), by, told: old?.told ?? false, ...(old?.end ? { end: old.end } : {}) };
  }), ...(before?.strays ?? []).filter(away)].filter((x, i, all) => all.findIndex((y) => y.id === x.id) === i);
  return {
    at, hosts: { ...before?.hosts, ...hosts }, lost: [...lost],
    doers: [...now.doers.map((a) => ({ id: a.id, host: a.host, state: a.status })), ...(before?.doers ?? []).filter(away)],
    reviewer: [...now.reviewer.map((a) => ({ id: a.id, host: a.host, state: a.status })), ...(before?.reviewer ?? []).filter(away)],
    strays, chats: [...now.chats.map((a) => ({ id: a.id, host: a.host })), ...(before?.chats ?? []).filter(away)],
    note: before?.note ?? null,
  };
}
/** Two looks saw the same: all but the time, in any order. */
export function sameSeen(a: Seen, b: Seen): boolean {
  const flat = (x: Seen): string => { const by = <T extends { id: string }>(l: readonly T[]): T[] => [...l].sort((p, q) => (p.id < q.id ? -1 : 1)); return JSON.stringify([Object.entries(x.hosts).sort(), [...x.lost].sort(), by(x.doers), by(x.reviewer ?? []), by(x.strays), by(x.chats), x.note]); };
  return flat(a) === flat(b);
}
/** The file has nothing that status or a next look needs. places: null for no file. */
export const nothingSeen = (x: Seen, places: Places | null, reviewer: Places = []): boolean => {
  const all: readonly { serverId: string }[] = places ?? x.doers.map((d) => ({ serverId: d.host }));
  return x.strays.length === 0 && reviewer.length === 0 && (x.reviewer ?? []).length === 0 && x.chats.length === 0 && x.note === null && all.length < 2 && !all.some((p) => x.lost.includes(p.serverId));
};

const str = (x: unknown): x is string => typeof x === "string";
const isSeen = (x: any): x is Seen => x !== null && typeof x === "object" && str(x.at) && x.hosts !== null && typeof x.hosts === "object" && Object.values(x.hosts).every(str)
  && Array.isArray(x.lost) && x.lost.every(str) && [x.doers, x.reviewer ?? [], x.strays, x.chats].every((l) => Array.isArray(l) && l.every((y: any) => str(y?.id) && str(y.host)))
  && [...x.doers, ...(x.reviewer ?? [])].every((y: any) => str(y.state)) && x.strays.every((y: any) => str(y.state) && str(y.title) && str(y.by) && typeof y.told === "boolean" && (y.end === undefined || (str(y.end?.why) && str(y.end.by) && str(y.end.at))))
  && (x.note === null || (str(x.note?.id) && str(x.note.at) && Array.isArray(x.note.ids) && x.note.ids.every(str)));

/** The file of one mission. One that does not read is as none: the next look writes it anew, and tells the lead again. */
export function seenBook(store: Pick<LaunchStore, "read" | "replace" | "remove">, dir: string, m: { p: string; s: string }) {
  const key = `${m.p}/${m.s}`, file = `${dir}/${m.p}/.${m.s}.strays`;
  const read = (): Seen | null => { try { const r = JSON.parse(store.read(file) ?? "null"); return r?.version === 1 && r.mission === key && isSeen(r) ? r : null; } catch { return null; } };
  const drop = (): void => { if (store.read(file) !== null) store.remove(file); };
  const save = (x: Seen): void => { store.replace(file, JSON.stringify({ version: 1, mission: key, at: x.at, hosts: x.hosts, lost: x.lost, doers: x.doers, reviewer: x.reviewer ?? [], strays: x.strays, chats: x.chats, note: x.note }) + "\n"); };
  return { file, read, save, drop,
    /** a stray that has a place now, or is ended */
    out(id: string): void { const x = read(); if (x?.strays.some((y) => y.id === id)) save({ ...x, strays: x.strays.filter((y) => y.id !== id) }); } };
}
export type SeenBook = ReturnType<typeof seenBook>;

const id7 = (id: string): string => id.slice(0, 7);
const hostName = (x: Seen | null, host: string): string => (host === "" ? "home" : clean(x?.hosts[host] ?? host));
const named = (x: Seen, s: Stray): string => `${id7(s.id)}${s.title === "" ? "" : ` "${s.title}"`} on ${hostName(x, s.host)}`;
const verbs = (key: string, id: string): string => `adopt it: mission doer adopt ${key} "<why>" --id ${id} · or end it: mission doer close ${key} "<why>" --id ${id}`;

/** The one message to the lead on strays it did not hear of. */
export function strayNotice(key: string, x: Seen, ids: readonly string[]): string {
  const all = x.strays.filter((s) => ids.includes(s.id)), one = all.length === 1;
  return `${one ? "An agent works" : `${all.length} agents work`} for ${key} without a place: ${all.slice(0, MOST).map((s) => named(x, s)).join("; ")}${all.length > MOST ? ` and ${all.length - MOST} more` : ""}. Each agent of a mission needs a place that Mission gave it. For ${one ? "it" : "each"}, ${verbs(key, one ? id7(all[0]!.id) : "<id>")}. You hear of ${one ? "it" : "them"} once; mission status ${key} shows ${one ? "it" : "them"} until then`;
}

/** crewLines of a mission as its two files say now: for status and road, in both cores. */
export function crewSays(store: LaunchStore, dir: string, m: { p: string; s: string }, now: number): string[] {
  const book = (hand: Hand): Places | "gone" | "bad" => crewBook(store, dir, m, (line) => { throw new Error(line); }, hand).look(), places = book("doer");
  return crewLines(`${m.p}/${m.s}`, typeof places === "string" ? null : places, seenBook(store, dir, m).read(), now, book("reviewer"));
}

/** What status and road say of a mission's agents; nothing for a mission with one doer at most, no reviewer and no stray. places: null for no
 *  file, or one that does not read. reviewer: its file; when that is lost no verdict counts, so a line says what the lead runs. */
export function crewLines(key: string, places: Places | null, x: Seen | null, now: number, reviewer: Places | "gone" | "bad" = "gone"): string[] {
  const at = new Map([...(x?.doers ?? []), ...(x?.reviewer ?? [])].map((d) => [d.id, d])), lost = (h: string): boolean => x?.lost.includes(h) === true, word = (s: string): string => (s === "closed" ? "at rest" : s);
  const ofFile = (p: Place) => ({ id: p.agentId, host: p.serverId, branch: p.branch, state: p.state !== "live" ? "starting" : word(at.get(p.agentId)?.state ?? "") }), ofLook = (d: Seen["doers"][number]) => ({ id: d.id, host: d.host, branch: "", state: word(d.state) });
  // a place for the labels alone holds no more once the look calls its agent a stray, as placeSays reads it
  const all = (places === null ? null : standing(places, (i) => x?.strays.some((s) => s.id === i) === true))?.map(ofFile) ?? (x?.doers ?? []).map(ofLook), reads = typeof reviewer === "string" ? (x?.reviewer ?? []).map(ofLook) : reviewer.map(ofFile);
  const says = (d: { id: string; host: string; state: string }): string => (lost(d.host) ? `${id7(d.id)} host ${hostName(x, d.host)} lost` : `${id7(d.id)}${d.state === "" ? "" : " " + d.state}, ${hostName(x, d.host)}`);
  const strays = (x?.strays ?? []).filter((s) => s.state !== "closed" && ![...all, ...reads].some((d) => d.id === s.id)), chats = x?.chats ?? [], out: string[] = [];
  const broken = reviewer === "bad" || (reviewer === "gone" && reads.length > 0) ? reviewerLost(key, reviewer) : "";
  if (all.length < 2 && reads.length === 0 && broken === "" && strays.length === 0 && chats.length === 0 && !all.some((d) => lost(d.host))) return [];
  if (all.length > 0) out.push(`doers ${all.length} of ${MAX_DOERS}: ` + all.map((d) => says(d) + (d.branch === "" ? "" : (lost(d.host) ? "," : "") + ` on ${d.branch}`)).join(" · "));
  if (reads.length > 0) out.push("reviewer: " + reads.map(says).join(" · "));
  if (broken !== "") out.push(broken);
  if (x !== null) for (const s of strays.slice(0, MOST)) out.push(`not registered: ${id7(s.id)} ${lost(s.host) ? `host ${hostName(x, s.host)} lost` : `${s.state}, ${hostName(x, s.host)}`}${s.title === "" ? "" : `, "${s.title}"`}${s.by === "" ? "" : `, made by ${id7(s.by)}`}${s.end ? ", to be closed when its host answers" : ""}`);
  if (strays.length > MOST) out.push(`not registered: ${strays.length - MOST} more: ${strays.slice(MOST).map((s) => id7(s.id)).join(", ")}`);
  const open = strays.filter((s) => !s.end);
  if (open.length > 0) out.push(verbs(key, open.length === 1 ? id7(open[0]!.id) : "<id>"));
  if (chats.length > 0) out.push(`chats for the human: ${chats.length} (${chats.map((c) => id7(c.id)).join(", ")})`);
  if (x !== null && now - Date.parse(x.at) > OLD_MS) out.push(`agents as seen at ${x.at.slice(5, 16).replace("T", " ")} UTC: the controller has not looked since`);
  return out;
}
