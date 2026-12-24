import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

// The project a + on a project's head in the missions menu picked for the New mission dialog (the human, 12-15,
// new-new: "per project should instead have a + button, and that one will trigger the new mission for the
// corresponding project"). "" when the dialog was opened from its own button: the dialog picks as before.

/** A project for +, null for a fresh keyboard start, "" when the dialog opens from its own button. */
export const newFor = data<string | null>({ label: "board.newFor", initial: "" });

/** Picks the project the New mission dialog opens with, or none (""). */
export const pickNewFor = operation({
  label: "board.pickNewFor",
  input: z.nullable(z.string()),
  depends: { newFor: newFor.controller },
  run: ({ newFor }, { input }) => {
    newFor.set(input);
    return input;
  },
});

/**
 * The scratch chat a New mission is for (src/chats/scratch-move.ts, the human 12-16: a scratch chat moves "to either
 * mission and to non mission"): its lead gets that chat once it is up (hand-over.ts). "" for none; a shut dialog clears it.
 */
export const newFrom = data({ label: "board.newFrom", initial: "" });
