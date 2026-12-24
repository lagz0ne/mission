// How work moves between accounts when one runs out ("rotationStrategy" in the config, beside "rotation"): one word for
// the leads, their doers and the Project chat. A field that is not there, or that this program does not know, keeps what
// the rotation did before the word existed.
export type Fallback = "configured" | "same-family-first" | "same-family-only";
export type Running = "after-turn" | "interrupt";
export type Recover = "stay";
/** fallback: which account comes next. configured: the most room in rotation.accounts, then rotation.fallback in order;
 *  same-family-first: an account of the same harness (Claude or Codex) first, in both lists, then as configured;
 *  same-family-only: such an account, or it waits.
 *  running: a turn that runs on an account that is out ends first (after-turn), or is stopped and goes on elsewhere.
 *  recover: stay: work that moved stays where it is when its first account is back. */
export interface RotationStrategy { fallback?: Fallback; running?: Running; recover?: Recover; /** the fields given that this program does not know */ unknown?: string[] }

/** What this controller can do, for its state file: the app offers no choice that is not here. */
export const STRATEGY: { fallback: Fallback[]; running: Running[]; recover: Recover[] } = {
  fallback: ["configured", "same-family-first", "same-family-only"], running: ["after-turn", "interrupt"], recover: ["stay"],
};

export function rotationStrategyOf(v: unknown): { rotationStrategy?: RotationStrategy } {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const at = (k: string): unknown => Reflect.get(v, k);
  const fallback = STRATEGY.fallback.find((x) => x === at("fallback")), running = STRATEGY.running.find((x) => x === at("running")), recover = STRATEGY.recover.find((x) => x === at("recover"));
  const unknown = Object.entries({ fallback, running, recover }).filter(([k, known]) => at(k) !== undefined && known === undefined).map(([k]) => k);
  if (!fallback && !running && !recover && unknown.length === 0) return {};
  return { rotationStrategy: { ...(fallback ? { fallback } : {}), ...(running ? { running } : {}), ...(recover ? { recover } : {}), ...(unknown.length > 0 ? { unknown } : {}) } };
}
