// The first doer the human asks for with its mission (mission/mediator-2 doer-reconcile): mission new --first-doer v1.
// Its launch has one owner, the controller, from before the lead is dispatched until it is confirmed or taken back.
// The request is one file beside the ledger, .<slug>.first-doer, changed only under the mission lock and never half
// written. While it is pending or blocked it holds the first doer's place: no other start goes. A record that does not
// read holds it too, since nothing then says that no doer was dispatched.
import type { LaunchStore } from "./home-launch.ts";

/** What this command speaks (mission doer capabilities); 0 is for one that lacks it. */
export const COMMAND_VERSION = 1;
export const STATUS_USE = "mission doer status <project>/<slug> --json", CAPABILITIES_USE = "mission doer capabilities --json";

const STATES = ["pending", "blocked", "confirmed", "cancelled"] as const;
type State = (typeof STATES)[number];
/** One creation the controller sent, or was about to: what it chose is on disk before the call. id is also the key the
 *  daemon keeps the creation by. end: null while nobody can say what became of it. */
export interface Attempt { id: string; agentId: string; at: string; requestId: string; serverId: string | null; workspaceId: string; end: null | "no_create" | "confirmed" }
/** What an agent is made with when its creation must happen at most once: the id it will have, the daemon's key for this one
 *  creation, and its tag from birth. */
export interface Birth { agentId: string; key: string; metadata: Record<string, unknown> }
/** What a daemon says of a creation by its key. */
export interface Creation { phase: string; agentId: string | null; error: string | null; failedStage: string | null; outcomeUnknown: boolean }
/** The daemon's final word that no agent was made. A failure after the agent was there, or with its outcome unknown, is
 *  not one, and neither is an empty answer: the request may still come. */
export const madeNone = (c: Creation | null | undefined, a: Attempt): boolean =>
  c?.phase === "failed" && !c.outcomeUnknown && c.failedStage === "agent" && (c.agentId === null || c.agentId === a.agentId);
export interface Reason { code: string; message: string }
export interface FirstDoer {
  version: 1; mission: string; requestId: string;
  /** one more at each change of state or reason; a click that names an older one is stale */
  revision: number;
  state: State; reason: Reason | null;
  /** when it came to this state */
  since: string;
  leadId: string | null; doerId: string | null; serverId: string | null; workspaceId: string | null;
  notified: boolean;
  /** the one message id of the lead's notice, however often it is sent */
  noticeId: string;
  goal: string; model: string | null; effort: string | null; mode: string | null;
  /** every attempt of this mission, of earlier requests too: a late doer is known by it */
  attempts: Attempt[];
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
    && text(x.requestId) && orNull(x.serverId) && text(x.workspaceId) && [null, "no_create", "confirmed"].includes(x.end);
};
function parse(raw: string, key: string): FirstDoer | null {
  let r: FirstDoer;
  try { r = JSON.parse(raw); } catch { return null; }
  const ok = r !== null && typeof r === "object" && r.version === 1 && r.mission === key && text(r.requestId) && text(r.noticeId) && text(r.goal)
    && Number.isInteger(r.revision) && r.revision > 0 && STATES.includes(r.state) && Number.isFinite(Date.parse(r.since))
    && (r.reason === null || (typeof r.reason === "object" && text(r.reason?.code) && text(r.reason?.message)))
    && [r.leadId, r.doerId, r.serverId, r.workspaceId, r.model, r.effort, r.mode].every(orNull)
    && typeof r.notified === "boolean" && Array.isArray(r.attempts) && r.attempts.every(isAttempt);
  return ok ? r : null;
}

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
  const save = (r: FirstDoer): void => store.replace(file, JSON.stringify(r) + "\n");
  const open = (r: FirstDoer | null): r is FirstDoer => r !== null && (r.state === "pending" || r.state === "blocked");
  /** a new state or reason, with its time and its revision */
  const move = (r: FirstDoer, state: State, reason: Reason | null, now: string): void =>
    save({ ...r, state, reason, revision: r.revision + 1, since: state === r.state ? r.since : now });
  return {
    read,
    /** a new request, before the lead of its mission is dispatched. It takes the place of one whose lead is gone, and keeps
     *  that one's attempts. */
    ask(goal: string, ask: Ask, now: string): void {
      save({ version: 1, mission: key, requestId: crypto.randomUUID(), revision: 1, state: "pending", reason: null, since: now,
        leadId: null, doerId: null, serverId: null, workspaceId: null, notified: false, noticeId: crypto.randomUUID(), goal, ...ask, attempts: read()?.attempts ?? [] });
    },
    /** where the lead is, once its daemon lists it: the human sees it before the doer is there */
    placed(at: Placed): void {
      const r = read();
      if (open(r) && (r.leadId !== at.leadId || r.serverId !== at.serverId || r.workspaceId !== at.workspaceId)) save({ ...r, ...at });
    },
    /** the attempt about to be sent, on disk before the call. None while an earlier one has no end: it may still arrive. */
    begin(at: { serverId: string | null; workspaceId: string }, now: string): Attempt {
      const r = read();
      if (r?.state !== "pending" || r.attempts.some((a) => a.end === null)) return refuse(`the first doer of ${key} cannot be started now`);
      const a: Attempt = { id: crypto.randomUUID(), agentId: crypto.randomUUID(), at: now, requestId: r.requestId, ...at, end: null };
      save({ ...r, attempts: [...r.attempts, a] });
      return a;
    },
    /** why a pending request is not there yet; the same reason again changes nothing */
    wait(reason: Reason | null, now: string): void {
      const r = read();
      if (r?.state === "pending" && (r.reason?.code !== reason?.code || r.reason?.message !== reason?.message)) move(r, "pending", reason, now);
    },
    /** surely nothing was made (attempt: the one that proved it): it waits for the human */
    block(reason: Reason, now: string, attempt?: string): void {
      const r = read();
      if (r?.state === "pending") move({ ...r, attempts: r.attempts.map((a) => (a.id === attempt ? { ...a, end: "no_create" } : a)) }, "blocked", reason, now);
    },
    /** the doer of this attempt is there, in its place */
    confirm(attempt: string, now: string): void {
      const r = read();
      if (!open(r)) return;
      const attempts = r.attempts.map((a): Attempt => (a.id === attempt ? { ...a, end: "confirmed" } : a));
      move({ ...r, attempts, doerId: attempts.find((a) => a.id === attempt)?.agentId ?? null }, "confirmed", null, now);
    },
    /** the lead has the notice */
    told(): void {
      const r = read();
      if (r?.state === "confirmed") save({ ...r, notified: true });
    },
    /** takes an open request back: the launch has no owner now, so a start by hand may go */
    cancel(now: string): void {
      const r = read();
      if (open(r)) move(r, "cancelled", null, now);
    },
    /** "" when a doer may be started by hand, else why not */
    hold(): string {
      const r = read();
      return open(r) ? `the first doer of ${key} is ${r.state} (request ${r.requestId.slice(0, 7)}): the controller starts it once and tells the lead, so no other doer starts until then. See: mission doer status ${key} --json` : "";
    },
    /** mission doer status --json. controller: the version of the live controller (0: none): with none, nothing keeps an
     *  open request fresh, so what it says is only the last that is known. */
    status(controller: number) {
      const r = read();
      return {
        version: 1, mission: key, state: r?.state ?? "none", reason: r?.reason ?? null, leadId: r?.leadId ?? null, doerId: r?.doerId ?? null,
        serverId: r?.serverId ?? null, workspaceId: r?.workspaceId ?? null, notified: r?.notified ?? false,
        requestId: r?.requestId ?? null, revision: r?.revision ?? null, canRetry: false, canCancel: false, canRelease: false,
        since: r?.since ?? null, stale: open(r) && controller !== 1,
      };
    },
  };
}
