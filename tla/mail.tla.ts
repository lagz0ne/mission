// Notes to a lead, from the send to the lead (src/mission/mail.ts, on the steps of one look of server/mediator.ts, of
// its mailForTurn and of a --now note or the reporter's word in src/mission/lead-cmds.ts cmdSend). With mediator on
// (quiet-mail) a look sends nothing new: the held notes go with the lead's next turn (the prompt hook) or beside a --now note
// or the reporter's word (the human's steer at a shell carries none: it joins a running turn). With it off (the
// kill switch) a look sends them, and may crash at any write or send.
// Bounds: 2 notes, one change of lead (with a time of no lead between; the old lead stays on its daemon's list until it is
// archived, or for good), a crash after any effect of a look (2 notes make 5 at most), the mode on or off at each look,
// turns of the lead, one word of the human (through the reporter).
// The prompt hook, the send beside a --now note or the reporter's word and the kill switch's flush take the held notes under one mail lock
// of the ledger (server/mediator.ts mailLock), so each take is one step here; the first delivered line of a take names all
// it carried, so a crash between its lines gives no note again.
// Leaves out: a lead or a note that changes in the middle of a look, fyi notes (held as plain ones), hosts out of reach,
// a turn hook that dies between giving its block and writing its delivered lines (the lead gets those notes again: at
// least once), and a receipt Paseo keeps pending: the mediator voids that delivery after a minute, so the lead may get its
// notes twice (server/mediator.ts says so). Paseo takes a message id once per agent, as server/mediator.ts says of Paseo 0.21.
import { type Batch, mailOf, type MailState, type Note, planMail } from "../src/mission/mail.ts";
import type { Line } from "../src/mission/types.ts";
import { wired } from "./op.ts";

const stateOf = wired<readonly Line[], MailState>(mailOf);
const plan = wired<{ state: MailState; mode: string }, { resend: Batch[]; members: Note[] }>(planMail);

let lines: Line[] = [];
let lead: "one" | "" | "two" = "one";
/** The first lead is on its daemon's list: a delivery written for it still goes to it, though another agent leads now. */
let oneListed = true;
/** What Paseo took: the agent, the message id and its notes. */
let taken: { agent: string; id: string; members: string[] }[] = [];
let sentAgain = false;
/** A look with the mediator on sent a new delivery. */
let wokeOn = false;

const said = (cls: string): Line[] => lines.filter((l) => l.kind === "msg" && l.cls === cls);
const msg = (id: string, cls: string): Line => ({ kind: "msg", id, t: `2026-12-22T00:00:0${lines.filter((l) => l.kind === "msg").length}Z`, from: "p/s", cls, text: "x" });
export const send = (): void => {
  const n = said("fold").length;
  if (n < 2) lines = [...lines, msg(`n${n + 1}`, "fold")];
};
/** The held notes go with a turn of the lead that starts for another reason: Paseo gives them in the turn, then each gets
 *  its delivered line (server/mediator.ts mailForTurn; a --now note or the reporter's word carries them the same way). */
const along = (id: string): void => {
  const held = stateOf(lines).pending.filter((n) => n.cls === "fold");
  if (held.length > 0) taken = [...taken, { agent: lead, id, members: held.map((n) => n.id) }];
  lines = [...lines, ...held.map((n): Line => ({ kind: "delivered", id: n.id, via: id }))];
};
/** The human's word reaches the lead through the reporter (a --now note goes the same way): at once, with the held notes. */
export const humanSpeaks = (): void => { if (lead !== "" && said("human").length === 0) { lines = [...lines, msg("w", "human")]; along("w"); lines = [...lines, { kind: "delivered", id: "w" }]; } };
/** A turn of the lead starts (its doer reported, it started, the human typed in the app): the prompt hook gives it the
 *  held notes. */
export const turnStarts = (): void => { if (lead !== "") along(`t${taken.length}`); };
export const leadGoes = (): void => { if (lead === "one") lead = ""; };
export const oneArchived = (): void => { if (lead !== "one") oneListed = false; };
export const leadStarts = (): void => { if (lead === "") lead = "two"; };

/** One look, with the mediator on or off; it dies after `effects` writes and sends (5: it ends). */
export const look = (effects: 1 | 2 | 3 | 4 | 5, mode: "on" | "off"): void => {
  let left: number = effects;
  const dead = (): boolean => effects !== 5 && left === 0;
  const write = (line: Line): void => { if (!dead()) { left -= 1; lines = [...lines, line]; } };
  const delivered = (b: Batch): void => {
    const done = lines.filter((l) => l.kind === "delivered").map((l) => l.id);
    for (const id of b.members) if (!done.includes(id)) write({ kind: "delivered", id, batch: b.id });
  };
  const deliver = (b: Batch): boolean => {
    const agent = b.agent ?? "";
    if (agent === "one" && !oneListed) { write({ kind: "void", id: b.id, agent }); return false; }
    if (dead()) return false;
    left -= 1;
    if (lines.some((l) => l.kind === "delivered" && l.batch === b.id)) sentAgain = true;
    if (!taken.some((x) => x.agent === agent && x.id === b.id)) taken = [...taken, { agent, id: b.id, members: b.members }];
    delivered(b);
    return true;
  };

  for (const b of stateOf(lines).finish) delivered(b);
  const { resend, members } = plan({ state: stateOf(lines), mode });
  for (const b of resend) if (!deliver(b)) return;
  if (members.length === 0 || lead === "" || dead()) return;
  if (mode === "on") wokeOn = true;
  const b: Batch = { id: `b${lines.filter((l) => l.kind === "batch").length + 1}`, to: "p/m", members: members.map((x) => x.id), text: "x", agent: lead, daemon: "home" };
  write({ kind: "batch", ...b });
  deliver(b);
};

const notes = (): string[] => said("fold").map((l) => String(l.id));

/** Rule: a note is never lost: it waits, is in a delivery, or Paseo took it. */
export const noNoteLost = (): boolean => {
  const { pending, open, finish } = stateOf(lines);
  return notes().every((id) => pending.some((x) => x.id === id) || [...open, ...finish].some((b) => b.members.includes(id)) || taken.some((x) => x.members.includes(id)));
};

/** Rule: one lead gets a note at most once, whatever crashes: in one delivery, and once in it. */
export const onceForOneLead = (): boolean => notes().every((id) => ["one", "two"].every((agent) => taken.filter((x) => x.agent === agent).flatMap((x) => x.members).filter((x) => x === id).length <= 1));

/** Rule: a delivery the ledger says was taken is never sent again. */
export const takenNotSentAgain = (): boolean => !sentAgain;

/** Rule: with the mediator on, a look makes no new delivery: a held note never starts a turn and never breaks into one. */
export const quietWhenOn = (): boolean => !wokeOn;
