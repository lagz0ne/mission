import { resource, tag } from "@tinkered/core";

import { answerSays, type AskOf, type Unsent, unsent } from "./answered";
import type { Mission } from "./contract";
import { board } from "./index";

// What the Missions list reads: the keys of the missions in their bands, as one string. A row reads
// its own mission, so a change to one mission draws that row again and not the list.

const all = board.live.missions.where({});

/** An ask's key in unsent, as the menu's rule reads it too (answerSays). */
export const askKey = resource({
  label: "board.askKey",
  factory: () => (ask: AskOf) => `${ask.project}/${ask.slug} ${ask.leg} ${ask.since}`,
});

/**
 * A mission's asks, in road order: its legs in state ask, and each one this tab still holds (unsent) whose answer moved
 * the leg back to its doer ("now"), as it asked. An ask's key starts with its mission and its leg.
 */
export const asksOf = resource({
  label: "board.asksOf",
  factory: () => (mission: Mission, open: readonly Unsent[]) =>
    mission.legs.flatMap((leg) => {
      if (leg.state === "ask") return leg;

      const ask = `${mission.project}/${mission.slug} ${leg.leg} `;
      return (leg.state === "now" && open.find((one) => one.key.startsWith(ask))?.asked) || [];
    }),
});

/**
 * The asks of a mission that wait on the human (the human, 12-25: Asks "has a lot of redundants"): no answered one,
 * which waits on the lead, and none of a retired mission, whose asks wait for its next lead. asksOf has them all, for
 * the mission's own page.
 */
export const waitsOf = resource({
  label: "board.waitsOf",
  depends: { asks: asksOf, says: answerSays },
  factory:
    ({ asks, says }) =>
    (mission: Mission, open: readonly Unsent[]) => {
      if (mission.retired) return [];

      const { project, slug } = mission;
      return asks(mission, open).filter((leg) => !says.shown({ project, slug, ...leg }, open));
    },
});

/** The band a mission sits in, when none of its asks waits on the human: what moves, and what is quiet. */
const bandOf = {
  ask: "moving",
  now: "moving",
  next: "quiet",
  done: "quiet",
  cut: "quiet",
} as const;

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
  depends: { rows: all, state: board.live.status(all), open: unsent, waits: waitsOf },
  factory: ({ rows, state, open, waits }, { config }) => {
    const now = state.get()?.status;
    if (now === "fault") return "fault";
    if (now !== "ready") return "loading";

    const sorted = [...rows.get()]
      .filter((one) => one.slug !== "reporter")
      .sort((a, b) => (a.last < b.last ? 1 : -1));
    const projects = [...new Set(sorted.map((one) => one.project))].sort();
    const lines = bands.flatMap((band) =>
      sorted
        // an ask this tab could not send still waits here, though its leg moved on
        .filter((one) => (waits(one, open).length > 0 ? "asks" : bandOf[one.state]) === band)
        .filter((one) => config.project === "all" || one.project === config.project)
        .map((one) => `${band} ${one.project} ${one.slug}`),
    );
    return ["ready", projects.join(" "), ...lines].join("\n");
  },
});
