import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { checkMachine, leastBusy, machineReady } from "./machine-ready";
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
  model: "",
  effort: "",
  mode: "",
  modeBase: "",
  revision: 0,
  // A pending Make project survives typing, but never a new entry or another project pick.
  projectRevision: 0,
};

export type Draft = typeof blankDraft;

export const newDraft = data({ label: "board.newDraft", initial: blankDraft });

/** Later edits belong to the next Start, but the scratch chat belongs only to this one. */
export const completeDraft = operation({
  label: "board.completeDraft",
  depends: { making: making.controller, draft: newDraft.controller },
  run: ({ making, draft }) => {
    const sent = making.get();
    draft.update((now) => {
      const next = !sent || sent.revision === now.revision ? blankDraft : { ...now, from: "" };
      return { ...next, projectRevision: now.projectRevision + 1 };
    });
  },
});

export const editDraft = operation({
  label: "board.editDraft",
  input: z.partial(
    z.object({
      initial: z.boolean(),
      project: z.string(),
      host: z.string(),
      slug: z.string(),
      goal: z.string(),
      long: z.boolean(),
      main: z.boolean(),
      model: z.string(),
      effort: z.string(),
      mode: z.string(),
      modeBase: z.string(),
    }),
  ),
  depends: { draft: newDraft.controller, checkMachine, ready: machineReady.controller },
  run: ({ draft, checkMachine, ready }, { input: { initial, ...input } }) => {
    const before = draft.get();
    draft.update((now) => {
      const switched = input.host !== undefined && input.host !== now.host;
      const reset = switched ? { model: "", effort: "" } : {};
      const next = { ...now, ...input, ...reset, revision: now.revision + 1 };
      if (next.project !== now.project) next.projectRevision++;
      return next;
    });

    // All picks go through here, including a newly made project. The form's
    // first default at Home is not a request to look at that machine.
    const { project, host } = draft.get();
    if (project === before.project && host === before.host) return true;
    ready.set(null);
    if (!project || host === leastBusy || (initial && !host)) return true;
    void checkMachine.run({ input: { project, host, again: false } });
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
  depends: {
    making: making.controller,
    draft: newDraft.controller,
    ready: machineReady.controller,
  },
  run: ({ making, draft, ready }, { input }) => {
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
    ready.set(null);
    const { project = "", from = "", goal = "" } = input;
    draft.update((now) => ({
      ...blankDraft,
      project,
      from,
      goal,
      projectRevision: now.projectRevision + 1,
    }));
    return true;
  },
});
