import { resource } from "@tinkered/core";

import { board } from "@/board";
import { activeDays, older } from "@/shell/state";

// The missions of the menu and the swipe on a mission's screen (the human, 12-13: "Mission screen: H", swipe between
// missions): every mission not retired, in the board's order: what waits on you, then what moves, then the quiet
// ones, the newest ledger first in each; a mission just made, with no road yet, before them all. Only the active ones (a step in the tab's active days, Settings) unless the
// older are shown: then they come after them, in the same order, as the menu shows them under its older row.

const all = board.live.missions.where({});

/** Where a mission sits in the order: what waits on the human first, then what moves, then the rest. */
const band = { ask: 0, now: 1, next: 2, done: 2, cut: 2 } as const;

/** The missions in swipe order, each its project and slug: the active ones, then the older ones when shown. */
export const pagesOf = resource({
  label: "chats.pages",
  config: {},
  depends: { rows: all, days: activeDays, wide: older },
  factory: ({ rows, days, wide }) => {
    const missions = [...rows.get()]
      .filter((one) => !one.retired)
      // a mission with no road yet is one just made (`mission new` wrote its first line): first (bug b-create)
      .map((one) => ({ ...one, rank: one.legs.length === 0 ? -1 : band[one.state] }))
      .sort((a, b) => a.rank - b.rank || (a.last < b.last ? 1 : -1));
    const newest =
      Date.parse(missions.reduce((last, one) => (one.last > last ? one.last : last), "")) || 0;
    const since = new Date(newest - days * 86_400_000).toISOString();
    return [
      ...missions.filter((one) => one.last >= since),
      ...(wide ? missions.filter((one) => one.last < since) : []),
    ].map((one) => ({ project: one.project, slug: one.slug }));
  },
});

/** How many missions not retired are older than the active days: the menu's older row. */
export const olderOf = resource({
  label: "chats.older",
  config: {},
  depends: { rows: all, days: activeDays },
  factory: ({ rows, days }) => {
    const missions = [...rows.get()].filter((one) => !one.retired);
    const newest =
      Date.parse(missions.reduce((last, one) => (one.last > last ? one.last : last), "")) || 0;
    const since = new Date(newest - days * 86_400_000).toISOString();
    return missions.filter((one) => one.last < since).length;
  },
});
