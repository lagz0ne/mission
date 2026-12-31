import { expect, test } from "bun:test";

import type { PortTimelineItem } from "mission-core/types.ts";

import { type GoStop, isGoStop, rowOf, stopOf } from "../server/go-stop.ts";

const MIN = 60_000, T = Date.parse("2026-12-31T01:38:00Z"), HOUR = 60 * MIN, IN = (4 * 24 + 14) * HOUR + HOUR;
const GO = '429: {"type":"GoUsageLimitError","message":"OpenCode Go usage limit reached (weekly, resets in 4d 14h)."}';
const row = (at: number, said?: string): PortTimelineItem => ({ type: "assistant_message", at: new Date(at).toISOString(), error: true, ...(said === undefined ? {} : { said }) });
const turn = (at: number, type = "tool_call"): PortTimelineItem => ({ type, at: new Date(at).toISOString() });
const stop = (had: GoStop | undefined, items: PortTimelineItem[] | null, changed = T, now = T + MIN) => stopOf(had, { asked: T - 9 * HOUR, error: GO, changed }, items, now);
/** What the 5 minutes of looks give. */
const after5 = (items: PortTimelineItem[] | null, changed = T) => stop(stop(undefined, items, changed), items, changed, T + 6 * MIN);

test("a row is of an error by its words: the same, or the same with the daemon's details after an empty line", () => {
  expect([row(T, GO), row(T, GO + "\n\ncode: 429"), row(T, GO + " and more"), row(T, "the network was gone"), row(T), turn(T)].map((r) => rowOf([r], " " + GO + "\n"))).toEqual([T, T, 0, 0, 0, 0]);
  // the newest one, from the last message on
  expect([rowOf([row(T - MIN, GO), row(T, GO), row(T + MIN, "other")], GO), rowOf([row(T, GO)], GO, T), rowOf([row(T, GO)], GO, T + 1)]).toEqual([T, T, 0]);
});

test("a stop that is not known has the time of its row, when no turn came after it and the text leaves the time between open", () => {
  for (const at of [T, T - 30 * MIN, T - 61 * MIN]) expect(stop(undefined, [turn(at - MIN), row(at, GO)])).toMatchObject({ at, end: at + IN, unit: HOUR });
  // the row is of another stop, or none shows: 5 minutes of looks, then the last change
  for (const items of [[row(T - 62 * MIN, GO)], [row(T - 20 * MIN, GO), turn(T - 10 * MIN)], [row(T - 20 * MIN, "other")], [row(T - 20 * MIN)], [], null]) {
    expect(stop(undefined, items).open).toEqual([expect.any(String), T + MIN]);
    expect(stop(stop(undefined, items), items, T, T + 5 * MIN).open).toEqual([expect.any(String), T + MIN]);
    const known = after5(items);
    expect(known).toEqual({ of: expect.any(String), at: T, end: T + IN, unit: HOUR });
    // its row shows now: that end stays
    expect(stop(known, [row(T - 1000, GO)], T, T + HOUR)).toEqual(known);
  }
  // a turn is never after the stop that is counted from it
  for (const type of ["user_message", "assistant_message", "reasoning", "tool_call"]) expect(after5([row(T - 3 * MIN, GO), turn(T, type)], T - 2 * MIN)).toMatchObject({ at: T });
});

test("a known stop stays over a touch, a read that fails and an empty one; a newer row, a turn after it, other words and work since make another one", () => {
  const had = stop(undefined, [row(T, GO)]), touch = T + 3 * HOUR, now = touch + MIN;
  for (const items of [[row(T, GO)], [row(T, GO), row(touch, "other")], [], null]) expect(stop(had, items, touch, now)).toEqual(had);
  expect(stop(had, [row(T, GO), row(touch, GO)], touch, now)).toMatchObject({ at: touch, end: touch + IN });
  for (const [known, items] of [[had, [row(T, GO), turn(touch - MIN)]], [{ ...had, of: "" }, [row(T, GO)]], [{ ...had, of: "other words" }, [row(T, GO)]]] as const) {
    const open = stop(known, [...items], touch, now);
    expect(open).toEqual({ ...known, open: [had.of, now] });
    expect(stop(open, [...items], touch, now + 5 * MIN)).toEqual({ of: had.of, at: touch, end: touch + IN, unit: HOUR });
  }
});

test("only a whole stop is read from a file", () => {
  const good = { of: "", at: 1, end: 2, unit: 3 };
  expect([good, { ...good, open: ["x", 1] }].map(isGoStop)).toEqual([true, true]);
  expect([null, [], "x", {}, { ...good, of: 1 }, { ...good, of: undefined }, { ...good, at: "1" }, { ...good, end: null }, { ...good, unit: NaN }, { ...good, open: "x" }, { ...good, open: [1, 1] }, { ...good, open: ["x"] }].map(isGoStop)).toEqual(Array(12).fill(false));
});
