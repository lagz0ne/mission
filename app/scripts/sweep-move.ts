// The sweep's visibleMove math (scripts/sweep.ts probe): how far a chat line a reader sees moved between two drawn
// frames. No side effects and no outside names: the probe runs this function's own source in the page, and a test
// loads it (mission/bugee b-sweep-visible-2).

/** A line by its id, with its top and bottom edge in the window. */
export type Edge = [id: number, top: number, bottom: number];

/** A frame of one scroller: its scroll top, the view's top and bottom, its content height, the lines in the view. */
export interface Frame {
  at: number;
  top: number;
  bottom: number;
  height: number;
  lines: Edge[];
}

/** The next frame, and `left`: where each line of the frame before that is out of the view now went. */
export interface Next extends Frame {
  left: Edge[];
}

/**
 * The largest move between two frames a reader saw, and the line: null when no line was measured. `scripted`: the
 * sweep scrolled this scroller itself (scrollBy) since the frame before.
 * - The same scroll top: each line that was in the view, also one that left it (a jump past the view counts).
 * - A scroll the page made (not scripted): the same, each against how the view moved as a whole.
 * - A scripted scroll: only the lines in the view on both frames, each against how the view moved as a whole (the middle of
 *   their moves), so the scroll itself, and a line that scrolled out, is no move.
 * - A frame whose content height changed while the sweep did not scroll (the chat's hold kept the view): the whole
 *   move is one too, since the hold should have kept the lines still.
 * A line's move is that of its edge, in the view before, nearest to the whole move: a line that grows at one edge does not move.
 */
export function frameMove(
  was: Frame,
  now: Next,
  scripted: boolean,
): { px: number; row: number; whole: number } | null {
  const same = was.at === now.at;
  const inView = (v: number) => v >= was.top && v <= was.bottom;
  const at = new Map(
    (same || !scripted ? [...now.left, ...now.lines] : now.lines).map(([id, top, bottom]) => [
      id,
      [top, bottom],
    ]),
  );

  const lines = was.lines.flatMap(([id, top, bottom]) => {
    const edges = at.get(id) ?? [];
    const seen = [top, bottom].flatMap((v, i) => {
      const e = edges[i];
      return inView(v) && e !== undefined ? [e - v] : [];
    });

    return seen.length ? [{ id, seen }] : [];
  });
  if (!lines.length) return null;

  const sorted = lines.flatMap((one) => one.seen).sort((a, b) => a - b);
  const whole = same ? 0 : (sorted[Math.floor(sorted.length / 2)] ?? 0);
  const off = (d: number) => Math.abs(d - whole);
  const all = lines.map(({ id, seen }) => ({
    id,
    d: seen.reduce((a, b) => (off(b) < off(a) ? b : a)),
  }));
  const far = all.reduce((a, b) => (off(b.d) > off(a.d) ? b : a));

  const held = () => (!scripted && now.height !== was.height ? Math.abs(whole) : 0);
  const px = same ? Math.abs(far.d) : Math.max(off(far.d), held());
  return { px: Math.round(px * 10) / 10, row: far.id, whole };
}
