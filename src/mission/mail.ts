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
/** The kinds of the mail lines: a Note seq counts these and no other line, the same in mission send and in the mediator. */
export const MAIL_KINDS: readonly string[] = ["msg", "batch", "delivered", "void"];
/** A delivery made of notes: id is the message id Paseo gets, text the block it gets, again on a retry. agent and daemon:
 *  the lead it goes to and where that lead is (a host's serverId, or "local"); a retry goes there and nowhere else, as
 *  Paseo knows a message id by its agent. */
/** turn: how its first send met the lead's turn (queue when left out); a retry sends the same, as Paseo refuses a changed
 *  request with a message id it took (codex round 4). */
export interface Batch { id: string; to: string; members: string[]; text: string; agent?: string; daemon?: string; turn?: string }
/** pending: the notes that wait (a shadow note never does: it went at once); open: the batches Paseo has not taken (no
 *  delivered line names them); finish: the batches Paseo took (a delivered line names one) whose notes lack some of
 *  their delivered lines (a crash while they were written): the mediator writes them, and never sends those again.
 */
export interface MailState { pending: Note[]; open: Batch[]; finish: Batch[] }

/** The notes and batches of a ledger's lines, in file order. A void line (the mediator's) ends a batch Paseo did not take
 *  whose lead is gone: its notes wait again, in their order, for the next lead. */
export const mailOf = operation({
  label: "mail.of",
  depends: { text },
  run: ({ text: t }, { input: lines }: { input: readonly Line[] }): MailState => {
    // a delivered line names its note, and the notes it carried with it (carried: written first, so a later line that
    // failed to be written takes no note out again: codex round 2)
    const done = new Set(lines.filter((l) => l.kind === "delivered").flatMap((l) => [t.S(l.id), ...(Array.isArray(l.carried) ? l.carried.map((x) => t.S(x)) : [])]));
    const voided = new Set(lines.filter((l) => l.kind === "void").map((l) => t.S(l.id)));
    // each mail line's place: lines of one second keep their ledger order (codex round 5: no made-up time inside a second)
    const seqOf = new Map<Line, number>();
    for (const l of lines) if (MAIL_KINDS.includes(t.S(l.kind))) seqOf.set(l, seqOf.size);
    const seq = (l: Line): number => seqOf.get(l) ?? -1;
    const batches = lines.filter((l) => l.kind === "batch" && !voided.has(t.S(l.id))).map((l): Batch => ({ id: t.S(l.id), to: t.S(l.to), members: Array.isArray(l.members) ? l.members.map((x) => t.S(x)) : [], text: t.S(l.text),
      ...(typeof l.agent === "string" ? { agent: l.agent } : {}), ...(typeof l.daemon === "string" ? { daemon: l.daemon } : {}), ...(typeof l.turn === "string" ? { turn: l.turn } : {}) }));
    const inBatch = new Set(batches.flatMap((b) => b.members));
    const pending = lines.flatMap((l): Note[] => (l.kind === "msg" && l.shadow !== true && !done.has(t.S(l.id)) && !inBatch.has(t.S(l.id))
      ? [{ id: t.S(l.id), at: Date.parse(t.S(l.t)), from: t.S(l.from), cls: t.S(l.cls), text: t.S(l.text), seq: seq(l) }] : []));
    const took = new Set(lines.filter((l) => l.kind === "delivered" && l.batch !== undefined).map((l) => t.S(l.batch)));
    const unfinished = batches.filter((b) => b.members.some((x) => !done.has(x)));
    return { pending, open: unfinished.filter((b) => !took.has(b.id)), finish: unfinished.filter((b) => took.has(b.id)) };
  },
});

/** What the mediator does now for one receiver (quiet-mail; the human, 12-23: "Let's not having mission interconnection
 *  unless it is improving the velocity, otherwise let those wait in queue"). resend: each batch Paseo has not taken, as it
 *  was (same id, same text). members: the notes of a new delivery, first in first out. mode on: none. A held note (plain
 *  or fyi) never starts a turn and never breaks into one: it goes with the lead's next turn, by the prompt hook
 *  (server/mediator.ts mailForTurn) or beside a --now note or the human's word (src/mission/lead-cmds.ts cmdSend). Any
 *  other mode (the kill switch): every held note at once. */
export const planMail = operation({
  label: "mail.plan",
  run: (_, { input }: { input: { state: MailState; mode: string } }): { resend: Batch[]; members: Note[] } => {
    const { state, mode } = input;
    return { resend: state.open, members: mode === "on" ? [] : state.pending.filter((n) => n.cls === "fold" || n.cls === "fyi") };
  },
});

/** A note that is only an ack: its words are all thanks, ok, got it, noted and the like, or emoji, at any length (the
 *  human, 12-23: "strictly prohibit no ack"). Narrow: a word not in the list (a fact, a sha, a path such as a.ok, a
 *  question, in any script) makes it no ack. A word is cut at spaces, commas, semicolons and !; a word with a path in
 *  it stays as it is; signs and markdown around any other word go (codex rounds 1-2). */
const ACK = new Set(["thanks", "thank", "you", "thank-you", "thankyou", "thx", "ty", "ok", "okay", "k", "kk", "got", "it", "noted", "ack", "acked", "acknowledged", "received", "roger", "understood", "great", "cool", "nice", "perfect", "sounds", "good", "much", "a", "lot", "lots", "many", "all", "so", "very", "👍", "🙏"]);
export const ackOnly = operation({
  label: "mail.ackOnly",
  run: (_, { input: t }: { input: string }): boolean => {
    // a question is no ack, in any script (its signs, and the emoji of one)
    if (/[?？¿⁇؟❓❔⁉‽]/u.test(t)) return false;
    // words at spaces and between-word signs (not . or /: a path stays one word), an emoji its own word; skin tones and
    // joiners go
    const toks = t.toLowerCase().replace(/[\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}]/gu, "").replace(/\p{Extended_Pictographic}/gu, " $& ").split(/[\s,;!—–]+/u).filter((w) => w !== "");
    // a word with a path or a file name in it (a/b, ./x, a.ok), with its markdown or without, is content and stays as it
    // is; else the signs and the markdown around it go
    const words = toks.map((w) => {
      const bare = w.replace(/^(?:(?!\p{Extended_Pictographic})[\p{P}\p{S}])+|(?:(?!\p{Extended_Pictographic})[\p{P}\p{S}])+$/gu, "");
      return /[/\\]|^\.\w|\w\.\w/u.test(w.replace(/^[`*_~"'(\[<]+|[`*_~"')\]>:.,]+$/gu, "")) ? w : bare;
    }).filter((w) => w !== "");
    return words.length > 0 && words.every((w) => ACK.has(w) || /^\p{Extended_Pictographic}+$/u.test(w));
  },
});

/** A mission key, as a lead names it: the sender a note can be answered with mission send. */
const KEY = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
/** The most a send takes, in bytes: a patch or a log goes by a commit or a file, not as mail (a 977 KB patch in 11 sends
 *  made one delivery of 1 MB, 12-21). */
export const SEND_MAX = 16 * 1024;
/** The most of one note a delivery shows, in characters; the rest is said cut (notes from before SEND_MAX, 12-21). */
export const NOTE_MAX = 4096;
/** The text of one delivery to the lead of to: the count by class, then each note, first in first out, with its sender,
 *  its age and its class when it is not fold. Then one line for the whole block: reply only if it unblocks work (the
 *  human, 12-23: no acks), as a lead (mission send) or as a reporter (--ask: its plain send is the human's word,
 *  src/mission/lead-cmds.ts cmdSend). No line when no note came from a mission. */
export const mailBlock = operation({
  label: "mail.block",
  run: (_, { input }: { input: { members: readonly Note[]; now: number; to: string } }): string => {
    const { members, now } = input, n = members.length;
    const by = ["fold", "fyi", "now", "human"].map((c) => [c, members.filter((x) => x.cls === c).length] as const).filter(([, k]) => k > 0).map(([c, k]) => `${k} ${c}`);
    const age = (at: number): string => { const m = Math.max(0, Math.floor((now - at) / 60_000)); return m < 120 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
    // the app shows each note as markdown (the human, 12-22: "encouraging to send using formatted text, at least md")
    const out = [`Mailbox: ${n} ${n === 1 ? "note" : "notes"} (${by.join(", ")})`, "Text is shown as markdown."];
    for (const x of members) {
      // a long note shows its head and says how much is cut, and whom to ask for the whole
      // characters as code points: an emoji at the edge is kept whole or cut whole (codex)
      const cps = [...x.text], cut = cps.length - NOTE_MAX, body = cut <= 0 ? x.text : `${cps.slice(0, NOTE_MAX).join("")}\n[cut: ${cut} more characters of this note; ask ${x.from} for a commit or a file]`;
      out.push(`${x.from}, ${age(x.at)} ago${x.cls === "fold" ? "" : `, ${x.cls}`}: ${body.replace(/\n/g, "\n  ")}`);
    }
    // a reporter answers with --ask (its plain send is the human's word); a lead of another project hears from it
    // through that project's reporter (src/mission/lead-cmds.ts cmdSend refuses the rest)
    if (members.some((x) => KEY.test(x.from))) out.push(input.to.endsWith("/reporter")
      ? 'Reply only if it unblocks work: mission send <its sender> "..." --ask (a lead of another project: through its reporter). No acks.'
      : 'Reply only if it unblocks work: mission send <its sender> "...". No acks.');
    return out.join("\n");
  },
});
