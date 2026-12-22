// The mediator's lines in a receiver's ledger (docs/missions/mission-mediator.md, Design 2-6): msg (a note to its lead),
// batch (one delivery of held notes, written before it goes) and delivered (Paseo took it). These reads are pure: mission
// send, mission inbox and the mediator in the home daemon (server/mediator.ts) share them.
import { operation } from "@tinkered/core";

import { text } from "./text.ts";
import type { Line } from "./types.ts";

/** A note that waits: no delivered line and in no batch. at: its time in ms (whole seconds, as the ledger has it). seq: its
 *  place among the mail lines of its ledger (msg, batch, delivered, void; the first is 0), so two lines of one second keep
 *  their order, and a line written later never moves it (codex rounds 4-5); left out: after every line (a note not yet
 *  read back). */
export interface Note { id: string; at: number; from: string; cls: string; text: string; seq?: number }
/** A word of the human: when it was written (whole seconds) and its place among the mail lines (Note seq). */
export interface Word { at: number; seq: number }
/** The kinds of the mail lines: a Note seq counts these and no other line, the same in mission send and in the mediator. */
export const MAIL_KINDS: readonly string[] = ["msg", "batch", "delivered", "void"];
/** A delivery made of notes: id is the message id Paseo gets, text the block it gets, again on a retry. agent and daemon:
 *  the lead it goes to and where that lead is (a host's serverId, or "local"); a retry goes there and nowhere else, as
 *  Paseo knows a message id by its agent. */
/** turn: how its first send met the lead's turn (queue when left out); a retry sends the same, as Paseo refuses a changed
 *  request with a message id it took (codex round 4). from: the seq of its first fold note (of its first note when it has
 *  none): a word of the human after it may have started a turn this batch must not break into (codex round 5). */
export interface Batch { id: string; to: string; members: string[]; text: string; agent?: string; daemon?: string; turn?: string; from?: number }
/** pending: the notes that wait (a shadow note never does: it went at once); open: the batches Paseo has not taken (no
 *  delivered line names them); finish: the batches Paseo took (a delivered line names one) whose notes lack some of
 *  their delivered lines (a crash while they were written): the mediator writes them, and never sends those again.
 *  urgent: when each word of the human went (ms, the oldest first): each closes the window it falls in (steer-window; the
 *  human, 12-22 02:5x: "the 10 mins can also be enforced by human to speed things up"; roles.md: "send at once" is the
 *  human's, not the mail flag --now). A word sent by a script with no terminal is no
 *  "send at once" (roles.md: the human is a real terminal). spoke: each word of the human, delivered or still on its way,
 *  by a script too: no batch breaks into the turn it may have started (codex round 4). */
export interface MailState { pending: Note[]; open: Batch[]; finish: Batch[]; urgent: Word[]; spoke: Word[] }
/** open, close: times (ms). early: a word of the human closed it before its time (steer-window). seq: the place of its first
 *  note; end: the place of the word that closed it early (a note before that word is in it). */
export interface Window { open: number; close: number; early: boolean; seq: number; end?: number }

/** The notes and batches of a ledger's lines, in file order. A void line (the mediator's) ends a batch Paseo did not take
 *  whose lead is gone: its notes wait again, in their order, for the next lead. */
export const mailOf = operation({
  label: "mail.of",
  depends: { text },
  run: ({ text: t }, { input: lines }: { input: readonly Line[] }): MailState => {
    const done = new Set(lines.filter((l) => l.kind === "delivered").map((l) => t.S(l.id)));
    const voided = new Set(lines.filter((l) => l.kind === "void").map((l) => t.S(l.id)));
    const at = (l: Line): number => Date.parse(t.S(l.t)) || 0;
    // each mail line's place: lines of one second keep their ledger order (codex round 5: no made-up time inside a second)
    const seqOf = new Map<Line, number>();
    for (const l of lines) if (MAIL_KINDS.includes(t.S(l.kind))) seqOf.set(l, seqOf.size);
    const seq = (l: Line): number => seqOf.get(l) ?? -1;
    const msgs = new Map(lines.filter((l) => l.kind === "msg").map((l) => [t.S(l.id), l] as const));
    const fromOf = (ids: readonly string[]): number | undefined => {
      const ms = ids.flatMap((x) => { const l = msgs.get(x); return l ? [l] : []; }), f = ms.filter((l) => l.cls === "fold");
      const s = (f.length > 0 ? f : ms).map(seq);
      return s.length > 0 ? Math.min(...s) : undefined;
    };
    const batches = lines.filter((l) => l.kind === "batch" && !voided.has(t.S(l.id))).map((l): Batch => ({ id: t.S(l.id), to: t.S(l.to), members: Array.isArray(l.members) ? l.members.map((x) => t.S(x)) : [], text: t.S(l.text),
      ...(typeof l.agent === "string" ? { agent: l.agent } : {}), ...(typeof l.daemon === "string" ? { daemon: l.daemon } : {}), ...(typeof l.turn === "string" ? { turn: l.turn } : {}) })).map((b): Batch => { const f = fromOf(b.members); return f === undefined ? b : { ...b, from: f }; });
    const inBatch = new Set(batches.flatMap((b) => b.members));
    const pending = lines.flatMap((l): Note[] => (l.kind === "msg" && l.shadow !== true && !done.has(t.S(l.id)) && !inBatch.has(t.S(l.id))
      ? [{ id: t.S(l.id), at: Date.parse(t.S(l.t)), from: t.S(l.from), cls: t.S(l.cls), text: t.S(l.text), seq: seq(l) }] : []));
    const took = new Set(lines.filter((l) => l.kind === "delivered" && l.batch !== undefined).map((l) => t.S(l.batch)));
    const unfinished = batches.filter((b) => b.members.some((x) => !done.has(x)));
    // a word that did not go (its send failed: no delivered line) started no turn, so it closes nothing (codex)
    // only the human's word: "send at once" is the human's (roles.md level 3); a lead's --now note goes at once itself and
    // leaves the window as it is
    const words = lines.filter((l) => l.kind === "msg" && l.shadow !== true && l.cls === "human");
    const word = (l: Line): Word => ({ at: at(l), seq: seq(l) });
    const urgent = words.filter((l) => done.has(t.S(l.id)) && l.notty !== true).map(word);
    return { pending, open: unfinished.filter((b) => !took.has(b.id)), finish: unfinished.filter((b) => took.has(b.id)), urgent, spoke: words.map(word) };
  },
});

/** The windows of the held fold notes, the oldest first: one opens at the first note not in an earlier window and closes
 *  windowMs later, or at the first word of the human (urgent) after it opens (early); a note after the close opens the
 *  next, and after an early close, one after the word in the ledger, in its same second too. fyi opens none. */
export const mailWindows = operation({
  label: "mail.windows",
  run: (_, { input }: { input: { notes: readonly Note[]; windowMs: number; urgent?: readonly Word[] } }): Window[] => {
    const out: Window[] = [], us = input.urgent ?? [];
    // by its place (seq): a word and a note of one second keep their ledger order; a timed close counts whole seconds
    for (const n of input.notes.filter((x) => x.cls === "fold").map((x) => ({ at: x.at, seq: x.seq ?? Infinity })).sort((a, b) => a.seq - b.seq)) {
      const w = out[out.length - 1];
      if (w && (w.end !== undefined ? n.seq < w.end : n.at <= w.close)) continue;
      const u = us.find((x) => x.seq > n.seq && x.at < n.at + input.windowMs);
      out.push(u ? { open: n.at, close: u.at, early: true, seq: n.seq, end: u.seq } : { open: n.at, close: n.at + input.windowMs, early: false, seq: n.seq });
    }
    return out;
  },
});

/** What the mediator does now for one receiver. resend: each batch Paseo has not taken, as it was (same id, same text).
 *  members: the notes of a new delivery, first in first out. mode on: when the first window has closed, the notes up to
 *  its close (fold and fyi); a later note waits for its own window; to an idle lead, every held note once the fold notes
 *  are quiet for MAIL_QUIET_MS. Any other mode (the kill switch): every held fold
 *  note at once; fyi notes stay. A word of the human inside the first window closes it then (a lead's --now does not). early:
 *  the human spoke since the window opened, so the mediator queues that delivery behind the turn the word started
 *  instead of breaking into it. */
export const planMail = operation({
  label: "mail.plan",
  depends: { mailWindows },
  run: (d, { input }: { input: { state: MailState; now: number; windowMs: number; mode: string; idle?: boolean } }): { resend: Batch[]; members: Note[]; early: boolean } => {
    const { state, now, windowMs, mode } = input, held = state.pending.filter((n) => n.cls === "fold" || n.cls === "fyi");
    if (mode !== "on") return { resend: state.open, members: held.filter((n) => n.cls === "fold"), early: false };
    // an idle lead waits for no window (the human, 12-21): every held note goes once the fold notes are quiet for
    // MAIL_QUIET_MS, so a run of sends (a reply in parts) still goes as one delivery
    const folds = held.filter((n) => n.cls === "fold"), last = folds.at(-1);
    // an idle lead never falls back to the window: while a part may still come, nothing goes (codex)
    if (input.idle && last) return { resend: state.open, members: now - last.at >= MAIL_QUIET_MS ? held : [], early: false };
    // a word of the human inside the window closes it then (mailWindows); a note in the same second as that word may
    // have come after it, so it waits for its own window (a ledger time has whole seconds)
    const w = d.mailWindows.run({ input: { notes: held, windowMs, urgent: state.urgent } })[0];
    if (!w || now < w.close) return { resend: state.open, members: [], early: false };
    // early: the human spoke since this window opened (before its close, or after it and before this look): the
    // delivery waits behind the turn that word started, never breaks into it
    // (a word still on its way, or a script's, counts here too: it may have started a turn; codex round 4)
    const early = state.spoke.some((u) => u.seq > w.seq);
    return { resend: state.open, members: held.filter((n) => (w.end !== undefined ? (n.seq ?? Infinity) < w.end : n.at <= w.close)), early };
  },
});

/** How long the fold notes to an idle lead are quiet before they go: a run of sends close together is one delivery. */
export const MAIL_QUIET_MS = 20_000;

/** A mission key, as a lead names it: the sender a note can be answered with mission send. */
const KEY = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
/** The most a send takes, in bytes: a patch or a log goes by a commit or a file, not as mail (a 977 KB patch in 11 sends
 *  made one delivery of 1 MB, 12-21). */
export const SEND_MAX = 16 * 1024;
/** The most of one note a delivery shows, in characters; the rest is said cut (notes from before SEND_MAX, 12-21). */
export const NOTE_MAX = 4096;
/** The text of one delivery to the lead of to: the count by class, then each note, first in first out, with its sender,
 *  its age, its class when it is not fold, and for a lead the line to answer with. A reporter answers with --ask: its
 *  plain send is the human's word (src/mission/lead-cmds.ts cmdSend), its own reply is not. */
export const mailBlock = operation({
  label: "mail.block",
  run: (_, { input }: { input: { members: readonly Note[]; now: number; to: string } }): string => {
    const { members, now } = input, n = members.length, toP = input.to.split("/")[0] ?? "";
    // a reporter answers with --ask (its plain send is the human's word), and to its own project or to a reporter: a
    // lead of another project hears from it through that project's reporter (src/mission/lead-cmds.ts cmdSend refuses
    // the rest)
    const answer = (from: string): string => {
      if (!input.to.endsWith("/reporter")) return `mission send ${from} "..."`;
      const [fp = "", fs = ""] = from.split("/");
      return fp === toP || fs === "reporter" ? `mission send ${from} "..." --ask` : `mission send ${fp}/reporter "..." --ask`;
    };
    const by = ["fold", "fyi", "now", "human"].map((c) => [c, members.filter((x) => x.cls === c).length] as const).filter(([, k]) => k > 0).map(([c, k]) => `${k} ${c}`);
    const age = (at: number): string => { const m = Math.max(0, Math.floor((now - at) / 60_000)); return m < 120 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
    // the app shows each note as markdown (the human, 12-22: "encouraging to send using formatted text, at least md")
    const out = [`Mailbox: ${n} ${n === 1 ? "note" : "notes"} (${by.join(", ")})`, "Text is shown as markdown."];
    for (const x of members) {
      // a long note shows its head and says how much is cut, and whom to ask for the whole
      // characters as code points: an emoji at the edge is kept whole or cut whole (codex)
      const cps = [...x.text], cut = cps.length - NOTE_MAX, body = cut <= 0 ? x.text : `${cps.slice(0, NOTE_MAX).join("")}\n[cut: ${cut} more characters of this note; ask ${x.from} for a commit or a file]`;
      out.push(`${x.from}, ${age(x.at)} ago${x.cls === "fold" ? "" : `, ${x.cls}`}: ${body.replace(/\n/g, "\n  ")}`);
      if (KEY.test(x.from)) out.push(`  answer: ${answer(x.from)}`);
    }
    return out.join("\n");
  },
});
