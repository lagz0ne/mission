import { resource } from "@tinkered/core";

import { board } from "@/board";
import { activeDays, older } from "@/shell/state";

// The missions a swipe goes through on a mission's screen (the human, 12-13: "Mission screen: H", swipe between
// missions): every mission not retired, in the board's order: what waits on you, then what moves, then the quiet
// ones, the newest ledger first in each. Only the active ones (src/board/list.ts, activeOrder) unless the older are
// shown.

const all = board.live.missions.where({});

/** Where a mission sits in the order: what waits on the human first, then what moves, then the rest. */
const band = { ask: 0, now: 1, next: 2, done: 2, cut: 2 } as const;

/** The missions in swipe order, each its project and slug. */
export const pagesOf = resource({
  label: "chats.pages",
  config: {},
  depends: { rows: all, days: activeDays, wide: older },
  factory: ({ rows, days, wide }) => {
    const missions = [...rows.get()].filter((one) => !one.retired);
    const newest = Date.parse(missions.reduce((last, one) => (one.last > last ? one.last : last), "")) || 0;
    const since = new Date(newest - days * 86_400_000).toISOString();
    return missions
      .filter((one) => wide || one.last >= since)
      .sort((a, b) => band[a.state] - band[b.state] || (a.last < b.last ? 1 : -1))
      .map((one) => ({ project: one.project, slug: one.slug }));
  },
});
