# Handoff: account-auto-rotation

Written 2026-12-16 by 9f79942. Repo: `~/dev/mission`. Mission page: `docs/missions/account-auto-rotation.md`.
Leads so far: 9f79942. Do not resume them.

## Goal
A lead whose account is out (usage window full, or token login failed) moves by itself to another account with
room, and Mission's app shows each account's usage. Way: expiry and reset (the human, 2026-12-16), not round robin.

## Done
- usage-ui: Settings > Profiles shows plan, each window's used % and reset time (dbbaaa9).
- pick: `mission new`/`start` put a lead on the account with the most room (182a41b; src/mission/accounts.ts).
- move: the controller (`mission lead-mcp`, server/rotation.ts) moves an out lead after its turn (182a41b), keeping
  its mode and thinking (1b9212e). Graph counts: a33f827.
- tokens: a daemon status other than "available" (a token that failed) counts as out; the row shows the error.

## In flight
In the ledger: `mission ledger mission/account-auto-rotation --verify`. First: ask-live (waits on the human).

## Next steps
1. allout: every account out: say until when on the road too (today: at `mission new`, in the app, in the chat).
2. After the human's yes on ask-live: deploy bin and app to smith (via mission/migrate-to-smith's way), add
   `"rotation": { "accounts": ["claude", "<2nd profile id>"], "switchAt": 95 }` to the config.
3. proof: Settings > Profiles screenshot with 2 accounts; a test lead with switchAt below its used % moves
   (timeline shows the provider switch, the lead keeps its MCP tools and mode).
4. ship: cross-review, free claims (server/rotation.ts, src/mission/accounts.ts, tests).

## Waiting on the human
- ask-live: a 2nd Claude account, yes to deploy, yes to the config's rotation. Pick: yes to all.

## Traps
- A switch of account is a new Paseo session with a handoff of the timeline tail: the cache is cold. Never move back.
- Paseo's switch drops mode and thinking unless given (agent-manager.js:466).
- The bin builds its Config in cmds/mission.ts, not only in server/core/config.ts: a new config word needs both.
- `tinker check` (root) runs only test/tinker and a few files: put tests of tinker ops in test/tinker/.
- Tests that use /tmp/mission-golden wait on a lock other runs hold: take it in beforeAll (rotation-start.test.ts).
- The shared checkout may hold other leads' work: ship from a worktree on origin/main and cherry-pick.

## How
- Usage on a daemon (read only): `bun scripts/usage-probe.ts [paseo home]` (default the smith home).
- Root check: `bunx tinker check --write`. App: `cd app && bun run check:plain`; tests alone: `bun --bun vp test run <file>`.
- Ship: `git worktree add --detach ~/.cache/acr-ship origin/main`, cherry-pick, link node_modules (root and app),
  `tinker check --write` in both, push HEAD:main. tests/binary.test.ts fails there (linked node_modules): run it in
  the main checkout.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/account-auto-rotation --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/account-auto-rotation`.
