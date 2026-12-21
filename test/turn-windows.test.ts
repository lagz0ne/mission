// scripts/turn-windows.ts: the windows of mission/mediator-2's speed marks, and turns per hour in each.
import { expect, test } from "bun:test";

import { MARKS, perHour, speedTable, windowsOf } from "../scripts/turn-windows.ts";

const since = Date.parse("2026-12-21T06:00:00Z"), at = (hm: string): number => Date.parse("2026-12-21T" + hm + ":00Z");

test("the old four windows stay; 12:38-13:05, 13:05-14:00 and after 14:00 are new", () => {
  expect(MARKS).toMatchObject({ holdJobs: "13:05", pairs: "14:00" });
  expect(windowsOf(since)).toEqual([
    ["before 10:33", since, at("10:33")], ["10:33-11:20", at("10:33"), at("11:20")], ["11:20-12:38", at("11:20"), at("12:38")], ["after 12:38", at("12:38"), Infinity],
    ["12:38-13:05", at("12:38"), at("13:05")], ["13:05-14:00", at("13:05"), at("14:00")], ["after 14:00", at("14:00"), Infinity],
  ]);
});

test("turns per hour: over the hours measured, from since and to now at most", () => {
  expect(perHour(11, at("13:05"), at("14:00"), since, at("15:00"))).toBe(12);
  // the open window: 14:00 to now (14:30)
  expect(perHour(6, at("14:00"), Infinity, since, at("14:30"))).toBe(12);
  // a window that starts before since counts from since
  expect(perHour(9, at("05:00"), at("09:00"), since, at("15:00"))).toBe(3);
  expect(perHour(3, at("16:00"), Infinity, since, at("15:00"))).toBeNull();
});

test("the table: a line each window and host, a dash for none", () => {
  const w = windowsOf(since).slice(5);
  const out = speedTable({ smith: { "13:05-14:00": { leads: 2, turns: 11, turnMedS: 40.5, turnsPerHour: 12 } }, vibea: {} }, w, ["smith", "vibea"]);
  const lines = out.split("\n");
  expect(lines[0]).toMatch(/^window\s+host\s+leads\s+turns\s+turn med s\s+turns\/h$/);
  expect(lines[1]).toMatch(/^13:05-14:00\s+smith\s+2\s+11\s+40\.5\s+12$/);
  expect(lines[2]).toMatch(/^13:05-14:00\s+vibea\s+0\s+0\s+-\s+-$/);
  expect(lines[4]).toMatch(/^after 14:00\s+vibea\s+0\s+0\s+-\s+-$/);
});
