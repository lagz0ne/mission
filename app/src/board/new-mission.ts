import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { go } from "@/paseo/state";

import { board } from "./index";

// A new mission from the app: `mission new <project>/<slug> "<goal>"` on the server. Made, its dialog shuts and the
// app opens the new mission's chat (bug b-create, the human 12-14: the dialog stayed open, and nothing led to it).

/** The New mission dialog: open or shut. */
export const newOpen = data({ label: "board.newOpen", initial: false });

/** Opens or shuts the New mission dialog, as the dialog asks. */
export const setNewOpen = operation({
  label: "board.setNewOpen",
  input: z.boolean(),
  depends: { open: newOpen.controller },
  run: ({ open }, { input }) => {
    open.set(input);
    return input;
  },
});

/** Runs `mission new`, and says what it said with the mission it made; made, the dialog shuts and its chat opens. */
export const newMission = operation({
  label: "board.newMission",
  input: z.object({ project: z.string(), slug: z.string(), goal: z.string() }),
  depends: { life: board.api["mission.run"], open: newOpen.controller, go },
  run: async ({ life, open, go }, { input }) => {
    const ran = await life.run({ input: { ...input, command: "new" } });
    if (ran.kind === "ran" && ran.code === 0) {
      open.set(false);
      go(`/m/${input.project}/${input.slug}`);
    }
    return { ...ran, project: input.project, slug: input.slug };
  },
});
