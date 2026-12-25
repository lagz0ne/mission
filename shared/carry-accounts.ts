// The accounts (agents.providers) of Mission's daemon when a start carries the live Paseo's config (cmds/daemon.ts). The app adds and
// retires accounts in the running daemon, so its home has a word of its own on them. What the live ones were at the last carry tells an
// account that was added here from one that was carried and is gone there since, and one that was retired here from a new one there.
import { createHash } from "node:crypto";

type Obj = Record<string, unknown>;
/** A value with a hash in the place of each part, its keys in order: it says what changed and holds no login. */
export type Print = string | { [k: string]: Print };

export const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
export const hash = (s: string): string => createHash("sha256").update(s).digest("hex");
export const prints = (v: unknown): Print => (isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, prints(v[k])])) : hash(JSON.stringify(Array.isArray(v) ? v.map(prints) : v) ?? ""));
/** Two values are the same, in any order of their keys. */
export const alike = (a: unknown, b: unknown): boolean => JSON.stringify(prints(a)) === JSON.stringify(prints(b));
const own = (o: Obj, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

/** The accounts of a config. */
export const accountsOf = (config: Obj): Obj => { const p = isObj(config.agents) ? config.agents.providers : undefined; return isObj(p) ? p : {}; };

/** One account that both sides have. last: its prints at the last carry. The side that changed a part since has the word on it; when
 *  both did, this home: the human set it in Mission's own app, and the running agents use it. */
function merged(last: unknown, live: unknown, mine: unknown): unknown {
  if (isObj(live) && isObj(mine) && isObj(last)) {
    const out: Obj = {};
    for (const k of new Set([...Object.keys(live), ...Object.keys(mine)])) {
      const v = merged(own(last, k), own(live, k), own(mine, k));
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  const kept = mine === undefined ? last === undefined : last !== undefined && JSON.stringify(prints(mine)) === JSON.stringify(last);
  return kept ? live : mine;
}

/** The accounts of this home after a carry. last: the prints of the live ones at the last carry, null when that is not known: then
 *  nothing goes, and only and there name what one side alone has, other what is not the same. */
export function carried({ live, mine, last }: { live: Obj; mine: Obj; last: Obj | null }): { all: Obj; only: string[]; there: string[]; other: string[] } {
  const all: Obj = {}, only: string[] = [], there: string[] = [], other: string[] = [];
  for (const n of new Set([...Object.keys(live), ...Object.keys(mine)])) {
    const l = own(live, n), m = own(mine, n), was = last === null ? undefined : own(last, n);
    // carried before and on one side only: removed there, or retired here
    if (was !== undefined && (l === undefined || m === undefined)) continue;
    all[n] = l === undefined ? m : m === undefined ? l : merged(was, l, m);
    if (last !== null) continue;
    if (l === undefined) only.push(n); else if (m === undefined) there.push(n); else if (!alike(l, m)) other.push(n);
  }
  return { all, only, there, other };
}

/** What a start says when it did not know the last carry; "" when both sides agree. */
export function unsureSays(from: string, x: { only: string[]; there: string[]; other: string[] }): string {
  const said = (what: string, names: string[]): string[] => (names.length > 0 ? [`${what}: ${names.join(", ")}`] : []);
  const parts = [...said("Only here, kept", x.only), ...said("Only there, taken", x.there), ...said("Not the same, as here", x.other)];
  return parts.length === 0 ? "" : `which accounts came from ${from} was not kept until now. ${parts.join(". ")}. Remove what should not be there in Accounts`;
}
