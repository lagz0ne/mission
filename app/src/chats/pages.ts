import { resource } from "@tinkered/core";

import { board } from "@/board";
import { menuOf, orderLive } from "@/board/order";
import { activeDays, older } from "@/shell/state";

// The missions of the menu and the swipe on a mission's screen (the human, 12-13: "Mission screen: H", swipe between
// missions): in the menu's order, its groups by project as the human set them (src/board/order.ts; the human, 12-14:
// "Categorized the menu mission by project, static position and can change position"); a mission not in that order
// yet first in its project, the newest first, so one just made comes first (bug b-create). Only the active ones (a
// step in the tab's active days, Settings) unless the older are shown: then they come after them, as the menu shows
// them under its older row.

const all = board.live.missions.where({});

/** The missions in swipe order, each its project and slug: the active ones, then the older ones when shown. */
export const pagesOf = resource({
  label: "chats.pages",
  config: {},
  depends: { rows: all, kept: orderLive.order, days: activeDays, wide: older, menu: menuOf },
  factory: ({ rows, kept, days, wide, menu }) => menu.of([...rows.get()], kept.get(), days, wide).pages,
});
