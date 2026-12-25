# Mission: depth

Goal: a leg can hold legs, one level deep. The road reads like a git tree: a leg with legs forks a branch, its legs
run on it, and the branch merges back. Leads use it, because it is easier than what they fake today.

Asked by the human, 2026-12-14: "enrich the mission's depth with nested leg. Start with maximum 1. Though it seems
to be available already, just need to be more appealing. On the way the display of the mission, we can make it to
look more like a git tree."
The human agreed to this page as written, 2026-12-14 (--under, --waits widened to blocks, git graph rails).

## What is there today (checked 2026-12-14)
- Legs are a flat list (`src/mission/ledger.ts`, `legs`). Only streams sit under a leg (`<leg>.x`, `--leg`).
- Leads fake depth with names: of 919 legs in the live ledgers, 25 use `group.part` (`audit.xs`, `audit.dot`,
  `pane.media`, `pane.items`) and 42 use numbers (`p8`, `p8a` .. `p8f`). The road cannot fold or count them as a
  group.
- Order and waits, no graph: `--after` only moves a leg in the list. `--waits <leg>` holds one leg per leg, meant for
  an ask (`src/mission/ledger-cmds.ts:205`); the road lists what an ask's answer moves ("shapes:"), and a leg that
  starts while its ask is open prints the question again. It never marks a leg as blocked, and a leg cannot wait on
  two legs or on a leg that is not an ask.

## Done when
1. `mission leg <p/s> <leg> <state> "<what>" --under <parent>` puts a leg under another (`--under ""` takes it out).
   Depth is 1: under a leg that is itself under one, or a leg that has legs under it: refused, with the fix.
   The ledger line gets one field, `under`. Old ledgers (bash and Tinker) read as before.
2. `mission road --all` (`mission road` alone prints the short road, with no lanes): a leg with legs under it forks a branch (`├─╮`), its legs run on the rail (`│`), and the branch
   merges back (`├─╯`). The parent shows its tally (`2 of 3`). A branch that is all done and old folds into its
   parent's line. A road with no nesting prints byte for byte as today (live compare on all ledgers: 0 differences).
3. Waits, as beads' `blocks`: `--waits` takes any leg on the road, and more than one (`--waits a,b`). A leg whose
   waits are not all done is blocked: the road marks it (`⊘ waits on a`) and the leg it waits on says what it holds
   (`blocks: b, c`). A cycle is refused. A wait on an ask reads as today. Old `waits` lines (one name) read the same.
4. `mission leg show` names the parent and the legs under it. `leg done` on a parent with open legs under it prints one
   hint line; it never refuses. `leg now` on a blocked leg prints what it waits on (as it prints an open ask today).
5. The lead rules (`mission rules`) say how to nest, in one line.
6. The app: the brief's road and the road block in a chat draw the same tree, as a rail with stations; the branch
   lane forks and merges (SVG, light and dark), and a blocked leg shows what it waits on. The mission/app lead agrees on who changes which file.
7. Golden cases, `tinker check` OK, a bench of road (median of 10, no slower than 10%), a codex cross-review.

## Decisions (my pick first)
- How a leg nests: an explicit `--under` field (pick), not a name rule like `parent.child`. A name rule clashes with
  stream names (`<leg>.x`) and breaks on a rename. Prior art: Jira sub-tasks, GitHub and Linear sub-issues keep an
  explicit parent; Jira keeps sub-tasks one level deep by default.
- The parent's state: the lead sets it (pick), the road shows its tally. Not rolled up from its legs: an ask or a cut
  under it would move it in ways the lead did not mean.
- The bar counts every leg on the road, parents and legs under them (pick): flat roads keep their numbers.
- Dependencies: two edges, as in beads (steveyegge/beads), whose `bd ready` counts only these for ready work:
  `parent-child` (here `--under`: structure, it does not block) and `blocks` (here `--waits`, widened). Beads' other
  types (related, discovered-from, supersedes, waits-for gates, conditional-blocks) stay out. Unlike beads, closing a
  parent with open children only hints: the done hint never refuses either.
- The look: git graph rails (pick, as `git log --graph` and tig draw it), not an indented tree (`├ └`).

## The road, as it would print
```
mission/demo · road · 12-14 04:10 UTC
█████░░░░  5 of 9 legs done · 4 proven by a run · now: brief, tint

  ✔  ledger        a1b2c3d: mission leg takes --under
  ✔  cli           b2c3d4e: road draws the rails
  ▶  brief         the brief as a git tree · 1 of 3 ◀ now
  ├─╮
  │ ✔  groups      c3d4e5f: Blockers, In progress, Finished
  │ ▶  tint        each icon tinted in its own hue ◀ now
  │ │              · tint.1       the chats test fails before     [behavior, not run]
  │ ○  fold        the last three done, the rest folded
  ├─╯
  ○  fence         the chat's road block draws the rails · ⊘ waits on brief
  ◎  end           Done when, in docs/missions/depth.md
```

## Out
- More than one level. Edge types beyond under and waits. Rails drawn for waits (they show as text, not lines).
- The reporter's cards and the board's columns, beyond reading the new field.

## Rules
- Build on the Tinker binary (`src/mission`, `cmds/mission.ts`); `tinker check` says OK. Golden cases for each
  new output. One small commit per change; a codex cross-review before a leg is done.
- The output of a flat road does not change. The new output (rails, hint, rules line) needs the human's yes: this
  page.
- App files that mission/app claims: ask its lead first (`mission send mission/app`).

## Must not
- Write a secret, a host name, a home path, a user name or an email in the repo. Commit no real ledger.
- Change `~/.local/bin` or `~/.claude/settings.json` without the human's yes.
