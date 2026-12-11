import { data, remoteData, rpc } from "@tinkered/core";
import { z } from "zod/mini";

/** The states of a leg on the road, in the ledger's words. */
export const legStates = ["done", "now", "next", "ask", "cut"] as const;
export const legState = z.enum(legStates);

export type LegState = z.infer<typeof legState>;

/** One leg: its name, its state, its text, and when it got that state. */
export const leg = z.object({
  leg: z.string(),
  state: legState,
  text: z.string(),
  since: z.string(),
});

export type Leg = z.infer<typeof leg>;

/**
 * The leg that matters on a mission's row and its line: the ask (and how many more wait), else the
 * now leg and what its lead wrote last on it, else the last leg.
 */
export const focus = z.object({ leg: z.string(), text: z.string(), more: z.number() });

/** One mission of a project: its road, the state its row shows, its last ledger time, its focus. */
export const mission = z.object({
  project: z.string(),
  slug: z.string(),
  legs: z.array(leg),
  state: legState,
  last: z.string(),
  focus,
});

export type Mission = z.infer<typeof mission>;

/** What waits on the human: a leg in state ask. */
export const ask = z.object({
  project: z.string(),
  slug: z.string(),
  leg: z.string(),
  text: z.string(),
  since: z.string(),
});

export type Ask = z.infer<typeof ask>;

export const project = z.object({ name: z.string(), missions: z.array(mission) });

export type Project = z.infer<typeof project>;

export const board = z.object({ projects: z.array(project), asks: z.array(ask) });

export type Board = z.infer<typeof board>;

/** Every mission, by its project and slug. The server writes it as a ledger changes; a tab reads it live. */
export const missions = data({
  label: "board.missions",
  mode: "keyed",
  parse: mission,
  key: (one: Mission) => ({ project: one.project, slug: one.slug }),
});

/** The live board: `missions`, served to each tab that reads it. */
export const boardLive = remoteData({ missions });

/** A note on a leg: when, and what. */
export const note = z.object({ at: z.string(), text: z.string() });

/** A stream on a leg: open or closed, its last line, its check and the check's last result. */
export const stream = z.object({
  stream: z.string(),
  open: z.boolean(),
  at: z.string(),
  last: z.string(),
  check: z.string(),
  proof: z.string(),
  result: z.string(),
  resultAt: z.string(),
});

/** A leg in full: its goal (its first text), its last word, its notes (newest first), its streams. */
export const legDetail = z.object({
  leg: z.string(),
  state: legState,
  goal: z.string(),
  text: z.string(),
  since: z.string(),
  notes: z.array(note),
  streams: z.array(stream),
});

export type LegDetail = z.infer<typeof legDetail>;

/** One mission in full, as `mission leg show` reads each of its legs; `missing` for no such ledger. */
export const detail = z.union([
  z.object({
    kind: z.literal("found"),
    project: z.string(),
    slug: z.string(),
    legs: z.array(legDetail),
  }),
  z.object({ kind: z.literal("missing") }),
]);

export type Detail = z.infer<typeof detail>;

/** What an answer comes to: kept on the leg, or refused (no such leg on the road, or a cut one). */
export const answered = z.union([
  z.object({ kind: z.literal("noted") }),
  z.object({ kind: z.literal("refused"), why: z.string() }),
]);

/** An answer is a note: `mission note` keeps at most 1000 signs, and "human: " takes 7 of them. */
export const answerMax = 993;

/** The board's calls: the whole board, one mission in full, and the human's answer to an ask. */
export const boardApi = rpc({
  "board.read": { input: z.object({}), output: board },
  "mission.read": {
    input: z.object({ project: z.string(), slug: z.string() }),
    output: detail,
  },
  "ask.answer": {
    input: z.object({
      project: z.string(),
      slug: z.string(),
      leg: z.string(),
      text: z.string().check(z.trim(), z.minLength(1), z.maxLength(answerMax)),
    }),
    output: answered,
  },
});
