import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { stop } from "@/paseo/feed";
import { leadOf } from "@/paseo/lead-of";
import { go } from "@/paseo/state";

import { retiring, retiringHold } from "./admin";
import { board } from "./index";

// Retire from the app (Duke, 12-12: "Not able to retire a mission yet"). `mission retire` refuses a lead at work, and
// a lead is at work most of the time, so the app stops its turn first, as the command's own refusal says (`paseo
// stop`), waits until it is idle, then retires. A mission retired leaves its page: the app goes to "/", the next
// mission (Duke, 12-13: "When retire, the page stay at the mission, should go back to main"). Its lead is the one
// leadOf gives, here or on a linked host (bugee xr2 item 5): its stop goes through its host, as the chat's does.

/** How long a stopped lead may take to end its turn, and how often the app looks. */
const settle = { ms: 20_000, every: 250 };

/**
 * Stops the mission's lead if it works, then runs `mission retire`: what the command said, as a start's. Retired, it
 * goes to "/"; a retire that did not go stays, and says why.
 */
export const retireMission = operation({
  label: "board.retire",
  input: z.object({ project: z.string(), slug: z.string() }),
  depends: {
    agents: agents.controller,
    far: bridge.live.farLeads.where({}),
    pick: leadOf,
    halt: stop,
    held: retiring.controller,
    holds: retiringHold,
    run: board.api["mission.run"],
    go,
  },
  run: async ({ agents, far, pick, halt, held, holds, run, go }, { input }) => {
    const key = `${input.project}/${input.slug}`;
    const picked = () => pick.of({ ...input, agents: agents.get(), far: far.get(), reach: "on" });
    const now = () => pick.agentOf(picked());
    const serverOf = () => pick.farOf(picked())?.server ?? "";
    // a lead on a host out of reach cannot be stopped now: its row is the last seen (mission retire says what it can)
    const reached = () => !pick.farOf(picked())?.stale;
    const lead = now()?.id ?? "";
    const working = () =>
      lead !== "" && now()?.id === lead && now()?.status === "running" && reached();
    // this retire's own hold: another mission's retire keeps its own
    const keep = (done: boolean) => held.set({ ...held.get(), [key]: { lead, done } });
    const drop = () =>
      held.set(Object.fromEntries(Object.entries(held.get()).filter(([one]) => one !== key)));

    const retire = async () => {
      // as the chat's stop (src/paseo/feed.ts): Paseo cancels the lead's turn, through its host for a far lead
      if (working()) await halt.run({ input: { agent: lead, server: serverOf() } });

      for (let waited = 0; waited < settle.ms && working(); waited += settle.every) {
        await new Promise((done) => setTimeout(done, settle.every));
      }

      const said = await run.run({ input: { ...input, goal: "", command: "retire" } });
      const went = said.kind === "ran" && said.code === 0;
      // one that went is done: its page goes to "/" and puts it away as it goes; no page shows it, away now
      if (went && holds.shown(key)) keep(true);
      else drop();
      if (went) go("/");
      return said;
    };

    // one retire of a mission at a time: a second would share its hold
    if (held.get()[key]?.done === false) {
      return { kind: "failed", why: `A retire of ${key} runs already` } as const;
    }

    keep(false);
    // a call that throws (the link drops) puts the hold away too, and throws on
    return retire().catch((error: unknown) => {
      drop();
      throw error;
    });
  },
});
