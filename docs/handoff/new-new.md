# Handoff: new-new

Written 2026-12-15 by lead 4c5b4b1. Repo: mission, worktree branch `m-new-new`.
Mission page: `docs/missions/new-new.md` (agreed by the human 2026-12-15, with subtle marks added).
Leads so far: 4c5b4b1. Do not resume it.

## Goal
A + on each project head in the missions menu opens New mission for that project. A new mission says if it is a
long run, and if it works in its own worktree (the default) or in the main checkout; the app marks both, quietly.

## Done
- The mission page, agreed (leg `page`).

## In flight
In the ledger: `mission ledger mission/new-new --verify`. Take leg `where` first: the command line and its
ledger lines (`checkout: main`, `run: long`) are what the app's marks and the dialog read.

## Next steps
1. Leg `where`: worktree by default for every git project; `--main`; a ledger line wins over the config.
   `server/core/lead-cmds.ts` `worktree()`, `server/core/ctx.ts` `worktreeOf`. The port in
   `src/mission/` is mission/embed's: agree with it first.
2. Leg `long`: `--long`, the lead's first words, the road's "◎ rounds". Golden tests in `test/golden/`.
3. Leg `plus`: rebase on mission/bugee's b-new-timeout and b-foot-menu shas first (it sends them), then
   `menu-groups.tsx` (the + in place of the count), `life.tsx` NewMission (a picked project, two choices),
   `new-mission.ts` (the flags).
4. Leg `marks`: mission-row, brief-more, the chat's header. Muted icons, no colour, no motion.

## Waiting on the human
- none.

## Traps
- Two homes of the command line: `server/core/` (live plugin) and `src/mission/` (Tinker port). Change both.
- The bash CLI's output must not change except where the page says (the flags, the ledger lines, "◎ rounds").

## How
- Ship: `git fetch`, `git rebase origin/main`, then `git push origin HEAD:main` from the worktree.
- Full checks through `offload` (`offload -- bun test` at the root; `offload -- bun run check` in `app/`).

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/new-new --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/new-new`.
