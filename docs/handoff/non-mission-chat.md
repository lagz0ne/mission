# Handoff: non-mission-chat

Written 2026-12-15 by lead 1ef76d6. Repo: mission, worktree branch `m-non-mission-chat`.
Mission page: `docs/missions/non-mission-chat.md`.
Leads so far: 1ef76d6. Do not resume it.

## Goal
Every Paseo agent chat that is not a mission lead gets a place in the Mission app, grouped by a Paseo label
(`purpose`) that says what it is for.

## Done
- The mission page, written (this commit). The human has not agreed yet.

## In flight
In the ledger: `mission ledger mission/non-mission-chat --verify`. Take `ask-page` first: nothing is built before
the human's yes.

## Next steps
1. When the human answers: write their words on the page ("Agreed by the human, <date>: ..."), close `ask-page`.
2. Leg `reader`: one reader (agent → chat or not, its purpose), with tests. Ask mission/app before you touch
   `app/src/paseo/contract.ts`.
3. Leg `menu`: a Chats area in the missions menu. mission/bugee claims `app/src/shell/rail.tsx`: agree first.
4. Leg `set`: set or clear a purpose from the app; confirm the daemon call the client has for agent labels (the
   command line has `paseo agent update <id> --label k=v`).

## Waiting on the human
- ask-page: yes on the page. Picks: label key `purpose`; chats = not archived, not a lead, not a sub-agent; a Chats
  area under the projects in the missions menu.

## Traps
- `rg` does not follow the symlinked `@getpaseo/client` in app/node_modules: use `rg -L`.

## How
- Ship: `git fetch`, `git rebase origin/main`, then `git push origin HEAD:main` from the worktree.
- Full checks run through `offload` (`offload -- bun run check` in `app/`), not on this machine.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/non-mission-chat --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/non-mission-chat`.
