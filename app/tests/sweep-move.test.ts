import { frameMove, type Edge, type Frame, type Next } from "@repo/app/scripts/sweep-move";
import { expect, test } from "vite-plus/test";

// The sweep's visibleMove math (scripts/sweep-move.ts): a scripted scroll and a line that scrolls out are no move; a
// line a reader sees jump is (mission/bugee b-sweep-visible-2).

/** A view from 0 to 800 px, scrolled to `at`, its content `height` tall. */
const frame = (at: number, lines: Edge[], height = 10_000): Frame => ({
  at,
  top: 0,
  bottom: 800,
  height,
  lines,
});

const next = (at: number, lines: Edge[], left: Edge[] = [], height = 10_000): Next => ({
  ...frame(at, lines, height),
  left,
});

/** Lines 1-4 of 100 px from y; `by` moves them all. */
const rows = (y: number, by = 0): Edge[] =>
  [1, 2, 3, 4].map((id, i): Edge => [id, y + i * 100 + by, y + i * 100 + 100 + by]);

test("a scripted scroll is no move, also when a line that scrolled out went far (subagent-find's false spread)", () => {
  // the sweep scrolls up 300 px: the lines still in the view move down 300; one that left it went up 3451
  const was = frame(-1000, [...rows(100), [9, 700, 790]]);
  const now = next(-1300, rows(100, 300), [[9, 700 - 3451, 790 - 3451]]);

  expect(frameMove(was, now, true)).toEqual({ px: 0, row: 1, whole: 300 });
});

test("a hold that throws every line out of the view (the page scrolled, not the sweep) reads the whole move", () => {
  const was = frame(-500, rows(100), 10_000);
  const now = next(-1500, [], rows(100, 1000), 11_000);

  expect(frameMove(was, now, false)).toEqual({ px: 1000, row: 1, whole: 1000 });
  expect(frameMove(was, now, true)).toBeNull();
});

test("a pure scroll with every line in view on both frames is no move", () => {
  expect(frameMove(frame(-500, rows(100)), next(-560, rows(100, 60)), true)?.px).toBe(0);
});

test("a line a reader sees jump 40 px while the view scrolls is a move of 40", () => {
  const was = frame(-500, rows(100));
  const moved = rows(100, 60).map(([id, t, b]): Edge =>
    id === 3 ? [id, t + 40, b + 40] : [id, t, b],
  );

  expect(frameMove(was, next(-560, moved), true)).toEqual({ px: 40, row: 3, whole: 60 });
});

test("pinned (the same scroll top): a line that moves 40 px is 40; one that jumps out of the view still counts", () => {
  const was = frame(0, rows(100));
  const moved = rows(100).map(([id, t, b]): Edge => (id === 2 ? [id, t + 40, b + 40] : [id, t, b]));

  expect(frameMove(was, next(0, moved), false)).toEqual({ px: 40, row: 2, whole: 0 });
  expect(frameMove(was, next(0, rows(100).slice(1), [[1, 100 - 900, 200 - 900]]), false)?.px).toBe(
    900,
  );
});

test("a hold frame (the content grew, the sweep did not scroll) that is off by 30 px reads 30; the same with a scripted scroll reads 0", () => {
  const was = frame(-500, rows(100), 10_000);
  const now = next(-800, rows(100, 30), [], 10_330);

  expect(frameMove(was, now, false)?.px).toBe(30);
  expect(frameMove(was, now, true)?.px).toBe(0);
});

test("a line that only grows at one edge does not move", () => {
  const was = frame(0, rows(100));
  const grown = rows(100).map(([id, t, b]): Edge => (id === 4 ? [id, t, b + 200] : [id, t, b]));

  expect(frameMove(was, next(0, grown), false)?.px).toBe(0);
});

test("its own source runs alone, as the probe runs it in the page", () => {
  const alone = new Function("return " + frameMove.toString())() as typeof frameMove;

  expect(alone(frame(-500, rows(100)), next(-560, rows(100, 60)), true)?.px).toBe(
    frameMove(frame(-500, rows(100)), next(-560, rows(100, 60)), true)?.px,
  );
});
