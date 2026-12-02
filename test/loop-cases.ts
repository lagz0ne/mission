// Golden cases of the commands of road-loop (note, leg show, the done gate). The bash CLI has no such commands, so the
// recorder (scripts/golden-record-loop.ts) records them from the Tinker app; each was read by hand. A step with
// bash: true is a read command the bash CLI has: the recorder also runs it with bash and stops when bash prints
// something else, so a ledger with notes still reads the same with the bash CLI (the way back).
import type { Case, Step } from "./cases.ts";
import { agents, type Fx } from "./world.ts";

export interface LoopStep extends Step { bash?: boolean }
export interface LoopCase extends Case { steps: LoopStep[] }
const s = (...argv: string[]): LoopStep => ({ argv });
const b = (...argv: string[]): LoopStep => ({ argv, bash: true });
const as = (agent: string, ...argv: string[]): LoopStep => ({ argv, agent });

export function loopCases(fx: Fx): LoopCase[] {
  const A = agents(fx), [a0, a1] = fx.missions.alpha, cases: LoopCase[] = [];
  const K = "gamma/loop";
  cases.push({ name: "note", steps: [
    s("leg", K, "a", "next", "the first leg"), s("leg", K, "b", "next", "the second leg"), s("leg", K, "a", "now"),
    s("note", K, "a", "a fact: the cache lives in cfg.cacheDir, never in the ledger folder"),
    s("note", K, "a", "commit abc1234; the card layout is in docs/x.md\na second line … ✔ 你好 🙂"),
    s("note", K, "b", "a note on a leg that is next"),
    s("note", K, "zz", "no such leg"), s("note", K, "a", ""), s("note", K, "a", "  "), s("note", K), s("note", K, "a", "x", "more"),
    s("note", K, "a", "x".repeat(1001)), s("note", K, "a", "é".repeat(1000)), s("note", "gamma"), s("note", "zeta/x", "a", "x"),
    as(A.l0.id, "note", "alpha/" + a1, "zz", "not its road"), as(A.l0.id, "note", "alpha/" + a0, "zz", "its road, no such leg"),
    b("road", K), b("road", K, "--all"), b("ledger", K), b("ledger", K, "--all"), b("ledger", K, "--verify"),
    s("open", K, "s1", "work on a", "--check", "exit 1"), s("log", K, "s1", "a step"), b("road", K), b("ledger", K), b("card", K, "a"), b("card", K, "s1"),
    b("news", "gamma", "--since", "2026-12-01T00:00:00Z"), b("status", K),
  ] });
  return cases;
}
