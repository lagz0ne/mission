import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";

import { board } from "./index";

// Retire from the app (Duke, 12-12: "Not able to retire a mission yet"). `mission retire` refuses a lead at work, and
// a lead is at work most of the time, so the app stops its turn first, as the command's own refusal says (`paseo
// stop`), waits until it is idle, then retires.

/** How long a stopped lead may take to end its turn, and how often the app looks. */
const settle = { ms: 20_000, every: 250 };

/** Stops the mission's lead if it works, then runs `mission retire`: what the command said, as a start's. */
export const retireMission = operation({
  label: "board.retire",
  input: z.object({ project: z.string(), slug: z.string() }),
  depends: {
    agents: agents.controller,
    call: bridge.api["daemon.call"],
    run: board.api["mission.run"],
  },
  run: async ({ agents, call, run }, { input }) => {
    const lead = agents
      .get()
      .find(
        (agent) =>
          agent.labels.role === "lead" &&
          agent.labels.project === input.project &&
          agent.labels.mission === input.slug &&
          agent.status === "running",
      );
    // as the chat's stop (src/paseo/feed.ts): Paseo cancels the lead's turn
    if (lead) await call.run({ input: { method: "cancelAgent", args: [lead.id] } });

    for (
      let waited = 0;
      lead &&
      waited < settle.ms &&
      agents.get().some((one) => one.id === lead.id && one.status === "running");
      waited += settle.every
    ) {
      await new Promise((done) => setTimeout(done, settle.every));
    }

    return run.run({ input: { ...input, goal: "", command: "retire" } });
  },
});
