import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { answer } from "./answer";

// The last answer each ask's leg kept, in this tab: a later send the server refuses leaves it in sight, as the leg
// still holds it.

/** An ask's kept answer: the ask (`since` is when the leg was asked) and the text its leg kept. */
type Kept = { project: string; slug: string; leg: string; since: string; text: string };

/** The last answer each ask's leg kept, by the ask. */
export const keptAnswers = data({
  label: "board.kept",
  mode: "keyed",
  key: (one: Kept) => ({ project: one.project, slug: one.slug, leg: one.leg, since: one.since }),
});

/** Sends an answer as `answer` does; once its leg keeps it (not refused), it is the ask's kept answer. */
export const answerAndKeep = operation({
  label: "board.answer.keep",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    leg: z.string(),
    since: z.string(),
    text: z.string(),
    agent: z.string(),
  }),
  depends: { answer, kept: keptAnswers.controller },
  run: async ({ answer, kept }, { input }) => {
    const done = await answer.run({ input });
    if (done.kind === "refused") return done;

    const { agent: _agent, ...ask } = input;
    kept.set(ask);
    return done;
  },
});
