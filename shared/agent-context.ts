// How full the context of an agent is, by the agent as Paseo lists it: the same number for every account, also one whose
// transcripts are in a folder of its own, and for Codex. mission board, mission status and the idle compaction read it here.
import { providerFamily } from "./provider-mode.ts";

interface Listed { id: string; provider?: string; contextTokens?: number; inputTokens?: number }
interface Bases {
  providerBases?(): Promise<Record<string, string>>;
  agentProviderBases?(id: string): Promise<Record<string, string>>;
}

/** The tokens in its context: Paseo's own number; for Codex its input tokens when Paseo gives no context size; null when
 *  Paseo says none. Claude's input tokens are a sum over the turn, never a context size. */
export const listedTokens = (a: Listed, bases: Record<string, string> = {}): number | null =>
  a.contextTokens ?? (providerFamily(a.provider ?? "", bases) === "codex" ? a.inputTokens ?? null : null);

/** The number of each of these agents that has one, by its id. The daemon's config is asked only for an agent with input
 *  tokens alone on an account whose name does not say what it runs; no answer: no number for it. */
export async function listedContexts(port: Bases, agents: readonly Listed[]): Promise<Map<string, number>> {
  const out = new Map<string, number>(), unsure: Listed[] = [];
  const put = (a: Listed, bases?: Record<string, string>): void => { const n = listedTokens(a, bases); if (n !== null) out.set(a.id, n); };
  for (const a of agents) {
    put(a);
    if (!out.has(a.id) && a.inputTokens !== undefined && a.provider && providerFamily(a.provider) === null) unsure.push(a);
  }
  if (unsure.length === 0) return out;
  const home = await port.providerBases?.().catch(() => ({})) ?? {};
  await Promise.all(unsure.map(async (a) => {
    // an account that only the config of a host names: ask the daemon that has the agent
    const known = providerFamily(a.provider ?? "", home) !== null;
    put(a, known ? home : await port.agentProviderBases?.(a.id).catch(() => ({})) ?? home);
  }));
  return out;
}
