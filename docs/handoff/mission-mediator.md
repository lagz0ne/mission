# Handoff: mission/mission-mediator

Written 2026-12-17 by lead 74d8b557. Repo: this repo, worktree branch `m-mission-mediator`.
Mission page: `docs/missions/mission-mediator.md` (agreed 2026-12-17). Leads so far: 74d8b557. Do not resume them.

## Goal
`mission send` between leads goes through a mailbox in the home daemon: fold notes into one queued send per receiver
per 15 min window; the human's word and `--now` go direct as today. Pass: lead-message turns and overhead -40%.

## Done
- Baseline script `scripts/interruptions.ts` (72366c8, fixed in 24f0961: one-to-one matching, usage once per API id).
- Baseline 12-17 00:00-14:52: 165 far-lead msgs, 22.3M units (4.5M first-call overhead), fold15 86 (-48%).
- Concept agreed by astra and fable (3 rounds). Interests (watch/topics/mute), guards and hook delivery are Out.
- Leg inbox on main e384ed9 (worker 89053dbe, astra cross-review fixed): sender mark, --fyi/--now, config word
  mediator off|shadow, shadow msg/delivered lines, mission inbox, MCP and far-shim flags.
- Leg deliver on main b84d631: mediator "on" (runs in mission lead-mcp), windows, batches, retry, void, rule lines.
  The human cut shadow and canary (12-17 ~16:00). Not installed live yet: golive waits on the human at home.

## In flight
`mission ledger mission/mission-mediator --verify`. Leg golive (ask): the human installs main at b285961 or later (b84d631 plus the Gym remote ledger fix, bundled 12-17) at home with the bash switch (switch.ts to), refreshes the far-host launcher (start --host or mission sender), sets "mediator": "on", restarts mission daemon.

## Next steps
1. inbox: sender mark on same-host sends; `msg` ledger lines; `--fyi`, `--now`; direct path for the human and
   `--now` (`src/mission/lead-cmds.ts:684-724`); `mission inbox <p/s>`. Shadow: still delivers direct.
2. deliver: windows, one queued send at close, batch lines, idempotent retry, restart from the ledger.
3. shadow, canary (create/gym, create/codex-backend, create/zero-issues), all: gates on measured numbers.

## Waiting on the human
- golive: install main at b285961+ at home (bash switch), refresh the far-host launcher, "mediator": "on", restart mission daemon (pick: now).

## Traps
- Paseo's timeline row keeps no sender: same-host lead sends look like the human's. Classify by text mark only.
- Claude transcripts repeat usage per streamed block: count once per `message.id`.
- Unknown: whether Paseo's send takes our message id (`server/daemon-port.ts:96`). Check before building retries.
- Paseo 0.21 send revives an archived agent (no unarchive on the wire): the mediator lists before each send.
- The Paseo db is big: read it under `ionice -c3 nice -n19`, one query pass.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/mission-mediator --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Baseline again: `bun scripts/interruptions.ts --paseo <paseo home> --claude <claude home> --since <iso> --out <file>`.
