import { resource } from "@tinkered/core";

import { board } from "@/board";

// The missions a swipe goes through on a mission's screen (the human, 12-13: "Mission screen: H", swipe between
// missions): every mission not retired, in the board's order: what waits on you, then what moves, then the quiet
// ones, the newest ledger first in each.

const all = board.live.missions.where({});

/** Where a mission sits in the order: what waits on the human first, then what moves, then the rest. */
const band = { ask: 0, now: 1, next: 2, done: 2, cut: 2 } as const;

/** The missions in swipe order, each its project and slug. */
export const pagesOf = resource({
  label: "chats.pages",
  config: {},
  depends: { rows: all },
  factory: ({ rows }) =>
    [...rows.get()]
      .filter((one) => !one.retired)
      .sort((a, b) => band[a.state] - band[b.state] || (a.last < b.last ? 1 : -1))
      .map((one) => ({ project: one.project, slug: one.slug })),
});
