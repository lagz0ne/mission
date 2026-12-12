import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { say } from "@/paseo/feed";

import { board } from "./index";

// The human's answer to an ask: kept on the leg first, so it lasts; then told to the lead, if one runs.

/**
 * The asks answered in this tab, as `<project>/<slug> <leg>`: an answer leaves the ask open until its lead moves the
 * leg on, so the home's deck takes it out at once.
 */
export const answered = data<readonly string[]>({ label: "board.answered", initial: [] });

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
    text: z.string(),
    agent: z.string(),
  }),
  depends: { note: board.api["ask.answer"], say, answered: answered.controller },
  run: async ({ note, say, answered }, { input }) => {
    const { agent, ...ask } = input;
    const kept = await note.run({ input: ask });
    if (kept.kind === "refused") return kept;

    answered.set([...answered.get(), `${input.project}/${input.slug} ${input.leg}`]);
    if (agent === "") return kept;

    // the words the lead reads: the leg it answers, and that the ledger has it already
    const text = `Answer to ask ${input.leg} (on the leg as a human: note): ${input.text.trim()}`;
    const sent = await say.run({ input: { agent, text } });
    return sent.kind === "failed" ? sent : ({ kind: "sent" } as const);
  },
});
