// What a ledger's lines claim now. Apart from claims.ts, so the model tla/claims.tla.ts can load it: claims.ts reaches
// node:crypto, which tla-ts does not have.
import { cmp } from "./jq.ts";
import type { Line } from "./ledger.ts";

export interface Claim { path: string; leg: string; by: string }

/** The plain claim and each leg hold their own paths. Keep a finished leg available to
 *  free --leg after done/cut, but never bring its paths back when the leg reopens. */
export function replay(lines: readonly Line[], only?: string): Claim[] | null {
  const held = new Map<string, Map<string, Claim>>(), ended = new Set<string>();
  for (const e of lines) {
    const leg = typeof e.leg === "string" ? e.leg : "";
    if (e.kind === "leg" && leg) {
      if (e.state === "done" || e.state === "cut") ended.add(leg);
      else if (ended.delete(leg)) held.delete(leg);
    }
    if (e.kind !== "claim" && e.kind !== "free") continue;
    if (!Array.isArray(e.files)) return null;
    const paths = held.get(leg) ?? new Map<string, Claim>();
    held.set(leg, paths);
    for (const f of e.files) {
      const path = String(f);
      if (e.kind === "claim") paths.set(path, { path, leg, by: e.by });
      else if (leg) paths.delete(path);
      else for (const owner of held.values()) owner.delete(path); // plain free and retire release the mission's path
    }
  }
  const out: Claim[] = [];
  for (const [leg, paths] of held) if (only === undefined ? !ended.has(leg) : leg === only) for (const claim of paths.values()) out.push(claim);
  return out.sort((a, b) => cmp(a.path, b.path));
}

/** The files a ledger claims now, and by whom, in jq key order. null: the ledger cannot be read (jq fails: no claims). */
export function activeClaims(lines: readonly Line[]): Map<string, string> | null {
  const claims = replay(lines);
  return claims && new Map(claims.map(({ path, by }) => [path, by]));
}
