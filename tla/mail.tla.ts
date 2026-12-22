// Notes to a lead, from the send to the lead, with a crash of the mediator at any write or send (src/mission/mail.ts, on
// the steps of one look of server/mediator.ts).
// Bounds: 2 notes, one change of lead (with a time of no lead between), a crash after any of the first 6 effects of a look.
// Leaves out: the window (every lead is idle and quiet), a lead that changes in the middle of a look, fyi notes, hosts out
// of reach. Paseo takes a message id once per agent, as server/mediator.ts says of Paseo 0.21.
import { type Batch, mailOf, type MailState, type Note, planMail } from "../src/mission/mail.ts";
import type { Line } from "../src/mission/types.ts";
import { wired } from "./op.ts";

const stateOf = wired<readonly Line[], MailState>(mailOf);
const plan = wired<{ state: MailState; now: number; windowMs: number; mode: string; idle?: boolean }, { resend: Batch[]; members: Note[] }>(planMail);
const LATER = 1_900_000_000_000;

let lines: Line[] = [];
let lead: "one" | "" | "two" = "one";
/** What Paseo took: the agent, the message id and its notes. */
let taken: { agent: string; id: string; members: string[] }[] = [];
let sentAgain = false;

export const send = (): void => {
  const n = lines.filter((l) => l.kind === "msg").length;
  if (n < 2) lines = [...lines, { kind: "msg", id: `n${n + 1}`, t: `2026-12-22T00:00:0${n}Z`, from: "p/s", cls: "fold", text: "x" }];
};
export const leadGoes = (): void => { if (lead === "one") lead = ""; };
export const leadStarts = (): void => { if (lead === "") lead = "two"; };

/** One look; it dies after `effects` writes and sends (7: it ends). */
export const look = (effects: 1 | 2 | 3 | 4 | 5 | 6 | 7): void => {
  let left: number = effects;
  const dead = (): boolean => effects !== 7 && left === 0;
  const write = (line: Line): void => { if (!dead()) { left -= 1; lines = [...lines, line]; } };
  const delivered = (b: Batch): void => {
    const done = lines.filter((l) => l.kind === "delivered").map((l) => l.id);
    for (const id of b.members) if (!done.includes(id)) write({ kind: "delivered", id, batch: b.id });
  };
  const deliver = (b: Batch): boolean => {
    const agent = b.agent ?? "";
    if (agent !== lead) { write({ kind: "void", id: b.id, agent }); return false; }
    if (dead()) return false;
    left -= 1;
    if (lines.some((l) => l.kind === "delivered" && l.batch === b.id)) sentAgain = true;
    if (!taken.some((x) => x.agent === agent && x.id === b.id)) taken = [...taken, { agent, id: b.id, members: b.members }];
    delivered(b);
    return true;
  };

  for (const b of stateOf(lines).finish) delivered(b);
  const { resend, members } = plan({ state: stateOf(lines), now: LATER, windowMs: 900_000, mode: "on", idle: true });
  for (const b of resend) if (!deliver(b)) return;
  if (members.length === 0 || lead === "" || dead()) return;
  const b: Batch = { id: `b${lines.filter((l) => l.kind === "batch").length + 1}`, to: "p/m", members: members.map((x) => x.id), text: "x", agent: lead, daemon: "home" };
  write({ kind: "batch", ...b });
  deliver(b);
};

const notes = (): string[] => lines.filter((l) => l.kind === "msg").map((l) => String(l.id));

/** Rule: a note is never lost: it waits, is in a delivery, or Paseo took it. */
export const noNoteLost = (): boolean => {
  const { pending, open, finish } = stateOf(lines);
  return notes().every((id) => pending.some((x) => x.id === id) || [...open, ...finish].some((b) => b.members.includes(id)) || taken.some((x) => x.members.includes(id)));
};

/** Rule: one lead gets a note at most once, whatever crashes. */
export const onceForOneLead = (): boolean => notes().every((id) => ["one", "two"].every((agent) => taken.filter((x) => x.agent === agent && x.members.includes(id)).length <= 1));

/** Rule: a delivery the ledger says was taken is never sent again. */
export const takenNotSentAgain = (): boolean => !sentAgain;
