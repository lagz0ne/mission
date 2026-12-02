// Small helpers with the meaning the bash CLI got from jq and coreutils, so the output is the same byte for byte.
// jq counts and cuts a string by code point; glob and sort use the locale order.

export const cps = (s: string): string[] => Array.from(s);
export const clen = (s: string): number => { let n = 0; for (const _ of s) n++; return n; };
/** jq .[a:b] on a string. null stays null. */
export function sl(s: string | null | undefined, a: number, b?: number): string | null {
  if (s == null) return null;
  return cps(s).slice(a, b).join("");
}
/** jq string interpolation: null prints as "null". */
export function S(v: unknown): string {
  if (v === null || v === undefined) return "null";
  return typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v);
}
export const pad = (s: string, n: number): string => { const l = clen(s); return l < n ? s + " ".repeat(n - l) : s; };
/** printf '%-<n>s' of bash: it counts bytes, so a name with a sign of two bytes gets one space less. */
export const padBytes = (s: string, n: number): string => { const l = Buffer.byteLength(s); return l < n ? s + " ".repeat(n - l) : s; };
export const cut = (s: string, n: number): string => (clen(s) > n ? cps(s).slice(0, n - 1).join("") + "…" : s);
export const rep = (c: string, n: number): string => c.repeat(Math.max(0, n));

/** jq order for strings (by code point); null sorts first. */
export function cmp(a: unknown, b: unknown): number {
  if (a == null || b == null) return a == null ? (b == null ? 0 : -1) : 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  const x = cps(String(a)), y = cps(String(b));
  for (let i = 0; i < x.length && i < y.length; i++) { const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!; if (d) return d; }
  return x.length - y.length;
}
export function sortBy<T>(xs: readonly T[], key: (x: T) => unknown): T[] {
  return xs.map((x, i) => ({ x, i })).sort((a, b) => cmp(key(a.x), key(b.x)) || a.i - b.i).map((e) => e.x);
}
/** jq group_by: groups in key order, members in input order. */
export function groupBy<T>(xs: readonly T[], key: (x: T) => unknown): T[][] {
  const out: T[][] = []; let last: unknown;
  for (const x of sortBy(xs, key)) { const k = key(x); if (out.length && cmp(k, last) === 0) out[out.length - 1].push(x); else out.push([x]); last = k; }
  return out;
}
export const unique = (xs: readonly string[]): string[] => groupBy(xs, (x) => x).map((g) => g[0]);
export const last = <T>(xs: readonly T[]): T | null => (xs.length ? xs[xs.length - 1] : null);

/** jq @tsv read by bash "IFS=<tab> read -r a b c": a backslash comes out doubled, a null is empty, tabs next to each other
 *  count as one (so an empty field moves the later ones left), and the last name gets the rest. */
export function tsvRead(fields: readonly unknown[], n: number): string[] {
  const esc = (v: unknown): string => (v == null ? "" : String(v).replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r"));
  const line = fields.map(esc).join("\t").replace(/^\t+|\t+$/g, "");
  const parts = line === "" ? [] : line.split(/\t+/), out: string[] = [];
  for (let i = 0; i < n; i++) out.push(i < n - 1 ? parts[i] ?? "" : parts.slice(i).join("\t"));
  return out;
}

/** The order in which bash lists the keys of an associative array: by FNV-1 hash bucket (1024 buckets); in one bucket,
 *  the key put in last comes first. */
export function bashKeys(keys: readonly string[]): string[] {
  const fnv = (s: string): number => { let h = 2166136261; for (const b of Buffer.from(s)) h = (Math.imul(h, 16777619) ^ b) >>> 0; return h & 1023; };
  return keys.map((k, i) => ({ k, i, b: fnv(k) })).sort((x, y) => x.b - y.b || y.i - x.i).map((x) => x.k);
}
/** cut -c1-n: the first n characters (the cut of the box that made the golden files counts characters, not bytes). */
export const cutChars = (s: string, n: number): string => cps(s).slice(0, n).join("");
/** The last line of a text, as tail -1 gives it. */
export const lastLine = (s: string): string => { const a = s.split("\n"); return a[a.length - 1]; };

// The order of bash globs and sort in an en_US.UTF-8 locale: letters and digits first (signs do not count), where an
// accent and then the case break a tie (lower before upper); then the signs: a space before - before . before _
// before a letter or a digit. (Found by tests against sort; 2 of 1500 sets of made-up words with signs inside still differ.)
const rank = (c: string): number => (c === " " ? -1 : c === "-" ? 0 : c === "." ? 1 : c === "_" ? 2 : /[0-9]/.test(c) ? 3 : 4);
const lettersOf = (s: string): string => s.replace(/[^\p{L}\p{N}]/gu, "");
const LETTERS = new Intl.Collator("en-US", { sensitivity: "variant", caseFirst: "lower" });
export function collate(a: string, b: string): number {
  const d = LETTERS.compare(lettersOf(a), lettersOf(b));
  if (d !== 0) return d;
  const la = a.toLowerCase(), lb = b.toLowerCase();
  for (let i = 0; i < la.length && i < lb.length; i++) {
    if (la[i] === lb[i]) continue;
    const d = rank(la[i]) - rank(lb[i]);
    return d !== 0 ? d : la[i] < lb[i] ? -1 : 1;
  }
  return la.length - lb.length;
}

const two = (n: number): string => String(n).padStart(2, "0");
/** date -u +%FT%TZ */
export function iso(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}T${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}Z`;
}
/** date -u '+%m-%d %H:%M' */
export function mdhm(ms: number): string { const t = iso(ms); return `${t.slice(5, 10)} ${t.slice(11, 16)}`; }
/** jq fromdate: seconds; only the form 2026-11-29T06:00:00Z. */
export function fromdate(t: unknown): number {
  if (typeof t !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(t)) throw new Error(`date "${S(t)}" does not match format "%Y-%m-%dT%H:%M:%SZ"`);
  return Date.parse(t) / 1000;
}
