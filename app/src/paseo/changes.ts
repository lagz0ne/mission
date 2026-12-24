import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { readFault } from "./read-fault";

// A workspace's changes, as Paseo's app shows them (P2 git; the mission page: git maps to a Mission view): the files
// changed, each with its lines added and taken, and its diff a tap away. Paseo reads them (getCheckoutDiff): the ones
// not committed yet, or all the branch has against its base. Read when the list opens and at a tap on a mode, never
// watched: a phone's battery pays nothing while it is folded (Done when 9).

/** Which changes: the ones not committed yet, or the branch's against its base. */
export const diffModes = ["uncommitted", "base"] as const;

export type DiffMode = (typeof diffModes)[number];

/** One line of a diff: added, taken, kept around them, or a hunk's head. */
export type DiffLine = { type: string; content: string };

/** One changed file. `status` is `too_large` or `binary` when Paseo gives no lines. */
export type ChangedFile = {
  path: string;
  isNew: boolean;
  isDeleted: boolean;
  additions: number;
  deletions: number;
  status: string;
  lines: readonly DiffLine[];
};

/** A workspace's changes in one mode, as last read. */
export type Changes = {
  dir: string;
  mode: DiffMode;
  state: "reading" | "read" | "failed";
  files: readonly ChangedFile[];
  error: string;
};

/** Each workspace's changes, by its folder and the mode. */
export const changes = data({
  label: "paseo.changes",
  mode: "keyed",
  key: (one: Changes) => ({ dir: one.dir, mode: one.mode }),
});

/** The mode the lists show, the same for each workspace. */
export const changesMode = data<DiffMode>({ label: "paseo.changes.mode", initial: "uncommitted" });

/** The workspaces whose Changes are open, by folder: a folded one draws and reads nothing. */
export const openChanges = data<readonly string[]>({ label: "paseo.changes.shown", initial: [] });

/** The files whose diff is open, each as `<dir>\n<path>`: a closed one draws no lines. */
export const openDiffs = data<readonly string[]>({ label: "paseo.changes.open", initial: [] });

/** Opens a file's diff, or closes it. */
export const toggleDiff = operation({
  label: "paseo.changes.toggle",
  input: z.object({ dir: z.string(), path: z.string() }),
  depends: { open: openDiffs.controller },
  run: ({ open }, { input: { dir, path } }) => {
    const one = `${dir}\n${path}`;
    if (open.get().includes(one)) {
      open.set(open.get().filter((other) => other !== one));
      return { kind: "closed" } as const;
    }

    open.set([...open.get(), one]);
    return { kind: "opened" } as const;
  },
});

/** What Paseo answers: its files, each with its hunks; or an error. */
const diffed = z.object({
  files: z.array(
    z.object({
      path: z.string(),
      isNew: z.boolean(),
      isDeleted: z.boolean(),
      additions: z.number(),
      deletions: z.number(),
      status: z.optional(z.string()),
      hunks: z.array(z.object({ lines: z.array(z.object({ type: z.string(), content: z.string() })) })),
    }),
  ),
  error: z.optional(z.nullable(z.object({ message: z.string() }))),
});

/** Reads a workspace's changes in a mode, and shows that mode. */
export const readChanges = operation({
  label: "paseo.changes.read",
  input: z.object({ dir: z.string(), mode: z.enum(diffModes) }),
  depends: { readFault, call: bridge.api["daemon.call"], changes: changes.controller, shown: changesMode.controller },
  run: async ({ readFault, call, changes, shown }, { input: { dir, mode } }) => {
    shown.set(mode);
    changes.set({ dir, mode, state: "reading", files: [], error: "" });

    const answer = await call
      .run({ input: { method: "getCheckoutDiff", args: [dir, { mode }] } })
      .catch(readFault);
    if (answer.kind === "failed") {
      changes.set({ dir, mode, state: "failed", files: [], error: answer.error });
      return answer;
    }

    const read = diffed.safeParse(answer.value);
    const error = read.success ? (read.data.error?.message ?? "") : "Paseo's answer did not read";
    if (!read.success || error) {
      changes.set({ dir, mode, state: "failed", files: [], error });
      return { kind: "refused", error } as const;
    }

    // a hunk's head (its @@ line) comes from Paseo as a line of type header
    const files = read.data.files.map((file) => ({
      path: file.path,
      isNew: file.isNew,
      isDeleted: file.isDeleted,
      additions: file.additions,
      deletions: file.deletions,
      status: file.status ?? "ok",
      lines: file.hunks.flatMap((hunk) => hunk.lines),
    }));
    changes.set({ dir, mode, state: "read", files, error: "" });
    return { kind: "read", files: files.length } as const;
  },
});

/** Opens a workspace's Changes, and reads them in the mode shown; or folds them. */
export const foldChanges = operation({
  label: "paseo.changes.fold",
  input: z.object({ dir: z.string(), open: z.boolean() }),
  depends: { shown: openChanges.controller, mode: changesMode.controller, read: readChanges },
  run: async ({ shown, mode, read }, { input: { dir, open } }) => {
    shown.set([...shown.get().filter((one) => one !== dir), ...(open ? [dir] : [])]);
    if (!open) return { kind: "folded" } as const;

    return read.run({ input: { dir, mode: mode.get() } });
  },
});
