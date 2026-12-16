# Handoff: mission/terminal

Written 2026-12-16 by the lead of mission/terminal (generation 1). Repo: this repo, branch `m-terminal` in its own
worktree. Mission page: `docs/missions/terminal.md` (agreed by the human 2026-12-16).
Leads so far: one (this). Do not resume an old lead.

## Goal
Terminals are first-level in the Mission app: a Rail item, one flat list. Each terminal has an owner (a mission or a
project) that Mission keeps, so cleanup ends it and none is left unmanaged. A lead uses terminals to get the human's
sudo password or yes, and never sees the keys.

## Done (committed on m-terminal, not shipped yet)
- Mission page agreed (human 12-16 03:20). ask-access decided: a lead types into a human's terminal only after the
  human hands it over.
- 57eceec, 0979d29, 837e8e5, 5a405e8, 52b5b2c: owners record `<ledgerDir>/terminals.jsonl` (own/end/hand lines,
  `made` = Mission opened it), `mission terms [--sweep | --read <id> | --keys <id> <text> [--enter]]`, retire ends
  the mission's made terminals and forgets adopted ones, MCP tools `term` and `terms`, ports gain
  listTerminals/captureTerminal/typeTerminal. Full `bun test` 720 pass, `tinker check: OK` (vibea2).
- Usage line gains `mission terms` and retire prints "terminals ended: ..." only when it ends one: both under the
  human's yes to the page 12-16 (Done when 2, 5).

## In flight
In the ledger: `mission ledger mission/terminal --verify`. App legs rail and tie: a subagent works under `app/`
(uncommitted files there are its work). Ship all together after it commits.

## Next steps
1. Read the subagent's commits under app/, run app checks through offload, cross-review.
2. Rebase onto origin/main, `git push origin HEAD:main`, check the live app has the sha.
3. Sweep on a timer (Done when 2): not built; a timer is a machine change (hubq), or run at retire only.

## Waiting on the human
- none

## Traps
- Paseo keeps no metadata on a terminal (TerminalInfoSchema, @getpaseo/protocol 0.21.0); `createTerminal`'s
  `agentId` is not listed back. The owner must live in Mission.
- The worktree has no node_modules; read Paseo's types from the main checkout's `app/node_modules/@getpaseo`, with
  `rg -u` (gitignored).
- Full checks run through offload on vibea2 only (`offload --host vibea2 -- ...`).
- codex could not reach its service on 12-16 (Reconnecting 1/5 even on a one-word prompt); the cross-review was done
  by a Claude reviewer agent. Try codex again before the next leg.
- Paseo's own MCP `send_terminal_keys` can still type into any terminal: the hand-over is enforced only in
  `mission terms --keys`. Real enforcement needs a hook or Paseo terminal permissions upstream.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/terminal --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/terminal`.
