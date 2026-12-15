# Handoff: new-new

Written 2026-12-15 by lead 4c5b4b1. Repo: mission, worktree branch `m-new-new`.
Mission page: `docs/missions/new-new.md` (agreed by the human 2026-12-15, with subtle marks added).
Leads so far: 4c5b4b1. Do not resume it.

## Goal
A + on each project head in the missions menu opens New mission for that project. A new mission says if it is a
long run, and if it works in its own worktree (the default) or in the main checkout; the app marks both, quietly.

## Done
- Page agreed (leg `page`).
- CLI, both homes, shipped a281b11..f1d570e: `mission new ... [--main] [--long]`, worktree by default in any git
  project of its own, the ledger (`checkout: main`, `worktree...`, `run: long`) wins over the config, road
  ends "◎ rounds" with the bar on the round that is now. Live: the bin built from 03e57ff, installed 12-15 05:55 by
  mission/embed (probe: `mission new x/y --lnog z` says "unknown flag").

## In flight (local commits on m-new-new, not shipped)
- Marks: board fields `long`/`main` (app/src/board/ledgers.server.ts, contract.ts), `Marks` in mission-row.tsx
  (row, quiet; header in mission-chat.tsx h1, agreed with bugee and non-mission-chat), `HowItRuns` in brief-more.tsx.
  Tests: app/tests/board.test.ts (last test), app/tests/browser/marks.test.tsx. Pass on offload.
- WIP plus: menu-groups.tsx (+ in place of the count), app/src/board/new-for.ts (`newFor`, `pickNewFor`).

## Next steps
1. Wait for mission/bugee: b-new-timeout and the Tinker 0.48 bump (app/package.json), and b-term-oom
   (terminal.test.tsx OOM fails every app tinker check). Rebase onto them (graph conflicts: take main's, regenerate).
2. life.tsx NewMission: ProjectField defaults to `newFor`; clear it on close; two choices (Runs: Until done | Long
   run; Where: Worktree | Main checkout). new-mission.ts: pass --long/--main. create.test.tsx cases.
3. Full app check, cross-review (Fable; codex has no login), ship, check the live app commit.

## Waiting on the human
- none.

## Traps
- offload installs only the root bun.lock: app runs need `cd app && bun install --frozen-lockfile`.
- A full app `tinker check` only with `offload --host vibea2` (work/perf 12-15 ~07:30: 8.5-10 GB on vibea stalls the
  live apps). Plain test runs and the precheck `tinker check --no-tests` (with `tinker graph --write`) stay unpinned.
- App style (`vp check`) fails on clean main too (71 files on offload): not a signal for a change.
- No wide `find` over /home/rocky or ~/.paseo/worktrees (work/perf 12-15 08:00: it stalls the live apps); use
  known paths, ask work/perf first for a wide search.
- Run `mission who` on every file before editing it (cmds/mission.ts is mission/embed's).
- The check script: ~/work/tmp/2026-12-15-new-new-run/app-checks.sh (resumable; delete a .done file to rerun a step).

## How
- Ship: `git fetch`, `git rebase origin/main`, then `git push origin HEAD:main` from the worktree.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/new-new --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/new-new`.
