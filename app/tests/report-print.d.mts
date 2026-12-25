// The types of report-print.mjs. It is plain JavaScript because it loads the whole `mission` command, which is checked
// with the root's types, not the app's.

/** One line of a made-up ledger: how many minutes ago, its kind, and the rest as the ledger holds it. */
export type Written = Record<string, unknown> & { kind: string; min: number };

/** One agent of the made-up Paseo: its mission, its role, how it is, and its context in thousands of tokens. */
export type Agent = { id: string; key: string; role: "lead" | "doer"; status: string; k: number };

export type World = {
  /** each mission's ledger, by its key */
  ledgers: Record<string, Written[]>;
  agents?: Agent[];
  /** names.json, and .account-waits.json */
  names?: Record<string, { key: string; show: boolean }>;
  waits?: Record<string, number | string>;
  /** each mission's agents, as Mission keeps them beside its ledger: `.<slug>.crew`, `.<slug>.reviewer` and
   *  `.<slug>.strays`; a reviewer that is no list is a file that does not read */
  crews?: Record<string, { places: object[]; reviewer?: object[] | string; seen: object }>;
  /** the decision cards, `<project>/<slug>.<leg>`: how many minutes ago each was written */
  cards?: Record<string, number>;
};

/** Runs `mission <argv>` over a made-up world, and gives what it printed. */
export function printed(world: World, ...argv: string[]): Promise<string>;
