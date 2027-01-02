// The first doer the human asks for with its mission (mission/mediator-2 doer-reconcile): mission new --first-doer v1.
// Its launch has one owner, the controller, from before the lead is dispatched until it is confirmed or taken back.
// The request is one file beside the ledger, .<slug>.first-doer, changed only under the mission lock and never half
// written. While it is pending or blocked it holds the first doer's place: no other start goes. A record that does not
// read holds it too, since nothing then says that no doer was dispatched.
import { type Creation, type LaunchStore, noneMade, RELEASE_MS, RISK } from "./home-launch.ts";

/** What this command speaks (mission doer capabilities); 0 is for one that lacks it. */
export const COMMAND_VERSION = 1;
export const STATUS_USE = "mission doer status <project>/<slug> --json", CAPABILITIES_USE = "mission doer capabilities --json";
/** What the human may do with a request that does not go on by itself. */
export const MOVES = ["retry", "cancel", "release"] as const;
export type Move = (typeof MOVES)[number];
const moveUse = (m: Move): string => `mission doer ${m} <project>/<slug> --request <requestId> --revision <revision>${m === "release" ? ` ${RISK}` : ""} --json`;
export const MOVES_USE = MOVES.map(moveUse).join(" | ");
/** How long the controller's last look counts: it looks at an open request at least once a minute. */
const FRESH_MS = 150_000;
/** How long a doer that comes late is looked for after its launch was given up (its release, however old the launch was). */
const LATE_MS = 24 * 3_600_000;

const STATES = ["pending", "blocked", "confirmed", "cancelled"] as const;
type State = (typeof STATES)[number];
/** One creation the controller sent, or was about to: what it chose is on disk before the call. id is also the key the
 *  daemon keeps the creation by. end: null while nobody can say what became of it; released: the
 *  human took the risk that it still comes; late: it came after its request was taken back, or beside the confirmed one; stopped: its
 *  doer was there and is gone. endAt: when it got that end (none in an older record). */
export interface Attempt { id: string; agentId: string; at: string; requestId: string; serverId: string | null; workspaceId: string; end: null | "no_create" | "confirmed" | "released" | "late" | "stopped"; endAt?: string }
const ENDS: readonly unknown[] = [null, "no_create", "confirmed", "released", "late", "stopped"];
/** The controller's last look. ok: every daemon answered; clear: no doer of an attempt is listed, and none is being made, not
 *  of a released one either. */
export interface Look { at: string; ok: boolean; clear: boolean }
/** What an agent is made with when its creation must happen at most once: the id it will have, the daemon's key for this one
 *  creation, and its tag from birth. */
export interface Birth { agentId: string; key: string; metadata: Record<string, unknown> }
/** The daemon's final word that no agent of this attempt was made. */
export const madeNone = (c: Creation | null | undefined, a: Attempt): boolean => noneMade(c) && (c?.agentId == null || c.agentId === a.agentId);
export interface Reason { code: string; message: string }
export interface FirstDoer {
  version: 1; mission: string; requestId: string;
  /** one more at each change of state or reason; a click that names an older one is stale */
  revision: number;
  state: State; reason: Reason | null;
  /** when it came to this state */
  since: string;
  leadId: string | null; doerId: string | null; serverId: string | null; workspaceId: string | null;
  /** the launch label its lead at home was sent with: while leadId is not known, it alone says which agent is the lead */
  launch: string | null;
  notified: boolean;
  /** the one message id of the lead's notice, however often it is sent */
  noticeId: string;
  goal: string; model: string | null; effort: string | null; mode: string | null;
  /** every attempt of this mission, of earlier requests too: a late doer is known by it */
  attempts: Attempt[];
  /** null: no look yet */
  seen: Look | null;
  /** when a daemon first gave no answer to a read that its start needs; none: every one answered */
  silentSince?: string;
  /** the request that has had its one more try: by itself after a start that timed out in Paseo, or by the human's retry */
  oneMore?: string;
}
export interface Ask { model: string | null; effort: string | null; mode: string | null }
export type Placed = { leadId: string; serverId: string | null; workspaceId: string };

const OPTIONS = ["--doer-model", "--doer-effort", "--doer-mode"], FLAGS = ["--first-doer", ...OPTIONS];

/** The words of mission new without the first doer's, and what it asks for (null: nothing); or the line that refuses
 *  them. It looks at words only, so a refusal comes before anything changes. */
export function firstDoerAsk(args: readonly string[], slug: string, cap: readonly string[]): { rest: string[]; ask: Ask | null; no: string } {
  const f: Record<string, string> = {}, rest: string[] = [], no = (line: string) => ({ rest, ask: null, no: line });
  for (let i = 0; i < args.length; i++) {
    const x = args[i] ?? "", v = args[i + 1];
    if (!FLAGS.includes(x)) { rest.push(x); continue; }
    if (x in f) return no(`give ${x} once`);
    if (v === undefined || v.trim() === "" || v.startsWith("-")) return no(`give a value after ${x}`);
    if (/\s/.test(v)) return no(`${x} takes one word, not "${v}"`);
    f[x] = v;
    i++;
  }
  const version = f["--first-doer"], orphan = OPTIONS.find((x) => x in f), mode = f["--doer-mode"] ?? null;
  if (version === undefined) return orphan ? no(`${orphan} goes with --first-doer v1`) : { rest, ask: null, no: "" };
  if (version !== "v1") return no(`--first-doer takes v1, not ${version}`);
  if (slug === "reporter") return no("a reporter has no doer: leave out --first-doer");
  if (mode !== null && !cap.includes(mode)) return no(`mode ${mode} is above the doer cap (${cap.join(", ")})`);
  return { rest, ask: { model: f["--doer-model"] ?? null, effort: f["--doer-effort"] ?? null, mode }, no: "" };
}

/** The task of the first doer: it waits for its lead. */
export const firstBrief = (m: { p: string; s: string }, goal: string): string =>
  `The goal of ${m.p}/${m.s}: "${goal}". Your lead writes the mission page first, at the top of docs/handoff/${m.s}.md. Do not change files until your lead sends you the first leg.`;
/** What the lead hears, once. */
export const firstNotice = (id: string): string =>
  `The human started a doer for this mission: ${id}. Work as mediator: write Doer on the page, and send the doer its first leg when the page is ready.`;

/** Why mission new cannot promise a first doer now: no live controller here would start it. */
export const noController = "the first doer needs the controller, and none that can start it runs here (" + CAPABILITIES_USE + "). Start it: mission daemon start. Or leave out --first-doer";

const text = (x: unknown): x is string => typeof x === "string" && x !== "", orNull = (x: unknown): boolean => x === null || text(x);
const isAttempt = (a: unknown): boolean => {
  const x = a as Attempt | null;
  return x !== null && typeof x === "object" && text(x.id) && text(x.agentId) && Number.isFinite(Date.parse(x.at))
    && text(x.requestId) && orNull(x.serverId) && text(x.workspaceId) && ENDS.includes(x.end) && (x.endAt === undefined || Number.isFinite(Date.parse(x.endAt)));
};
const isLook = (x: Look | null | undefined): boolean => x == null || (typeof x === "object" && Number.isFinite(Date.parse(x.at)) && typeof x.ok === "boolean" && typeof x.clear === "boolean");
function parse(raw: string, key: string): FirstDoer | null {
  let r: FirstDoer;
  try { r = JSON.parse(raw); } catch { return null; }
  const ok = r !== null && typeof r === "object" && r.version === 1 && r.mission === key && text(r.requestId) && text(r.noticeId) && text(r.goal)
    && Number.isInteger(r.revision) && r.revision > 0 && STATES.includes(r.state) && Number.isFinite(Date.parse(r.since))
    && (r.reason === null || (typeof r.reason === "object" && text(r.reason?.code) && text(r.reason?.message)))
    && [r.leadId, r.doerId, r.serverId, r.workspaceId, r.launch ?? null, r.model, r.effort, r.mode].every(orNull)
    && typeof r.notified === "boolean" && Array.isArray(r.attempts) && r.attempts.every(isAttempt) && isLook(r.seen);
  return ok ? { ...r, launch: r.launch ?? null, seen: r.seen ?? null } : null;
}

const isOpen = (r: FirstDoer | null): boolean => r?.state === "pending" || r?.state === "blocked";
/** Launches nobody can speak for: while there is one, no other doer of the mission may start. */
const lostOf = (r: FirstDoer | null): Attempt[] => r?.attempts.filter((a) => a.end === null) ?? [];
const isUntold = (r: FirstDoer): boolean => r.state === "confirmed" && !r.notified;
/** A day since the attempt was given up or came late; since it was sent while it has no end. */
export const isPast = (a: Attempt, now: number): boolean => now - Date.parse(a.endAt ?? a.at) >= LATE_MS;
/** The controller has something to do or to watch here: in every state while a launch has no end, and for a day after one was
 *  given up or came late. */
export const isDue = (r: FirstDoer | null, now: number): r is FirstDoer => r !== null
  && (isOpen(r) || lostOf(r).length > 0 || isUntold(r) || r.attempts.some((a) => (a.end === "released" || a.end === "late") && !isPast(a, now)));

/** The words of a move: its mission, the request and the revision the human saw. A string: the line that refuses them. */
export function moveArgs(a: readonly string[]): { move: Move; key: string; request: string; revision: number } | string {
  const move = MOVES.find((x) => x === a[0]), key = a[1] ?? "", f: Record<string, string> = {}, flags = new Set<string>();
  if (move === undefined || key === "" || key.startsWith("--")) return `usage: ${move ? moveUse(move) : MOVES_USE}`;
  for (let i = 2; i < a.length; i++) {
    const x = a[i] ?? "", v = a[i + 1] ?? "";
    if (x in f || flags.has(x)) return `usage: ${moveUse(move)}`;
    if (x === "--json" || (x === RISK && move === "release")) flags.add(x);
    else if ((x === "--request" || x === "--revision") && v !== "" && !v.startsWith("--")) { f[x] = v; i++; }
    else return `usage: ${moveUse(move)}`;
  }
  const request = f["--request"] ?? "", revision = f["--revision"] ?? "";
  if (move === "release" && !flags.has(RISK)) return `${LATE_RISK} To go on, add ${RISK}`;
  if (!flags.has("--json") || request === "" || !/^\d{1,9}$/.test(revision)) return `usage: ${moveUse(move)}`;
  return { move, key, request, revision: Number(revision) };
}
const LATE_RISK = "The original doer could still appear. Releasing may create a duplicate if you retry.";

/** The request of one mission. Each change needs the mission lock; a read does not (a change is one rename). */
export function firstDoer(store: LaunchStore, dir: string, m: { p: string; s: string }, refuse: (line: string) => never) {
  const key = `${m.p}/${m.s}`, file = `${dir}/${m.p}/.${m.s}.first-doer`;
  const read = (): FirstDoer | null => {
    const raw = store.read(file);
    if (raw === null) return null;
    const r = parse(raw, key);
    if (r === null) return refuse(`the first doer record of ${key} cannot be read (${file}): nothing starts until it is mended`);
    return r;
  };
  /** the record, or null for none and for one that does not read: for what goes on without it */
  const peek = (): FirstDoer | null => { const raw = store.read(file); return raw === null ? null : parse(raw, key); };
  const save = (r: FirstDoer): void => store.replace(file, JSON.stringify(r) + "\n");
  const open = (r: FirstDoer | null): r is FirstDoer => isOpen(r);
  /** a new state or reason, with its time and its revision */
  const move = (r: FirstDoer, state: State, reason: Reason | null, now: string): void =>
    save({ ...r, state, reason, revision: r.revision + 1, since: state === r.state ? r.since : now });
  const ended = (r: FirstDoer, end: Attempt["end"], now: string, which: (a: Attempt) => boolean): Attempt[] => r.attempts.map((a) => (which(a) ? { ...a, end, endAt: now } : a));
  /** what the human may do now. A look that is old, or that did not reach every daemon, allows nothing. */
  const allowed = (r: FirstDoer, controller: number | undefined, now: number) => {
    const lost = lostOf(r), recent = Math.abs(now - Date.parse(r.seen?.at ?? r.since)) <= FRESH_MS;
    const fresh = controller === 1 && r.seen?.ok !== false && recent, clear = fresh && r.seen?.clear !== false;
    const sure = r.state === "blocked" && clear && lost.length === 0, old = lost.length > 0 && lost.every((a) => now - Date.parse(a.at) >= RELEASE_MS);
    return {
      // busy: a look of just now saw a launch that may still run, whoever made it
      fresh, old, busy: recent && r.seen?.clear === false, retry: sure, cancel: sure && !r.attempts.some((a) => a.end === "released" && a.requestId === r.requestId),
      // in every state: also beside a doer that is confirmed, and for a request that is over
      release: clear && r.seen !== null && old,
    };
  };
  return {
    read,
    /** a new request, before the lead of its mission is dispatched. It takes the place of one whose lead is gone, and keeps
     *  that one's attempts. */
    ask(goal: string, ask: Ask, now: string): void {
      save({ version: 1, mission: key, requestId: crypto.randomUUID(), revision: 1, state: "pending", reason: null, since: now,
        leadId: null, doerId: null, serverId: null, workspaceId: null, launch: null, notified: false, noticeId: crypto.randomUUID(), goal, ...ask, attempts: read()?.attempts ?? [], seen: null });
    },
    /** a lead of this mission at home is about to be sent, with this label: which agent it is, only the label says */
    launched(launch: string): void {
      const r = peek();
      if (r !== null && (open(r) || isUntold(r))) save({ ...r, launch, leadId: null, serverId: null, workspaceId: null });
    },
    /** where the lead is, once its daemon lists it: the human sees it before the doer is there. Only the mission's own
     *  commands and a lead the controller knows for sure come here. A record that does not read is left as it is. */
    placed(at: Placed): void {
      const r = peek();
      if (r !== null && (open(r) || isUntold(r)) && (r.leadId !== at.leadId || r.serverId !== at.serverId || r.workspaceId !== at.workspaceId)) save({ ...r, ...at });
    },
    /** what the controller's look found; it changes no state and no revision */
    look(seen: Look): void {
      const r = read();
      if (r !== null) save({ ...r, seen });
    },
    /** the attempt about to be sent, on disk before the call. None while an earlier one has no end: it may still arrive. */
    begin(at: { serverId: string | null; workspaceId: string }, now: string): Attempt {
      const r = read();
      if (r?.state !== "pending" || lostOf(r).length > 0) return refuse(`the first doer of ${key} cannot be started now`);
      const a: Attempt = { id: crypto.randomUUID(), agentId: crypto.randomUUID(), at: now, requestId: r.requestId, ...at, end: null };
      // a look from before the launch says nothing about it
      save({ ...r, attempts: [...r.attempts, a], seen: null });
      return a;
    },
    /** why it is not there yet, or what is wrong with it, in the state it is in; the same reason again changes nothing */
    wait(reason: Reason | null, now: string): void {
      const r = read();
      if (r !== null && (r.reason?.code !== reason?.code || r.reason?.message !== reason?.message)) move(r, r.state, reason, now);
    },
    /** a usage read with no answer: the first time is kept, so the wait for it has an end. null: one was answered */
    silent(since: string | null): void {
      const r = read();
      if (r === null || (since === null) === (r.silentSince === undefined)) return;
      const { silentSince: _, ...rest } = r;
      save(since === null ? rest : { ...rest, silentSince: since });
    },
    /** what became of an attempt that is not the one waited for: its doer came after all, or surely none was made */
    settle(attempt: string, end: "late" | "no_create", reason: Reason | null, now: string): void {
      const r = read();
      if (r !== null) move({ ...r, attempts: ended(r, end, now, (a) => a.id === attempt) }, r.state, reason, now);
    },
    /** surely nothing was made, and a second try may well make it: the attempt ends, and the request stays pending for the
     *  next look to send an ordinary new one. False: this request has had its one more. One write, so a restart makes no
     *  second one. */
    again(attempt: string, now: string): boolean {
      const r = read();
      if (r?.state !== "pending" || r.oneMore === r.requestId) return false;
      move({ ...r, attempts: ended(r, "no_create", now, (a) => a.id === attempt), oneMore: r.requestId }, "pending", null, now);
      return true;
    },
    /** surely nothing was made (attempt: the one that proved it): it waits for the human */
    block(reason: Reason, now: string, attempt?: string): void {
      const r = read();
      if (r?.state === "pending") move({ ...r, attempts: ended(r, "no_create", now, (a) => a.id === attempt) }, "blocked", reason, now);
    },
    /** the doer of this attempt is there, in its place */
    confirm(attempt: string, now: string): void {
      const r = read();
      if (!open(r)) return;
      const attempts = ended(r, "confirmed", now, (a) => a.id === attempt);
      move({ ...r, attempts, doerId: attempts.find((a) => a.id === attempt)?.agentId ?? null }, "confirmed", null, now);
    },
    /** the lead has the notice */
    told(): void {
      const r = read();
      if (r?.state === "confirmed") save({ ...r, notified: true });
    },
    /** takes an open request back: the launch has no owner now, so a start by hand may go. An attempt nobody can speak
     *  for stays, and still holds the place (hold). */
    cancel(now: string): void {
      const r = read();
      if (open(r)) move(r, "cancelled", null, now);
    },
    /** the doers of these ids are archived. gone: the lead went too, so the request ends with it; else it ends only when
     *  nothing of it is left. A record that does not read is left as it is: the stop or the retire goes on. */
    stopped(ids: readonly string[], now: string, gone = false): void {
      const r = peek();
      if (r === null) return;
      const attempts = ended(r, "stopped", now, (a) => ids.includes(a.agentId)), left = attempts.some((a) => a.end === null || a.end === "released");
      const hit = r.attempts.some((a) => ids.includes(a.agentId));
      // the word of a late doer goes with the last one; while there may be another, the next look says so
      const reason = r.reason?.code === "late_doer" && !left && !attempts.some((a) => a.end === "late") ? null : r.reason;
      if ((open(r) || isUntold(r)) && (gone || (hit && (r.doerId === null ? !left : ids.includes(r.doerId))))) move({ ...r, attempts }, "cancelled", null, now);
      else if (hit) save({ ...r, attempts, reason, revision: r.revision + 1 });
    },
    /** the doer went before its lead had the notice (archived by hand): nobody is told of it */
    lost(now: string): void {
      const r = read();
      if (r !== null && isUntold(r)) move({ ...r, attempts: ended(r, "stopped", now, (a) => a.agentId === r.doerId) }, "cancelled", { code: "doer_gone", message: "the doer was archived before its lead heard of it" }, now);
    },
    /** a retire may have something to write here: it holds the mission lock then, and no launch and no look runs beside it */
    there: (): boolean => peek() !== null,
    /** The human's move, under the mission lock: "" when it is done, else the line that refuses it. It starts and sends
     *  nothing: after a retry the controller looks at every daemon again before it launches.
     *  With surely no controller that serves v1 (0: a rollback) nothing would ever free the place, so there a request that
     *  sent nothing may be cancelled on the word of the disk alone, and a lost launch released once the last look is old. A
     *  caller that does not know the controller (undefined) gets neither. listed: the agents the caller sees now. */
    act(x: { move: Move; request: string; revision: number }, controller: number | undefined, listed: readonly string[], now: string): string {
      const r = read(), no = (why: string): string => `${x.move} of the first doer of ${key} is refused: ${why}. See: mission doer status ${key} --json`;
      if (r === null) return no("there is no such request");
      if (r.requestId !== x.request) return no("another request is there now");
      if (r.revision !== x.revision) return no(`it changed since (revision ${r.revision}, not ${x.revision})`);
      const lost = lostOf(r), may = allowed(r, controller, Date.parse(now)), alone = controller === 0;
      const there = r.attempts.find((a) => a.agentId !== r.doerId && listed.includes(a.agentId) && (a.end === null || (a.requestId === r.requestId && a.end !== "stopped" && a.end !== "late")));
      if (there) return no(`its doer ${there.agentId.slice(0, 7)} is there. The controller sees to it, or stop it: mission doer stop ${key} --id ${there.agentId.slice(0, 7)}`);
      if (x.move === "retry") {
        if (!may.retry) return no(r.state !== "blocked" ? `it is ${r.state}, not blocked` : may.fresh ? "a launch of it may still be running" : "the controller has not looked at every daemon just now");
        // the human's try is the request's one more: none follows it by itself, whatever the first one failed of
        move({ ...r, oneMore: r.requestId }, "pending", null, now);
      } else if (x.move === "cancel") {
        if (!may.cancel && !(alone && open(r) && lost.length === 0)) return no(lost.length > 0 ? "its launch may still make a doer" : r.state !== "blocked" ? `it is ${r.state}, not blocked` : may.fresh ? "a launch of it was released, so a doer could still appear" : "the controller has not looked at every daemon just now");
        move(r, "cancelled", null, now);
      } else {
        if (!may.release && !(alone && may.old && !may.busy)) return no(lost.length === 0 ? "no launch of it is unknown" : !may.old ? `its launch is less than ${RELEASE_MS / 1000} s old` : may.busy ? "its launch may still be running" : "the controller has not looked at every daemon just now");
        const attempts = ended(r, "released", now, (a) => a.end === null);
        // beside a confirmed doer, and in a request that is over, only the place comes free
        if (!isOpen(r)) move({ ...r, attempts }, r.state, r.state === "cancelled" ? null : r.reason, now);
        else move({ ...r, attempts }, "blocked", { code: "released_unknown", message: LATE_RISK }, now);
      }
      return "";
    },
    /** "" when a doer may be started by hand, else why not, and what frees the place. controller: as in status. */
    hold(controller: number | undefined): string {
      const r = read(), lost = lostOf(r);
      if (r === null || (!open(r) && lost.length === 0)) return "";
      const id7 = r.requestId.slice(0, 7), words = (m: Move): string => `mission doer ${m} ${key} --request ${r.requestId} --revision ${r.revision}${m === "release" ? ` ${RISK}` : ""} --json`;
      const free = lost.length > 0 ? `${words("release")} (${LATE_RISK})` : words("cancel");
      if (!open(r)) return `an earlier launch of the first doer of ${key} (request ${id7}) may still make a doer: no other doer starts until the controller knows, or the human runs: ${free}`;
      if (controller !== 0) return `the first doer of ${key} is ${r.state} (request ${id7}): the controller starts it once and tells the lead, so no other doer starts until then. See: mission doer status ${key} --json`;
      return `the first doer of ${key} is ${r.state} (request ${id7}), and no controller that starts it runs here. Start one: mission daemon start. Or the human frees the place: ${free}`;
    },
    /** mission doer status --json. controller: the version of the live controller (0: surely none; undefined: not known):
     *  with none, nothing keeps an open request fresh, so what it says is only the last that is known. */
    status(controller: number | undefined, now: number) {
      const r = read(), may = r && allowed(r, controller, now);
      return {
        version: 1, mission: key, state: r?.state ?? "none", reason: r?.reason ?? null, leadId: r?.leadId ?? null, doerId: r?.doerId ?? null,
        serverId: r?.serverId ?? null, workspaceId: r?.workspaceId ?? null, notified: r?.notified ?? false,
        requestId: r?.requestId ?? null, revision: r?.revision ?? null, canRetry: may?.retry ?? false, canCancel: may?.cancel ?? false, canRelease: may?.release ?? false,
        since: r?.since ?? null, stale: isDue(r, now) && !may?.fresh,
      };
    },
  };
}
