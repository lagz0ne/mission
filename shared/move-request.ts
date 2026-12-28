// One move of one agent to another account that a person asked for (docs/research/move-account.md): its words on the command line, the
// file it is kept in, and the answer that is given of it. The command makes the file once; after that only the controller writes it.
// The page of the app reads the answer: a word that changes here changes there too.
import { z } from "zod";

export const PARTS = ["lead", "doer", "doer-2", "doer-3", "doer-4", "doer-5"] as const;
export type Part = (typeof PARTS)[number];
export const profileId = z.string().regex(/^(?!sk[-_]|gh[pousr]_|github_pat_|eyJ|[a-f0-9]{32})[a-z0-9][a-z0-9_.-]{0,63}$/i);
const MISSION = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/, CHECK_ID = /^[0-9a-f]{64}$/, REQUEST = /^move-[0-9a-f]{16}$/;

export const NOT_YET = "Moving is not available yet, only the check.";
export const CHECK_USE = "Use mission move <project/slug> --part lead --to <profile> --check [--json].";
export const MOVE_USE = "Use mission move <project/slug> --part <lead|doer|doer-2..5> --to <profile> --check-id <id> [--json], or mission move <project/slug> --status <request> [--json].";
export const ONLY_A_PERSON = "Only a person can move an account.";

export type Words = { no: string } | ({ json: boolean; mission: string } & ({ kind: "check"; part: Part; to: string } | { kind: "move"; part: Part; to: string; checkId: string } | { kind: "status"; request: string }));
/** The words after "mission move". no: the line that refuses them. */
export function moveWords(argv: readonly string[]): Words {
  const has = (w: string): boolean => argv.includes(w);
  if (!has("--check") && !has("--check-id") && !has("--status")) return { no: NOT_YET };
  const old = has("--check"), use = old ? CHECK_USE : MOVE_USE, [mission = "", ...args] = argv, json = has("--json");
  const flags = args.filter((w) => w.startsWith("--")), rest = args.filter((w) => w !== "--json" && w !== "--check");
  const val = (k: string): string => { const i = args.indexOf(k); return i < 0 ? "" : args[i + 1] ?? ""; };
  if (!MISSION.test(mission) || new Set(flags).size !== flags.length) return { no: use };
  if (has("--status")) return rest.length === 2 && !old && REQUEST.test(val("--status")) ? { kind: "status", json, mission, request: val("--status") } : { no: use };
  const to = val("--to"), part = val("--part"), known = PARTS.find((p) => p === part), checkId = val("--check-id");
  if (rest.length !== (old ? 4 : 6) || flags.length !== (old ? 3 : 3) + (json ? 1 : 0) || !has("--part") || !has("--to") || !profileId.safeParse(to).success) return { no: use };
  if (part === "machine") return { no: "Moving to another machine is not available yet." };
  if (!known) return { no: use };
  if (old) return { kind: "check", json, mission, part: known, to };
  return CHECK_ID.test(checkId) ? { kind: "move", json, mission, part: known, to, checkId } : { no: use };
}

/** What the person agreed to: when one of these is another, their yes is not for it. last: the agent's last request, so that a review does not work twice. */
export interface Agreed {
  place: string; born: string;
  mission: string; part: Part; from: string; to: string; logins: [string, string]; server: string; agentId: string; gen: string; workspace: string;
  model: string | null; mode: string | null; thinking: string | null; last: string;
}
/** The check id is the sha256 of this. The caller makes it: Paseo refuses node:crypto in shared code. */
export const agreedText = (a: Agreed): string => JSON.stringify([3, a.born, a.place, a.mission, a.part, a.from, a.to, a.logins, a.server, a.agentId, a.gen, a.workspace, a.model, a.mode, a.thinking, a.last]);
/** A second tap has the same check id, so it finds the first one's request. */
export const requestIdOf = (checkId: string): string => "move-" + checkId.slice(0, 16);
export const requestFile = (requestId: string): string => `.account-${requestId}.json`;
export const REQUEST_FILE = /^\.account-(move-[0-9a-f]{16})\.json$/;

export type State = "pending" | "moving" | "moved" | "refused" | "unknown";
/** What a code says, by its state. Every text that a person reads of a saved move is made here, never read from its file. The refusals of the
 *  check stand here too, as a saved one may end with them. the: "The lead" or "The doer". */
const SAYS: Record<State, Record<string, (from: string, to: string, the: string) => string>> = {
  pending: {
    queued: () => "Waiting for Mission to look at it.",
    turn: () => "Waiting for this turn to end.",
    permission: () => "Waiting for an answer to a question in the chat.",
    messages: () => "Waiting for the messages in the queue to be read.",
    other_move: () => "Waiting for another move on this machine to end.",
    host: () => "Waiting for the machine of this chat to answer.",
    guard: () => "Waiting for another step of Mission on this chat to end.",
  },
  moving: {
    switch: (_, to) => `Moving the chat to ${to} now.`,
    tools: (_, to) => `The chat is on ${to}. Waiting for its first answer and its Mission tools.`,
  },
  moved: { done: (_, to) => `The chat is on ${to} and works there.` },
  refused: {
    mission: () => "The mission could not be found.",
    conflict: () => "Another lead is listed on this machine.",
    lead: () => "One active lead could not be confirmed.",
    doer: () => "This doer could not be confirmed.",
    record: (_f, _t, the) => `The local record does not confirm this idle ${the.slice(4)}.`,
    source: (_f, _t, the) => the + "’s current account is unknown.",
    same: (_f, _t, the) => the + " is already on that account.",
    profile: () => "The new profile is not on this machine.",
    tool: () => "Choose a separate login for the same tool.",
    disabled: () => "The new profile must be enabled.",
    accounts: () => "There is no recent account list for this machine.",
    login: () => "Two distinct logins and room on the new account could not be confirmed.",
    room_old: () => "The last login or usage check is too old.",
    probe: () => "The controller has no recent successful login check.",
    controller: () => "The controller’s move and limit records could not be checked.",
    refused: () => "The new login was refused.",
    room: () => "The new account has reached a usage limit.",
    no_model: () => "The model of this chat is not known.",
    models: () => "The models of the new account could not be read.",
    model: () => "The new account does not have this model.",
    effort: () => "The new account does not have this effort for this model.",
    mode: () => "The new account does not have this permission mode.",
    check: () => "Something changed since your review. Review it again.",
    busy: () => "Mission is busy with this mission now, so nothing was saved. Try again.",
    switch_pending: () => "A switch may still be queued on this machine. Check again later.",
    other: () => "A move of this chat is open already.",
    declined: (from) => `Paseo did not take the move. The chat is still on ${from}.`,
    not_taken: (from) => `The move did not arrive. The chat is still on ${from}.`,
    waited: (from) => `The move did not start within an hour, so it was taken back. The chat is still on ${from}. Review it again to move it.`,
    ended: (from) => `The mission was started, moved or closed by another command, so this move was taken back. The chat was on ${from}.`,
  },
  unknown: {
    reply_lost: () => "Paseo did not answer after the move was sent. Mission looks where the chat is and does not send it again.",
    no_reply: (_, to) => `The chat is on ${to} and has not answered yet. Mission keeps looking.`,
    no_tools: (_, to) => `The chat is on ${to} and answers, but without its Mission tools. Reload the chat to give them back.`,
    settings: (_, to) => `The chat is on ${to}, but not with the model, effort and permission that it had.`,
    other_account: () => "The chat is on another account than the one you asked for. Mission keeps looking.",
    gone: () => "The chat is not listed any more. Mission keeps looking.",
    no_request: () => "There is no saved move with this id.",
  },
};
/** Whether a saved move may stand so. */
export const hasWords = (state: State, code: string): boolean => Object.hasOwn(SAYS[state], code);
export const sayOf = (state: State, code: string, from: string, to: string, part: string): string => (hasWords(state, code) ? SAYS[state][code]?.(from, to, part === "lead" ? "The lead" : "The doer") : undefined) ?? "";

/** The saved request. last: the agent's request before it, as in the agreement: the order of two is there and not in their times. looked: when the
 *  controller looked at it last. asked: the message id of the one switch; sent: when it went; seen: the agent's last change before it, by its
 *  own machine's clock. queued: the switch may still stand in Paseo's queue. there: the agent was seen on the new account. */
const saved = z.object({
  sequence: z.number().int().positive(),
  version: z.literal(1), requestId: z.string().regex(REQUEST), checkId: z.string().regex(CHECK_ID), mission: z.string().regex(MISSION), part: z.enum(PARTS), from: profileId, to: profileId,
  place: z.string().min(1), server: z.string().min(1), agentId: z.string().min(1), born: z.string(), gen: z.string(), workspace: z.string().min(1), logins: z.tuple([z.string(), z.string()]),
  model: z.string().nullable(), mode: z.string().nullable(), thinking: z.string().nullable(), last: z.union([z.literal(""), z.string().regex(REQUEST)]),
  state: z.enum(["pending", "moving", "moved", "refused", "unknown"]), code: z.string().min(1), revision: z.number().int().positive(),
  at: z.iso.datetime(), since: z.iso.datetime(), looked: z.iso.datetime(), asked: z.string().min(1), sent: z.iso.datetime().optional(), seen: z.iso.datetime().optional(), queued: z.literal(true).optional(), there: z.literal(true).optional(),
}).refine(s => {
  if (!hasWords(s.state, s.code)) return false;
  // Only these two refusals follow dispatch. All other refusals ended a pending request.
  const dispatched = s.state === "refused" ? s.code === "declined" || s.code === "not_taken" : s.state !== "pending";
  if (!dispatched) return !s.sent && !s.seen && !s.queued && !s.there;
  if (!s.sent) return false;
  if (s.state === "refused") return !s.queued && !s.there;
  if (s.state === "moved") return s.there === true && !s.queued;
  if (s.state === "moving") return (s.code === "tools") === Boolean(s.there);
  if (s.code === "no_request") return false;
  return !["no_reply", "no_tools", "settings"].includes(s.code) || s.there === true;
});
export type Saved = z.infer<typeof saved>;
/** What a person reads of a saved move that does not read. It may be an open one of any chat, so nobody moves one while it is there. */
export const unreadable = (requestId: string): string => `A saved move could not be read: ${requestFile(requestId)}. Nobody can move a chat on this machine until that file is right.`;
/** One saved move does not read; its message is that line. */
export class Unreadable extends Error {}
/** The request of the file of this name, or null for no file. One that does not read, or is another file's, throws: it may be open. */
export function readRequest(text: string | null, name: string): Saved | null {
  if (text === null) return null;
  const v = saved.parse(JSON.parse(text));
  if (v.last === v.requestId || v.asked !== "account-" + v.requestId || v.requestId !== requestIdOf(v.checkId) || name !== requestFile(v.requestId)) throw new Error("the saved move is not its own");
  return v;
}
/** What does not read back is never written: it would hold the agent back for good. */
export const requestText = (s: Saved): string => { const text = JSON.stringify(s, null, 1) + "\n"; readRequest(text, requestFile(s.requestId)); return text; };

const MIN = 60_000;
/** An open request that no controller looked at for so long is stale. */
export const STALE_MS = 3 * MIN;
/** So long an unknown one holds the keepers back and stands before another move of the agent. */
export const HOLD_MS = 6 * 60 * MIN;
export const isOpen = (s: Pick<Saved, "state">): boolean => s.state === "pending" || s.state === "moving" || s.state === "unknown";
/** A clock rollback cannot establish elapsed time. */
export const age = (at: string, now: number): number => Math.max(0, now - Date.parse(at));
/** An unknown one that nobody looks at any more. */
export const isSpent = (s: Pick<Saved, "state" | "sent" | "since">, now: number): boolean => s.state === "unknown" && age(s.sent ?? s.since, now) >= HOLD_MS;
/** Who holds back asks this: pending, moving, or unknown with the agent not seen on the new account, for HOLD_MS at most. After it a person may review and move the agent again. */
export const holds = (s: Pick<Saved, "state" | "sent" | "since" | "there">, now: number): boolean => isOpen(s) && !(s.state === "unknown" && (s.there === true || isSpent(s, now)));
/** A queue guard is independent of whether the agent was seen at its destination. */
export const guardsQueue = (s: Saved, now: number): boolean =>
  s.state === "moving" || (s.state === "unknown" && s.queued === true && !isSpent(s, now));
/** The files of the saved requests, as a command reaches them: it holds the mission's lock, as the controller does when it writes one. */
export interface MoveFiles { list(): string[]; read(name: string): string | null; replace(name: string, text: string): void }
/** What a start, a migrate or a retire does with the open moves of its mission: one that did not start yet ends, and the command goes on.
 *  Gives the line that refuses the command when one may be on its way, else "". A retire goes on when nobody knows where the agent is: the
 *  archive drops a switch that waits. look: only the answer, nothing ends yet. A file that does not read is the controller's to say. */
export function endMoves(f: MoveFiles, x: { mission: string; word: "start" | "migrate" | "retire"; now: number; look?: boolean }): string {
  const mine = f.list().filter((n) => REQUEST_FILE.test(n)).flatMap((n) => { try { const s = readRequest(f.read(n), n); return s && s.mission === x.mission && holds(s, x.now) ? [{ n, s }] : []; } catch { return []; } });
  const way = mine.find(({ s }) => s.state === "moving" || (s.state === "unknown" && x.word !== "retire"))?.s;
  if (way) return `${x.mission}: its ${way.part} is on its way from account ${way.from} to ${way.to}${way.state === "unknown" ? ", and it is not known yet where it is" : ""}. No ${x.word} now; nothing was changed. How it stands: mission move ${x.mission} --status ${way.requestId}`;
  const at = new Date(x.now).toISOString();
  if (!x.look) for (const { n, s } of mine) if (s.state === "pending") f.replace(n, requestText({ ...s, state: "refused", code: "ended", revision: s.revision + 1, since: at, looked: at }));
  return "";
}

/** Whether a later request of the same agent names this one as the last before it. */
export const isFollowed = (all: readonly Saved[], s: Pick<Saved, "requestId" | "place" | "agentId">): boolean => all.some((x) => x.last === s.requestId && x.place === s.place && x.agentId === s.agentId);

/** One agent's history must be a single chain. A missing prefix is normal after cleanup. */
export function latestRequest(history: Saved[]): string | null {
  const byId = new Map(history.map(s => [s.requestId, s]));
  const previous = new Set(history.map(s => s.last));
  const ends = history.filter(s => !previous.has(s.requestId));
  if (!history.length) return "";
  if (ends.length !== 1) return null;
  const id = ends[0]!.requestId;
  for (let s = byId.get(id); s; s = byId.get(s.last)) byId.delete(s.requestId);
  return byId.size ? null : id;
}

export interface Answer {
  version: 1; requestId: string | null; revision: number; mission: string; part: string; from: string; to: string; state: State; reason: { code: string; message: string };
  canRetry: boolean; canUndo: false; since: string; stale: boolean;
}
export function answerOf(s: Saved, now: number): Answer {
  return { version: 1, requestId: s.requestId, revision: s.revision, mission: s.mission, part: s.part, from: s.from, to: s.to, state: s.state, reason: { code: s.code, message: sayOf(s.state, s.code, s.from, s.to, s.part) },
    canRetry: s.state === "refused" || (isOpen(s) && !holds(s, now)), canUndo: false, since: s.since, stale: isSpent(s, now) || (isOpen(s) && age(s.looked, now) >= STALE_MS) };
}
/** An answer with no request behind it: refused before one was saved, or asked for by an id that has no file. open: the request that stands in the way, or whose file does not read. */
export function bare(x: { mission: string; part?: string; from?: string; to?: string; state: "refused" | "unknown"; code: string; message?: string; open?: string }, now: number): Answer {
  return { version: 1, requestId: x.open ?? null, revision: 0, mission: x.mission, part: x.part ?? "", from: x.from ?? "", to: x.to ?? "", state: x.state, reason: { code: x.code, message: x.message ?? sayOf(x.state, x.code, x.from ?? "", x.to ?? "", x.part ?? "") },
    canRetry: x.open === undefined, canUndo: false, since: new Date(now).toISOString(), stale: false };
}
