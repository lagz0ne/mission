# Mission: better-retrieval

Goal: Merge first. Where two missions really collide, git shows it early, so leads stop telling each other which
files they touch, and the file lock is no longer needed. A lead looks back into the other mission's record only when
git shows a conflict. A general search over the record waits until the numbers show it is still needed.

Why (the human, 2026-12-16): talk between missions should be better and more accurate. The file lock is
oversimplified and may not be needed, because each lead works in its own worktree. Answering a question should be easier.

Found (2026-12-16, read-only, ~/.local/share/mission, 56 ledgers):
- 1116 claim lines and 480 free lines. In a worktree a claim only notifies the other leads (claims.ts:1-4). `who` already
  reads what each worktree changes in git (changedIn). The claim only names a whole file and says nothing of a clash.
- A lead-to-lead `mission send` is written to no ledger. Only reporter sends are (lead-cmds.ts:641; 9 sent lines in
  all). A question and its answer live only in two transcripts, and no other lead can find them.
- What leads send each other (transcripts of 13 lead folders, a rough regex count, 589 messages): 337 (57%) name a
  file or a commit ("I touch X", "shipped at sha", "freed my claim", "may I edit your claimed file"). The rest is
  the human's word passed on, prod and ops facts, task handovers and bug reports. Only about 26 ask anything. Git can
  replace the first kind. The second kind is mostly news, not questions.
- The record already holds the answers: 2859 notes (922 found, 503 human, 268 decided, 61 dead end), the legs, and 12
  mission pages and handoffs. Finding them today means reading ledgers one by one.

## Prior art
- Crystal (Brun et al., 2011) and Palantír do a speculative merge of each pair of developer branches and warn before
  a conflict happens. `git merge-tree --write-tree` (git 2.38+, here 2.52) does that merge in memory: no worktree or
  index is touched. Perforce-style exclusive locks are kept only for files git cannot merge.
- Search over the record: SQLite FTS5 with BM25 ranking (built into bun:sqlite, checked). It is rebuilt from the JSONL
  files, so the ledger stays the source of truth. Embeddings are out: they need a model, and cost more for these small texts.
- Linked Q&A (Slack threads, decision records): a question has an id, and its answer points to it. Parked (Done when 5).

## Done when
1. `mission who` (and a note at `claim`) names the live branches that would really conflict with this one in git
   (merge-tree against each live worktree and origin/main), down to the file and the line range. It takes 1 s or less
   for 10 worktrees. Before a ship the lead runs it, and the lead rules say so.
2. Lookback on a conflict: the same output names the other mission's lead and its notes and legs that name those files
   (newest first, 1k tokens or less), so the lead can settle it from the record or send one exact message.
3. Claims: in a worktree a claim becomes optional and only states intent, and `who` shows real conflicts instead. In a
   shared checkout a claim still refuses. The command names stay, and old ledgers with claim lines still read.
4. Proof on live missions for 1 day: lead-to-lead messages by kind (file coordination, ship notice, permission to edit,
   the human's word, ops facts, questions) compared with the 589 before; conflicts caught before a rebase.
5. Only if 4 shows questions the record could answer are still common: `mission find` (FTS5/BM25) and recorded
   questions with linked answers, as a new mission page for the human's yes.

## Out
- The reporter's cards and the board layout. Agents that are not leads. Embeddings or a vector store.

## Rules (as for mission/bin and road-loop)
- Build on the Tinker binary (`src/mission`, `cmds/mission.ts`) and the plugin core (`server/core`), so both say the
  same. `tinker check` says OK.
- Bench every change (`scripts/bench.ts`, median of 10). Numbers on a shared box are rough.
- Golden cases, one small commit per change, and a codex cross-review before a leg is done.
- New commands (`find`, the answer link) and each change to an output or a lead rule need the human's yes, written in
  the handoff file.

## Must not
- Write a secret, a token, a host name, a home path, a user name or an email in a file, a test, a fixture or a commit
  message. The repo is public.
- Commit a real ledger or transcript. Fixtures are scrubbed copies.
- Write to a live ledger other than this mission's, or change `~/.local/bin` or `~/.claude/settings.json`, without the
  human's yes.
