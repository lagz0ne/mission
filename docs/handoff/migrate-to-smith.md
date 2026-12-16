# Handoff: mission/migrate-to-smith

Written 2026-12-16 by the generation 1 lead; updated 08:28 and 10:4x by generation 2 (done). Mission page: `docs/missions/migrate-to-smith.md`.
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
- Done 2026-12-16: every Done when holds. Mission leads run on smith (--host smith); create and work leads on the old
  machine, and work looks after it and the second old machine. The old address 301s to the new one; old app, auth and old home daemon
  are off (hq-oof, hq-2n4, hq-if5). perf-guard there sends to work/perf with a send-only token (work repo 4cf09e5).
- Smith: config.json = home-stage.json; the bin built from origin/main (last 8794509); the app runs
  current -> src-<sha>/app (last 3594b76); release -> src-8794509.
- ask-hooks (yes 10:3x): mission-setup --no-skill ran from the release build. Keys-guard is live: a lead's
  send_terminal_keys and the CLI keys form are denied. The Stop hook (mission-hook stop) was put back by hand, and the
  old compact hook removed (it doubled the session-start text).
- The human 10:37, sent to every live mission: a reversible step, go ahead; a step that is not, prepare it (what
  changes, the way back, the command, the risk) as an ask for review.

## How: deploy a sha to smith's app
Owner: mission/app (bugee may run it too). The bin and the hook launcher are live tools: moving them needs the human's yes.
1. `git worktree add --detach <mission-app>/src-<sha> <sha>`; `bun install --frozen-lockfile` at its root and in app.
2. `cd app; rm -rf dist; bun run build:client; bun run build:server`.
3. `ln -sfn <mission-app>/src-<sha>/app <mission-app>/current`; `systemctl --user restart mission-app`.
4. Proof: `/api/health` 200, and the page meta `mission-build` shows the new stamp.

## Next steps
None: the mission is done. The human retires it: `mission retire mission/migrate-to-smith`.

## Waiting on the human
- Nothing on this road. smith is overloaded (load ~37 on 8 cores at 09:01): a box change in ~/work, not here.

## Traps
- mission-setup drops the Stop hook (it trusts the mission plugin for the road nudge), but no Paseo on smith loads that
  plugin. After a setup run, put `mission-hook stop` back under Stop. The launcher pins one src-<sha>, not the link.
- The keys-guard denies a Bash command whose quoted text only names the CLI keys words (a mission send about them).
  Reword the text.
- A send fails with "more than one lead" when an old closed lead is still on the old machine: archive it there.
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
