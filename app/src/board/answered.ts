import { data, resource } from "@tinkered/core";

import type { Leg, Mission } from "./contract";

// Whether an ask shows as answered: light, so the menu reads it at start without the answer's send (answer.ts).

/** An ask as its leg says it: its key, and when its answer came (the server's answered; none when none). */
export type AskOf = {
  project: string;
  slug: string;
  leg: string;
  since: string;
  answered?: string;
};

/**
 * An ask this tab still holds: `key` (askKey), its leg as it asked (none when the board had none), and what its
 * last send came to, when it failed.
 */
export type Unsent = {
  readonly key: string;
  readonly asked?: Leg;
  readonly failed?: { readonly kind: "failed"; readonly error: string };
};

/**
 * The asks whose answer this tab has not brought to the lead: on its way, or its send failed. The ledger says answered (a
 * human: note), and a leg that a doer holds is no ask any more, yet this tab keeps the ask open, its box and the error,
 * for a second try (b-answered).
 */
export const unsent = data<readonly Unsent[]>({ label: "board.unsent", initial: [] });

/**
 * How an ask's answer reads: `shown`, whether it shows as answered: its leg says so (the
 * server's answered, from the ledger: after a reload, on another device, by the chat or another lead), and no send of
 * it is on its way or failed in this tab. Answered leaves the red count only: the ask and its box stay.
 */
export const answerSays = resource({
  label: "board.answerSays",
  factory: () => ({
    shown: (ask: AskOf, open: readonly Unsent[]) =>
      !!ask.answered &&
      !open.some((one) => one.key === `${ask.project}/${ask.slug} ${ask.leg} ${ask.since}`),
    /**
     * The state of a mission that waits on nobody, as its server was switched off for good (far.ts): its asks wait for
     * its next lead, as a retired one's do.
     */
    resting: (mission: Mission): Mission["state"] =>
      mission.state === "ask" ? "next" : mission.state,
    /**
     * A mission's state as the menu shows it (red means it waits on the human): `ask` while one of its asks is open,
     * or one this tab could not send, though its leg is with its doer again (list.ts); every ask answered, `now`
     * unless an agent still waits on a permission. A mission whose state is ask with no ask leg to read keeps it. A
     * retired mission's asks wait for its next lead, not on the human: `next`.
     */
    stateOf: (mission: Mission, open: readonly Unsent[], permission = false): Mission["state"] => {
      if (mission.retired && !permission) return mission.state === "ask" ? "next" : mission.state;

      const asks = mission.legs.filter((leg) => leg.state === "ask");
      const waits = mission.legs.some((leg) => {
        // the same rule as shown on an ask leg; on one with its doer, any ask of it
        const since = leg.state === "ask" ? leg.since : "";
        const key = `${mission.project}/${mission.slug} ${leg.leg} ${since}`;
        return (
          (since && !leg.answered) ||
          ((since || leg.state === "now") && open.some((one) => one.key.startsWith(key)))
        );
      });
      return permission || waits ? "ask" : asks[0] ? "now" : mission.state;
    },
  }),
});
