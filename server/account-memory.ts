// What the keepers of the lead MCP know together of a daemon's accounts and agents: the rotation (server/rotation.ts) and
// the Codex watch (server/codex-watch.ts) look at the same agents each minute, each on its own. One memory for both, so
// that neither moves an agent the other just moved, and neither sends one to an account the other saw run out.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

import { goTime, LIMIT, type Limit, MODEL_LIMIT, REFUSED, REFUSED_MS, REFUSED_NEW_MS, SESSION_MS } from "mission-core/accounts.ts";
import type { PaseoPort, PortAgent, PortTimelineItem, PortUsage } from "mission-core/types.ts";

import { BEAT_DAY_MS } from "../shared/beat-pace.ts";
import { afterLook, FILE_MS, fullLimits, keptRead, type LastRead } from "../shared/full-window.ts";
import { AHEAD_MS, keptLimit, LONGEST_MS, sameModel } from "../shared/model-window.ts";
import { PROFILES_MS, within } from "./token-room.ts";
import { RecoveryRefused } from "./recovery-receipt.ts";
import type { MoveHolds } from "./move-holds.ts";
import { type GoStop, stopOf, isGoStop, rowOf } from "./go-stop.ts";

/** A move asked for is not asked again while the agent is still on the account it was asked to leave (the switch waits for
 *  the turn's end; a second ask sends its prompt twice), for this long at most: Paseo may have dropped it. As long, an
 *  agent stays where one keeper put it: the other does not move it on, unless its turn failed there, and never back. */
export const ASKED_MS = 6 * 3_600_000;
/** An agent told to go on is not told again, nor moved by the other keeper, for this long; one asked to move is not told. */
export const TOLD_MS = 10 * 60_000;
/** A switch starts at once when no turn runs: one that waits longer than this did not start. */
export const START_MS = 2 * 60_000;
// A preparation admitted after this wait and a new ID can cause a second switch.
export const ADMISSION_MS = 15 * 60_000;
// Without a host timestamp a look may read the entire chat. Both keepers share this budget.
const SCAN_MS = 10 * 60_000;

/** One told to go on after a refused login, and refused again, is told no more for this long: the refusal may be its own. */
export const GO_ON_MS = 60 * 60_000;
/** Refused again after so many words to go on, with no turn of its own that ended well between them, it is told no more. */
export const GO_ONS = 3;

/** What marks the word on a refused login in the names already said. */
const REFUSAL = "\nrefused";
/** What marks a limit of one model, after its account's name: such a limit is kept beside the account's own. */
const ONE = "\nlimit ";
const slotOf = (l: Pick<Limit, "id" | "model">): string => (l.model === undefined ? l.id : l.id + ONE + l.model);
const partsOf = (slot: string): { id: string; model?: string } => { const [id = "", model] = slot.split(ONE); return { id, ...(model === undefined ? {} : { model }) }; };

export type Keeper = "rotation" | "Codex watch";
/** Who asked for a move: a keeper, or a person (server/move-keeper.ts). */
type By = Keeper | "person";
const who = (by: By): string => (by === "person" ? "a person" : "the " + by);
/** Why a keeper leaves an agent that a person moves (server/move-holds.ts). */
export const PERSONS = "a person asked to move it";
/** Why a move is not sent that needs no word: it is on its way, or only waits a little. */
export const ON_ITS_WAY: readonly string[] = ["its move is asked already", "its move is under way", "a switch waits in its queue"];

/** What a keeper reads of an agent to move it. */
type Moved = Pick<PortAgent, "id" | "provider" | "mode" | "status" | "lastError" | "updatedAt">;

/** An account that a reading shows with room, or where a turn worked (turn): when. reads: a Codex account whose usage reads:
 *  nothing asks one by itself, so that ends a refusal too, some time later. */
export interface Good { id: string; at: number; turn?: boolean; reads?: true }
/** How old a refusal is before a usage reading ends it: a Codex reading can be up to 5 minutes old (Paseo's cache). And one that
 *  came after such an end, with no answer between: the reading may be of another program's login. */
export const READ_MS = 30 * 60_000, READ_AGAIN_MS = 24 * 3_600_000;

export interface AccountMemory {
  /** The last doer failure logged and whether the warning reached the lead. */
  warning(host: string, id: string, at: string): "new" | "logged" | "sent";
  markWarning(host: string, id: string, at: string, sent: boolean): void;
  forgetWarnings(host: string, live: ReadonlySet<string>): void;
  /** Keeps the limits just found of these accounts of a host until their reset; gives those that still hold, also the
   *  ones found at an earlier look or by the other keeper (the agent moved away and its error went). fresh: an account
   *  out whose limit no fresh was told yet, also one the other keeper saw first. good: the accounts a reading or a
   *  heartbeat shows with room, and when: a limit an earlier controller left in the file goes on one that is TOLD_MS newer
   *  than it (a restart cleared it before there was a file; a reading can lag a little), and back hears it. One whose
   *  reset its error stated needs proof of a later reply on that profile (news). A refused login holds until a turn (turn) that
   *  came later worked there: no reading and no time tells that, but for one that reads (READ_MS). week: hears once that one was refused for REFUSED_MS. */
  limits(host: string, found: Limit[], ids: string[], fresh?: (l: Limit) => void, good?: Good[], back?: (id: string, refused: boolean) => void, week?: (id: string) => void): Limit[];
  /** The limits of one model that hold on a host now, as the memory knows them. */
  models(host: string): Limit[];
  /** The windows of a host's accounts that their last reading showed at switchAt % or more, and that usage says nothing newer of:
   *  each is full until its own reset. usage: this look's reading, whose own full windows are kept for the next looks; null: it
   *  did not read. looks: false when it is not sure whose reading it is: nothing is kept of it. read: when usage was asked
   *  for: another keeper may have read it since. */
  full(host: string, usage: PortUsage[] | null, switchAt: number, looks?: boolean, read?: number): Limit[];
  /** What the agents' errors say that the memory does not know yet: a refusal that is known, or over, is left out (its
   *  agent stands with the error all the same). One that is new gets the time of the error in its agent's timeline: the
   *  agent's last change may be a later one (a title, a label). One that does not read keeps the last change, and is left
   *  out when its prompt is older than REFUSED_NEW_MS: only that time says that a long turn failed now. A limit whose
   *  reset hangs on when its error came (said) is read again from that time, by reset; where the timeline does not show
   *  the error, the earliest reading of the same error holds, so a touch makes no limit longer. With agents,
   *  look for model replies to later prompts on the same host, profile and (for a model limit) model family. */
  news(host: string, port: Pick<PaseoPort, "timeline">, found: Limit[], reset: (said: { text: string; at: number }) => number | Promise<number>, agents?: PortAgent[], callMs?: number): Promise<Limit[]>;
  /** The accounts of a host whose login was refused, and when. */
  refused(host: string): { id: string; at: number }[];
  /** The accounts of a host whose login works again after it was refused, and when the turn that showed it came. reads: only a
   *  usage reading showed it, no answer yet. */
  worked(host: string): { id: string; at: number; reads?: true }[];
  /** What the other keeper did with an agent. why: this keeper leaves it where it is; "": it may move it. not: the
   *  accounts the other took it off, where it does not go back; and for one whose login is refused where it is, those it
   *  was refused on before. */
  held(by: Keeper, host: string, a: Moved): { why: string; not: string[] };
  /** The same of a person's own moves only: doer recovery keeps no note of its moves here. */
  personHeld(host: string, a: Moved): { why: string; not: string[] };
  /** Whether a person has an open request for this agent. */
  personOpen(host: string, id: string): boolean;
  /** Recheck an agent before a switch. Use dispatch for queued switches so both keepers repeat the same message
   *  after a lost reply. A replay skips interrupting a turn. Gives "" when it was sent, or why it was
   *  not: the agent is gone, is on another provider than planned, a move of it is under way, queued or asked before, or
   *  the other keeper holds it. An agent or a queue that does not read fails, and nothing is sent; a daemon with no
   *  queue call is not one (port.switching says false). idle: only an agent
   *  with no turn running. */
  move(by: Keeper, host: string, port: Pick<PaseoPort, "agents" | "switching" | "messageStands" | "switchProvider" | "movesOnce">, planned: Moved, to: string, send: (event: string, dispatch: (payload: Payload) => Promise<void>, replay: boolean) => Promise<void>, idle?: boolean): Promise<string>;
  /** Takes the agent's last switch out of its queue when it failed inside the daemon and stands there: only that one, by its
   *  message id, while the agent rests on the account it was to leave. Gives the account it was for, "" when none stands there.
   *  Fails when one stands there and did not come out, or is not known by its id: nothing may be sent to the agent then. */
  failed(host: string, port: Pick<PaseoPort, "agents" | "failedSwitch" | "withdrawQueued">, a: Moved): Promise<string>;
  /** The agent's failed switch is about to be taken out of its queue: what waits behind it has to be let go then. Kept, so that a
   *  controller that stops between the two lets it go at a later look. */
  takesOut(host: string, id: string, mail?: Mail): void;
  /** A personal withdrawal still has mail to check, even with rotation off. */
  awaiting(host: string, id: string, request: string): boolean;
  /** Lets go what waited behind a failed switch that is out, by letGo (server/daemon-port.ts); it is asked at each call until it says
   *  there are none or that it released them. null: nothing is left to let go; n -1: it did not say. */
  behind(host: string, id: string, letGo: PaseoPort["letGo"], request?: string): Promise<{ n: number; went: boolean } | null>;
  /** A move that failed inside the daemon and was taken out of the queue by another part (server/doer-heal.ts, server/interrupt.ts). */
  didNotGo(host: string, id: string, to: string): void;
  /** The accounts where the agent's last moves failed so: how often in a row, and until when it is not moved there again. */
  broke(host: string, id: string): Broke[];
  /** The agent is on this account now: how many of its moves there had failed before, which are forgotten. */
  came(host: string, a: Pick<PortAgent, "id" | "provider">): number;
  /** Tells an agent to go on, unless it was told, or asked to move, less than TOLD_MS ago. Gives whether it was sent. */
  /** once: what the word is of (a time): the same is not sent again, over a restart neither; one that fails is sent again.
   *  Another is not sent within GO_ON_MS of the last: held hears until when; nor after GO_ONS of them: null. */
  tell(by: Keeper, host: string, id: string, send: () => Promise<unknown>, once?: number, held?: (until: number | null) => void): Promise<boolean>;
  /** A person's move of an agent goes out: both keepers leave it there for ASKED_MS, as one that the other keeper moved. */
  person(host: string, a: Pick<PortAgent, "id" | "updatedAt">, from: string, to: string, request?: string): void;
  /** It did not go: the agent is where it was, and the keepers may move it. */
  personStays(host: string, id: string): void;
  /** A keeper's call may not be in the queue yet. */
  recent(host: string, id: string): boolean;
  /** The agents whose last turn ended well, and when its prompt came: after a word to go on, its words count from none. */
  fine(host: string, turns: { agent: string; at: number }[]): void;
}

/** One move a keeper asked for. failed: its call failed, or never ended (the controller stopped in it), but the daemon may
 *  have it all the same. seen: the agent's own last change then, by its host's clock. refused: it left
 *  as its login was refused there. */
interface Ask { request?: string; by: By; from: string; to: string; at: number; failed: boolean; seen: string; refused?: true }
interface Payload { model: string | null; mode: string | null; thinking: string | null; text: string }
/** The last switch asked for an agent, by its message id, until the agent is on its account: a turn can run for longer than an
 *  Ask is kept, and the switch fails at its end. out: that it failed is counted.
 *  pending: the exact generated handoff and settings of an unconfirmed dispatch. repeated: even after withdrawal,
 *  the original may still be preparing. seen: the first host timestamp survives expiry of the six-hour ask. */
interface Sent { event: string; seen?: string; from: string; to: string; at: number; out?: true; pending?: Payload; repeated?: true }
/** Moves of an agent to one account that Paseo could not make: how many in a row, and the last one's time. */
interface Fail { n: number; at: number }
export interface Broke { to: string; n: number; until: number }
/** How long an agent is not moved again to an account that did not open: after the first time, the second, and each later one. */
export const BROKE_MS = [TOLD_MS, 60 * 60_000, 6 * 3_600_000] as const;
/** How long a failed or a waiting switch is remembered. */
const SENT_MS = 7 * 86_400_000;
/** A stop on OpenCode Go is known for this long after its end: an agent can stand in it for longer, and a touch then is no new one. */
const STOP_MS = 30 * 86_400_000;

/** One account that is out: until when, and when that was found. stated: the latest reset an error stated. */
interface Hold { until: number; stated?: number }
// At most one hold for an agent and prompt on a slot. Zero means its host change time is unknown.
type Timed = [id: string, changed: number, until: number, guess?: true];
const identity = (l: Limit) => l.agent && l.asked ? JSON.stringify([l.agent, l.asked]) : undefined;
interface Out extends Hold { at: number; timed?: Timed[]; other?: Hold }
function total(at: number, other: Hold | undefined, timed: Timed[]): Out | undefined {
  if (!timed.length) return other && { at, ...other };
  const stated = Math.max(other?.stated ?? 0, ...timed.map(([, , until, guess]) => guess ? 0 : until));
  return { at, until: Math.max(other?.until ?? 0, ...timed.map(t => t[2])), ...(stated ? { stated } : {}), timed, ...(other ? { other } : {}) };
}
// Without sound dates, keep the entire original hold.
function restore(x: Out, raw: unknown): Out {
  const timed = get(raw, "timed"), other = get(raw, "other");
  // Older files kept only the expiry of a five-hour guess. Both providers use the same interval.
  if (timed === undefined && !x.stated && x.until > SESSION_MS) return { ...x, timed: [["", x.until - SESSION_MS, x.until, true]] };
  if (!Array.isArray(timed) || !timed.length || !timed.every(t => Array.isArray(t) && (t.length === 3 || (t.length === 4 && t[3] === true)) &&
    typeof t[0] === "string" && Number.isFinite(t[1]) && t[1] >= 0 && Number.isFinite(t[2]) && t[2] > 0)) return x;
  const until = get(other, "until"), stated = get(other, "stated");
  if (other !== undefined && (typeof until !== "number" || (stated !== undefined && typeof stated !== "number"))) return x;
  const restored = total(x.at, typeof until === "number" ? { until, ...(typeof stated === "number" ? { stated } : {}) } : undefined, timed);
  return restored && restored.until === x.until && restored.stated === x.stated ? restored : x;
}

/** A refused login: when, and when the last prompt it failed came. On one that worked again: when that was, and the last
 *  prompt of the refusal it ended: its agents stand with the error, and their last change moves on. Both by the host's
 *  clock. here: when it was kept, by this controller's. week: that it was refused for REFUSED_MS was said. reads: on one that
 *  works, that only a reading showed it; on a refusal, that it came after such a one. */
interface Told { at: number; asked: number; here: number; week?: true; reads?: true }
/** An agent told to go on after a refused login: of which turn that worked (its host's clock), when it was told, and how
 *  often with no turn of its own that ended well since. */
interface Went { of: number; at: number; n: number }

interface Mail { request: string; ids: string[] }

/** What the memory keeps over a restart of the controller: no text of an agent, no secret. */
interface Warning { at: string; sent: boolean }
type Stop = GoStop & { changed?: number };
interface Kept { version: 1; outs: [string, [string, Out][]][]; known: string[]; asks: [string, Ask[]][]; told: [string, { by: Keeper; at: number }][];
  /** Latest proven prompt on the host clock per slot, retained through the superseded reset. */
  answered?: [string, { prompt: number; until: number }][];
  warnings?: [string, Warning][];
  /** the limits of one model, apart from outs: a command that does not know them passes over them, and drops them when it writes */
  models?: { host: string; id: string; model: string; until: number; at: number; stated?: number }[];
  /** the refused logins, and the last turn that worked on an account that was refused, by host and account */
  refused?: [string, Told][]; worked?: [string, Told][];
  /** the agents told to go on after a refused login */
  went?: [string, Went][];
  /** the full windows of each account's last reading, by host and account */
  full?: [string, LastRead][];
  /** the last switch of each agent, and the moves that failed inside the daemon, by host, agent and account */
  scanned?: [string, number][]; sent?: [string, Sent][]; broke?: [string, Fail][];
  /** the agents whose failed switch was taken out, with mail still to check, by host and agent. A personal move names the request and held messages */
  behind?: [string, number | Mail][];
  /** the last stop of each agent on OpenCode Go, with its last change at that look, by host and agent: no text of it */
  stops?: [string, Stop][] }
export interface MemoryStore { read(): unknown; write(kept: Kept): void }

/** The memory's file, written whole each time. One that is not there or does not read is an empty memory. */
export function memoryFile(file: string): MemoryStore {
  return {
    read: () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } },
    write: (kept) => {
      const tmp = file + "." + process.pid;
      writeFileSync(tmp, JSON.stringify(kept), { mode: 0o600 });
      renameSync(tmp, file);
    },
  };
}

const get = (o: unknown, k: string): unknown => (o !== null && typeof o === "object" ? Reflect.get(o, k) : undefined);
const pairs = (v: unknown): [string, unknown][] => (Array.isArray(v) ? v.flatMap((p): [string, unknown][] => (Array.isArray(p) && typeof p[0] === "string" ? [[p[0], p[1]]] : [])) : []);
function payloadOf(v: unknown): Payload | undefined {
  const text = get(v, "text"), model = get(v, "model"), mode = get(v, "mode"), thinking = get(v, "thinking");
  const setting = (x: unknown): x is string | null => x === null || typeof x === "string";
  return typeof text === "string" && setting(model) && setting(mode) && setting(thinking) ? { text, model, mode, thinking } : undefined;
}
const keeperOf = (v: unknown): Keeper | null => (v === "rotation" || v === "Codex watch" ? v : null);
const askOf = (v: unknown): Ask[] => {
  const request = get(v, "request");
  const by = get(v, "by") === "person" ? "person" as const : keeperOf(get(v, "by")), from = get(v, "from"), to = get(v, "to"), at = get(v, "at"), seen = get(v, "seen");
  return by && typeof from === "string" && typeof to === "string" && typeof at === "number"
    ? [{ by, from, to, at, ...(typeof request === "string" ? { request } : {}), failed: get(v, "failed") !== false, seen: typeof seen === "string" ? seen : "", ...(get(v, "refused") === true ? { refused: true as const } : {}) }] : [];
};

/** The word on a login that was refused for REFUSED_MS: how it goes on, and which leads and doers stand and wait for it.
 *  A heartbeat chat there with a prompt in the last two days asks it; with none, only a person's message does. */
export function weekLine(id: string, name: string, agents: readonly PortAgent[], now: number): string {
  const asked = agents.some((a) => a.labels.role === "heartbeat" && a.labels.account === id && now - Date.parse(a.lastUserMessageAt ?? "") < 2 * 86_400_000);
  const wait = agents.filter((a) => (a.labels.role === "lead" || a.labels.role === "doer") && account(a.provider) === id && a.status !== "closed" && !running(a) && REFUSED.test(a.lastError ?? ""))
    .map((a) => `${a.labels.role} ${a.id.slice(0, 7)} (${a.labels.project ?? "?"}/${a.labels.mission ?? "?"})`);
  return `${id} on ${name}: its login is refused for ${REFUSED_MS / 86_400_000} days: it stays out until a turn works there, and ${asked ? "is asked once a day" : "nothing asks it: after a new sign-in, send one message to an agent on it"}. ${wait.length > 0 ? `Still waiting for it: ${wait.join(", ")}` : "No lead or doer waits for it"}`;
}

const account = (provider: string | undefined): string => (provider ?? "").split("/")[0] ?? "";
const running = (a: Pick<PortAgent, "status">): boolean => a.status === "running" || a.status === "initializing";
const minute = (at: number): string => new Date(at).toISOString().slice(0, 16) + "Z";

/** store: where it is kept over a restart; none: only in this process. say: hears a store that does not write (the
 *  memory in this process goes on). persons: the moves that a person asked for; none: nobody can. */
export function accountMemory(now: () => number = Date.now, store?: MemoryStore, say?: (line: string) => void, persons?: Pick<MoveHolds, "agent" | "requests">): AccountMemory {
  const outs = new Map<string, Map<string, Out>>();
  const answered = new Map<string, { prompt: number; until: number }>(), stops = new Map<string, Stop>();
  // the outs an earlier controller found, as long as this one has not seen them itself
  const old = new Set<string>();
  // the outs a fresh was told
  const known = new Set<string>();
  // every move of an agent asked within ASKED_MS, by both keepers, the oldest first
  const asks = new Map<string, Ask[]>();
  const told = new Map<string, { by: Keeper; at: number }>();
  const warnings = new Map<string, Warning>();
  const moving = new Set<string>();
  const refusals = new Map<string, Told>(), worked = new Map<string, Told>(), went = new Map<string, Went>();
  const scanned = new Map<string, number>();
  const sent = new Map<string, Sent>(), fails = new Map<string, Fail>(), reads = new Map<string, LastRead>(), readsFiled = new Map<string, LastRead>(), waits = new Map<string, number | Mail>();
  const withdrawn = new Set<string>(), promoting = new Set<string>();
  const keyOf = (host: string, id: string): string => host + "\n" + id;
  const kept = store?.read();
  if (get(kept, "version") === 1) {
    // A rollback starts a protection at now. It cannot prove a login works.
    const protectedAt = (at: unknown) => typeof at === "number" ? Math.min(now(), at) : undefined;
    const past = (at: unknown): at is number => typeof at === "number" && at <= now() + AHEAD_MS;
    for (const [host, list] of pairs(get(kept, "outs"))) outs.set(host, new Map(pairs(list).flatMap(([id, o]): [string, Out][] => {
      const until = get(o, "until"), at = protectedAt(get(o, "at"));
      if (typeof until !== "number" || at === undefined) return [];
      old.add(keyOf(host, id));
      const stated = get(o, "stated"), most = at + LONGEST_MS;
      return [[id, restore({ until: Math.min(until, most), at, ...(typeof stated === "number" ? { stated: Math.min(stated, most) } : {}) }, o)]];
    })));
    for (const [key, r] of pairs(get(kept, "answered"))) {
      const prompt = get(r, "prompt"), until = get(r, "until");
      if (typeof prompt === "number" && prompt > 0 && typeof until === "number" && until > now()) answered.set(key, { prompt, until });
    }
    for (const [name, map] of [["refused", refusals], ["worked", worked]] as const) for (const [key, r] of pairs(get(kept, name))) {
      const at = get(r, "at"), asked = get(r, "asked"), here = name === "refused" ? protectedAt(get(r, "here")) : get(r, "here");
      // the host's clock may be ahead of this one: only this controller's own time says that the file is of now
      if (typeof at === "number" && typeof here === "number" && here <= now()) map.set(key, { at, asked: typeof asked === "number" ? asked : 0, here, ...(get(r, "week") === true ? { week: true as const } : {}), ...(get(r, "reads") === true ? { reads: true as const } : {}) });
    }
    for (const [key, w] of pairs(get(kept, "went"))) {
      const of = get(w, "of"), at = get(w, "at"), n = get(w, "n");
      if (typeof of === "number" && past(at)) went.set(key, { of, at, n: typeof n === "number" ? n : 1 });
    }
    for (const [key, at] of pairs(get(kept, "scanned"))) if (past(at)) scanned.set(key, Math.min(now(), at));
    for (const [key, s] of pairs(get(kept, "sent"))) {
      const event = get(s, "event"), seen = get(s, "seen"), from = get(s, "from"), to = get(s, "to"), at = protectedAt(get(s, "at"));
      if (typeof event === "string" && typeof from === "string" && typeof to === "string" && at !== undefined) sent.set(key, { event, from, to, at, seen: typeof seen === "string" ? seen : undefined, pending: payloadOf(get(s, "pending")), ...(get(s, "repeated") === true ? { repeated: true as const } : {}), ...(get(s, "out") === true ? { out: true as const } : {}) });
    }
    for (const [key, f] of pairs(get(kept, "broke"))) {
      const n = get(f, "n"), at = get(f, "at");
      if (typeof n === "number" && past(at)) fails.set(key, { n, at });
    }
    for (const [key, value] of pairs(get(kept, "behind"))) {
      if (past(value)) waits.set(key, value);
      else {
        const request = get(value, "request"), ids = get(value, "ids");
        if (typeof request === "string" && request && Array.isArray(ids) && ids.length && ids.every(id => typeof id === "string" && id))
          waits.set(key, { request, ids });
      }
    }
    for (const [key, s] of pairs(get(kept, "stops"))) if (isGoStop(s)) stops.set(key, s);
    const full = get(kept, "full");
    for (const o of Array.isArray(full) ? full : []) {
      const r = keptRead(o, now());
      if (r) for (const map of [reads, readsFiled]) map.set(keyOf(r.host, r.id), r.last);
    }
    const models = get(kept, "models");
    for (const o of Array.isArray(models) ? models : []) {
      const l = keptLimit({ ...o, at: protectedAt(get(o, "at")) }, now());
      if (l) outs.set(l.host, (outs.get(l.host) ?? new Map<string, Out>()).set(slotOf(l), restore({ until: l.until, at: l.at, ...(l.stated === undefined ? {} : { stated: l.stated }) }, o)));
    }
    const names = get(kept, "known");
    // the word on a model's limit goes with it: an older command keeps the word and drops the limit
    for (const k of Array.isArray(names) ? names : []) if (typeof k === "string" && (!k.includes(ONE) || [...outs].some(([h, m]) => [...m.keys()].some((slot) => keyOf(h, slot) === k)))) known.add(k);
    for (const [key, list] of pairs(get(kept, "asks"))) asks.set(key, (Array.isArray(list) ? list : []).flatMap(askOf).map(x => ({ ...x, at: Math.min(now(), x.at) })));
    for (const [key, word] of pairs(get(kept, "warnings"))) {
      const at = get(word, "at"), sent = get(word, "sent");
      if (typeof at === "string" && typeof sent === "boolean") warnings.set(key, { at, sent });
    }
    for (const [key, word] of pairs(get(kept, "told"))) {
      const by = keeperOf(get(word, "by")), at = get(word, "at");
      if (by && past(at)) told.set(key, { by, at });
    }
  }
  let wrote = JSON.stringify(kept ?? null), unsaid = true;
  const keep = (): void => {
    if (!store) return;
    for (const key of [...asks.keys()]) asked(key);
    for (const [key, at] of scanned) if (now() - at >= SCAN_MS) scanned.delete(key);
    for (const [key, word] of told) if (now() - word.at >= TOLD_MS) told.delete(key);
    for (const [key, w] of went) if (w.n < GO_ONS && w.at + REFUSED_MS <= now()) went.delete(key);
    for (const map of [sent, fails]) for (const [key, x] of map) if (now() - x.at >= SENT_MS) map.delete(key);
    for (const [key, s] of stops) if (Math.max(s.end, s.open?.[1] ?? 0) + STOP_MS <= now()) stops.delete(key);
    for (const [key, at] of waits) if (typeof at === "number" && now() - at >= SENT_MS) waits.delete(key);
    const models = [...outs].flatMap(([host, m]) => [...m].flatMap(([slot, x]) => { const { id, model } = partsOf(slot); return model === undefined ? [] : [{ host, id, model, ...x }]; }));
    const all: Kept = { version: 1, outs: [...outs].map(([h, m]): [string, [string, Out][]] => [h, [...m].filter(([slot]) => !slot.includes(ONE))]).filter(([, m]) => m.length > 0), known: [...known], asks: [...asks], told: [...told],
      ...(warnings.size ? { warnings: [...warnings] } : {}),
      ...(scanned.size ? { scanned: [...scanned] } : {}),
      ...(answered.size ? { answered: [...answered] } : {}), ...(models.length > 0 ? { models } : {}), ...(refusals.size > 0 ? { refused: [...refusals] } : {}), ...(worked.size > 0 ? { worked: [...worked] } : {}), ...(went.size > 0 ? { went: [...went] } : {}),
      ...(sent.size > 0 ? { sent: [...sent] } : {}), ...(fails.size > 0 ? { broke: [...fails] } : {}), ...(waits.size > 0 ? { behind: [...waits] } : {}), ...(stops.size > 0 ? { stops: [...stops] } : {}), ...(readsFiled.size > 0 ? { full: [...readsFiled].map(([key, { at, from, windows }]) => [key, { at, from, windows }]) } : {}) };
    const text = JSON.stringify(all);
    if (text === wrote) return;
    try { store.write(all); wrote = text; unsaid = true; }
    catch (e) {
      if (unsaid) say?.(`accounts: the memory of moves and limits was not kept, a restart forgets it: ${e instanceof Error ? e.message : String(e)}`);
      unsaid = false;
    }
  };
  const asked = (key: string): Ask[] => {
    const live = (asks.get(key) ?? []).filter((x) => now() - x.at < ASKED_MS);
    if (live.length > 0) asks.set(key, live); else asks.delete(key);
    return live;
  };
  const askFor = (key: string, s: Sent) => asked(key).findLast(x => x.by !== "person" && x.from === s.from && x.to === s.to);
  // The saved dispatch survives a lost memory write. Only its own refusal can release it.
  let repaired = false;
  for (const s of persons?.requests?.() ?? []) {
    if (!s.sent) continue;
    const key = keyOf(s.place, s.agentId), list = asked(key), at = Math.min(now(), Date.parse(s.sent));
    const ask = list.find(x => x.by === "person" && x.request === s.requestId && x.from === s.from && x.to === s.to);
    if (s.state === "refused") {
      const mail = waits.get(key);
      if (typeof mail === "object" && mail.request === s.requestId) withdrawn.add(key);
      if (ask && !ask.failed) { ask.failed = true; repaired = true; }
    } else if (now() - at < ASKED_MS && (!ask || ask.failed)) {
      const restored: Ask = { by: "person", request: s.requestId, from: s.from, to: s.to, seen: s.seen ?? "", at, failed: false };
      asks.set(key, [...list.filter(x => x !== ask), restored].sort((a, b) => a.at - b.at));
      repaired = true;
    }
  }
  if (repaired) keep();
  const broke = (host: string, id: string): Broke[] => [...fails].flatMap(([key, f]) => (key.startsWith(keyOf(host, id) + "\n")
    ? [{ to: key.slice(keyOf(host, id).length + 1), n: f.n, until: f.at + (BROKE_MS[f.n - 1] ?? BROKE_MS[2]) }] : []));
  const didNotGo = (host: string, id: string, to: string): void => {
    const key = keyOf(host, id) + "\n" + to, last = asked(keyOf(host, id)).findLast((x) => x.to === to), s = sent.get(keyOf(host, id));
    fails.set(key, { n: (fails.get(key)?.n ?? 0) + 1, at: now() });
    // it was never made: the agent may be moved again
    if (last) last.failed = true;
    if (s?.to === to) sent.set(keyOf(host, id), { ...s, out: true, pending: undefined });
    keep();
  };
  // The personal keeper confirms withdrawal in personStays. Before then rotation
  // would see zero releasable messages and lose the durable reminder.
  const takesOut = (host: string, id: string, mail?: Mail): void => {
    const key = keyOf(host, id);
    withdrawn.delete(key);
    if (mail && !mail.ids.length) waits.delete(key);
    else waits.set(key, mail ?? now());
    keep();
  };
  const held = (by: Keeper | "", host: string, a: Moved): { why: string; not: string[] } => {
    // with no keeper: a person's moves only
    const key = keyOf(host, a.id), here = account(a.provider), all = asked(key).filter((x) => x.by === "person" ? !x.failed : by !== "");
    const refusedHere = REFUSED.test(a.lastError ?? "");
    // refused on one account after another: the refusal may be the agent's own, so it does not go round
    const not = all.filter((x) => x.from !== here && (x.by !== by || (refusedHere && x.refused))).map((x) => x.from);
    if (by !== "") not.push(...broke(host, a.id).filter((x) => now() < x.until && x.to !== here).map((x) => x.to));
    if (persons?.agent(host, a.id)) return { why: PERSONS, not };
    const word = by === "" ? undefined : told.get(key);
    if (word && word.by !== by && now() - word.at < TOLD_MS) return { why: `the ${word.by} told it to go on at ${minute(word.at)}`, not };
    const put = all.findLast((x) => x.to === here);
    // as a doer (server/doer-heal.ts): two accounts that refuse at once do not send it on at each look
    if (put?.by === by && put.refused && refusedHere && now() - put.at < TOLD_MS) return { why: `it moved to ${here} at ${minute(put.at)}: no second move before ${minute(put.at + TOLD_MS)}`, not };
    if (!put || put.by === by) return { why: "", not };
    // a turn that failed there since says the account does not carry it: it may go on to another. Both times are the
    // agent's own, by its host's clock: this controller's may be ahead of it or behind
    const at = Date.parse(a.updatedAt ?? "");
    const failed = (a.status === "error" || [LIMIT, MODEL_LIMIT, REFUSED].some((re) => re.test(a.lastError ?? ""))) && Number.isFinite(at) && (put.by === "person" ? at > Date.parse(put.seen) : !(at <= Date.parse(put.seen)));
    return { why: failed ? "" : `${who(put.by)} moved it to ${here} at ${minute(put.at)}: it stays there for ${ASKED_MS / 3_600_000} h`, not };
  };
  const ofHost = (map: Map<string, Told>, host: string): { id: string; at: number; reads?: true }[] => [...map].flatMap(([key, { at, reads }]) => (key.startsWith(host + "\n") ? [{ id: key.slice(host.length + 1), at, ...(reads ? { reads } : {}) }] : []));
  // whether a refusal is known, or over: its agent keeps the error, and its last change moves on
  const heard = (host: string, l: Limit): boolean => {
    const key = keyOf(host, l.id), was = refusals.get(key), well = worked.get(key), asked = l.asked ?? 0;
    const of = (t: Told | undefined): boolean => t !== undefined && ((l.refused ?? 0) <= t.at || (asked > 0 && asked <= t.asked));
    return was ? of(was) && asked <= was.asked : of(well);
  };
  const refused = (host: string): { id: string; at: number }[] => ofHost(refusals, host);
  // A background turn can fail without changing the last user prompt.
  type Read = (id: string) => Promise<PortTimelineItem[] | undefined>;
  const dates = new Map<string, { asked: number; at: number; changed?: number; said?: string }>();
  /** The time of the error of an agent's prompt; 0: its timeline read and does not show one; null: it did not read. */
  const errorAt = async (key: string, read: Read, agent: string, asked: number, changed?: number, said?: string, error = said): Promise<number | null> => {
    const known = dates.get(key);
    if (known?.asked === asked && known.said === said && known.changed === changed) return known.at;
    const items = await read(agent);
    if (!items) return null;
    const at = error ? rowOf(items, error, asked) : Math.max(0, ...items.filter((i) => i.error).map((i) => Date.parse(i.at)).filter((t) => t >= asked));
    if (known?.asked === asked && said && known.said && known.said !== said && at <= known.at) return null;
    if (at > 0) dates.set(key, { asked, at, changed, said });
    return at;
  };
  // Keep the first estimate when the timeline does not show the reset. A touch cannot extend it.
  const firsts = new Map<string, { asked: number; until: number; said: string; empty: boolean }>();
  const dated = async (host: string, read: Read, l: Limit, reset: (said: { text: string; at: number }) => number | Promise<number>): Promise<Limit> => {
    // over by its latest reading: also by an earlier one
    if (!l.agent || !l.asked || !l.said || l.until <= now()) return l;
    const key = keyOf(host, l.agent);
    if (goTime(l.said)) {
      const had = stops.get(key);
      // an agent that did not change since is in the stop that is known: no second read
      const stop = stopOf(had, { asked: l.asked, error: l.said, changed: l.changed }, had && !had.open && had.changed === l.changed ? null : await read(l.agent) ?? null, now());
      stops.set(key, { ...stop, changed: l.changed });
      return { ...l, until: stop.open ? l.until : stop.end };
    }
    const first = firsts.get(key), was = first?.asked === l.asked && first.said === l.said ? first : undefined;
    const at = was?.empty ? 0 : await errorAt(key, read, l.agent, l.asked, l.changed, l.said);
    if (at) {
      firsts.delete(key);
      return { ...l, until: await reset({ text: l.said, at }) };
    }
    const until = Math.min(l.until, was?.until ?? Infinity);
    firsts.set(key, { asked: l.asked, until, said: l.said, empty: at === 0 });
    return { ...l, until };
  };
  const superseded = (key: string, changed: number | undefined): boolean => changed !== undefined && changed > 0 && changed < (answered.get(key)?.prompt ?? 0);
  const replies = async (host: string, read: Read, limits: Limit[], agents: PortAgent[]): Promise<void> => {
    const pending = new Map<string, number>();
    const add = (slot: string, failed: number, until: number) => {
      if (until > now() && !superseded(keyOf(host, slot), failed)) pending.set(slot, Math.min(pending.get(slot) ?? Infinity, failed));
    };
    for (const [slot, x] of outs.get(host) ?? []) {
      for (const [, changed, until] of x.timed ?? []) if (changed) add(slot, changed, until);
    }
    for (const l of limits) if (l.changed) add(slotOf(l), l.changed, l.until);
    if (!pending.size) return;
    // Roster publication can lag the prompt. Use it only to shortlist the newest candidates.
    const turns = agents.filter(a => !a.lastError)
      .map(a => ({ a, published: Date.parse(a.lastUserMessageAt ?? "") }))
      .filter(t => Number.isFinite(t.published)).sort((x, y) => y.published - x.published);
    let left = 4;
    for (const { a, published } of turns) {
      if (!pending.size || !left) break;
      const matches = [...pending].filter(([slot, failed]) => {
        const { id, model } = partsOf(slot);
        return a.provider === id && published > failed && (!model || sameModel(model, a.runtimeModel));
      });
      if (!matches.length) continue;
      left--;
      const tail = await read(a.id);
      if (!tail) continue;
      let prompt = 0, end = tail.length;
      for (let i = tail.length - 1; i >= 0; i--) {
        const q = tail[i]!;
        if (q.type === "provider_switch") break;
        if (q.type !== "user_message") continue;
        const at = Date.parse(q.at);
        if (q.proof === "prompt" && !q.error && at <= published && tail.slice(i + 1, end).some(r =>
          r.type === "assistant_message" && r.proof === "reply" && !r.error && Date.parse(r.at) > at &&
          (!q.turnId || !r.turnId || q.turnId === r.turnId))) { prompt = at; break; }
        end = i;
      }
      for (const [slot, failed] of matches) {
        if (!(prompt > failed)) continue;
        const key = keyOf(host, slot);
        answered.set(key, { prompt: Math.max(prompt, answered.get(key)?.prompt ?? 0), until: now() + LONGEST_MS });
        pending.delete(slot);
      }
    }
  };
  const news: AccountMemory["news"] = async (host, source, found, reset, agents, callMs = PROFILES_MS) => {
    const deadline = performance.now() + callMs;
    const read: Read = async id => {
      const left = deadline - performance.now();
      if (left <= 0 || !source.timeline) return;
      return (await within(source.timeline(id, 8).catch(() => null), left))?.entries;
    };
    for (const [key, x] of answered) if (x.until <= now()) answered.delete(key);
    // the same words after an agent worked are another stop
    for (const a of agents ?? []) if (!a.lastError) stops.delete(keyOf(host, a.id));
    const limits = (await Promise.all(found.map(async (l): Promise<Limit[]> => {
      if (l.refused === undefined) return [await dated(host, read, l, reset)];
      if (heard(host, l)) return [];
      if (!l.agent || !l.asked) return [l];
      const asked = l.asked, at = await errorAt(keyOf(host, l.agent), read, l.agent, asked, undefined, undefined, agents?.find(a => a.id === l.agent)?.lastError ?? undefined) ?? 0;
      if (asked + REFUSED_NEW_MS <= now() && !(at + REFUSED_NEW_MS > now())) return [];
      if (!(at > 0 && at < l.refused)) return [l];
      const then = { ...l, refused: at, until: at + REFUSED_MS };
      return heard(host, then) ? [] : [then];
    }))).flat();
    // Paseo can suppress a duplicate error row. Only the agent's change time bounds the latest failure.
    if (agents) await replies(host, read, limits, agents);
    return limits.filter(l => !superseded(keyOf(host, slotOf(l)), l.changed));
  };
  return {
    warning(host, id, at) {
      const last = warnings.get(keyOf(host, id));
      return last?.at !== at ? "new" : last.sent ? "sent" : "logged";
    },
    forgetWarnings(host, live) {
      const prefix = keyOf(host, ""), before = warnings.size;
      for (const k of warnings.keys()) if (k.startsWith(prefix) && !live.has(k.slice(prefix.length))) warnings.delete(k);
      if (warnings.size !== before) keep();
    },
    markWarning(host, id, at, sent) {
      warnings.set(keyOf(host, id), { at, sent });
      keep();
    },
    news, refused,
    models: (host) => [...outs.get(host) ?? []].map(([slot, x]) => ({ ...partsOf(slot), until: x.until })).filter((l) => l.model !== undefined && l.until > now()),
    full: (host, usage, switchAt, looks = true, read = now()) => {
      const ids = new Set([...[...reads.keys()].filter((k) => k.startsWith(host + "\n")).map((k) => k.slice(host.length + 1)), ...(usage ?? []).map((u) => u.id)]);
      const hold = [...ids].flatMap((id) => {
        const key = keyOf(host, id), was = reads.get(key), { last, holds } = afterLook(was, usage?.find((u) => u.id === id), switchAt, now(), read);
        // read again and the same: the file is not written for each look. Who reads it takes the last reading as up to FILE_MS newer
        const filed = readsFiled.get(key), same = filed && last && last.at - filed.at < FILE_MS && JSON.stringify([filed.from, filed.windows]) === JSON.stringify([last.from, last.windows]);
        // its time is kept in memory also with nothing full: an older reading that comes later says nothing
        if (looks && last) reads.set(key, last);
        if (looks && !last?.windows.length) readsFiled.delete(key);
        else if (looks && last && !same) readsFiled.set(key, last);
        return fullLimits(id, holds, switchAt);
      });
      if (looks) keep();
      return hold;
    },
    worked: (host) => ofHost(worked, host).filter((w) => !refusals.has(keyOf(host, w.id))),
    limits: (host, found, ids, fresh, good, back, week) => {
      good = good?.filter(g => g.turn || g.at <= now());
      const have = outs.get(host) ?? new Map<string, Out>();
      outs.set(host, have);
      for (const l of found) {
        if (!ids.includes(l.id) || l.until <= now()) continue;
        const slot = slotOf(l), key = keyOf(host, slot);
        // an agent that stands keeps its error, also when the account works again
        if (l.refused !== undefined) {
          if (heard(host, l)) continue;
          const was = refusals.get(key), asked = Math.max(l.asked ?? 0, was?.asked ?? 0, worked.get(key)?.asked ?? 0);
          // a heartbeat that fails again tells nothing new: the refusal's week goes on from the last turn of work
          refusals.set(key, was && l.beat ? { ...was, asked } : { at: Math.max(l.refused, was?.at ?? 0), asked, here: now(), ...(was?.reads || worked.get(key)?.reads ? { reads: true } : {}) });
          continue;
        }
        if (superseded(key, l.changed)) continue;
        old.delete(key);
        const was = have.get(slot), timed = [...was?.timed ?? []];
        let other: Hold | undefined = was?.timed ? was.other : was && { until: was.until, ...(was.stated ? { stated: was.stated } : {}) };
        const id = identity(l);
        if (id) {
          const i = timed.findIndex(t => t[0] === id), changed = l.changed ?? 0;
          if (i >= 0 && changed && timed[i]![1] > changed) continue;
          timed[i < 0 ? timed.length : i] = l.stated ? [id, changed, l.until] : [id, changed, l.until, true];
        } else {
          const stated = l.stated ? Math.max(other?.stated ?? 0, l.until) : other?.stated;
          other = { until: Math.max(other?.until ?? 0, l.until), ...(stated ? { stated } : {}) };
        }
        have.set(slot, total(!was || l.until > was.until ? now() : was.at, other, timed)!);
      }
      for (const g of good ?? []) {
        const key = keyOf(host, g.id);
        const was = refusals.get(key), well = worked.get(key);
        // answered now, after only a reading had shown it: a later refusal is a first one again
        if (!was && g.turn && well?.reads && g.at > well.at) worked.set(key, { at: g.at, asked: well.asked, here: now() });
        if (!was || g.at <= was.at || !(g.turn || (g.reads && now() - was.at >= (was.reads ? READ_AGAIN_MS : READ_MS)))) continue;
        refusals.delete(key); worked.set(key, { at: g.at, asked: was.asked, here: now(), ...(g.turn ? {} : { reads: true }) });
        // one that nobody heard of needs no word
        if (known.delete(key + REFUSAL)) back?.(g.id, true);
      }
      for (const [key, { at }] of worked) if (at + REFUSED_MS <= now()) worked.delete(key);
      // no time ends a refusal: only a sign-in does, which a turn there shows. It is asked seldom from then on (shared/beat-pace.ts)
      for (const { id, at } of refused(host)) {
        const key = keyOf(host, id), was = refusals.get(key);
        if (was && !was.week && ids.includes(id) && at + REFUSED_MS <= now()) { refusals.set(key, { ...was, week: true }); week?.(id); }
      }
      const drop = (id: string): void => { have.delete(id); known.delete(keyOf(host, id)); old.delete(keyOf(host, id)); };
      for (const [id, held] of have) {
        const key = keyOf(host, id);
        const x = held.timed ? total(held.at, held.other, held.timed.filter(([, changed, until]) => until > now() && !superseded(key, changed))) : held;
        if (!x || x.until <= now()) { drop(id); continue; }
        have.set(id, x);
        if (old.has(keyOf(host, id)) && good?.some((g) => g.id === id && g.at >= x.at + TOLD_MS)) {
          // what the error stated holds; a longer guess goes
          if (!x.stated || x.stated <= now()) { drop(id); back?.(id, false); }
          else if (x.until > x.stated) {
            const other = x.other?.stated;
            have.set(id, x.timed ? total(x.at, other ? { until: other, stated: other } : undefined, x.timed.filter(t => !t[3]))! : { ...x, until: x.stated });
          }
        }
      }
      const live: Limit[] = [...have].map(([slot, x]) => ({ ...partsOf(slot), until: x.until })).filter((l) => ids.includes(l.id));
      for (const r of refused(host)) if (ids.includes(r.id)) live.push({ id: r.id, until: Math.max(r.at + REFUSED_MS, now() + BEAT_DAY_MS), why: "login refused", refused: r.at });
      if (fresh) for (const l of live) {
        const key = keyOf(host, slotOf(l)) + (l.refused === undefined ? "" : REFUSAL);
        if (!known.has(key)) { known.add(key); fresh(l); }
      }
      keep();
      return live;
    },
    held, personHeld: (host, a) => held("", host, a), personOpen: (host, id) => persons?.agent(host, id) === true,
    move: async (by, host, port, planned, to, send, idle = false) => {
      const key = keyOf(host, planned.id), from = account(planned.provider), goal = account(to);
      const last = asked(key).findLast((x) => !x.failed);
      if (last?.from === from) {
        if (running(planned) || now() - last.at <= START_MS) return "its move is asked already";
        // asked, with no turn it could wait for. In the queue still: it did not start. Not there: Paseo dropped it, or
        // the agent moved and somebody moved it back since
        return await port.switching?.(planned.id).catch(() => false) ? "a switch waits in its queue and no turn runs"
          : `${who(last.by)} asked its move to ${last.to} at ${minute(last.at)} and it is on ${from}: no second move before ${minute(last.at + ASKED_MS)}`;
      }
      // held until the call itself ends, also when the caller stopped waiting for it
      if (moving.has(key)) return "its move is under way";
      moving.add(key);
      try {
        // the queue first: a switch that leaves it after this read shows in the agent's provider
        const prior = sent.get(key);
        const previous = prior && askFor(key, prior);
        // Older files have the event but no replay payload. Wait out the same admission window.
        const uncertain = prior && (prior.pending !== undefined ||
          (prior.out ? prior.repeated : previous?.failed && port.messageStands !== undefined));
        const queued = await port.switching?.(planned.id);
        const since = prior?.seen ?? previous?.seen;
        const full = !since || !Number.isFinite(Date.parse(since)), scan = scanned.get(key);
        let evidence: "seen" | "none" | "unread" = "unread";
        if (uncertain && prior && port.messageStands && (!full || scan === undefined || now() - scan >= SCAN_MS)) {
          if (full) { scanned.set(key, now()); keep(); }
          evidence = await port.messageStands(planned.id, prior.event, since, "automatic").catch(() => "unread" as const);
        }
        const a = (await port.agents("all")).find((x) => x.id === planned.id);
        if (prior && uncertain && (evidence === "seen" || a?.provider === prior.to)) {
          if (previous) previous.failed = false;
          delete prior.pending;
          if (prior.out) delete prior.repeated;
          keep();
          return "its move is asked already";
        }
        if (queued) return "a switch waits in its queue" + (running(planned) ? "" : " and no turn runs");
        // After six hours unread history no longer blocks a fresh ID. A late admission can then duplicate a switch.
        if (uncertain && prior && evidence === "unread" && now() - prior.at < ASKED_MS) return "its last switch could not be checked";
        if (!a) return "it is gone";
        if (a.provider !== planned.provider) return `it is on ${a.provider ?? "no provider"} now`;
        // the move was planned for the mode of that look: the next one plans it again
        if ((a.mode || null) !== (planned.mode || null)) return `its mode is ${a.mode || "(none)"} now`;
        if (idle && running(a)) return "a turn runs again";
        const { why, not } = held(by, host, a);
        if (why !== "") return why;
        const was = broke(host, a.id).find((x) => x.to === goal && now() < x.until);
        if (was) return `its move to ${goal} did not go: no second move there before ${minute(was.until)}`;
        if (not.includes(goal)) return asked(key).some((x) => x.by === by && x.refused && x.from === goal) ? `its login was refused on ${goal} less than ${ASKED_MS / 3_600_000} h ago` : `${asked(key).findLast((x) => x.from === goal)?.by === "person" ? "a person" : "the other keeper"} took it off ${goal} less than ${ASKED_MS / 3_600_000} h ago`;
        const known = await port.movesOnce?.() === true;
        const replay = known && evidence === "none" && prior?.pending && prior.from === from && prior.to === goal ? prior : undefined;
        if (prior && uncertain && !replay && now() - prior.at < ADMISSION_MS)
          return "its previous switch may still arrive";
        const event = replay?.event ?? crypto.randomUUID();
        const ask: Ask = { by, from, to: goal, at: now(), failed: true, seen: replay ? since ?? "" : a.updatedAt ?? "", ...(REFUSED.test(a.lastError ?? "") ? { refused: true as const } : {}) };
        const history = asked(key);
        asks.set(key, [...(replay ? history.filter(x => x !== previous) : history), ask]);
        const attempt: Sent = { event, from, to: goal, at: ask.at, seen: ask.seen, ...(replay ? { pending: replay.pending, repeated: true as const } : {}) };
        sent.set(key, attempt);
        keep();
        try {
          await send(event, async proposed => {
            const payload = replay?.pending ?? proposed;
            // Save the exact request before dispatch, including the time of each resend.
            if (known) attempt.pending = payload;
            ask.at = attempt.at = now();
            keep();
            const { text, ...settings } = payload;
            await port.switchProvider!(a.id, { provider: goal, ...settings }, text, ...(known ? [event] : []));
          }, !!replay);
        } catch (error) {
          // Refusal of a repeat says nothing about the original call.
          if (error instanceof RecoveryRefused && !replay) { sent.delete(key); keep(); }
          throw error;
        }
        delete attempt.pending;
        ask.failed = false;
        keep();
        return "";
      } finally { moving.delete(key); }
    },
    didNotGo, broke, takesOut,
    awaiting: (host, id, request) => {
      const mail = waits.get(keyOf(host, id));
      return typeof mail === "object" && mail.request === request;
    },
    behind: async (host, id, letGo, request) => {
      const key = keyOf(host, id), reminder = waits.get(key);
      if (reminder === undefined || promoting.has(key)) return null;
      // A personal reminder belongs to its own request even after the six-hour hold.
      if (typeof reminder === "object" ? request !== reminder.request : request || (persons?.agent(host, id) && !withdrawn.has(key))) return null;
      promoting.add(key);
      try {
        const personal = request !== undefined || withdrawn.has(key);
        const r = letGo ? await letGo(id, typeof reminder === "object" ? reminder : undefined).catch(() => null) : personal ? null : { n: 0, went: false };
        if (!r || waits.get(key) !== reminder || (personal && r.n !== 0 && !r.went)) return { n: -1, went: false };
        waits.delete(key);
        withdrawn.delete(key);
        keep();
        return r;
      } finally { promoting.delete(key); }
    },
    came: (host, a) => {
      const agent = keyOf(host, a.id), key = agent + "\n" + account(a.provider), n = fails.get(key)?.n ?? 0;
      const over = fails.delete(key), dispatch = sent.get(agent);
      if (dispatch && dispatch.to === account(a.provider)) {
        const ask = askFor(agent, dispatch);
        if (ask && (!dispatch.out || dispatch.repeated)) ask.failed = false;
        sent.delete(agent);
        keep();
      } else if (over) keep();
      return n;
    },
    failed: async (host, port, planned) => {
      const key = keyOf(host, planned.id), here = account(planned.provider), last = asked(key).at(-1), s = sent.get(key);
      // a person's switch that failed is taken out by its own keeper
      if (persons?.agent(host, planned.id)) return "";
      const { failedSwitch, withdrawQueued } = port;
      // nothing asked from here: its queue is not read for it
      if ((s ?? last)?.from !== here || running(planned) || moving.has(key) || !failedSwitch || !withdrawQueued) return "";
      const first = await failedSwitch(planned.id);
      if (!first) return "";
      if (first.id !== s?.event) throw new Error(`it is to ${first.to} and has no message id that is known here (one of before an update, or a person's)`);
      moving.add(key);
      try {
        const a = (await port.agents("all")).find((x) => x.id === planned.id);
        if (!a || running(a) || account(a.provider) !== here || (await failedSwitch(planned.id))?.id !== s.event) return "";
        // before the call: a controller that stops between the two finds it in the queue again. One that does not come out counts once
        if (!s.out) didNotGo(host, planned.id, s.to);
        takesOut(host, planned.id);
        if (!await withdrawQueued(planned.id, s.event)) throw new Error("Paseo says that it is not there");
        return s.to;
      } finally { moving.delete(key); }
    },
    tell: async (by, host, id, send, once, held) => {
      const key = keyOf(host, id), at = Math.max(asked(key).at(-1)?.at ?? 0, told.get(key)?.at ?? 0);
      if (persons?.agent(host, id) || moving.has(key) || now() - at < TOLD_MS || (once !== undefined && went.get(key)?.of === once)) return false;
      const last = went.get(key), until = (last?.at ?? -Infinity) + GO_ON_MS;
      if (once !== undefined && last && last.n >= GO_ONS) { held?.(null); return false; }
      if (once !== undefined && now() < until) { held?.(until); return false; }
      // before the call: one that fails may have come all the same
      told.set(key, { by, at: now() });
      keep();
      await send();
      if (once !== undefined) { went.set(key, { of: once, at: now(), n: (last?.n ?? 0) + 1 }); keep(); }
      return true;
    },
    person: (host, a, from, to, request) => {
      const key = keyOf(host, a.id);
      if (request && asked(key).some(x => x.request === request && x.by === "person" && x.from === from && x.to === to)) return;
      asks.set(key, [...asked(key), { by: "person", from, to, ...(request ? { request } : {}), at: now(), failed: false, seen: a.updatedAt ?? "" }]);
      keep();
    },
    personStays: (host, id) => {
      if (waits.has(keyOf(host, id))) withdrawn.add(keyOf(host, id));
      const last = asked(keyOf(host, id)).at(-1);
      if (last?.by !== "person") return;
      last.failed = true;
      keep();
    },
    recent: (host, id) => {
      const key = keyOf(host, id);
      return moving.has(key) || asked(key).some(x => x.by !== "person" && now() - x.at < START_MS);
    },
    fine: (host, turns) => {
      for (const t of turns) {
        const key = keyOf(host, t.agent), w = went.get(key);
        // both by the host's clock: the turn it was told of came before the word
        if (w && w.n > 0 && t.at > w.of) went.set(key, { ...w, n: 0 });
      }
    },
  };
}
