# Handoff: mission/migrate-to-smith

Written 2026-12-16 by the generation 1 lead. Repo: this repo. Mission page: `docs/missions/migrate-to-smith.md`.
Leads so far: generation 1 (this one). Do not resume it.

## Goal
Mission's whole home (ledgers, handoffs, Mission's daemon, the CLI and hooks, the app, the leads) moves to the
human's machine smith; the app is served at the new address behind GitHub sign-in. The old machine stays a `--host`.

## Done
- Mission page agreed by the human 12-16 02:52 UTC, with four picks (on leg ask-page).
- probe (12-16): smith fits; facts on leg probe. smith already had a Mission setup (clone, config, ledgers, bin): untouched.
- standup on smith (12-16): clone fast-forwarded and built; Mission's daemon started by `mission daemon start` with a
  staging config (home-stage.json, daemon own); app and oauth2-proxy as user services on the docker_gwbridge address;
  one Traefik file for the new address (entrypoint web, forwardAuth). Paths on leg standup (evidence note).
  The check of stream standup passes (health 200, signed-out / goes to GitHub).
- signin: the human signed in from the phone 12-16; the board shows.
- install: the bin built at origin/main is installed here (yes 12-16; backup kept beside it).
- portable: a capped local offload shim on smith (2 slots); its 6 tests pass.
- ask-move: the human 12-16 05:53: one move, everything, now; dry run first. 05:59 the human asked for Mission as
  controller only: the home moves, the leads keep working where their repos are. 06:02 the human: wait till the
  controller from far works (make-mission-works-cross-hosts).
- move dry run (12-16 06:01): ledgers packed (lead tokens left out), sent with scripts/tunnel-send.ts over Paseo's
  network tunnel to scripts/tunnel-recv.ts on smith (e9a2caa); sha256 equal both ends, file list equal, the copy reads
  with MISSION_LEDGER_DIR. Merge plan on leg move: one name on both (tinkered/ui-v1) keeps smith's.

## In flight
In the ledger: `mission ledger mission/migrate-to-smith --verify`. The move waits on
make-mission-works-cross-hosts: the human 12-16 06:02 "we'll wait till the controller from far work".

## Next steps
1. move (controller only, when cross-hosts' far controller works and its proof sha is on origin/main): each lead parks (handoff,
   ship), a fresh copy of the ledgers goes over the tunnel (receiver as a user unit on smith), smith's config gets the
   projects and the old machine as a host by label with its clone paths, then each mission starts again from smith's
   home with --host on the old machine (gen+1).
2. switch: the old address redirects to the new one; hubq stops the old app and auth units; hub timers that call
   mission send point at the new home.

## Waiting on the human
- none now. Each batch of changes on smith needs a yes (page, Rules).

## Traps
- Changes on smith go through a helper agent there (`send_agent_prompt` with smith's serverId); d25502a2 did batch 1.
- dokploy-network is a swarm overlay: bind host services to docker_gwbridge (172.18.0.1), not its gateway.
- A pre-written daemon home is refused (cmds/daemon.ts:352): let `mission daemon start` make it.
- The app exits 78 without the three telemetry vars; dead URLs (127.0.0.1:9) are fine.
- No command here reaches smith: no ssh entry; Paseo's terminal tools take no serverId. Use an agent on smith.
- smith has no ssh to the old machine either, and the old machine runs no sshd: files go over Paseo's tunnel
  (scripts/tunnel-send.ts), leads on the old machine need the relay --host path (cross-hosts' b-term).
- create's leads need the old machine (ship.sh queue, task list in its main folder, hubq); work's repo has no remote.
- The new address is a Cloudflare wildcard: a 404 from Traefik there means "no route yet", not "down".
- Repo is public: no host names other than the slug, no home paths, no user names in commits.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/migrate-to-smith --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/migrate-to-smith`; the notes of the now leg carry the probe's facts.
