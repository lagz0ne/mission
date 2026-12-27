import { resource } from "@tinkered/core";

import { answerSays, questionOf, type AskOf, type Unsent } from "./answered";
import type { Mission } from "./contract";
import { board } from "./index";

// What a mission asks the human, and which projects have a mission.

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
  depends: { questionOf },
  factory:
    ({ questionOf }) =>
    (mission: Mission, open: readonly Unsent[]) =>
      mission.legs.flatMap((leg) => {
        if (leg.state === "ask") return questionOf(leg);

        const ask = `${mission.project}/${mission.slug} ${leg.leg} `;
        return (leg.state === "now" && open.find((one) => one.key.startsWith(ask))?.asked) || [];
      }),
});

/**
 * The asks of a mission that wait on the human (the human, 12-25: the asks had "a lot of redundants"): no answered one,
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

/**
 * `loading` until the server answers, `fault` when it cannot, else `ready`, then a line of the name of every project
 * with a mission.
 */
export const listed = resource({
  label: "board.listed",
  config: {},
  depends: { rows: all, state: board.live.status(all) },
  factory: ({ rows, state }) => {
    const now = state.get()?.status;
    if (now === "fault") return "fault";
    if (now !== "ready") return "loading";

    const missions = [...rows.get()].filter((one) => one.slug !== "reporter");
    return `ready\n${[...new Set(missions.map((one) => one.project))].sort().join(" ")}`;
  },
});
