// The windows of a day that scripts/turn-times.ts cuts at the marks of mission/mediator-2, and the rate of turns in each.
// Pure: no daemon, no file. A window runs [from, to); the last one ends at Infinity, so its rate is to "now".

/** The marks (UTC, on the day of --since): go-live, the bugee binary, bin 567d, the hold that trusts WAITING: jobs (live-3),
 *  and the lead + doer pairs started. */
export const MARKS = { golive: "10:33", bugeeBin: "11:20", bin567d: "12:38", holdJobs: "13:05", pairs: "14:00" } as const;
export type Window = [name: string, from: number, to: number];

/** The old four windows, then the new ones: 12:38-13:05, 13:05-14:00 and after 14:00 (they overlap "after 12:38"). */
export function windowsOf(since: number, marks: Record<keyof typeof MARKS, string> = MARKS): Window[] {
  const day = new Date(since).toISOString().slice(0, 10), at = (hm: string): number => Date.parse(day + "T" + hm + ":00Z");
  const [g, b, n, h, p] = [at(marks.golive), at(marks.bugeeBin), at(marks.bin567d), at(marks.holdJobs), at(marks.pairs)];
  return [
    ["before " + marks.golive, since, g], [marks.golive + "-" + marks.bugeeBin, g, b], [marks.bugeeBin + "-" + marks.bin567d, b, n], ["after " + marks.bin567d, n, Infinity],
    [marks.bin567d + "-" + marks.holdJobs, n, h], [marks.holdJobs + "-" + marks.pairs, h, p], ["after " + marks.pairs, p, Infinity],
  ];
}

/** Hours of [from, to) that were measured: from since, to now at most. */
export const hoursOf = (from: number, to: number, since: number, now: number): number => Math.max(0, Math.min(to, now) - Math.max(from, since)) / 3_600_000;

/** Turns per hour in a window, to 0.1; null for a window with no time measured. */
export function perHour(turns: number, from: number, to: number, since: number, now: number): number | null {
  const h = hoursOf(from, to, since, now);
  return h > 0 ? Math.round((turns / h) * 10) / 10 : null;
}

type Pooled = Record<string, Record<string, { leads?: number; turns?: number; turnMedS?: number | null; turnsPerHour?: number | null } | unknown>>;
/** One line a window and host: the leads that worked, the turns, the median of the leads' median turn (s), turns/hour. */
export function speedTable(pooled: Pooled, windows: Window[], hosts: string[]): string {
  const head = ["window", "host", "leads", "turns", "turn med s", "turns/h"];
  const rows: string[][] = [];
  for (const [w] of windows) for (const host of hosts) {
    const x = (pooled[host]?.[w] ?? {}) as { leads?: number; turns?: number; turnMedS?: number | null; turnsPerHour?: number | null };
    rows.push([w, host, String(x.leads ?? 0), String(x.turns ?? 0), x.turnMedS == null ? "-" : String(x.turnMedS), x.turnsPerHour == null ? "-" : String(x.turnsPerHour)]);
  }
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  return [head, ...rows].map((r) => r.map((c, i) => (i < 2 ? c.padEnd(width[i] ?? 0) : c.padStart(width[i] ?? 0))).join("  ").trimEnd()).join("\n");
}
