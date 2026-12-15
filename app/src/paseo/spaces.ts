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
 * The order one visit of the Workspaces screen holds: its projects' names and its workspaces' ids, each in the order
 * drawn. It lives while the screen reads `spacesListed` and goes with it, so the next visit starts empty and sorts again.
 */
const spacesVisit = resource({
  label: "paseo.spaces.visit",
  config: {},
  factory: () => ({ projects: new Array<string>(), ids: new Array<string>() }),
});

/**
 * What the Workspaces screen draws, by project: sorted newest-first once, as it opens (a project by its newest
 * workspace), then held while it stays open, so no section and no row jumps while the human looks (the human, 12-15).
 * A workspace or project that comes while open goes last (its project's last, or the list's); one that goes leaves, and
 * a project with none left goes. `loading` and `fault` as `spacesShown`.
 */
export const spacesListed = resource({
  label: "paseo.spaces.listed",
  config: {},
  depends: { shown: spacesShown({}), visit: spacesVisit({}) },
  factory: ({ shown, visit }) => {
    const now = shown.get();
    if (now.kind === "loading") return now;

    const held = visit.get();
    const byId = new Map(now.rows.map((one) => [one.id, one]));
    const kept = held.ids.filter((id) => byId.has(id));
    const known = new Set(kept);
    const fresh = now.rows
      .filter((one) => !known.has(one.id))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .map((one) => one.id);
    const ids = [...kept, ...fresh];
    const rows = ids.flatMap((id) => byId.get(id) ?? []);
    const present = new Set(rows.map((one) => one.project));
    const names = held.projects.filter((name) => present.has(name));
    const order = [...names, ...[...present].filter((name) => !names.includes(name))];
    // The visit's value is written here, in another resource's build: safe, as the write depends only on the rows (a
    // build again on the same rows writes the same order), and the order starts over only because the visit's entry
    // leaves the scope with the screen's last read (the away-and-back test pins that). A fault, or an answer with no
    // rows (a reconnect's first word), leaves the held order as it was, so the full answer after it is not sorted again.
    if (now.kind === "ready" && rows.length) {
      held.ids = ids;
      held.projects = order;
    }
    const projects = order.map((name) => ({
      name,
      rows: rows.filter((one) => one.project === name),
    }));
    return { kind: now.kind, projects } as const;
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
