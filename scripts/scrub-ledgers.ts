#!/usr/bin/env bun
// scrub-ledgers: make public test fixtures from real ledgers. The shape stays; every id, name, path and text goes.
// Usage: bun scripts/scrub-ledgers.ts <ledger dir> <out dir> <project>=<new name>/<slug>,<slug>... [...]
//   such as: bun scripts/scrub-ledgers.ts ~/.local/share/mission test/fixtures/ledgers shop=alpha/cart,reporter
// A random salt is made for each run and thrown away, so nobody can test a guess against the mapping.
// The run fails when a word of 4 letters or more from the real ledgers is still in the output.
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pkind } from "../server/core/ledger.ts";

const [src, out, ...maps] = process.argv.slice(2);
if (!src || !out || maps.length === 0) { console.error("usage: scrub-ledgers <ledger dir> <out dir> <project>=<new>/<slug>,<slug> ..."); process.exit(2); }
const salt = randomBytes(32);
const h = (s: string) => createHmac("sha256", salt).update(s).digest();
const CONS = "bcdfghjklmnprstvwz", VOW = "aeiou", NONASCII = "éöñưå";
// Words that the tools read: they stay as they are.
const KEEP = new Set(["ask", "reporter"]);

const realWords = new Set<string>();  // every word of 4 letters or more in the real ledgers; no new word may be one of them
function word(w: string): string {  // a word of the same length and case pattern
  for (let n = 0; ; n++) {
    const b = h(`w${n}:` + w.toLowerCase()); let r = "";
    for (let i = 0; i < w.length; i++) { const x = b[i % b.length] + i; const c = i % 2 === 0 ? CONS[x % CONS.length] : VOW[x % VOW.length]; r += w[i] === w[i].toUpperCase() && w[i] !== w[i].toLowerCase() ? c.toUpperCase() : c; }
    if (!realWords.has(r.toLowerCase())) return r;
  }
}
function digits(d: string): string { const b = h("d:" + d); let r = ""; for (let i = 0; i < d.length; i++) r += String((b[i % b.length] + i) % 10); return r; }
function text(s: string): string {
  return s.replace(/[A-Za-z]+|[0-9]+|[^\x00-\x7f]/gu, (m) => {
    if (/^[A-Za-z]/.test(m)) return word(m);
    if (/^[0-9]/.test(m)) return digits(m);
    return /\p{L}/u.test(m) ? NONASCII[h("u:" + m)[0] % NONASCII.length] : m;  // letters go, signs like … · → ✔ stay
  });
}
// A stream, leg or slug name: each part between . _ - gets a new word, so "p8" stays a prefix of "p8.ship".
function name(n: string): string { return n === "-" ? n : n.replace(/[a-z0-9]+/g, (t) => (KEEP.has(t) ? t : t.replace(/[a-z]+|[0-9]+/g, (x) => (/^[a-z]/.test(x) ? word(x) : digits(x))))); }
const projects = new Map<string, string>(), wanted: [string, string][] = [];
for (const m of maps) { const [from, rest] = m.split("="); const [to, slugs] = rest.split("/"); projects.set(from, to); for (const s of slugs.split(",")) wanted.push([from, s]); }
const key = (k: string) => { const [p, ...s] = k.split("/"); return (projects.get(p) ?? word(p)) + "/" + name(s.join("/")); };
const actor = (a: string) => (a === "mission" || a === "human" ? a : /^paseo-[0-9a-f]+$/.test(a) ? "paseo-" + h("a:" + a).toString("hex").slice(0, 7) : name(a.toLowerCase().replace(/[^a-z0-9._-]/g, "-")));
// A check keeps its proof kind, and is safe to run: no real command, path or host stays.
function check(c: string): string {
  if (c === "") return c;
  const n = digits(String(h("c:" + c).readUInt32BE(0)).padStart(10, "0")), pass = h("r:" + c)[0] % 2 === 0, k = pkind(c);
  const r = k === "todo" ? "tool: " + text(c.replace(/^tool: ?/, "")) : k === "behavior" ? `echo smoke ${n}; exit ${pass ? 0 : 1}` : k === "fact" ? `git log -1 2>/dev/null | grep -q ${n}` : pass ? `true ${n}` : `test -f ${n}`;
  if (pkind(r) !== k) throw new Error("the stand-in changed the proof kind of a check");
  return r;
}
const RULES: Record<string, (v: any) => any> = {
  t: (v) => v, upto: (v) => v, kind: (v) => v, state: (v) => v, res: (v) => v, rc: (v) => v, proof: (v) => v, baseline: (v) => v, when: (v) => v, ask: (v) => v,
  by: actor, ran_by: actor, stream: name, leg: name, after: name, to: key, text, baseline_why: text, out: text, check, ran: check,
  evidence: (v) => "evidence/" + digits(String(h("e:" + v).readUInt32BE(0))) + ".txt", sha256: (v) => (v === "missing" ? v : h("s:" + v).toString("hex").slice(0, 16)),
};
const outputs: string[] = [], read = (p: string, s: string): Record<string, unknown>[] => readFileSync(join(src, p, s + ".jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
for (const [p, s] of wanted) for (const l of read(p, s)) for (const v of Object.values(l)) if (typeof v === "string") for (const w of v.match(/[A-Za-z]{4,}/g) ?? []) realWords.add(w.toLowerCase());
for (const [p, s] of wanted) {
  const res = read(p, s).map((l) => {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(l)) {
      if (!RULES[k]) throw new Error(`unknown key "${k}" in ${p}/${s}: add a rule for it`);
      o[k] = RULES[k](v);
    }
    return JSON.stringify(o);
  });
  const dir = join(out, projects.get(p)!); mkdirSync(dir, { recursive: true });
  const body = res.join("\n") + "\n"; outputs.push(body);
  writeFileSync(join(dir, name(s) + ".jsonl"), body);
  console.log(`${projects.get(p)}/${name(s)}: ${res.length} lines`);
}
// Words the format itself uses. They are not from a real text.
const FORMAT = new Set("step open close result seen sent mission human done next behavior proxy fact todo fail timeout verify paseo reporter true false null echo smoke exit test tool grep baseline proof stream kind text check when after state upto missing evidence".split(" "));
const left = new Set<string>();
for (const b of outputs) for (const w of b.match(/[A-Za-z]{4,}/g) ?? []) if (realWords.has(w.toLowerCase()) && !FORMAT.has(w.toLowerCase())) left.add(w.toLowerCase());
if (left.size) { console.error(`${left.size} real words are still in the output (a chance hit of the word maker). Run again. First: ${[...left].slice(0, 5).join(", ")}`); process.exit(1); }
console.log("ok: no word of the real ledgers is in the output");
