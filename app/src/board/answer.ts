import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { say } from "@/paseo/feed";

import { answerSays, unsent } from "./answered";
import { board } from "./index";

// The human's answer to an ask: kept on the leg first, so it lasts; then told to the lead, if one runs.

/**
 * Keeps the answer on its leg as `mission note` would, then sends it to the mission's lead (`agent`,
 * "" for none) as `mission send` would. With no lead it stays on the leg for the next one.
 */
export const answer = operation({
  label: "board.answer",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    leg: z.string(),
    since: z.string(),
    text: z.string(),
    agent: z.string(),
  }),
  depends: {
    note: board.api["ask.answer"],
    say,
    unsent: unsent.controller,
    says: answerSays,
  },
  run: async ({ note, say, unsent, says }, { input }) => {
    const { agent, since: _since, ...ask } = input;
    const kept = await note.run({ input: ask });
    if (kept.kind === "refused") return kept;

    // answered once it reached where it goes: the leg for the next lead, or the lead; until the lead has it, this tab
    // keeps it open (the ledger already says answered), and a send that failed keeps its box
    const key = says.key(input);
    if (agent === "") {
      unsent.update((all) => all.filter((one) => one !== key));
      return kept;
    }

    unsent.update((all) => [...all.filter((one) => one !== key), key]);

    // the words the lead reads: the leg it answers, and that the ledger has it already
    const text = `Answer to ask ${input.leg} (on the leg as a human: note): ${input.text.trim()}`;
    // Pictures beside the chat draft belong to that draft, even when this answer goes to the same lead.
    const sent = await say.run({ input: { agent, text, images: [] } });
    if (sent.kind === "failed") return sent;

    unsent.update((all) => all.filter((one) => one !== key));
    return { kind: "sent" } as const;
  },
});
