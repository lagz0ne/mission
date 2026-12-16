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
- The human's design (12-16 08:33): Mission runs on its own Paseo on smith, behind the new address. It links smith's own
  Paseo (later moved and shut down), vibea and vibea2. The ledgers on smith are the source of truth. Each lead runs on
  the machine of its project (config `hosts.<label>.projects`).
- Batch 4 (yes 08:28): smith's config.json = home-stage.json, bin = 598d96a build (`*.bak.20261216` beside both).
  Hub request hq-oof (stream switch.hub): old address 301 to the new one, old app and auth units stop.
- Batch 5 (yes 08:3x): host smith linked (smith's own Paseo), hosts.smith = tinkered, timjobs-ds; controller restarted
  alone: hosts smith, vibea. vibea2 waits on ask-vibea2 (its relay pairing is off).
- Duplicate leads: the vibea leads stay (the human 08:22, again 08:3x); the smith twins 4e97d3b, 9cf7a2e archived.
- terminal moved 08:35 (--host vibea). work waits on cross-hosts (stream move.work): start --host must read the
  handoff on the host when the home has no clone (src/mission/lead-cmds.ts:434). Asked 08:34.

## Next steps
1. When cross-hosts sends its sha: pull and build on smith, install with a backup (yes 08:28 covers the bin), park
   work/perf and work/creative-prod from the old home, retire them there, copy work/*.jsonl (sha equal), start each
   from smith with --host vibea. Their heartbeats are remade from their handoffs.
2. Then the old home's Mission daemon stops (hubq); hub timers that send to work/* point at smith's home.
3. On ask-vibea2: pair vibea2 to Mission's own Paseo.

## Waiting on the human
- ask-vibea2 (on the road). Each other batch of changes on smith needs a yes (page, Rules).

## Traps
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
