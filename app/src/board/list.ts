import { resource, tag } from "@tinkered/core";

import { activeDays, older } from "@/shell/state";

import { board } from "./index";

// What the Missions list reads: the keys of the missions in their bands, as one string. A row reads
// its own mission, so a change to one mission draws that row again and not the list.

const all = board.live.missions.where({});

/** The band a mission sits in: what waits on the human, what moves, and what is quiet. */
const bandOf = { ask: "asks", now: "moving", next: "quiet", done: "quiet", cut: "quiet" } as const;

const bands = ["asks", "moving", "quiet"] as const;

/** The project the list shows, or `all`. */
const shown = tag<string>({ label: "board.shown" });

/**
 * `loading` until the server answers, `fault` when it cannot, else `ready`, then a line of every
 * project's name, then one line per mission shown: `<band> <project> <slug>`, the bands in order and
 * the newest ledger first in each.
 */
export const order = resource({
  label: "board.order",
  config: { project: shown.required },
  depends: { rows: all, state: board.live.status(all) },
  factory: ({ rows, state }, { config }) => {
    const now = state.get()?.status;
    if (now === "fault") return "fault";
    if (now !== "ready") return "loading";

    const sorted = [...rows.get()].sort((a, b) => (a.last < b.last ? 1 : -1));
    const projects = [...new Set(sorted.map((one) => one.project))].sort();
    const lines = bands.flatMap((band) =>
      sorted
        .filter((one) => bandOf[one.state] === band)
        .filter((one) => config.project === "all" || one.project === config.project)
        .map((one) => `${band} ${one.project} ${one.slug}`),
    );
    return ["ready", projects.join(" "), ...lines].join("\n");
  },
});

/**
 * The Missions list as `order` has it, but only the active missions unless the older ones are shown (the human, 12-13:
 * "keep only those active ... by default 7 days. Further expand onto older missions"). Active: its last step no more
 * than the tab's active days (Settings) before the newest step on the board, which is about now while any lead works.
 * The first line says how many it leaves out: `ready <n>`.
 */
export const activeOrder = resource({
  label: "board.activeOrder",
  config: { project: shown.required },
  depends: { rows: all, state: board.live.status(all), days: activeDays, wide: older },
  factory: ({ rows, state, days, wide }, { config }) => {
    const now = state.get()?.status;
    if (now === "fault") return "fault";
    if (now !== "ready") return "loading";

    const sorted = [...rows.get()].sort((a, b) => (a.last < b.last ? 1 : -1));
    const projects = [...new Set(sorted.map((one) => one.project))].sort();
    const newest = Date.parse(sorted[0]?.last ?? "") || 0;
    const since = new Date(newest - days * 86_400_000).toISOString();
    const mine = sorted.filter((one) => config.project === "all" || one.project === config.project);
    const shown = mine.filter((one) => wide || one.last >= since);
    const lines = bands.flatMap((band) =>
      shown
        .filter((one) => bandOf[one.state] === band)
        .map((one) => `${band} ${one.project} ${one.slug}`),
    );
    return [`ready ${mine.length - shown.length}`, projects.join(" "), ...lines].join("\n");
  },
});
