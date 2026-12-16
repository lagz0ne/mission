# Conflicts: merge-tree in who (design, 2026-12-16)

For mission better-retrieval, leg conflicts (Done when 1). Drafted by a design agent, checked by the lead. Not built yet.

Prior art: Crystal (Brun et al., ESEC/FSE 2011) merges each pair of developer branches ahead of time and warns before a
conflict; Palantir (Sarma et al.) shows workspace awareness. New here: `git merge-tree --write-tree` (git 2.38+) merges
in memory, and the dirty work of a worktree is included.

Measured (12-16 04:48, shared box, rough): origin/main against 7 branches in parallel 671 ms, max 603 ms each; branch x
branch 72 ms. The only conflict seen: m-terminal on tinker.graph (its files/lines count line).

## Where it runs
- Pairs: the caller's branch against each other live branch, and each live branch against origin/main.
- Overlap first: a pair is merged only when the file sets overlap (changedIn has each branch's files; origin/main's from
  `git diff --name-only -z <merge-base> origin/main`). Most pairs never run.
- `who` (no args), `who <path>` (filtered with changes.over), `claim` (after changedIn, before the lock).
- All under Promise.all, capped at the core count, 900 ms deadline each; a late one is "unknown", as git.failed is today.

## Uncommitted edits, without the lead's index
- Clean worktree: its HEAD. Dirty: a temp index (GIT_INDEX_FILE in a mkdtemp dir): read-tree HEAD, update-index with
  the dirty and untracked paths, write-tree -> T; then `merge-tree --write-tree -z --merge-base=<base> T <other>`.
- Not `git stash create`: it refreshes the real index (index.lock) and leaves out untracked files.
- Skip nested repos and untracked files over 1 MB. Host.gitAsync (src/mission/types.ts) gains env and stdin.

## Generated files
Base name tinker.graph, tinker.effects or bun.lock (any folder): one "regenerate after rebase" line, no ranges.

## Line ranges
Parse the -z output (tree, conflicted entries, messages). Content conflicts: read the result blobs with one
`git cat-file --batch`, count the caller's lines through the markers (diff3 and zdiff3 too); at most 3 ranges, then
"and N more". Other kinds (modify/delete, rename, binary): the kind in brackets, no lines.

## New output (needs the human's yes: CLAUDE.md, a change of output)
Nothing new prints when nothing conflicts, so the golden files stay byte for byte.
- who:        `src/x.ts   conflicts: gamma/two lines 12-30 88 (git merge-tree, yours and its worktree).`
- who:        `src/x.ts   conflicts: gamma/two with origin/main lines 4-9: rebase it.`
- who:        `tinker.graph   gamma/two: regenerate after rebase (generated).`
- who <path>: `src/x.ts: conflicts with gamma/two at lines 12-30 (git merge-tree).`
- claim:      `src/x.ts: gamma/two would conflict at lines 12-30 (git merge-tree).`
- stderr:     `git merge-tree did not finish for gamma/two: its conflicts are unknown`

## Tests (test/worktree.test.ts, both cores)
Same file other hunks: no conflict line. Same lines, one side uncommitted: the range. The lead's index untouched (bytes,
mtime, no index.lock, same git status). A conflict with origin/main. tinker.graph at the root and under app/: only the
regenerate line. Modify/delete: the kind. A broken worktree or a timeout: unknown on stderr. Both cores print the same.
One new scrubbed golden case recorded from the binary.

## Bench
scripts/bench.ts, median of 10, `who` and `who <path>`; a synthetic world of 10 worktrees (some dirty, origin/main 50
ahead): median, slowest, merges run and skipped. Look at why one merge takes 600 ms (renames: try no-renames). If it
still misses 1 s: a cache by (oid, oid) in the plugin process.

## Risks
- Each run writes unreferenced objects into the shared store (gc prunes them). A race with a lead's save: unknown.
- Several merge bases: --merge-base takes one; pass it only in the dirty case. Ranges are a snapshot.
- The two cores can drift: the both-cores test guards it.
