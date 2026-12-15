import { operation, resource } from "@tinkered/core";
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

const all = bridge.live.workspaces.where({});

/**
 * What the Workspaces screen lists: `loading` until the server's answer is in (as it opens, and again after Back: the
 * last reader let the part go), `fault` when it cannot answer (the rows it had stay: a deploy or a phone asleep drops
 * the link a while), else `ready` with every workspace. Only a `ready` with none is "No workspaces yet."
 */
export const spacesShown = resource({
  label: "paseo.spaces.shown",
  config: {},
  depends: { rows: all, state: bridge.live.status(all) },
  factory: ({ rows, state }) => {
    const now = state.get()?.status;
    if (now === "fault") return { kind: "fault", rows: rows.get() } as const;
    if (now !== "ready") return { kind: "loading" } as const;
    return { kind: "ready", rows: rows.get() } as const;
  },
});

/**
 * Holds the workspaces from the tab's start to its end, so every screen that reads them finds them `ready`: a brief
 * draws its workspace over its road at once, from the page's first data or the last answer, also after another screen
 * (Tinker: hold a remote part before the page reads it). Unheld, the part went with its last reader and came back
 * `loading`, and the workspace box came in over the road (the sweep, run 26, a phone: 224 px, 0.15).
 */
export const holdSpaces = resource({
  label: "paseo.spaces.held",
  depends: { shown: spacesShown({}) },
  factory: ({ shown }, { defer }) => {
    defer(shown.watch(() => undefined));
    return true;
  },
});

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
