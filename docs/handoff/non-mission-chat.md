# Handoff: non-mission-chat

Written 2026-12-15 by lead 1ef76d6. Repo: mission, worktree branch `m-non-mission-chat`.
Mission page: `docs/missions/non-mission-chat.md` (agreed 2026-12-15, with a Rail item grouped by project).
Leads so far: 1ef76d6. Do not resume it.

## Goal
Every Paseo agent that is no mission lead and no sub-agent (a "chat") has a place in the Mission app: a Rail item
Chats, grouped by Paseo project; its Paseo label `purpose` says what it is for.

## Done (live: 720500a, build 2026.12.15-0837)
- Reader: `app/src/chats/threads.ts` (fa20526), tests `app/tests/threads.test.ts`.
- Rail item Chats, `/chats` and `/chats/$agent` (`app/src/chats/chats-screen.tsx`), phone link in the missions
  menu foot, the chat drawn by ChatScreen with `home="chats"` (e015a97, 4f23437; live 7ced47d).
- Purpose from the agent menu and in the new-chat form (`setPurpose` in `app/src/paseo/manage.ts`, `start` in
  `start-agent.ts`, `app/src/chats/purposes.tsx`) (576f80d..720500a).

## In flight
`mission ledger mission/non-mission-chat --verify`. Only `ask-done` waits on the human.

## Next steps
1. When the human answers ask-done: yes, write "State: done <date>" on the page and tell them to run
   `mission retire mission/non-mission-chat`; a change, put it on a leg.
2. Open nits (notes on leg set): empty text before the agents first load; a duplicate datalist id.

## Waiting on the human
- ask-done: is the mission done? Pick: yes. Items 2-5 of Done when rest on test-run notes.

## Traps
- `vp fmt` on a shared file reflows other leads' lines: fmt only our own new files.
- A full app check (tinker check) runs with `offload --host vibea2` (work/perf, 12-15: 8.5 GB on vibea stalls the
  live apps). Plain test files and vp check run unpinned.
- Never `find` over the home folder or the worktrees (HDD IO stall). Paseo's server code: `readlink -f "$(command -v paseo)"`.
- Load timeouts in the full suite (terminal, newest, stream-shift) pass alone: run the file alone before you chase it.
- main moves often in app/: after a rebase, rebuild before you deploy (a dist from before rolls others back).
- Paseo labels: updateAgent is a merge patch; the wire takes only strings, so clearing writes "".

## How
- Ship: `git fetch`, `git rebase origin/main` (graph conflict: take main's, regenerate), full check +
  build on vibea2 pulling `app/tinker.graph`, `app/tinker.effects`, `app/dist-new`; push `HEAD:main`.
- Deploy: move the live `app/dist` out of the repo, `dist-new` to `dist`, `systemctl --user restart mission-app`;
  read `<meta name="mission-build">` on the live page.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/non-mission-chat --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/non-mission-chat`.
