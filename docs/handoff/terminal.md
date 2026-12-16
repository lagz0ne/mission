# Handoff: mission/terminal

Written 2026-12-16 by the lead of mission/terminal (generation 1). Repo: this repo, branch `m-terminal` in its own
worktree. Mission page: `docs/missions/terminal.md` (agreed by the human 2026-12-16).
Leads so far: one (this). Do not resume an old lead.

## Goal
Terminals are first-level in the Mission app: a Rail item, one flat list. Each terminal has an owner (a mission or a
project) that Mission keeps, so cleanup ends it and none is left unmanaged. A lead uses terminals to get the human's
sudo password or yes, and never sees the keys.

## Done
- Mission page agreed (human 12-16 03:20). ask-access decided: a lead types into a human's terminal only after the
  human hands it over.

## In flight
In the ledger: `mission ledger mission/terminal --verify`. Leg now: `owner`.

## Next steps
1. owner: a Mission-side record terminal id -> owner, written by `mission term` and the app.
2. cleanup: `mission retire` ends the mission's terminals; a sweep ends orphans, names unmanaged ones.
3. rail, tie, lead, secret, ship: see the road (`mission road mission/terminal`).

## Waiting on the human
- none

## Traps
- Paseo keeps no metadata on a terminal (TerminalInfoSchema, @getpaseo/protocol 0.21.0); `createTerminal`'s
  `agentId` is not listed back. The owner must live in Mission.
- The worktree has no node_modules; read Paseo's types from the main checkout's `app/node_modules/@getpaseo`, with
  `rg -u` (gitignored).
- Full checks run through offload on vibea2 only (`offload --host vibea2 -- ...`).

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/terminal --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/terminal`.
