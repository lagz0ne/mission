// The ledger: one append-only JSONL file for each mission. This file reads it; it never rewrites a line.
import { readFileSync, statSync } from "node:fs";
import { runsTests } from "../../shared/check-tests.ts";
import { testElsewhere } from "../../shared/check-words.ts";
import { cmp, groupBy, last, sortBy, unique } from "./jq.ts";

export type Line = Record<string, any>;

export function parseLedger(text: string): Line[] {
  const out: Line[] = [];
  for (const l of text.split("\n")) if (l.trim() !== "") out.push(JSON.parse(l));
  return out;
}
/** [[ -s file ]] */
export function hasData(file: string): boolean { try { return statSync(file).size > 0; } catch { return false; } }
/** The kinds of the mediator's lines (docs/missions/mission-mediator.md): no read of the ledger here takes them. */
const MAIL_KINDS = ["msg", "batch", "delivered", "void"];
export function readLedger(file: string): Line[] { return hasData(file) ? parseLedger(readFileSync(file, "utf8")).filter((l) => !MAIL_KINDS.includes(l.kind)) : []; }

export type Proof = "none" | "todo" | "behavior" | "fact" | "proxy";
const BEHAVIOR = /(^|[^a-z0-9])(vitest|jest|pytest|playwright|agent-browser|curl|go test|cargo test|vp test|vp run test)([^a-z0-9]|$)|(bun|npm|pnpm|yarn)( run)? (test|smoke|e2e|ship|check:tests)|smoke|e2e|design[-:]proof|verify-[a-z0-9-]+\//;
const FACT = /git (log|merge-base|cat-file|rev-parse|branch --contains|tag --contains)|(^|[^a-z0-9])gh /;
/** The proof kind of a check: behavior (runs tests or the app), fact (git state), proxy (a file or a word exists), todo (tool: step). */
export function pkind(c: string): Proof {
  if (c === "") return "none";
  if (c.startsWith("tool:")) return "todo";
  if (BEHAVIOR.test(c) || testElsewhere(c) || runsTests(c)) return "behavior";
  if (FACT.test(c)) return "fact";
  return "proxy";
}

export interface StreamState {
  stream: string; open: boolean; opened: string; by: string; kind: string; last: string; at: string; bys: string[];
  check: string; proof: Proof; leg: string; res: string; res_at: string; res_proof: string;
}
const NOT_STREAM = ["leg", "seen", "sent"];
/** One row for each stream, the newest first. */
export function lstate(lines: readonly Line[]): StreamState[] {
  const rows: StreamState[] = [];
  const sel = lines.filter((l) => l.stream !== "-" && l.stream != null && !NOT_STREAM.includes(l.kind));
  for (const g of groupBy(sel, (l) => l.stream)) {
    const rs = g.filter((l) => l.kind === "result"), e = g.filter((l) => l.kind !== "result");
    if (e.length === 0) continue;
    const o = last(e.filter((l) => l.kind === "open")), l = e[e.length - 1], r = last(rs);
    const c: string = last(e.filter((x) => x.check != null && x.check !== "").map((x) => x.check)) ?? "";
    const same = r != null && r.ran === c;
    rows.push({
      stream: l.stream, open: l.kind !== "close", opened: (o && o.t) || e[0].t, by: l.by, kind: l.kind, last: l.text, at: l.t,
      bys: unique(e.map((x) => x.by)), check: c, proof: pkind(c), leg: last(e.map((x) => x.leg).filter((x) => x != null && x !== false)) ?? "",
      res: same ? r.res : "", res_at: same ? r.t : "", res_proof: same ? (r.landed === false ? "unlanded" : r.proof) : "",
    });
  }
  return sortBy(rows, (r) => r.at).reverse();
}

export interface Leg { leg: string; state: string; text: string; at: string; after: string | null; since: string; waits: string | null; under: string | null }
/** The legs of the road in order: first use sets the place, --after moves a leg behind another. */
export function legs(lines: readonly Line[]): Leg[] {
  const L = lines.filter((l) => l.kind === "leg");
  const ids: string[] = [];
  for (const l of L) if (!ids.some((x) => cmp(x, l.leg) === 0 && x === l.leg)) ids.push(l.leg);
  const all: Leg[] = ids.map((id) => {
    const e = L.filter((l) => l.leg === id), z = e[e.length - 1];
    let i = -1;
    for (let k = 0; k < e.length; k++) if (e[k].state !== z.state) i = k;
    return { leg: id, state: z.state, text: z.text, at: z.t, after: e.map((x) => x.after).filter((x) => x != null && x !== false)[0] ?? null, since: i === -1 ? e[0].t : e[i + 1].t,
      // the ask this leg waits on (leg six, 12-08): the last --waits wins, --waits "" clears it
      waits: ((w) => (typeof w === "string" && w !== "" ? w : null))(e.slice(z.state === "cut" ? 0 : e.map((x) => x.state).lastIndexOf("cut") + 1).reverse().find((x) => typeof x.waits === "string")?.waits),
      // the leg it is under (depth, 12-14): the last --under of this life wins, --under "" takes it out
      under: ((u) => (typeof u === "string" && u !== "" ? u : null))(e.slice(z.state === "cut" ? 0 : e.map((x) => x.state).lastIndexOf("cut") + 1).reverse().find((x) => typeof x.under === "string")?.under) };
  });
  let cur = all;
  for (const m of all.filter((x) => x.after != null)) {
    const r = cur.filter((x) => x.leg !== m.leg), i = r.findIndex((x) => x.leg === m.after);
    if (i !== -1) cur = [...r.slice(0, i + 1), m, ...r.slice(i + 1)];
  }
  return cur;
}

const esc = (id: string): string => id.replace(/\./g, "\\.");
/** A stream belongs to a leg by its --leg, or by its name: <leg>, <leg>.x, ask.<leg>.x, ask-<leg>, <word>.<leg>[.x]. */
export function namedFor(stream: string, id: string): boolean {
  return stream === id || stream.startsWith(id + ".") || stream.startsWith("ask." + id + ".") || stream === "ask-" + id;
}
export const wordFor = (stream: string, id: string): boolean => new RegExp("^[a-z]+\\." + esc(id) + "(\\.|$)").test(stream);
export function mine(x: StreamState, id: string): boolean {
  return x.leg === id || (x.leg === "" && (namedFor(x.stream, id) || wordFor(x.stream, id)));
}
/** A done leg is proven when a check that runs the tests or the app passed on one of its streams. */
export const proven = (S: readonly StreamState[], id: string): boolean => S.some((x) => mine(x, id) && x.res === "ok" && x.res_proof === "behavior");
