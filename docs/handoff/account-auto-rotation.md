# Handoff: account-auto-rotation

Written 2026-12-16, updated 2026-12-17 by 9f79942. Repo: `~/dev/mission`. Mission page: `docs/missions/account-auto-rotation.md`.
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
- hosts: the leads run on linked hosts, not on Mission's daemon. The app reads each host's usage (5 s each); the keeper
  looks at each online host with its own accounts, and moves only leads with a ledger here (e866db5, 4f4e121, 54d9f66).
- limit: a sign-in by token shows no usage in Paseo. The human (12-17): do not worry about usage there; watch the
  out-of-token error, switch, go on (like `work token guard`). The keeper reads a lead's lastError ("You've hit your
  session limit · resets 3pm (UTC)"): that account is out until the reset; the lead moves; a lead that waits on it is
  told to go on after the reset (c45f126, 7ed05b7). The keeper keeps what it saw per host id (3d6f620).
- live: rotation is in the mission config (4 accounts, switchAt 95) since 12-17 00:55, with 7ed05b7 deployed.

## In flight
In the ledger: `mission ledger mission/account-auto-rotation --verify`. 3d6f620: deploy asked (mission/migrate-to-smith).

## Next steps
1. proof: wait for a real usage-limit stop; the controller log shows "lead-mcp: accounts: <account> on <host> hit its
   usage limit", then a move or a "goes on" line. A live switch costs a cold cache, so no forced test.
2. allout: every account out: say until when on the road too (today: at `mission new`, in the app, in the chat).
3. ship: free claims (server/rotation.ts, src/mission/accounts.ts, src/mission/types.ts, server/core/port.ts,
   server/daemon-port.ts, tests).

## Waiting on the human
- Nothing.

## Traps
- Paseo does not read usage for a profile with CLAUDE_CODE_OAUTH_TOKEN (provider-env.js: a foreign login, never probed).
- A limit text has only a time ("resets 3pm"): the keeper reads it from the agent's updatedAt (limitReset in
  src/mission/accounts.ts). An updatedAt more than 19 h after the error reads the wrong day.
- `mission new` picks an account by usage only: it does not know the limits the keeper saw. A lead put on an out token
  account stops on its first turn, then moves.
- The keeper's limits live in memory: a controller restart forgets them; the next stop finds them again.
- The `claude setup-token` screen takes Enter only as a lone "\r" (typeTerminal), not with the keys.
- The core stamp: run `bun scripts/stamp.ts` after a change in server/core; `--check` proves it.
- A push can be refused when main moved: rebase, run `tinker check --write` again (graph), push, read "-> main".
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
  run `bun scripts/embed-client.ts` before the app check, `tinker check --write` in both, push HEAD:main. tests/binary.test.ts fails there (linked node_modules): run it in
  the main checkout.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/account-auto-rotation --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/account-auto-rotation`.
