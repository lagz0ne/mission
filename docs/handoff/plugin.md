# Handoff: plugin

Written 2026-12-01 by paseo-4aac1d7. Repo: this repo. Mission page: `docs/missions/plugin.md`.
Leads so far: none before paseo-4aac1d7.

## Goal
Turn the bash mission tools into a Paseo plugin in this repo: same commands, same output, much faster, with a UI tab.
A new machine needs `paseo plugin install <git url>` and one config file.

## Done
- Mission page agreed by the human 2026-12-01 (db3f2fc). bin-data = A: the bin asks the running plugin over a local
  socket; `@getpaseo/client` is the fallback.

## In flight
In the ledger: `mission ledger mission/plugin --verify`. Take stream `core` first: all other legs stand on it.

## Next steps
1. Leg `core`: golden fixtures (scrubbed ledgers, outputs recorded from the bash CLI with a fixed clock), then the core.
2. Legs in road order: `mission road mission/plugin`.

## Waiting on the human
- none

## Decisions of the human (a change needs a new yes here)
- 2026-12-01: the repo is public (MIT). Nothing personal or machine-specific in any commit. Golden ledgers are scrubbed.
- 2026-12-01: page yes; bin-data A.

## Traps
- The bash CLI and its helpers are read only, and are not in this repo (they hold machine facts). Tests use recorded outputs.
- Time a command inside one process (`spawnSync` + `hrtime`). A shell wrapper adds about 90 ms to each run.
- The import of `@getpaseo/client` costs about 260 ms on bun and 400 ms on node. One bundled file is not faster.
- Paseo cannot block a turn (`agent.turn.after` does not wait) and has no hook for a compaction or `paseo agent update`.
- The box is shared and loaded: speed numbers are rough. Alternate bash and new runs in a bench.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/plugin --verify`. A FAIL or DO line is your first job.
3. Run `git pull --rebase`, `git log --oneline -10` and `git status --short`.
4. Run `bun test`.
