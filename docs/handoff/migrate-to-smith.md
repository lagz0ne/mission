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

## In flight
In the ledger: `mission ledger mission/migrate-to-smith --verify`. Take the probe leg first: every later leg needs its facts.

## Next steps
1. ask-signin: the human signs in from the phone; then close standup.
2. ask-install (carried from retired mission/embed): on yes, install the bin built at origin/main (backup, mission.new,
   mv -f, sha check), then tell mission/hosts.
3. portable: checks local on smith under one lock and a capped scope (work/perf's numbers on leg portable).
4. move: window pick 20-23 UTC (work/perf); vibea-repo missions and hub timers after cross-hosts' relay --host proof.

## Waiting on the human
- ask-signin, ask-install (on the road). Each batch of changes on smith needs a yes (page, Rules).

## Traps
- Changes on smith go through a helper agent there (`send_agent_prompt` with smith's serverId); d25502a2 did batch 1.
- dokploy-network is a swarm overlay: bind host services to docker_gwbridge (172.18.0.1), not its gateway.
- A pre-written daemon home is refused (cmds/daemon.ts:352): let `mission daemon start` make it.
- The app exits 78 without the three telemetry vars; dead URLs (127.0.0.1:9) are fine.
- No command here reaches smith: no ssh entry; Paseo's terminal tools take no serverId. Use an agent on smith.
- The new address is a Cloudflare wildcard: a 404 from Traefik there means "no route yet", not "down".
- Repo is public: no host names other than the slug, no home paths, no user names in commits.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/migrate-to-smith --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/migrate-to-smith`; the notes of the now leg carry the probe's facts.
