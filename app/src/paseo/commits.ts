import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { readFault } from "./read-fault";
import type { ChangedFile } from "./changes";

// A workspace's commits, as Paseo's app shows them (P2 git): the branch's newest commits, each with the files it
// changed, and a file's diff in that commit a tap away (listCheckoutCommits, getCommitFileDiff). Read when the list
// opens, never watched: a folded list costs a phone nothing (Done when 9).

/** A file a commit changed, with its lines added and taken. */
export type CommitFile = { path: string; additions: number; deletions: number; status: string };

/** One commit: who made it when, what it says, whether it is pushed or on the base already. */
export type Commit = {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  date: string;
  pushed: boolean;
  onBase: boolean;
  files: readonly CommitFile[];
};

/** A workspace's commits as last read. */
export type Commits = {
  dir: string;
  state: "reading" | "read" | "failed";
  base: string;
  commits: readonly Commit[];
  error: string;
};

export const commitLists = data({
  label: "paseo.commits",
  mode: "keyed",
  key: (one: Commits) => ({ dir: one.dir }),
});

/** The workspaces whose Commits are open, by folder. */
export const openCommits = data<readonly string[]>({ label: "paseo.commits.shown", initial: [] });

/** The commits and files open, each as `<dir>\n<sha>` or `<dir>\n<sha>\n<path>`. */
export const openCommitParts = data<readonly string[]>({ label: "paseo.commits.open", initial: [] });

/** A file's diff in a commit, as read: none yet while it reads. */
export type CommitDiff = { dir: string; sha: string; path: string; file: ChangedFile | null; error: string };

export const commitDiffs = data({
  label: "paseo.commits.diffs",
  mode: "keyed",
  key: (one: CommitDiff) => ({ dir: one.dir, sha: one.sha, path: one.path }),
});

/** What Paseo lists. */
const listed = z.object({
  baseRef: z.nullable(z.string()),
  commits: z.array(
    z.object({
      sha: z.string(),
      shortSha: z.string(),
      subject: z.string(),
      authorName: z.string(),
      authorDate: z.string(),
      isOnRemote: z.boolean(),
      isOnBase: z.boolean(),
      files: z.array(
        z.object({ path: z.string(), additions: z.number(), deletions: z.number(), status: z.string() }),
      ),
    }),
  ),
});

/** Reads a workspace's commits. */
export const readCommits = operation({
  label: "paseo.commits.read",
  input: z.object({ dir: z.string() }),
  depends: { readFault, call: bridge.api["daemon.call"], lists: commitLists.controller },
  run: async ({ readFault, call, lists }, { input: { dir } }) => {
    lists.set({ dir, state: "reading", base: "", commits: [], error: "" });

    const answer = await call
      .run({ input: { method: "listCheckoutCommits", args: [dir] } })
      .catch(readFault);
    if (answer.kind === "failed") {
      lists.set({ dir, state: "failed", base: "", commits: [], error: answer.error });
      return answer;
    }

    const read = listed.safeParse(answer.value);
    if (!read.success) {
      const error = "Paseo's answer did not read";
      lists.set({ dir, state: "failed", base: "", commits: [], error });
      return { kind: "refused", error } as const;
    }

    const commits = read.data.commits.map((one) => ({
      sha: one.sha,
      shortSha: one.shortSha,
      subject: one.subject,
      author: one.authorName,
      date: one.authorDate,
      pushed: one.isOnRemote,
      onBase: one.isOnBase,
      files: one.files,
    }));
    lists.set({ dir, state: "read", base: read.data.baseRef ?? "", commits, error: "" });
    return { kind: "read", commits: commits.length } as const;
  },
});

/** Opens a workspace's Commits and reads them; or folds them. */
export const foldCommits = operation({
  label: "paseo.commits.fold",
  input: z.object({ dir: z.string(), open: z.boolean() }),
  depends: { shown: openCommits.controller, read: readCommits },
  run: async ({ shown, read }, { input: { dir, open } }) => {
    shown.set([...shown.get().filter((one) => one !== dir), ...(open ? [dir] : [])]);
    if (!open) return { kind: "folded" } as const;

    return read.run({ input: { dir } });
  },
});

/** Opens a commit's files, or closes them. */
export const toggleCommit = operation({
  label: "paseo.commits.toggle",
  input: z.object({ dir: z.string(), sha: z.string() }),
  depends: { open: openCommitParts.controller },
  run: ({ open }, { input: { dir, sha } }) => {
    const one = `${dir}\n${sha}`;
    const opened = !open.get().includes(one);
    open.set(opened ? [...open.get(), one] : open.get().filter((other) => other !== one));
    return opened ? ({ kind: "opened" } as const) : ({ kind: "closed" } as const);
  },
});

/** What Paseo answers for a file in a commit: its hunks, or nothing. */
const fileDiffed = z.object({
  file: z.nullable(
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
});

/** Reads a file's diff in a commit. */
export const readCommitFile = operation({
  label: "paseo.commits.file.read",
  input: z.object({ dir: z.string(), sha: z.string(), path: z.string() }),
  depends: { call: bridge.api["daemon.call"], diffs: commitDiffs.controller },
  run: async ({ call, diffs }, { input: { dir, sha, path } }) => {
    diffs.delete({ dir, sha, path });

    const answer = await call.run({ input: { method: "getCommitFileDiff", args: [dir, sha, path] } });
    if (answer.kind === "failed") {
      diffs.set({ dir, sha, path, file: null, error: answer.error });
      return answer;
    }

    const read = fileDiffed.safeParse(answer.value);
    if (!read.success) {
      const error = "Paseo's answer did not read";
      diffs.set({ dir, sha, path, file: null, error });
      return { kind: "refused", error } as const;
    }

    // no file: Paseo has no lines for it in that commit
    const file = read.data.file;
    diffs.set({
      dir,
      sha,
      path,
      error: "",
      file: file && {
        path: file.path,
        isNew: file.isNew,
        isDeleted: file.isDeleted,
        additions: file.additions,
        deletions: file.deletions,
        status: file.status ?? "ok",
        lines: file.hunks.flatMap((hunk) => hunk.lines),
      },
    });
    return { kind: "read" } as const;
  },
});

/** Opens a file's diff in a commit and reads it; or closes it. */
export const toggleCommitFile = operation({
  label: "paseo.commits.file",
  input: z.object({ dir: z.string(), sha: z.string(), path: z.string() }),
  depends: { open: openCommitParts.controller, read: readCommitFile },
  run: async ({ open, read }, { input }) => {
    const one = `${input.dir}\n${input.sha}\n${input.path}`;
    if (open.get().includes(one)) {
      open.set(open.get().filter((other) => other !== one));
      return { kind: "closed" } as const;
    }

    open.set([...open.get(), one]);
    return read.run({ input });
  },
});
