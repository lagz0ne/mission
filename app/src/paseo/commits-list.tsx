import { useData, useRun } from "@tinkered/react";
import { cn } from "cn";

import { DiffLines, foldBox } from "./changes-list";
import {
  type Commit,
  type Commits,
  commitDiffs,
  commitLists,
  type CommitFile,
  foldCommits,
  openCommitParts,
  openCommits,
  toggleCommit,
  toggleCommitFile,
} from "./commits";

// A workspace's Commits, under its line in the brief, beside its Changes (src/paseo/commits.ts reads them): folded, it
// reads nothing; open, the newest commits; a tap on one shows its files, a tap on a file its diff in that commit.

/** The workspace's commits, read when the list opens; folded, only its name. */
export function CommitsList({ dir }: { dir: string }) {
  const open = useData(openCommits, (all) => all.includes(dir));
  const fold = useRun(foldCommits);

  return (
    <details
      data-commits={dir}
      className="mt-1"
      open={open}
      onToggle={(event) => {
        if (event.currentTarget.open !== open) fold.run({ input: { dir, open: event.currentTarget.open } });
      }}
    >
      <summary className="w-fit cursor-pointer text-xs text-muted-foreground hover:text-foreground">Commits</summary>
      {open ? <CommitsShown dir={dir} /> : null}
    </details>
  );
}

/**
 * The open list: each commit, or why there are none. Its box takes its whole height at once (foldBox), Reading… in it,
 * so the commits coming in move nothing around it (the lead, live sweep run 36: Road moved 224 px as they loaded).
 */
function CommitsShown({ dir }: { dir: string }) {
  const read = useData(commitLists.of({ dir }));
  return (
    <div data-fold-box className={foldBox}>
      {read ? <CommitsRead read={read} /> : <p className="text-xs text-muted-foreground">Reading…</p>}
    </div>
  );
}

/** The commits as read: why they were not, none, or each one. */
function CommitsRead({ read }: { read: Commits }) {
  const { dir, state, commits } = read;
  if (state === "failed") return <p role="alert" className="text-xs text-destructive">Not read: {read.error}</p>;
  if (commits.length === 0) {
    return <p className="text-xs text-muted-foreground">{state === "reading" ? "Reading…" : "No commits."}</p>;
  }

  return (
    <ul className={cn("flex flex-col", state === "reading" && "opacity-60")}>
      {commits.map((one) => (
        <CommitRow key={one.sha} dir={dir} commit={one} />
      ))}
    </ul>
  );
}

/** One commit: its short sha, what it says, who and when; not pushed yet says so. A tap shows its files. */
function CommitRow({ dir, commit }: { dir: string; commit: Commit }) {
  const open = useData(openCommitParts, (all) => all.includes(`${dir}\n${commit.sha}`));
  const toggle = useRun(toggleCommit);

  return (
    <li data-commit={commit.shortSha}>
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-baseline gap-2 py-1 text-left text-xs hover:text-foreground"
        onClick={() => toggle.run({ input: { dir, sha: commit.sha } })}
      >
        <span className="font-mono text-muted-foreground">{commit.shortSha}</span>
        <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
        {commit.pushed ? null : <span className="text-leg-ask">not pushed</span>}
        <span className="shrink-0 text-muted-foreground max-sm:hidden">
          {commit.author} · {commit.date.slice(0, 10)}
        </span>
      </button>
      {open ? (
        <ul className="mb-1 border-l pl-3">
          {commit.files.map((one) => (
            <CommitFileRow key={one.path} dir={dir} sha={commit.sha} file={one} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** A file the commit changed: its path and lines; a tap reads its diff in that commit. */
function CommitFileRow({ dir, sha, file }: { dir: string; sha: string; file: CommitFile }) {
  const open = useData(openCommitParts, (all) => all.includes(`${dir}\n${sha}\n${file.path}`));
  const toggle = useRun(toggleCommitFile);

  return (
    <li data-commit-file={file.path}>
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-baseline gap-2 py-1 text-left text-xs hover:text-foreground"
        onClick={() => toggle.run({ input: { dir, sha, path: file.path } })}
      >
        <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
        <span className="text-leg-done tabular-nums">+{file.additions}</span>
        <span className="text-signal-text tabular-nums">−{file.deletions}</span>
      </button>
      {open ? <CommitDiffShown dir={dir} sha={sha} path={file.path} /> : null}
    </li>
  );
}

/** A file's diff in the commit, as read. */
function CommitDiffShown({ dir, sha, path }: { dir: string; sha: string; path: string }) {
  const read = useData(commitDiffs.of({ dir, sha, path }));
  if (!read) return <p className="pb-2 text-xs text-muted-foreground">Reading…</p>;
  if (read.error) return <p role="alert" className="pb-2 text-xs text-destructive">Not read: {read.error}</p>;

  return read.file ? (
    <DiffLines file={read.file} />
  ) : (
    <p className="pb-2 text-xs text-muted-foreground">No lines to show.</p>
  );
}
