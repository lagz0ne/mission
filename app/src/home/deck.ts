import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { board } from "@/board";
import { answered } from "@/board/answer";

// The home's deck: what waits on you, one decision at a time (Duke, 12-12: "D over E"). The asks of every road, the
// longest waiting first, less the ones answered here; the permissions of agents join them in the screen. Later puts
// a card at the back.

const all = board.live.missions.where({});

/** The cards put at the back, in the order they went there. */
export const later = data<readonly string[]>({ label: "home.later", initial: [] });

/** Puts a card at the back of the deck. */
export const putLater = operation({
  label: "home.putLater",
  input: z.string(),
  depends: { later: later.controller },
  run: ({ later }, { input }) => {
    later.set([...later.get().filter((one) => one !== input), input]);
    return input;
  },
});

/**
 * `loading` until the live board is there, else one line per open ask, `<project>/<slug> <leg>`, the longest
 * waiting first; an ask answered in this tab is out.
 */
export const asksOf = resource({
  label: "home.asks",
  config: {},
  depends: { rows: all, state: board.live.status(all), answered },
  factory: ({ rows, state, answered }) => {
    if (state.get()?.status !== "ready") return "loading";

    const out = new Set(answered);
    // a retired mission's asks wait for its next lead
    return rows
      .get()
      .filter((one) => !one.retired)
      .flatMap((one) =>
        one.legs
          .filter((leg) => leg.state === "ask")
          .map((leg) => ({ key: `${one.project}/${one.slug} ${leg.leg}`, since: leg.since })),
      )
      .filter((ask) => !out.has(ask.key))
      .sort((a, b) => (a.since < b.since ? -1 : 1))
      .map((ask) => ask.key)
      .join("\n");
  },
});

/**
 * What landed on every mission, the newest first: the journal under the deck. Each entry with its day in the local
 * calendar (Today, Yesterday, or its date) and its hour and minute on the local clock, read when it builds.
 */
export const journalOf = resource({
  label: "home.journal",
  config: {},
  depends: { rows: all },
  factory: ({ rows }) => {
    const today = new Date().toDateString();
    const yesterday = new Date(Date.now() - 86_400_000).toDateString();
    const names: Record<string, string> = { [today]: "Today", [yesterday]: "Yesterday" };

    return rows
      .get()
      .flatMap((one) =>
        (one.landed ?? []).map((entry) => {
          const at = new Date(entry.at);
          return {
            ...entry,
            project: one.project,
            slug: one.slug,
            day:
              names[at.toDateString()] ??
              at.toLocaleDateString([], { month: "short", day: "numeric" }),
            clock: at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }),
          };
        }),
      )
      .sort((a, b) => (a.at < b.at ? 1 : -1));
  },
});
