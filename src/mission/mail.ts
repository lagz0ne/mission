// The mediator's lines in a receiver's ledger (docs/missions/mission-mediator.md, Design 2-6): msg (a note to its lead),
// batch (one delivery of held notes, written before it goes) and delivered (Paseo took it). These reads are pure: mission
// send, mission inbox and the mediator in the home daemon (server/mediator.ts) share them.
import { operation } from "@tinkered/core";

import { text } from "./text.ts";
import type { Line } from "./types.ts";

/** A note that waits: no delivered line and in no batch. at: its time in ms. */
export interface Note { id: string; at: number; from: string; cls: string; text: string }
/** A delivery made of notes: id is the message id Paseo gets, text the block it gets, again on a retry. agent and daemon:
 *  the lead it goes to and where that lead is (a host's serverId, or "local"); a retry goes there and nowhere else, as
 *  Paseo knows a message id by its agent. */
export interface Batch { id: string; to: string; members: string[]; text: string; agent?: string; daemon?: string }
/** pending: the notes that wait (a shadow note never does: it went at once); open: the batches Paseo has not taken (no
 *  delivered line names them); finish: the batches Paseo took (a delivered line names one) whose notes lack some of
 *  their delivered lines (a crash while they were written): the mediator writes them, and never sends those again. */
export interface MailState { pending: Note[]; open: Batch[]; finish: Batch[] }
export interface Window { open: number; close: number }

/** The notes and batches of a ledger's lines, in file order. A void line (the mediator's) ends a batch Paseo did not take
 *  whose lead is gone: its notes wait again, in their order, for the next lead. */
export const mailOf = operation({
  label: "mail.of",
  depends: { text },
  run: ({ text: t }, { input: lines }: { input: readonly Line[] }): MailState => {
    const done = new Set(lines.filter((l) => l.kind === "delivered").map((l) => t.S(l.id)));
    const voided = new Set(lines.filter((l) => l.kind === "void").map((l) => t.S(l.id)));
    const batches = lines.filter((l) => l.kind === "batch" && !voided.has(t.S(l.id))).map((l): Batch => ({ id: t.S(l.id), to: t.S(l.to), members: Array.isArray(l.members) ? l.members.map((x) => t.S(x)) : [], text: t.S(l.text),
      ...(typeof l.agent === "string" ? { agent: l.agent } : {}), ...(typeof l.daemon === "string" ? { daemon: l.daemon } : {}) }));
    const inBatch = new Set(batches.flatMap((b) => b.members));
    const pending = lines.filter((l) => l.kind === "msg" && l.shadow !== true && !done.has(t.S(l.id)) && !inBatch.has(t.S(l.id)))
      .map((l): Note => ({ id: t.S(l.id), at: Date.parse(t.S(l.t)), from: t.S(l.from), cls: t.S(l.cls), text: t.S(l.text) }));
    const took = new Set(lines.filter((l) => l.kind === "delivered" && l.batch !== undefined).map((l) => t.S(l.batch)));
    const unfinished = batches.filter((b) => b.members.some((x) => !done.has(x)));
    return { pending, open: unfinished.filter((b) => !took.has(b.id)), finish: unfinished.filter((b) => took.has(b.id)) };
  },
});

/** The windows of the held fold notes, the oldest first: one opens at the first note not in an earlier window and closes
 *  windowMs later; a note after the close opens the next. fyi opens none. */
export const mailWindows = operation({
  label: "mail.windows",
  run: (_, { input }: { input: { notes: readonly Note[]; windowMs: number } }): Window[] => {
    const out: Window[] = [];
    for (const n of input.notes.filter((x) => x.cls === "fold").map((x) => x.at).sort((a, b) => a - b)) {
      const w = out[out.length - 1];
      if (!w || n > w.close) out.push({ open: n, close: n + input.windowMs });
    }
    return out;
  },
});

/** What the mediator does now for one receiver. resend: each batch Paseo has not taken, as it was (same id, same text).
 *  members: the notes of a new delivery, first in first out. mode on: when the first window has closed, the notes up to
 *  its close (fold and fyi); a later note waits for its own window; to an idle lead, every held note once the fold notes
 *  are quiet for MAIL_QUIET_MS. Any other mode (the kill switch): every held fold
 *  note at once; fyi notes stay. */
export const planMail = operation({
  label: "mail.plan",
  depends: { mailWindows },
  run: (d, { input }: { input: { state: MailState; now: number; windowMs: number; mode: string; idle?: boolean } }): { resend: Batch[]; members: Note[] } => {
    const { state, now, windowMs, mode } = input, held = state.pending.filter((n) => n.cls === "fold" || n.cls === "fyi");
    if (mode !== "on") return { resend: state.open, members: held.filter((n) => n.cls === "fold") };
    // an idle lead waits for no window (the human, 12-21): every held note goes once the fold notes are quiet for
    // MAIL_QUIET_MS, so a run of sends (a reply in parts) still goes as one delivery
    const folds = held.filter((n) => n.cls === "fold"), last = folds.at(-1);
    // an idle lead never falls back to the window: while a part may still come, nothing goes (codex)
    if (input.idle && last) return { resend: state.open, members: now - last.at >= MAIL_QUIET_MS ? held : [] };
    const w = d.mailWindows.run({ input: { notes: held, windowMs } })[0];
    return { resend: state.open, members: w && now >= w.close ? held.filter((n) => n.at <= w.close) : [] };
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
