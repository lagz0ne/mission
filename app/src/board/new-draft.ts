import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Making } from "./new-mission";

export const making = data<Making | null>({ label: "board.making", initial: null });

export const blankDraft = {
  from: "",
  main: false,
  project: "",
  host: "",
  slug: "",
  goal: "",
  long: false,
  doer: true,
  model: "",
  effort: "",
  mode: "",
  revision: 0,
};

export type Draft = typeof blankDraft;

export const newDraft = data({ label: "board.newDraft", initial: blankDraft });

export const editDraft = operation({
  label: "board.editDraft",
  input: z.partial(
    z.object({
      project: z.string(),
      host: z.string(),
      slug: z.string(),
      goal: z.string(),
      long: z.boolean(),
      main: z.boolean(),
      doer: z.boolean(),
      model: z.string(),
      effort: z.string(),
      mode: z.string(),
    }),
  ),
  depends: { draft: newDraft.controller },
  run: ({ draft }, { input }) => {
    draft.update((now) => {
      const switched = input.host !== undefined && input.host !== now.host;
      const reset = switched ? { model: "", effort: "" } : {};
      return { ...now, ...input, ...reset, revision: now.revision + 1 };
    });
    return true;
  },
});

// Reopening never writes the draft. Only a fresh entry or an explicit discard can replace
// it while a request exists, and a pending or uncertain Start cannot be bypassed by a shortcut.
export const freshNew = operation({
  label: "board.freshNew",
  input: z.object({
    project: z.optional(z.string()),
    from: z.optional(z.string()),
    goal: z.optional(z.string()),
    discard: z.optional(z.object({ project: z.string(), slug: z.string() })),
  }),
  depends: { making: making.controller, draft: newDraft.controller },
  run: ({ making, draft }, { input }) => {
    const now = making.get();
    const refused = () => now?.failed && !now.pick && !now.finish;
    const canLeave = () => {
      if (input.discard) {
        return (
          now?.failed && now.project === input.discard.project && now.slug === input.discard.slug
        );
      }
      return !now || now.step === "ready" || refused();
    };
    if (!canLeave()) return false;

    making.set(null);
    const { project = "", from = "", goal = "" } = input;
    draft.set({ ...blankDraft, project, from, goal });
    return true;
  },
});
