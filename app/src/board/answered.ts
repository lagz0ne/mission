import { data, resource } from "@tinkered/core";

import type { Mission } from "./contract";

// Whether an ask shows as answered: light, so the menu reads it at start without the answer's send (answer.ts).

/**
 * The asks whose answer is on the leg but not with the lead in this tab, as `<project>/<slug> <leg> <since>`: on its way
 * to the lead, or its send failed. The ledger says answered (a human: note), yet this tab keeps the ask open, its box
 * and the error, for a second try (b-answered).
 */
export const unsent = data<readonly string[]>({ label: "board.unsent", initial: [] });

/** An ask as its leg says it: its key, and when its answer came (the server's answered; none when none). */
type AskOf = { project: string; slug: string; leg: string; since: string; answered?: string };

/**
 * How an ask's answer reads: `key`, its key in unsent; `shown`, whether it shows as answered: its leg says so (the
 * server's answered, from the ledger: after a reload, on another device, by the chat or another lead), and no send of
 * it is on its way or failed in this tab. Answered leaves the red count only: the ask and its box stay.
 */
export const answerSays = resource({
  label: "board.answerSays",
  factory: () => ({
    key: (ask: AskOf) => `${ask.project}/${ask.slug} ${ask.leg} ${ask.since}`,
    shown: (ask: AskOf, open: readonly string[]) =>
      ask.answered !== undefined &&
      !open.includes(`${ask.project}/${ask.slug} ${ask.leg} ${ask.since}`),
    /**
     * A mission's state as the menu shows it (red means it waits on the human): `ask` while one of its asks is open;
     * every ask answered, `now` unless an agent still waits on a permission. A mission whose state is ask with no ask leg to read keeps it.
     */
    stateOf: (mission: Mission, open: readonly string[], permission = false): Mission["state"] => {
      if (permission) return "ask";
      const asks = mission.legs.filter((leg) => leg.state === "ask");
      // the same rule as shown, on each ask leg
      const answered = asks.filter(
        (leg) =>
          leg.answered !== undefined &&
          !open.includes(`${mission.project}/${mission.slug} ${leg.leg} ${leg.since}`),
      );
      return mission.state === "ask" && asks.length > 0 && answered.length === asks.length
        ? "now"
        : mission.state;
    },
  }),
});
