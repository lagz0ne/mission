import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";

// Paseo's workspaces and their labels, as Paseo's app has them (P2; the human, 12-13: "workspaces with their labels").
// Paseo gives labels to workspaces, not to agents: a label is a name and one of ten colours, and it comes to be when a
// workspace first takes it (setWorkspaceLabel). The server mirrors both (bridge.server.ts, spaceMirror); a screen that
// reads them (bridge.live.workspaces, bridge.live.labels) holds their stream, and lets go when it goes.

/** Paseo's ten label colours, in its order. */
export const hues = [
  "violet",
  "sky",
  "emerald",
  "orange",
  "pink",
  "indigo",
  "teal",
  "red",
  "amber",
  "blue",
] as const;

/** Gives a workspace a label (a new name makes the label, in `color`), or takes it off. */
export const labelSpace = operation({
  label: "paseo.spaces.label",
  input: z.object({
    workspace: z.string(),
    name: z.string().check(z.minLength(1)),
    color: z.string(),
    assigned: z.boolean(),
  }),
  depends: { call: bridge.api["daemon.call"] },
  run: async ({ call }, { input }) => {
    const answer = await call.run({
      input: {
        method: "setWorkspaceLabel",
        args: [
          {
            workspaceId: input.workspace,
            label: { name: input.name, color: input.color },
            assigned: input.assigned,
          },
        ],
      },
    });
    return answer.kind === "failed" ? answer : ({ kind: "labelled" } as const);
  },
});
