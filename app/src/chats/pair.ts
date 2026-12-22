import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

// A mission's doer on the one mission screen (pair-phone; the human, 12-22 04:3x and 05:5x): the lead's chat fills the
// screen, and the doer's row over its box opens the doer: wide, docked in the brief; on a phone, full screen with
// "‹ Lead" back. None kept: the lead's chat alone.

/**
 * How a mission's doer shows, by mission ("<project>/<slug>"): docked in the brief; full screen (a phone); in the main
 * place, over the lead's chat, as the brief's switch puts it (wide, doer-controls B); none: not shown.
 */
export const doerShown = data<Readonly<Record<string, "dock" | "full" | "main">>>({
  label: "chats.doerShown",
  initial: {},
});

/** Shows a mission's doer docked, full screen or in the main place, or shuts it (""). */
export const showDoer = operation({
  label: "chats.showDoer",
  input: z.object({ key: z.string(), how: z.enum(["dock", "full", "main", ""]) }),
  depends: { shown: doerShown.controller },
  run: ({ shown }, { input }) => {
    shown.update((all) => {
      const rest = Object.fromEntries(Object.entries(all).filter(([key]) => key !== input.key));
      return input.how === "" ? rest : { ...rest, [input.key]: input.how };
    });
    return input.how;
  },
});
