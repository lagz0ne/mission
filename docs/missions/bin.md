# m: bin

Lead: `mission status mission/bin`. Agreed by the human: 2026-12-02 ("do not care about the Paseo plugin; make a binary that replaces the current mission"). State: open.

## Goal
One compiled `mission` binary replaces the bash `mission` CLI. Same commands, same output, same ledgers, much faster.
Leads and hooks call it as they call bash today. No Paseo plugin is needed.

## Done when
1. `bun build --compile` makes one file, `mission`, with no node_modules beside it.
2. It has every command of the bash CLI as it is now, the changes since 2026-12-01 included:
   `claim`, `free`, `who` (and `who @paseo-<id>`), the new `retire`, the new `rules` text, `road` and `road --all`.
3. Golden cases recorded from the current bash CLI pass on the binary. Real ledgers (read only) give the same
   `road`, `ledger`, `board`, `status`, `who` text as bash.
4. The bench script (median of 10, rough on a shared box) shows, with no plugin running:
   status and board at most 500 ms, road, ledger and who at most 50 ms.
5. It runs beside bash as `mission-next` for one day of live lead work with no difference found.
6. A switch plan with a way back: one command switches, one command goes back to bash.

## Out
- The Paseo plugin, the agent tools, the socket and the tab. Leave their code. Change it only if the core needs it.
- `mission-health` and the hook scripts. They call `mission`, so they get the binary by the switch.
- New commands or new output. They wait until the switch is done.

## Ask first
- The switch of `~/.local/bin/mission` to the binary.
- A new runtime dependency.
- Each place where the binary prints or does something other than bash (list them in the handoff file).

## Must not
- Write a secret, a token, a host name, a home path, a user name or an email in a file, a test, a fixture or a commit
  message. The repo is public.
- Commit a real ledger. Fixtures are scrubbed copies.
- Write a live ledger, message a live lead or change `~/.local/bin` or `~/.claude/settings.json` before the switch is agreed.
