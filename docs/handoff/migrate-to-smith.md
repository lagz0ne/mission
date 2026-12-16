# Handoff: mission/migrate-to-smith

Written 2026-12-16 by the generation 1 lead; updated 08:28 by generation 2. Mission page: `docs/missions/migrate-to-smith.md`.
Leads so far: generation 1 (old home, retired there 08:27), generation 2 (on smith, smith's home).

## Goal
Mission's whole home (ledgers, handoffs, Mission's daemon, the CLI and hooks, the app, the leads) moves to the
human's machine smith; the app is served at the new address behind GitHub sign-in. The old machine stays a `--host`.
The human 12-16: controller only: the home moves, the leads keep working on the old machine where their repos are.

## Done
- Page agreed 12-16; probe; standup (app + sign-in on smith); signin (the human, phone); install; portable.
- ask-move (the human 05:53: one move, now), the ask on the old machine's repos (06:02: controller only, wait for cross-hosts' far
  controller), ask-batch3 (yes: smith's Mission daemon runs the controller with the old machine as a host by label).
- Move dry run 06:01, then wave 1 at 07:01-07:03: mission/app, better-retrieval, bugee, make-mission-works-cross-hosts
  parked, retired on the old home, ledgers copied with scripts/tunnel-send.ts and merged on smith (merge.sh in smith's
  mission-move folder: new files copied, equal skipped, a file on both keeps smith's and the other is archived), each
  started from smith's home with --host on the old machine. tinkered/issues-zero retired (closed lead). easel moved
  (no live lead; smith has a clone).
- Wave 2 07:35-08:04: create's 7 missions parked, retired on the old home, ledgers copied, started from smith with
  --host on the old machine (smith's GitHub account invited to create from the old machine's account).
- 08:14 (gen 2): this ledger's 40 lines written on the old home after the 07:02 copy merged into smith's copy.
- 08:16-08:27 (gen 2): mission/terminal (missed by wave 1) parked (handoff eb233ae), retired on the old home, its
  ledger copied (sha equal). Not started yet: it waits on ask-dup-leads. The gen-1 lead retired on the old home.

## In flight
In the ledger: `mission ledger mission/migrate-to-smith --verify`.
- Where leads run (the human 12-16 08:5x): mission on smith (--host smith), create on vibea, work on vibea (it looks
  after vibea and vibea2). Config hosts.smith.projects.mission, hosts.vibea.projects create/easel/work; vibea2 linked,
  no projects. Home, ledgers and the app are on smith; the old address 301s to the new one (hq-oof).
- All moved 09:11: mission leads on smith (app, account-auto-rotation, better-retrieval, terminal, bugee, cross-hosts,
  this one), create's 7 and work's 2 on vibea. Bin on smith: 358f6f5 build.
- Smith's app: built in a release worktree per sha, unit runs `current/dist/server`; deploy steps in the switch notes.
- Open: hq-if5 (stream switch.oldhome): the hub lists timers on vibea that call mission (they read the old ledgers),
  and stops the old Mission daemon there.

## Next steps
1. On hq-if5: point each listed timer at smith's home (how: ask cross-hosts for a send from a host to the home).
2. Then the end leg: Done when 1-6 on the mission page; write State: done there; free the claims.

## Waiting on the human
- Nothing on the road. smith is overloaded (load ~37 on 8 cores, 09:01): a box change in ~/work, not here.

## Traps
- mission retire of a lead on vibea from smith exits 1 silently (cross-hosts knows): archive the agent in vibea's
  Paseo, run the retire (it revokes the token), then mission start --host smith.
- Run a command on the old home: `MISSION_CONFIG=<smith home-stage.json> bun scripts/far-lead-proof.ts <its serverId>
  --cwd <folder there> --config x --cli /bin/bash -- -c '<cmd>'` (no apostrophes in cmd; long output: gzip | base64 -w 76).
- Changes on smith go through a helper agent there (`send_agent_prompt` with smith's serverId); d25502a2 did them all.
- Smith's home: MISSION_CONFIG=<smith>/.config/mission/home-stage.json and the clone's dist/mission; daemon status shows
  the controller and its hosts.
- Leads started from smith run on the old machine's live Paseo daemon; their worktrees are under its .paseo folder.
- A mission send across the two homes fails (no lead there) until every mission is on smith.
- On the old machine, every tar, bundle or copy runs under `ionice -c3 nice -n19`, one at a time (its disks stall).
- merge.sh keeps smith's copy when a file differs: for a ledger only the old home wrote since, copy it over explicitly.
- dokploy-network is a swarm overlay: bind host services to docker_gwbridge (172.18.0.1), not its gateway.
- A pre-written daemon home is refused (cmds/daemon.ts:352): let `mission daemon start` make it.
- The app exits 78 without the three telemetry vars; dead URLs (127.0.0.1:9) are fine.
- Repo is public: no host names other than the slug, no home paths, no user names in commits.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/migrate-to-smith --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/migrate-to-smith`; the notes of the move leg carry the facts.
