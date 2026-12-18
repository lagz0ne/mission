# Handoff: work-hub

Written 2026-12-18 by 7d97f26. Repo: `.`. Mission page: `docs/missions/work-hub.md`.

## Goal
Let a mission request a change from its host owner and verify the result
without receiving host privileges.

## Done
- The human approved the page and first isolated slice on December 18.
- The browser baseline and Hub workflow are on the mission page.
- The isolated scratch request covers local and linked hosts, owner decisions,
  stale placement, offline routing, a lost reply and receipt verification.
- Separately authorized Hub rollout selected Codex with Auto-review for new
  workers. The live settings were checked without starting a worker.

## Next steps
Read the road and ledger first. The next proposed slice rehearses carryover
with synthetic requests and attachments and measures queue freshness.
Keep the existing Hub authoritative. No live migration is approved.

## Traps
- The fixture simulates authenticated sessions, private roots and a single
  synchronous handler per host. It exercises the tunnel codec and mediator
  pending messages. It does not provide production authentication or delivery.
- Serial probes only. Parallel terminal clients interfered with one another.
- The browser replay uses a measured delay. Repeat it before claiming a gain.

## How
- `mission ledger mission/work-hub --verify`
- `bun test ./test/work-hub.test.ts ./test/tinker/mail.test.ts ./test/tunnel-client.test.ts`
- `bun run typecheck`
- `mission who`, then `git fetch && git rebase origin/main`, check and ship
  with `git push origin HEAD:main`.
