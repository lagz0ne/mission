# Handoff: account-auto-rotation

Written 2026-12-16 by 9f79942. Repo: `~/dev/mission`. Mission page: `docs/missions/account-auto-rotation.md`.
Leads so far: 9f79942. Do not resume them.

## Goal
A lead whose account is out (usage window full, or token login failed) moves by itself to another account with
room, and Mission's app shows each account's usage. Way: expiry and reset (the human, 2026-12-16), not round robin.

## Done
- Mission page accepted 2026-12-16.
- Probe: the smith daemon's `listProviderUsage` gives used % and reset time per account; the app does not read it.

## In flight
In the ledger: `mission ledger mission/account-auto-rotation --verify`. Take usage-ui first: the human asked for it.

## Next steps
1. usage-ui: profiles.read adds each account's windows from `listProviderUsage`; Settings > Profiles draws them.
2. pick: `rotation` in the mission config; new/start pick the account with most room.
3. move: a lead whose account is out: `switchAgentProvider` with `activeTurnBehavior: "queue"`, once.
4. tokens, proof, ship (see the road).

## Waiting on the human
- none

## Traps
- A switch of account starts a new Paseo session with a handoff of the timeline tail: the cache is cold. Never move back.
- `rg` over the global Paseo install is slow (minutes); search `.../@getpaseo/server/dist/server/server` only.

## How
- Usage on a daemon (read only): `bun scripts/usage-probe.ts [paseo home]` (default the smith home).
- App checks: `cd app && bun run check:plain`, then `bun run check:style`, then `bun run check`.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/account-auto-rotation --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/account-auto-rotation`.
