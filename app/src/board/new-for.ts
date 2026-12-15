import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

// The project a + on a project's head in the missions menu picked for the New mission dialog (the human, 12-15,
// new-new: "per project should instead have a + button, and that one will trigger the new mission for the
// corresponding project"). "" when the dialog was opened from its own button: the dialog picks as before.

/** The project the dialog opens with; "" for none. */
export const newFor = data({ label: "board.newFor", initial: "" });

/** Picks the project the New mission dialog opens with, or none (""). */
export const pickNewFor = operation({
  label: "board.pickNewFor",
  input: z.string(),
  depends: { newFor: newFor.controller },
  run: ({ newFor }, { input }) => {
    newFor.set(input);
    return input;
  },
});
