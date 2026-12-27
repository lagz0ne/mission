// How full the context of an agent is, by the agent as Paseo lists it: the same number for every account, also one whose
// transcripts are in a folder of its own, and for Codex. mission board and mission status, in both cores, read it here.

/** Paseo's own number (contextWindowUsedTokens) of each of these agents that has one, by its id. No other count stands in for it, and
 *  nothing is asked of a daemon: an agent without it is read from its transcript. */
export const listedContexts = (agents: readonly { id: string; contextTokens?: number }[]): Map<string, number> =>
  new Map(agents.flatMap((a) => (a.contextTokens === undefined ? [] : [[a.id, a.contextTokens] as const])));
