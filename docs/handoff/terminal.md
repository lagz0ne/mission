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
  its terminals; the menu tones a lead## Shipped by generation 3 (12-16)
- Live on smith since 09:38 (d9ad9ad): sweep-safe ed28e30 (sweep keeps the record of an unlisted terminal), keys-guard
  9ec51a6 + 2296210 (guard refuses a lead's keys through Paseo's tool or its CLI). The human said yes to ask-hooks and
  mission/migrate-to-smith ran mission-setup on smith.
- Sweep timer on smith (the human 11:07 "Yes to all"): user units mission-terms-sweep.{service,timer}, hourly
  `mission terms --sweep`. First run 11:07: 0 ended, 3 unmanaged. Way back: `systemctl --user disable --now
  mission-terms-sweep.timer`, remove the two unit files.
- On main add17e5, not live yet (asked mission/migrate-to-smith 11:30 to ship): bugs it found: 2ca230c (guard: quoted
  text does not count, paseo only as the command), 59fb68a (setup: Stop hook where no Paseo loads the plugin,
  --stop-hook / --no-stop-hook; launchers keep the release link through MISSION_SETUP_DIR), f35cefb (terms: a terminal
  two members list shows once).
- add17e5 live on smith 11:31 (migrate-to-smith checked fixes 1, 2). Fix 3 needed 41ed86c: bun follows links in the
  script path, so run the sh `<release link>/bin/mission-setup` or add `--checkout <release link>`. Asked 11:35 to ship.
- Branch `m-terminal-gen2` is rebased into main; it can be deleted.

## Next steps
1. When migrate-to-smith says add17e5 is live: check a lead's send with the keys words in quotes passes, and the hook
   launcher names the release link.
2. The end leg: run `mission ledger mission/terminal --verify` on the Done when items; then State: done on the page.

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
