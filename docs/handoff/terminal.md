# Handoff: mission/terminal

Written 2026-12-16 by the lead of mission/terminal (generation 1). Repo: this repo, branch `m-terminal` in its own
worktree. Mission page: `docs/missions/terminal.md` (agreed by the human 2026-12-16).
Leads so far: one (this). Do not resume an old lead.

## Goal
Terminals are first-level in the Mission app: a Rail item, one flat list. Each terminal has an owner (a mission or a
project) that Mission keeps, so cleanup ends it and none is left unmanaged. A lead uses terminals to get the human's
sudo password or yes, and never sees the keys.

## Done (live a955033, build 2026.12.16-0806)
- Owners record `<ledgerDir>/terminals.jsonl`: own (made = Mission opened it) / end / hand lines.
- `mission terms [--sweep | --read <id> | --keys <id> <text> [--enter]]`; retire ends a mission's made terminals,
  forgets adopted ones, takes back hand-overs. A lead reads/types only into its own or a handed terminal.
- MCP tools `term` and `terms` on the mission server. Secret test: a typed password reaches no output and no file.
- App: Terminals on the Rail (`/terminals`, app/src/terms/*), set owner, hand over, end, new; a mission's chat shows
  its terminals; the menu tones a lead that waits in a terminal as an ask.

## In flight
In the ledger: `mission ledger mission/terminal --verify`. Open legs: sweep-timer, paseo-keys (both next).

## Next steps
1. sweep-timer: `mission terms --sweep` on a timer needs a user timer on the machine: file it with hubq, or ask.
2. paseo-keys: Paseo's MCP `send_terminal_keys` still reaches any terminal; only `mission terms --keys` checks the
   hand-over. Needs a hook or Paseo terminal permissions upstream.

## Waiting on the human
- none

## Traps
- Paseo keeps no metadata on a terminal (TerminalInfoSchema, @getpaseo/protocol 0.21.0); the owner lives in Mission.
- App checks via offload need `cd app && bun install --frozen-lockfile` first: offload installs the root only.
- Closing checks that run offload time out in the ledger (the vibea2 queue waits ~10 min): run the proof by hand.
- codex was unreachable 12-16; a Claude reviewer agent did the cross-review (8 findings, fixed in 5a405e8, 52b5b2c).
- Root `bun test` shows one flaky failure per run on a loaded vibea2 (lead-tunnel, worktree timeout): re-run alone.
- App style check flags ~90 files repo-wide: a baseline, not this mission.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/terminal --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/terminal`.
