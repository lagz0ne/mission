# Handoff for mission/isolated

Written 2026-12-17 by the isolated lead. See `docs/missions/isolated.md`.

## Goal
Keep personal context out of every Paseo lead on start, resume and switch.
The human approved all harnesses, including custom ones. Live rollout needs separate approval.

## In flight
Read `mission ledger mission/isolated --verify`. Start with clean-home.
Check what reaches the harness process and what Paseo adds to its prompt.

## How
Run `bun install --frozen-lockfile`, then `bun test test/isolated.test.ts` and `bun test`.
Before shipping run `mission who`, `git fetch origin` and `git rebase origin/main`.
Keep sign-ins and live agents untouched.
