# Handoff: depth

Written 2026-12-14 by the first lead. Repo: `dev/mission`. Mission page: `docs/missions/depth.md`.
Leads so far: none before this one.

## Goal
A leg can hold legs, one level deep (`--under`), and the road reads like a git tree (fork, rail, merge).

## Done
- Mission page agreed by the human, 2026-12-14, as written. That is the yes for the new output (rails, ⊘ marks,
  blocks: lines, the parent hint, the rules line); flat roads print as before.

## In flight
In the ledger: `mission ledger mission/depth --verify`. First: the `page` ask (the human's yes on the page).

## Next steps
1. With the yes: leg `ledger`: `--under` in `cmdLeg` (`src/mission/ledger-cmds.ts`), `under` in `legs`
   (`src/mission/ledger.ts`), children ordered after their parent; golden cases in `test/cases.ts`.
   Then leg `waits`: `--waits a,b` on any leg (beads' `blocks`), blocked marks, cycles refused.
2. Leg `road-cli`: rails in `roadLines` (`src/mission/ledger-cmds.ts`); flat roads byte-same
   (`bun scripts/live-compare.ts`).
3. Leg `app-road`: agree files with mission/app first (it claims `app/src/chats/mission-chat.tsx`, `style.css`;
   its leg road-groups is changing the brief now).

## Waiting on the human
- none

## Traps
- `mission leg ... --waits <ask>` needs the text argument too; without it: "unknown: <ask>".
- Two road renderers exist: `src/mission` (the live Tinker binary) and `server/core` (the plugin server). Check which
  callers `server/core/ledger-cmds.ts` still has before changing it.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/depth --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/depth`.
