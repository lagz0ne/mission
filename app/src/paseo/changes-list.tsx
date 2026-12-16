import { useData, useRun } from "@tinkered/react";
import { cn } from "cn";

import {
  type ChangedFile,
  changes,
  changesMode,
  diffModes,
  foldChanges,
  openChanges,
  openDiffs,
  readChanges,
  toggleDiff,
} from "./changes";

// A workspace's Changes, under its line in the brief (src/paseo/changes.ts reads them): folded, it reads nothing; open,
// the files with their lines added and taken; a tap on a file shows its diff, as `git diff` prints it.

/** Each mode's name on its button. */
const modeNames = { uncommitted: "Not committed", base: "Branch" } as const;

/** A diff line's tint: added, taken, a hunk's head. */
const lineTone: Record<string, string> = {
  add: "bg-diff-add",
  remove: "bg-diff-remove",
  header: "text-muted-foreground",
};

/** A diff line's mark at its start, as git prints it. */
const lineMark: Record<string, string> = { add: "+", remove: "-", context: " " };

/** A diff shows at most this many lines: a long one says how many more, so a phone draws a screenful, not a file. */
const most = 400;

/**
 * An open fold's list box, Changes' and Commits': its height from the moment it opens, whatever has come in (eight rows;
 * more scroll inside it), so a list that loads, or a diff that opens, moves nothing above or below it in the brief.
 */
export const foldBox = "mt-2 h-48 overflow-y-auto overscroll-contain";

/** The workspace's changes in the mode shown, read when it opens; folded, only its name. */
export function ChangesList({ dir }: { dir: string }) {
  const open = useData(openChanges, (all) => all.includes(dir));
  const fold = useRun(foldChanges);

  return (
    <details
      data-changes={dir}
      className="mt-1"
      open={open}
      onToggle={(event) => {
        if (event.currentTarget.open !== open) fold.run({ input: { dir, open: event.currentTarget.open } });
      }}
    >
      <summary className="w-fit cursor-pointer text-xs text-muted-foreground hover:text-foreground">Changes</summary>
      {open ? <ChangesShown dir={dir} /> : null}
    </details>
  );
}

/** The open list: the modes, then the files. */
function ChangesShown({ dir }: { dir: string }) {
  const mode = useData(changesMode);
  const read = useData(changes.of({ dir, mode }));
  const show = useRun(readChanges);

  return (
      <div className="mt-2 flex flex-col gap-2">
        <div role="group" aria-label="Which changes" className="flex gap-1">
          {diffModes.map((one) => (
            <button
              key={one}
              type="button"
              aria-pressed={one === mode}
              className="rounded px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground"
              onClick={() => show.run({ input: { dir, mode: one } })}
            >
              {modeNames[one]}
            </button>
          ))}
        </div>
        <div data-fold-box className={foldBox}>
          <ChangesBody dir={dir} state={read?.state ?? "reading"} files={read?.files ?? []} error={read?.error ?? ""} />
        </div>
      </div>
  );
}

/** The files, or why there are none. */
function ChangesBody({
  dir,
  state,
  files,
  error,
}: {
  dir: string;
  state: string;
  files: readonly ChangedFile[];
  error: string;
}) {
  if (state === "failed") return <p role="alert" className="text-xs text-destructive">Not read: {error}</p>;
  if (files.length === 0) {
    return <p className="text-xs text-muted-foreground">{state === "reading" ? "Reading…" : "No changes."}</p>;
  }

  return (
    <ul className={cn("flex flex-col", state === "reading" && "opacity-60")}>
      {files.map((file) => (
        <FileDiff key={file.path} dir={dir} file={file} />
      ))}
    </ul>
  );
}

/** One file: its path and lines; a tap opens its diff. */
function FileDiff({ dir, file }: { dir: string; file: ChangedFile }) {
  const open = useData(openDiffs, (all) => all.includes(`${dir}\n${file.path}`));
  const toggle = useRun(toggleDiff);

  return (
    <li data-file={file.path}>
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-baseline gap-2 py-1 text-left text-xs hover:text-foreground"
        onClick={() => toggle.run({ input: { dir, path: file.path } })}
      >
        <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
        {file.isNew ? <span className="text-muted-foreground">new</span> : null}
        {file.isDeleted ? <span className="text-muted-foreground">gone</span> : null}
        <span className="text-leg-done tabular-nums">+{file.additions}</span>
        <span className="text-signal tabular-nums">−{file.deletions}</span>
      </button>
      {open ? <DiffLines file={file} /> : null}
    </li>
  );
}

/** A file's diff, line by line; none when Paseo gives none (too large, or not text). A commit's file shows it too. */
export function DiffLines({ file }: { file: ChangedFile }) {
  if (file.status !== "ok") {
    return (
      <p className="pb-2 text-xs text-muted-foreground">
        {file.status === "binary" ? "Not text: no lines to show." : "Too large to show here."}
      </p>
    );
  }

  return (
    <div className="mb-2 overflow-x-auto rounded border bg-card py-1 font-mono text-xs leading-5">
      {file.lines.slice(0, most).map((line, at) => (
        <div key={at} data-line={line.type} className={cn("px-2 whitespace-pre", lineTone[line.type])}>
          {lineMark[line.type] ?? ""}
          {line.content}
        </div>
      ))}
      {file.lines.length > most ? (
        <p className="px-2 font-sans text-muted-foreground">{file.lines.length - most} more lines</p>
      ) : null}
    </div>
  );
}
