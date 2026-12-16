# Handoff: mission/migrate-to-smith

Written 2026-12-16 by the generation 1 lead. Repo: this repo. Mission page: `docs/missions/migrate-to-smith.md`.
Leads so far: generation 1 (this one). Do not resume it.

## Goal
Mission's whole home (ledgers, handoffs, Mission's daemon, the CLI and hooks, the app, the leads) moves to the
human's machine smith; the app is served at the new address behind GitHub sign-in. The old machine stays a `--host`.

## Done
- Mission page agreed by the human 12-16 02:52 UTC, with four picks (on leg ask-page).

## In flight
In the ledger: `mission ledger mission/migrate-to-smith --verify`. Take the probe leg first: every later leg needs its facts.

## Next steps
1. probe: a helper agent on smith, started through Mission's daemon (Paseo `create_agent` with smith's serverId from
   `list_hosts`), read only: OS, CPU, memory, disk, Bun, Node, git/gh, Claude Code, what serves the domain, free ports.
2. portable: machine facts from config/env (telemetry off when unset; full checks local when offload is absent).
3. standup on smith: list each change first, get the human's yes, then clone, build, user services, route, sign-in.
4. move: only after mission/embed's b-past ships and the human answers its ask-install.

## Waiting on the human
- none now. Each batch of changes on smith needs a yes (page, Rules).

## Traps
- No command here reaches smith: no ssh entry; Paseo's terminal tools take no serverId. Use an agent on smith.
- The new address is a Cloudflare wildcard: a 404 from Traefik there means "no route yet", not "down".
- Repo is public: no host names other than the slug, no home paths, no user names in commits.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/migrate-to-smith --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/migrate-to-smith`; the notes of the now leg carry the probe's facts.
