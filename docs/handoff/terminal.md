# Handoff: mission/terminal

Written 2026-12-16 by the lead of mission/terminal (generation 1); updated by generation 2 at its park. Repo: this repo, branch `m-terminal` in its own
worktree. Mission page: `docs/missions/terminal.md` (agreed by the human 2026-12-16).
Leads so far: generation 1 (old home), generation 2 (on the old machine, led from smith, parked 12-16 ~09:00), generation 3
(on smith, 12-16 09:05). Do not resume an old lead.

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
  its terminals; the menu tones a lead## Shipped by generation 3 (main d9ad9ad, 12-16 09:36), not live yet
- sweep-safe ed28e30: `mission terms --sweep` keeps the record of a terminal that is not listed (a host that does not
  answer lists none: `server/many-port.ts`). Codex's 2nd finding (an unlisted adopted record is still forgotten) was
  rejected: owner gone is a home fact (liveLeads), and retire (endOwned) forgets the same way.
- keys-guard 9ec51a6 + 2296210: the `mission-hook guard` matcher `Bash|mcp__paseo__send_terminal_keys` refuses a lead's
  keys through Paseo's tool or `paseo [opts] terminal [opts] send-keys` (codex fix: only --host/--home/-o/--format take
  a value). A lead is found by its token file on a far host or its record at home (`isLeadAgent`).
- Live: ships go through mission/migrate-to-smith (never deploy.sh on the old machine). Asked it 09:37 to take d9ad9ad.
- Branch `m-terminal-gen2` is merged in spirit (rebased); it can be deleted.

ore/hooks.ts`). Other sessions pass.

## Next steps
1. Wait for mission/migrate-to-smith to say d9ad9ad is live.
2. ask-sweep-timer: a systemd user timer at home (smith) that runs `mission terms --sweep` hourly, after the switch and
   only after sweep-safe is live. Prior art: systemd timers; the plugin cannot run it (`terms` is in src/mission, not in
   server/core's runCli), and the old machine's old home still loads the plugin with a stale config.
3. ask-keys-install: `mission-setup` writes the new matcher into Claude Code's settings where the leads run (now smith).
   That is a change to the live settings: Duke's yes first (CLAUDE.md).

## Waiting on the human
- ask-sweep-timer, ask-keys-install (on the road, under their legs).

## Traps
- Leads on a far host have no `mission term` / `mission terms` (lead-shim READS/WRITES, and no term/terms in the mission
  MCP there). The page has "terminals on other hosts" as Out; told mission/migrate-to-smith 12-16.
- The keys guard covers Claude Code leads only (Paseo 0.21 has no plugin hook before keys: its hooks are agent.*,
  terminal.create.before, worktree.create.after). A shell trick such as `p=paseo; $p terminal send-keys` passes it, the
  same as the lead guard: it is a guard, not a wall.
- Records of terminals that really are gone now stay until their owner's retire (endOwned closes them).
- Paseo keeps no metadata on a terminal (TerminalInfoSchema, @getpaseo/protocol 0.21.0); the owner lives in Mission.
- App checks via offload need `cd app && bun install --frozen-lockfile` first: offload installs the root only.
- Closing checks that run offload time out in the ledger (the vibea2 queue waits ~10 min): run the proof by hand.
- A change in server/core needs `bun scripts/stamp.ts`; a change of code needs `tinker graph --write` (on vibea2:
  `offload --host vibea2 --pull tinker.graph -- bash -c 'bunx tinker graph --write && bunx tinker check'`).
- Ledger commands from a far host need full home paths for claim/who (the home's project folder).

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/terminal --verify`. A FAIL or DO line is your first job.
3. Fetch the branch `m-terminal-gen2`; `git log --oneline origin/main..origin/m-terminal-gen2`.
4. `mission road mission/terminal`.
