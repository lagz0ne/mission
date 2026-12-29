import { operation } from "@tinkered/core";

import { bridge } from "@/paseo/bridge";

import { board } from ".";
import { boardApi } from "./contract";

/** Asks the server whether the ask or pin a waited reply names still stands. */
export const questionStands = operation({
  label: "board.questionStands",
  input: boardApi["question.stands"].input,
  depends: { stands: board.api["question.stands"] },
  run: ({ stands }, { input }) => stands.run({ input }),
});

/** A check's answer, with a link fault that sent nothing and any other fault told apart. */
export const questionCheck = operation({
  label: "board.questionCheck",
  input: boardApi["question.stands"].input,
  depends: { stands: questionStands },
  run: async ({ stands }, { input }) => {
    try {
      return await stands.run({ input });
    } catch (failed: unknown) {
      if (bridge.api.fault.is(failed) && failed.fault === "link" && failed.sent === false) {
        return { kind: "link" } as const;
      }
      return { kind: "failed" } as const;
    }
  },
});
