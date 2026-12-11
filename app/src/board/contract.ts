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

/** The board's one call: the page asks, the server reads the ledgers. */
export const boardApi = rpc({
  "board.read": { input: z.object({}), output: board },
});
