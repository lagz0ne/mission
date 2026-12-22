// Notes to a lead, from the send to the lead, with a crash of the mediator at any write or send (src/mission/mail.ts, on
// the steps of one look of server/mediator.ts).
// Bounds: 2 notes, one change of lead (with a time of no lead between; the old lead stays on its daemon's list until it is
// archived, or for good), a crash after any effect of a look (2 notes make 5
// at most), a lead idle or busy, a look before or after the window closes, one word of the human.
// Leaves out: a lead or a note that changes in the middle of a look, fyi notes, hosts out of reach, how a delivery meets a
// running turn (a hold only delays it), and a receipt Paseo keeps pending: the mediator voids that delivery after a minute,
// so the lead may get its notes twice (server/mediator.ts says so). Paseo takes a message id once per agent, as server/mediator.ts says of Paseo 0.21.
import { type Batch, mailOf, type MailState, type Note, planMail } from "../src/mission/mail.ts";
import type { Line } from "../src/mission/types.ts";
import { wired } from "./op.ts";

const stateOf = wired<readonly Line[], MailState>(mailOf);
const plan = wired<{ state: MailState; now: number; windowMs: number; mode: string; idle?: boolean }, { resend: Batch[]; members: Note[]; early: boolean }>(planMail);
const WINDOW = 600_000;
/** A look a minute after the notes, and one after their window. */
const SOON = Date.parse("2026-12-22T00:01:00Z"), LATE = SOON + WINDOW;

let lines: Line[] = [];
let lead: "one" | "" | "two" = "one";
/** The first lead is on its daemon's list: a delivery written for it still goes to it, though another agent leads now. */
let oneListed = true;
/** What Paseo took: the agent, the message id and its notes. */
let taken: { agent: string; id: string; members: string[] }[] = [];
let sentAgain = false;

const said = (cls: string): Line[] => lines.filter((l) => l.kind === "msg" && l.cls === cls);
const msg = (id: string, cls: string): Line => ({ kind: "msg", id, t: `2026-12-22T00:00:0${lines.filter((l) => l.kind === "msg").length}Z`, from: "p/s", cls, text: "x" });
export const send = (): void => {
  const n = said("fold").length;
  if (n < 2) lines = [...lines, msg(`n${n + 1}`, "fold")];
};
/** The human writes to the lead: it goes at once, and closes the window it falls in. */
export const humanSpeaks = (): void => { if (lead !== "" && said("human").length === 0) lines = [...lines, msg("w", "human"), { kind: "delivered", id: "w" }]; };
export const leadGoes = (): void => { if (lead === "one") lead = ""; };
export const oneArchived = (): void => { if (lead !== "one") oneListed = false; };
export const leadStarts = (): void => { if (lead === "") lead = "two"; };

/** One look; it dies after `effects` writes and sends (5: it ends). An idle lead waits for no window, so soon is enough. */
export const look = (effects: 1 | 2 | 3 | 4 | 5, when: "soon, idle" | "soon, busy" | "late, busy"): void => {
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
  // the mediator asks if the lead is idle only when a note waits and no delivery is open
  const state = stateOf(lines), idle = when === "soon, idle" && lead !== "" && state.open.length === 0 && state.pending.length > 0;
  const { resend, members } = plan({ state, now: when === "late, busy" ? LATE : SOON, windowMs: WINDOW, mode: "on", idle });
  for (const b of resend) if (!deliver(b)) return;
  if (members.length === 0 || lead === "" || dead()) return;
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
