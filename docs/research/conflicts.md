# Conflicts: git merge-tree in who and claim (design, 2026-12-16)

For mission better-retrieval, leg conflicts (Done when 1). Not built yet. Measured with git 2.52 on a shared box with
8 cores, so the numbers are rough, in throwaway repos and in a copy of this repo. Prior art: Crystal (Brun et al.,
2011) and Palantír merge each pair of developer branches ahead of time and warn early. `git merge-tree --write-tree`
(git 2.38+) is that merge in memory: no worktree and no index is touched.

## What it does
In a worktree of a live mission, `who` and `claim` merge that checkout's HEAD in memory and print where it conflicts:
1. with origin/main, always: `git merge-tree --write-tree -z --name-only HEAD origin/main`;
2. with each other live worktree whose changed files (changedIn) share a file with this one's, generated files not
   counted: `git -C <its worktree> merge-tree --write-tree -z --name-only <my HEAD oid> HEAD`.
Only commits are merged. Uncommitted and new files stay covered by name, by today's "changes ... in its worktree" and
"touched by" lines. Outside a worktree of a live mission nothing new runs and nothing new prints. Every call gets
`-c merge.conflictStyle=merge -c merge.renames=true`: merge-tree honours both, so a user's config could change it.

## Reading the result
- Exit 0: clean. Exit 1 and stdout starts with a tree oid: conflicts. Anything else failed (a bad ref also exits 1,
  with empty stdout; unrelated histories exit 128).
- stdout, NUL-split: `<tree>`, the conflicted paths, an empty field, then each message as `<n> <path>*n <type> <text>`.
  The type is a stable short string: `Auto-merging`, `CONFLICT (contents)`, `CONFLICT (binary)`,
  `CONFLICT (modify/delete)`, `CONFLICT (rename/rename)`, `CONFLICT (file/directory)` and more.
- A conflict's file is the first path of its message that changedIn lists for the caller, else the first path (git
  names a moved side `d~HEAD`). Its kind is the text in the brackets. Only `contents` gets line ranges.
- Dropped, with no line: base name tinker.graph, tinker.effects or bun.lock, in any folder.
- Dropped from a pair: a file the caller already conflicts on with origin/main (that line says it), and a file the
  other branch conflicts on with origin/main (`merge-tree ... origin/main HEAD` in its worktree, run only when the
  pair conflicts). Branches start from different points of main; without this a stale branch is blamed wrongly.

## Line ranges
Counting lines down the merged file is wrong: lines the other side added cleanly above shift it (seen: marker at
line 25, the caller's line 20). So one call for all conflicted files of a merge:
`git diff-tree -p -U0 --no-renames <my HEAD oid> <result tree> -- <files>`. The marker lines are added lines; the
caller's lines between `+<<<<<<< ` and `+=======` keep their old numbers, read from the hunk headers. A prototype
got it right for: the first and the last line, CRLF, no newline at the end, an empty side (the caller deleted the
lines: one number, where they were), three conflicts in one file. Binary or no hunk: the kind, no lines. At most 3
ranges for a file, then "and N more".

## Code
- Host gains `gitRun(dir, args): Promise<{ code: number | null; out: string }>`, with the env and the 10 s limit of
  gitAsync (which gives null on exit 1). The plugin core gets the same helper beside its spawn in changedIn.
- A new operation `conflictsOf` in src/mission/claims.ts and its twin in server/core/claims.ts: from the caller's
  worktree and the result of changedIn to `{ file, with, kind, ranges }[]` and the slugs that failed. cmdWho and
  cmdClaim only print it. In claim it runs before the lock.
- Round 1: changedIn, `rev-parse HEAD` and the origin/main merge, side by side. Round 2: the pair merges. Round 3,
  only on a conflict: the diff-tree calls and the other branch against origin/main. Each round is one Promise.all.

## New output (needs the human's yes: CLAUDE.md, a change of output)
Nothing new prints when nothing conflicts, so the golden files stay byte for byte. No line tells a lead to ask.
- who, after the "touched by" lines, the file padded to 48 as there:
  `src/x.ts   conflicts with gamma/two at your lines 12-30 88 (git merge-tree, commits only).`
  `src/y.ts   conflicts with gamma/two: modify/delete (git merge-tree, commits only).`
  `src/x.ts   conflicts with origin/main at your lines 4-9 (git merge-tree, commits only). Rebase.`
- who <path> and claim <path>, for each conflicted file under or over the path, after the "changes ..." lines:
  `src: src/x.ts conflicts with gamma/two at your lines 12-30 88 (git merge-tree, commits only).`
  `src: src/x.ts conflicts with origin/main at your lines 4-9 (git merge-tree, commits only). Rebase.`
- stderr, as the "git could not read the worktree" line today:
  `git merge-tree failed for gamma/two: its conflicts with you are unknown`
- Lead rules, one line: `Before you ship, run mission who and settle what it says conflicts.`

## Measured
- A copy of this repo (691 files), origin/main against 44 branches: a first, cold run took 6 to 803 ms a merge, a
  repeat 4 to 31 ms; all 44 side by side 83 ms, one after another 401 ms. So the 603 ms seen before was a cold read
  from disk, not rename detection. 18 of the 44 conflict with main: 9 only in generated files, 9 in real files.
- Renames cost CPU only at scale: 4000 files, main renames 1500 of them: 150 ms a merge, 10 side by side 600 ms.
  `-X no-renames` takes 22 ms but turns a clean rename plus edit into a false modify/delete, so it is not used.
  Criss-cross (2 merge bases): merge-tree on commits handles it. A branch 560 commits behind main: 31 ms warm.
- Object store: merge-tree writes result trees and conflict blobs as loose objects. 132 merges wrote 123 objects
  (908 KiB); the same merge again has the same oids. They are unreferenced, so gc prunes them. Left as it is.

## Tests (test/worktree.test.ts, each for both cores, which must print the same bytes)
Same file, other hunks: no new line. Same lines: the range in the caller's numbers, with lines added above by the
other side. A conflict with origin/main: the Rebase line, and not again for the pair. A stale other branch: not blamed
on the pair. tinker.graph at the root and under app/: no line. Modify/delete and binary: the kind. A rename there and
an edit here: no line. A merge that fails: the stderr line, the exit code as before. The main checkout: no merge
runs. One new scrubbed golden case, recorded from the binary. The range reader gets unit cases of its own.

## Bench
`scripts/bench.ts --extra "who" --extra "who src"` against the build before: median of 10 and the slowest run, in a
throwaway world of 10 worktrees, origin/main 50 commits ahead, 3 pairs that share a file, 1 real conflict. Report the
merges run and skipped. Goal: a median of 1 s or less.

## Left out at first: uncommitted edits in the merge
Leads commit small and often, and dirty files are still named. Build it only if the proof day (Done when 4) shows
missed conflicts. The recipe works (50 ms for a worktree of 3000 files): copy the index to a temp file,
`GIT_INDEX_FILE=<copy> git add -A`, `git write-tree`, then `merge-tree --merge-base=<base> <tree> <tree>` (trees are
taken only with --merge-base). The real index, its mtime and `git status` stay as they were; `git stash create`
rewrote the index. Its costs: `add -A` dies on a nested repo with no commit, and it wrote a new 20 MB file into the
shared store. `GIT_OBJECT_DIRECTORY=<temp>` with `GIT_ALTERNATE_OBJECT_DIRECTORIES=<the store>` keeps the writes out.

## Risks
- A first run on a cold disk can pass 1 s; the bench shows it. No deadline under 10 s: it would print false unknowns.
  If the median misses: `merge-tree --stdin` (44 merges in one process: 106 ms) or a cache by (oid, oid).
- The file-overlap test misses a folder renamed on one side with a new file under the old name on the other
  (`CONFLICT (directory rename suggested)`). A plain rename still overlaps by its old name (the lists use --no-renames).
- A file the other branch conflicts on with origin/main is never blamed on the pair, also when the pair clashes there.
- Ranges are a snapshot of two HEADs. Git older than 2.38 prints the stderr line on every run.
