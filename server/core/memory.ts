// The memory of a mission (docs/research/mediator-2/memory.md; the human, 12-22: "memory and decay ... our mission
// ledger can be a good tooling for that"): what a lead or a doer recalls on wake. human: and decided: notes never decay;
// found:, how: and evidence: stay while their leg is open, and 24 h after it is done; dead end: stays 7 days. Mail and
// the rest of the ledger are no memory. Nothing is deleted: a note that ages out leaves the recall, not the ledger.
// src/mission/memory.ts says the same.
import { clen, cps, pad } from "./jq.ts";
import { legs, type Line } from "./ledger.ts";

/** The most signs the recall takes: about 4k tokens, 1% of a 400k window. Past it the oldest fresh notes over
 *  FRESH_MAX give way, then the oldest decided: notes fold, then more fresh notes; human: notes never. */
export const MEMORY_BUDGET = 16_000;
/** How long a found:, how: or evidence: note stays after its leg is done. */
export const FRESH_DONE_MS = 24 * 3600_000;
/** How long a dead end: note stays, its leg open or not (Projects' week). */
export const DEAD_END_MS = 7 * 24 * 3600_000;
/** The most signs of the Fresh part when the recall is over its budget: past it the oldest fresh notes give way first. */
export const FRESH_MAX = 4_000;
/** The signs of one note in the recall. */
export const NOTE_CUT = 200;

/** A note the recall can show: its time, its leg ("" for none), its text, its kind (the prefix of its text, lower case)
 *  and its place in the ledger. */
export interface MemoryNote { at: string; leg: string; text: string; kind: string; i: number }
const KIND = /^(human|decided|found|how|evidence|dead end):/i;
/** "human: (replaces 12-21 13:01) ...": the newer word that replaces an older human: note of that time */
const REPLACES = /^human:\s*\(replaces (\d\d-\d\d \d\d:\d\d)\)/i;
/** the time a human: note starts with: "human: (12-21 13:01) ..." or "human: (12-21 13:01, to the doer) ..." */
const SPOKEN = /^human:\s*\((\d\d-\d\d \d\d:\d\d)[,)]/i;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const stampOf = (iso: string): string => cps(iso).slice(5, 16).join("").replace("T", " ");
const oneLine = (s: string, n: number): string => { const c = cps(s.replace(/\s*\n\s*/g, " / ")); return c.length > n ? c.slice(0, n - 1).join("") + "…" : c.join(""); };

/** The notes the recall shows, each the newest first. memory: every human: and decided: note, but a human: note that a
 *  newer one replaces. A "(replaces T)" hides the one earlier human: note of time T: the time it starts with, else its
 *  ledger minute; none, or more than one, and it hides none (a human word is never lost to a guess). fresh: found:, how:
 *  and evidence: of this life of a leg (since its first state after its last cut) that is now, next or ask, or done in the last FRESH_DONE_MS;
 *  dead end: of the last DEAD_END_MS. */
export function memoryNotes(lines: readonly Line[], now: number): { memory: MemoryNote[]; fresh: MemoryNote[] } {
  // a leg line counts only with a leg id that is a nonempty string and a state of the road; lifeAt: where the life of a cut leg starts again
  // (its first state after the cut; Infinity while it is cut), so a note written while it was cut is of the old life
  const legLine = (l: Line): boolean => l.kind === "leg" && typeof l.leg === "string" && l.leg !== "" && /^(done|now|next|ask|cut)$/.test(str(l.state));
  const notes: MemoryNote[] = [], lifeAt = new Map<string, number>();
  lines.forEach((l, i) => {
    if (legLine(l) && l.state === "cut") lifeAt.set(str(l.leg), Infinity);
    else if (legLine(l) && lifeAt.get(str(l.leg)) === Infinity) lifeAt.set(str(l.leg), i);
    if (l.kind !== "note") return;
    const text = str(l.text).trimStart(), kind = (KIND.exec(text)?.[1] ?? "").toLowerCase();
    if (kind !== "") notes.push({ at: str(l.t), leg: str(l.leg), text, kind, i });
  });
  const gone = new Set<MemoryNote>();
  notes.forEach((n, k) => {
    const r = n.kind === "human" ? REPLACES.exec(n.text)?.[1] : undefined;
    if (r === undefined) return;
    const hits = notes.slice(0, k).filter((o) => o.kind === "human" && (SPOKEN.exec(o.text)?.[1] ?? stampOf(o.at)) === r);
    if (hits.length === 1 && hits[0] !== undefined) gone.add(hits[0]);
  });
  const road = new Map(legs(lines.filter((l) => l.kind !== "leg" || legLine(l))).map((g) => [g.leg, g] as const));
  const open = (n: MemoryNote): boolean => {
    const g = n.leg === "" ? undefined : road.get(n.leg);
    if (g === undefined || n.i < (lifeAt.get(n.leg) ?? -1)) return false;
    return /^(now|next|ask)$/.test(g.state) || (g.state === "done" && now - Date.parse(g.at) <= FRESH_DONE_MS);
  };
  const memory = notes.filter((n) => (n.kind === "human" || n.kind === "decided") && !gone.has(n));
  const fresh = notes.filter((n) => (n.kind === "dead end" ? now - Date.parse(n.at) <= DEAD_END_MS : n.kind !== "human" && n.kind !== "decided" && open(n)));
  return { memory: memory.reverse(), fresh: fresh.reverse() };
}

/** The recall text of a mission (mission road <key> --memory; the SessionStart hook shows it on wake). all: every note,
 *  no budget (mission road <key> --memory --all, where a fold line points). */
export function memoryText(key: string, lines: readonly Line[], now: number, all = false): string[] {
  const { memory, fresh } = memoryNotes(lines, now);
  if (memory.length === 0 && fresh.length === 0) return [`Memory of ${key}: none yet (no human:, decided: or fresh note).`];
  const w = Math.min(16, Math.max(0, ...[...memory, ...fresh].map((n) => clen(n.leg))));
  const row = (n: MemoryNote): string => `  ${stampOf(n.at)} ${pad(n.leg, w)} ${oneLine(n.text, NOTE_CUT)}`;
  const head = `Memory of ${key}: the human's words and the decisions, all legs, newest first. They do not decay.`;
  const mid = "Fresh: open legs, and legs done in the last 24 h. dead end: for 7 days.", more = `More: mission leg show ${key} <leg>`;
  const foldLine = (n: number): string[] => (n > 0 ? [`  … ${n} older decided: ${n === 1 ? "note folds" : "notes fold"} here: mission road ${key} --memory --all`] : []);
  const dropLine = (n: number): string[] => (n > 0 ? [`  … ${n} older fresh ${n === 1 ? "note" : "notes"}: mission road ${key} --memory --all`] : []);
  const M = memory.map((n) => ({ n, size: clen(row(n)) + 1 })), F = fresh.map((n) => ({ n, size: clen(row(n)) + 1 }));
  let folded = 0, dropped = 0, mSize = M.reduce((a, x) => a + x.size, 0), fSize = F.reduce((a, x) => a + x.size, 0);
  // the size of the whole block as it prints, with its newlines: the heads, the rows, "none" for an empty part, the notices
  const size = (): number => [head, mid, more, ...(M.length === 0 ? ["  none"] : []), ...(F.length === 0 ? ["  none"] : []), ...foldLine(folded), ...dropLine(dropped)]
    .reduce((a, s) => a + clen(s) + 1, mSize + fSize);
  const drop = (): void => { fSize -= F.pop()?.size ?? 0; dropped++; };
  if (!all) {
    while (F.length > 0 && fSize > FRESH_MAX && size() > MEMORY_BUDGET) drop();
    for (let i = M.length - 1; i >= 0 && size() > MEMORY_BUDGET; i--) {
      const x = M[i];
      if (x === undefined || x.n.kind !== "decided") continue;
      mSize -= x.size; M.splice(i, 1); folded++;
    }
    while (F.length > 0 && size() > MEMORY_BUDGET) drop();
  }
  return [head, ...(M.length > 0 ? M.map((x) => row(x.n)) : ["  none"]), ...foldLine(folded), mid, ...(F.length > 0 ? F.map((x) => row(x.n)) : ["  none"]), ...dropLine(dropped), more];
}
