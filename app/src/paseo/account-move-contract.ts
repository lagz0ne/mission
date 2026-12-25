import { z } from "zod/mini";

// Accounts > Move work here (docs/research/horrible-account/ux.md 5.2): leads and chats move onto one account, on one
// server at a time. Paseo switches an agent's provider only inside its own daemon, so work never changes server.

const id = z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/));
const server = z.string().check(z.minLength(1));

/** The work that could move onto one account (its profile `to`) on one server. */
export const workAsk = z.object({ server, to: id });

/** Move these agents (their ids on that server) onto the account's profile `to` there. */
export const moveAsk = z.object({
  server,
  to: id,
  agents: z.array(z.string().check(z.minLength(1))).check(z.minLength(1), z.maxLength(200)),
});

export type WorkAsk = z.infer<typeof workAsk>;
export type MoveAsk = z.infer<typeof moveAsk>;

/** One lead or chat of the same harness on that server: the profile it is on now, and whether a turn runs. */
export type Work = {
  id: string;
  name: string;
  lead: boolean;
  /** the profile it is on now; equal to `to` once it moved */
  on: string;
  onName: string;
  /** a turn runs now: a move waits for its turn to end */
  running: boolean;
  /** what it or a chat it started does now: works (a turn, a background job), asks (an open question), or neither */
  state: "works" | "asks" | "rest" | "closed";
  /** when it or a chat it started was last used; "" when Paseo does not say */
  at: string;
  /** the missions ("<project>/<slug>") it is the lead or the doer of now, or a chat it started is */
  missions: { role: "lead" | "doer" | "started"; key: string }[];
  /** the chats it started, by id, and theirs: Paseo archives them with it */
  under: string[];
  /** a chat Mission keeps only to look at the account's room */
  heartbeat: boolean;
};

/** The work a move may pick, or why none: the account is not on that server, or the server did not answer. */
export type WorkRead =
  | { kind: "read"; server: string; to: string; work: Work[] }
  | { kind: "refused"; why: string }
  | { kind: "failed"; error: string };

/**
 * One agent's move: moved (read back on the new profile), queued (it waits for its turn to end; read the work again to
 * see it move), or failed (why).
 */
export type MoveLine = {
  id: string;
  name: string;
  state: "moved" | "queued" | "failed";
  why: string;
};

/** Each agent's line, or why nothing moved: refused (busy, the account is not there), or failed (the server). */
export type AccountMoved =
  | { kind: "moved"; lines: MoveLine[] }
  | { kind: "refused"; why: string }
  | { kind: "failed"; error: string };
