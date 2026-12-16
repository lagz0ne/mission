# Handoff: mission/make-mission-works-cross-hosts

Written 2026-12-16 by the generation 1 lead. Repo: this repo. Mission page: `docs/missions/make-mission-works-cross-hosts.md`.
Leads so far: generation 1 (this one). Do not resume it.

## Goal
One Mission controller (Mission's daemon and one always-on Mission service at home) runs leads on every connected
Paseo host over Paseo's host link, relay included, not only ssh. The ledgers, claims and handoffs stay in one place.

## Done
- Mission page agreed by the human 12-16 (leg ask-page).
- Research: `docs/research/controller.md`, cross-reviewed, fixes in. Probe `scripts/tunnel-probe.ts` PASS 12-16 on
  the relay host and the ssh host (Paseo routed network tunnel to the host's loopback).

## In flight
In the ledger: `mission ledger mission/make-mission-works-cross-hosts --verify`. Take b-tunnel-client first: every
later leg rides on it.

## Next steps
1. b-tunnel-client: a tunnel client from Paseo's codec (start from scripts/tunnel-probe.ts), tests on two scratch
   daemons: >45 s with pings, many streams, window updates, reconnect, a spent ticket refused.
2. Then b-broker, b-controller, b-hosts, b-term, b-mcp-reg, b-mcp-route, b-mcp-stdio, b-drop-ssh (research doc).
3. proof: a relay host and the ssh host; one run from a home on smith if it is the home by then.

## Waiting on the human
- none. The human 12-16: yes to all four picks, and MCP across hosts in this mission (part 6 of the research).

## Others
- mission/migrate-to-smith: its move leg waits on our relay proof. It wants the home's place from config, and checks
  and evidence over the link. Send it the proof's sha when it passes.

## How
- Probe: `bun scripts/tunnel-probe.ts <host label> --ports 1,<port> --http` (no bun install; imports Paseo by path
  from Mission's daemon's server folder).

## Traps
- `mission lead-mcp` is a background job of whoever starts it; it was not running 12-16 03:12.
- Only the ssh host has a `hosts.<name>` entry in Mission's config; the relay hosts have none.
- Repo is public: no host names other than mission slugs, no home paths, no user names.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/make-mission-works-cross-hosts --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/make-mission-works-cross-hosts`; the notes of the now leg carry the facts.
