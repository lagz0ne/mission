import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { board } from "./index";

// A new mission from the app: `mission new <project>/<slug> "<goal>"` on the server. Its answer keeps the key, so the
// form can open the new mission's chat.

/** Runs `mission new`, and says what it said with the mission it made. */
export const newMission = operation({
  label: "board.newMission",
  input: z.object({ project: z.string(), slug: z.string(), goal: z.string() }),
  depends: { life: board.api["mission.run"] },
  run: async ({ life }, { input }) => {
    const ran = await life.run({ input: { ...input, command: "new" } });
    return { ...ran, project: input.project, slug: input.slug };
  },
});
