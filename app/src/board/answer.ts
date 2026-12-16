import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { say } from "@/paseo/feed";

import { board } from "./index";

// The human's answer to an ask: kept on the leg first, so it lasts; then told to the lead, if one runs.

/**
 * The asks answered in this tab, as `<project>/<slug> <leg> <since>`: an answer leaves the ask open until its lead
 * moves the leg on, so the home's deck takes it out at once. `since` is when the leg was asked: the same leg asked
 * again is a new ask, with its box again.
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
    since: z.string(),
    text: z.string(),
    agent: z.string(),
  }),
  // the tab's own cell: Answer runs this inside a session of its own, and a session's write stays in that session
  depends: { note: board.api["ask.answer"], say, answered: answered.atScope.controller },
  run: async ({ note, say, answered }, { input }) => {
    const { agent, since, ...ask } = input;
    const kept = await note.run({ input: ask });
    if (kept.kind === "refused") return kept;

    // answered once it reached where it goes: the leg for the next lead, or the lead; a send that failed keeps its box
    const key = `${input.project}/${input.slug} ${input.leg} ${since}`;
    if (agent === "") {
      answered.set([...answered.get(), key]);
      return kept;
    }

    // the words the lead reads: the leg it answers, and that the ledger has it already
    const text = `Answer to ask ${input.leg} (on the leg as a human: note): ${input.text.trim()}`;
    const sent = await say.run({ input: { agent, text } });
    if (sent.kind === "failed") return sent;

    answered.set([...answered.get(), key]);
    return { kind: "sent" } as const;
  },
});
