// The accounts (agents.providers) of Mission's daemon when a start carries the live Paseo's config (cmds/daemon.ts). The app adds and
// retires accounts in the running daemon, so its home has a word of its own on them. What the live ones were at the last carry tells an
// account that was added here from one that was carried and is gone there since, and one that was retired here from a new one there.
import { createHash } from "node:crypto";

type Obj = Record<string, unknown>;
/** A value with a hash in the place of each part, its keys in order: it says what changed and holds no login. salt: a random text kept
 *  beside the hashes, so that nobody finds a short value, or one login in two files, by its hash. */
export type Print = string | { [k: string]: Print };

export const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
export const hash = (s: string): string => createHash("sha256").update(s).digest("hex");
export const prints = (v: unknown, salt = ""): Print => (isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, prints(v[k], salt)])) : hash(salt + (JSON.stringify(Array.isArray(v) ? v.map((x) => prints(x, salt)) : v) ?? "")));
/** Two values are the same, in any order of their keys. */
export const alike = (a: unknown, b: unknown): boolean => JSON.stringify(prints(a)) === JSON.stringify(prints(b));
const own = (o: Obj, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

/** The accounts of a config. */
export const accountsOf = (config: Obj): Obj => { const p = isObj(config.agents) ? config.agents.providers : undefined; return isObj(p) ? p : {}; };

/** What a home keeps of its last carry (.carried-accounts): the prints of the live accounts then. */
export interface Last { salt: string; accounts: Obj }
/** The file's text. started: the config the daemon last started with, by its hash (.config-started). Each start that starts one writes
 *  that file, an older version's too, but only this version says it here as well: so a carry of an older version in between shows. */
export const lastText = (from: string, started: string, x: Last): string => `${JSON.stringify({ version: 1, from, started, ...x })}\n`;
/** The same text after a start: the daemon started with now. "" when the text is not of the start before (was). */
export function restamped(raw: string, was: string, now: string): string {
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return ""; }
  return isObj(v) && v.started === was ? `${JSON.stringify({ ...v, started: now })}\n` : "";
}
/** The prints of these accounts, with a salt of their own. */
export const printed = (accounts: Obj): Last => { const salt = crypto.randomUUID(); return { salt, accounts: Object.fromEntries(Object.entries(accounts).map(([n, a]) => [n, prints(a, salt)])) }; };
/** What that text says; null when it says nothing of the last carry from that home. */
export function lastOf(raw: string, from: string, started: string): Last | null {
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  return isObj(v) && v.version === 1 && v.from === from && v.started === started && typeof v.salt === "string" && isObj(v.accounts) ? { salt: v.salt, accounts: v.accounts } : null;
}

/** One account that both sides have. last: its prints at the last carry. The side that changed a part since has the word on it; when
 *  both did, this home: the human set it in Mission's own app, and the running agents use it. */
function merged(last: unknown, live: unknown, mine: unknown, salt: string): unknown {
  if (isObj(live) && isObj(mine) && isObj(last)) {
    const out: Obj = {};
    for (const k of new Set([...Object.keys(live), ...Object.keys(mine)])) {
      const v = merged(own(last, k), own(live, k), own(mine, k), salt);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  const kept = mine === undefined ? last === undefined : last !== undefined && JSON.stringify(prints(mine, salt)) === JSON.stringify(last);
  return kept ? live : mine;
}

/** The accounts of this home after a carry. last: null when the last carry is not known: then nothing goes, and only and there name
 *  what one side alone has, other what is not the same. */
export function carried({ live, mine, last }: { live: Obj; mine: Obj; last: Last | null }): { all: Obj; only: string[]; there: string[]; other: string[] } {
  const all: Obj = {}, only: string[] = [], there: string[] = [], other: string[] = [];
  for (const n of new Set([...Object.keys(live), ...Object.keys(mine)])) {
    const l = own(live, n), m = own(mine, n), was = last === null ? undefined : own(last.accounts, n);
    // carried before and on one side only: removed there, or retired here
    if (was !== undefined && (l === undefined || m === undefined)) continue;
    all[n] = l === undefined ? m : m === undefined ? l : merged(was, l, m, last?.salt ?? "");
    if (last !== null) continue;
    if (l === undefined) only.push(n); else if (m === undefined) there.push(n); else if (!alike(l, m)) other.push(n);
  }
  return { all, only, there, other };
}

/** What a start says when it did not know the last carry; "" when both sides agree. home: this home's folder. */
export function unsureSays(from: string, home: string, x: { only: string[]; there: string[]; other: string[] }): string {
  const parts = [x.only.length > 0 ? `Only here, kept: ${x.only.join(", ")}.` : "", x.there.length > 0 ? `Only there, they come with a start from stopped: ${x.there.join(", ")}.` : "",
    x.only.length + x.there.length > 0 ? "Remove what should not be here in Accounts." : "",
    x.other.length > 0 ? `Not the same, this home's stays: ${x.other.join(", ")}. To take one from there, do not remove it in Accounts (it would stay away): mission daemon stop, take it out of agents.providers in ${home}/config.json and, when that file is there, out of accounts in ${home}/.carried-accounts, then start.` : ""].filter((s) => s !== "");
  return parts.length === 0 ? "" : `which accounts came from ${from} at the last carry is not known, so none goes. ${parts.join(" ")}`;
}
/** What a start says when the live config is gone. known: the last carry is known, so what came with it goes; else all stay. */
export function goneSays(from: string, known: boolean, kept: string[], went: string[]): string {
  if (known) return went.length === 0 ? "" : `the config of ${from} is gone: a start from stopped drops the accounts that came from it: ${went.join(", ")}`;
  return kept.length === 0 ? "" : `the config of ${from} is gone, and which accounts came from there is not known, so all stay: ${kept.join(", ")}. Remove what should not be here in Accounts`;
}
