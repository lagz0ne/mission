// The memory of a mission (docs/research/mediator-2/memory.md; the human, 12-22: "memory and decay ... our mission
// ledger can be a good tooling for that"): what a lead or a doer recalls on wake. human: and decided: notes never decay;
// found:, how: and evidence: stay while their leg is open, and 24 h after it is done; dead end: stays 7 days. Mail and
// the rest of the ledger are no memory. Nothing is deleted: a note that ages out leaves the recall, not the ledger.
// server/core/memory.ts says the same.
import { operation } from "@tinkered/core";

import { legs } from "./ledger.ts";
import { text } from "./text.ts";
import type { Line } from "./types.ts";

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

/** The notes with a kind, in ledger order, and where the life of each cut leg starts again: its first state after the
 *  cut, Infinity while it is cut (a note before it is of an earlier life). */
export const memoryKinds = operation({
  label: "memory.kinds",
  run: (_, { input: lines }: { input: readonly Line[] }): { notes: MemoryNote[]; lifeAt: Map<string, number> } => {
    const notes: MemoryNote[] = [], lifeAt = new Map<string, number>();
    lines.forEach((l, i) => {
      // a leg line counts only with a leg id that is a nonempty string and a state of the road
      const id = l.kind === "leg" && typeof l.leg === "string" && /^(done|now|next|ask|cut)$/.test(typeof l.state === "string" ? l.state : "") ? l.leg : "";
      if (id !== "" && l.state === "cut") lifeAt.set(id, Infinity);
      else if (id !== "" && lifeAt.get(id) === Infinity) lifeAt.set(id, i);
      const s = l.kind === "note" && typeof l.text === "string" ? l.text.trimStart() : "", kind = (KIND.exec(s)?.[1] ?? "").toLowerCase();
      if (kind !== "") notes.push({ at: typeof l.t === "string" ? l.t : "", leg: typeof l.leg === "string" ? l.leg : "", text: s, kind, i });
    });
    return { notes, lifeAt };
  },
});

/** The human: notes a newer one replaces. A "(replaces T)" hides the one earlier human: note of time T: the time it
 *  starts with, else its ledger minute; none, or more than one, and it hides none (a human word is never lost to a guess). */
export const memoryGone = operation({
  label: "memory.gone",
  depends: { text },
  run: ({ text: t }, { input: notes }: { input: readonly MemoryNote[] }): Set<MemoryNote> => {
    const gone = new Set<MemoryNote>();
    notes.forEach((n, k) => {
      const r = n.kind === "human" ? REPLACES.exec(n.text)?.[1] : undefined;
      if (r === undefined) return;
      const hits = notes.slice(0, k).filter((o) => o.kind === "human" && (SPOKEN.exec(o.text)?.[1] ?? t.stamp(o.at)) === r);
      if (hits.length === 1 && hits[0] !== undefined) gone.add(hits[0]);
    });
    return gone;
  },
});

/** The notes the recall shows, each the newest first. memory: every human: and decided: note that no newer one replaces.
 *  fresh: found:, how: and evidence: of this life of a leg (since its first state after its last cut) that is now, next or ask, or done in the
 *  last FRESH_DONE_MS; dead end: of the last DEAD_END_MS. */
export const memoryNotes = operation({
  label: "memory.notes",
  depends: { legs, memoryKinds, memoryGone },
  run: (d, { input }: { input: { lines: readonly Line[]; now: number } }): { memory: MemoryNote[]; fresh: MemoryNote[] } => {
    const { notes, lifeAt } = d.memoryKinds.run({ input: input.lines }), gone = d.memoryGone.run({ input: notes }), now = input.now;
    const road = new Map(d.legs.run({ input: input.lines.filter((l) => l.kind !== "leg" || (typeof l.leg === "string" && l.leg !== "" && /^(done|now|next|ask|cut)$/.test(typeof l.state === "string" ? l.state : ""))) }).map((g) => [g.leg, g] as const));
    const open = (n: MemoryNote): boolean => {
      const g = n.leg === "" ? undefined : road.get(n.leg);
      if (g === undefined || n.i < (lifeAt.get(n.leg) ?? -1)) return false;
      return /^(now|next|ask)$/.test(g.state) || (g.state === "done" && now - Date.parse(g.at) <= FRESH_DONE_MS);
    };
    const memory = notes.filter((n) => (n.kind === "human" || n.kind === "decided") && !gone.has(n));
    const fresh = notes.filter((n) => (n.kind === "dead end" ? now - Date.parse(n.at) <= DEAD_END_MS : n.kind !== "human" && n.kind !== "decided" && open(n)));
    return { memory: memory.reverse(), fresh: fresh.reverse() };
  },
});

/** The notices of a recall over its budget: how many decided: notes folded and fresh ones gave way, and where all are. */
export const memoryNotice = operation({
  label: "memory.notice",
  run: (_, { input }: { input: { key: string; folded: number; dropped: number } }): { fold: string[]; drop: string[] } => {
    const { key, folded: f, dropped: n } = input;
    return {
      fold: f > 0 ? [`  … ${f} older decided: ${f === 1 ? "note folds" : "notes fold"} here: mission road ${key} --memory --all`] : [],
      drop: n > 0 ? [`  … ${n} older fresh ${n === 1 ? "note" : "notes"}: mission road ${key} --memory --all`] : [],
    };
  },
});

/** A row and its size in signs, with its newline. */
interface Sized { n: MemoryNote; size: number }
/** The budget, on the size of the block as it prints (heads, rows, "none" for an empty part, the notices, newlines):
 *  the oldest fresh rows over FRESH_MAX give way, then the oldest decided: rows fold, then more fresh rows go; human:
 *  rows never. heads: the three head lines. */
export const memoryFit = operation({
  label: "memory.fit",
  depends: { memoryNotice },
  run: (d, { input }: { input: { key: string; heads: readonly string[]; M: Sized[]; F: Sized[] } }): { M: Sized[]; F: Sized[]; folded: number; dropped: number } => {
    const M = [...input.M], F = [...input.F];
    let folded = 0, dropped = 0, mSize = M.reduce((a, x) => a + x.size, 0), fSize = F.reduce((a, x) => a + x.size, 0);
    const size = (): number => { const n = d.memoryNotice.run({ input: { key: input.key, folded, dropped } }); return [...input.heads, ...(M.length === 0 ? ["  none"] : []), ...(F.length === 0 ? ["  none"] : []), ...n.fold, ...n.drop].reduce((a, s) => a + Array.from(s).length + 1, mSize + fSize); };
    const drop = (): void => { fSize -= F.pop()?.size ?? 0; dropped++; };
    while (F.length > 0 && fSize > FRESH_MAX && size() > MEMORY_BUDGET) drop();
    for (let i = M.length - 1; i >= 0 && size() > MEMORY_BUDGET; i--) {
      const x = M[i];
      if (x === undefined || x.n.kind !== "decided") continue;
      mSize -= x.size; M.splice(i, 1); folded++;
    }
    while (F.length > 0 && size() > MEMORY_BUDGET) drop();
    return { M, F, folded, dropped };
  },
});

/** The recall text of a mission (mission road <key> --memory; the SessionStart hook shows it on wake). all: every note,
 *  no budget (mission road <key> --memory --all, where a fold line points). */
export const memoryText = operation({
  label: "memory.text",
  depends: { text, memoryNotes, memoryFit, memoryNotice },
  run: (d, { input }: { input: { key: string; lines: readonly Line[]; now: number; all?: boolean } }): string[] => {
    const t = d.text, key = input.key, { memory, fresh } = d.memoryNotes.run({ input: { lines: input.lines, now: input.now } });
    if (memory.length === 0 && fresh.length === 0) return [`Memory of ${key}: none yet (no human:, decided: or fresh note).`];
    const w = Math.min(16, Math.max(0, ...[...memory, ...fresh].map((n) => Array.from(n.leg).length)));
    const row = (n: MemoryNote): string => `  ${t.stamp(n.at)} ${t.pad(n.leg, w)} ${t.oneLine(n.text, NOTE_CUT)}`;
    const sized = (n: MemoryNote): Sized => ({ n, size: Array.from(row(n)).length + 1 });
    const head = `Memory of ${key}: the human's words and the decisions, all legs, newest first. They do not decay.`;
    const mid = "Fresh: open legs, and legs done in the last 24 h. dead end: for 7 days.", more = `More: mission leg show ${key} <leg>`;
    const all = { M: memory.map(sized), F: fresh.map(sized), folded: 0, dropped: 0 };
    const { M, F, folded, dropped } = input.all === true ? all : d.memoryFit.run({ input: { key, heads: [head, mid, more], M: all.M, F: all.F } });
    const n = d.memoryNotice.run({ input: { key, folded, dropped } });
    return [head, ...(M.length > 0 ? M.map((x) => row(x.n)) : ["  none"]), ...n.fold, mid, ...(F.length > 0 ? F.map((x) => row(x.n)) : ["  none"]), ...n.drop, more];
  },
});
