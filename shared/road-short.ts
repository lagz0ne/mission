// The road in short (the human, 12-25: "make it short"): what waits on the human, what is in work, the last 3 done legs, and a count for
// the rest; mission road <key> --all prints every leg. Both cores print it from here (src/mission/ledger-cmds.ts, server/core/ledger-cmds.ts),
// so it is one text. Pure.

/** A leg as both cores read it from the ledger, cut ones too. at: its last line; since: when its state began; waits: the legs it waits on. */
export interface RoadLeg { leg: string; state: string; text: string; at: string; since: string; waits: readonly string[]; under: string | null }
/** An open stream: the leg it is on ("" for none), and its line with no room before it. */
export interface RoadStream { stream: string; home: string; line: string }
/** The text helpers of a core. */
export interface RoadText { clen: (s: string) => number; cut: (s: string, n: number) => string; pad: (s: string, n: number) => string; wrap: (s: string, n: number) => string[] }

const BAR = 40, NAMES = 5, STREAMS = 3, DONE = 3;
/** The bar: a sign for each leg, 40 at most. It is full only when all are done, and one sign is done as soon as one leg is. */
export function barOf(done: number, all: number): string {
  const n = Math.min(BAR, all), k = all <= BAR || done === 0 || done === all ? Math.min(done, n) : Math.max(1, Math.min(n - 1, Math.floor((done * n) / all)));
  return "█".repeat(k) + "░".repeat(n - k);
}
/** Names in a line, 5 at most. */
export const someOf = (names: readonly string[]): string => (names.length > NAMES ? `${names.slice(0, NAMES).join(", ")} and ${names.length - NAMES} more` : names.join(", "));

/** The legs that are not cut, those under a leg behind it; and that leg of each (depth 1), the legs under each. */
export function treeOf(every: readonly RoadLeg[]): { legs: RoadLeg[]; parent: Map<string, string>; kids: Map<string, RoadLeg[]> } {
  const R = every.filter((l) => l.state !== "cut"), parent = new Map<string, string>(), kids = new Map<string, RoadLeg[]>();
  for (const g of R) {
    const p = g.under === null ? undefined : R.find((x) => x.leg === g.under);
    if (p === undefined || (p.under !== null && R.some((q) => q.leg === p.under))) continue;
    parent.set(g.leg, p.leg);
    kids.set(p.leg, [...(kids.get(p.leg) ?? []), g]);
  }
  return { legs: R.filter((g) => !parent.has(g.leg)).flatMap((p) => [p, ...(kids.get(p.leg) ?? [])]), parent, kids };
}

/** The second line of a road, both forms: the bar, how many legs are done and what proves them, what is now and what waits on the human.
 *  long: the ledger says "run: long". Its bar counts the round it is on, not legs of all time: a leg with legs under it that is now or ask, or
 *  holds one; else the first not done; else the last. */
export function countLine(every: readonly RoadLeg[], x: { long: boolean; proven: ReadonlySet<string>; word: ReadonlySet<string> }): string {
  const { legs, kids } = treeOf(every), busy = (g: RoadLeg): boolean => g.state === "now" || g.state === "ask", under = (g: RoadLeg): RoadLeg[] => kids.get(g.leg) ?? [];
  const rounds = x.long ? legs.filter((g) => under(g).length > 0) : [];
  const round = rounds.find((g) => busy(g) || under(g).some(busy)) ?? rounds.find((g) => g.state !== "done") ?? rounds[rounds.length - 1];
  const bar = round ? under(round) : legs, done = bar.filter((l) => l.state === "done").length, of = (set: ReadonlySet<string>): number => bar.filter((l) => set.has(l.leg)).length;
  const now = legs.filter((l) => l.state === "now").map((l) => l.leg), asks = legs.filter((l) => l.state === "ask").map((l) => l.leg), word = of(x.word);
  return `${barOf(done, bar.length)}  ${round ? `${round.leg}: ` : ""}${done} of ${bar.length} legs done · ${of(x.proven)} proven by a run`
    + (word > 0 ? ` · ${word} your word` : "") + (now.length > 0 ? ` · now: ${someOf(now)}` : "") + (asks.length > 0 ? ` · waits on you: ${someOf(asks)}` : "");
}

const counted = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
/** The legs of the short road, and the width of their names: each ask in full, each leg that is now with its newest streams, the last 3 done,
 *  newest last, then the rest as counts, in the form of a leg named "…", as the app draws a fold. A leg of a branch stands flat. asked: how long an ask waits, as
 *  " · asked 3h ago". streams: the newest first. */
export function shortRoad(every: readonly RoadLeg[], streams: readonly RoadStream[], x: { key: string; proven: ReadonlySet<string>; word: ReadonlySet<string>; asked: (since: string) => string }, t: RoadText): { width: number; lines: string[] } {
  const { legs, kids } = treeOf(every), of = (state: string): RoadLeg[] => legs.filter((l) => l.state === state), done = of("done");
  const last = done.map((g, i) => ({ g, i })).sort((a, b) => (a.g.at < b.g.at ? -1 : a.g.at > b.g.at ? 1 : a.i - b.i)).slice(-DONE).map((e) => e.g);
  const shown = [...of("ask"), ...of("now"), ...last], w = Math.min(20, Math.max(6, ...shown.map((g) => t.clen(g.leg)))), ind = " ".repeat(6 + w), out: string[] = [];
  const held = (g: RoadLeg): string => legs.filter((l) => l.waits.includes(g.leg) && l.state !== "done").map((l) => `${l.leg} (${l.state})`).join(", ");
  for (const g of shown) {
    const ks = kids.get(g.leg) ?? [], bl = g.state === "done" ? [] : g.waits.filter((id) => legs.some((l) => l.leg === id && (l.state === "now" || l.state === "next")));
    const tail = (ks.length === 0 ? "" : ` · ${ks.filter((k) => k.state === "done").length} of ${ks.length}`) + (bl.length === 0 ? "" : ` · ${t.cut(`⊘ waits on ${bl.join(", ")}`, 28)}`);
    const mark = g.state === "ask" ? "? " : g.state === "now" ? "▶ " : x.proven.has(g.leg) ? "✔ " : x.word.has(g.leg) ? "✔☺" : "✔?";
    out.push(`  ${mark} ${t.pad(t.cut(g.leg, w), w)} ` + (g.state === "ask" ? `◀ waits on you${x.asked(g.since)}${tail}`
      : g.state === "now" ? `${t.pad(t.cut(g.text, Math.max(8, 60 - w - t.clen(tail))) + tail, 61 - w)}◀ now` : t.cut(g.text, Math.max(8, 76 - w - t.clen(tail))) + tail));
    if (g.state === "ask") for (const l of t.wrap(g.text, 78 - w)) out.push(ind + l);
    const holds = g.state === "done" ? "" : held(g);
    if (holds !== "") for (const l of t.wrap(`${g.state === "ask" ? "shapes" : "blocks"}: ${holds}`, 78 - w)) out.push(ind + l);
    const mine = streams.filter((s) => s.home === g.leg), few = g.state === "ask" ? mine : mine.slice(0, STREAMS);
    for (const s of few) out.push(ind + s.line);
    if (mine.length > few.length) out.push(`${ind}· … ${mine.length - few.length} more open ${mine.length - few.length === 1 ? "stream" : "streams"}`);
  }
  // the rest: a count for the done legs and one for the others, with the open streams on them
  for (const [mark, word, rest] of [["✔ ", "done", done.filter((g) => !last.includes(g))], ["○ ", "next", legs.filter((g) => g.state !== "done" && !shown.includes(g))]] as const) {
    if (rest.length === 0) continue;
    const on = streams.filter((s) => rest.some((g) => g.leg === s.home)).length;
    out.push(`  ${mark} … ${counted(rest.length, `more ${word} leg`)}${on === 0 ? "" : `, ${counted(on, "open stream")} on ${rest.length === 1 ? "it" : "them"}`} (mission road ${x.key} --all)`);
  }
  return { width: w, lines: out };
}
