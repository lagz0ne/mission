# Handoff: work-hub

Written 2026-12-18 by 7d97f26. Repo: `.`. Mission page: `docs/missions/work-hub.md`.

## Goal
Let a mission request a change from its host owner and verify the result
without receiving host privileges.

## Done
- The human approved the page and first isolated slice on December 18.
- The browser baseline and Hub workflow are on the mission page.
- The isolated scratch request (4d203df) covers local and linked hosts, owner decisions,
  stale placement, offline routing, a lost reply and receipt verification.
- Separately authorized Hub rollout selected Codex with Auto-review for new
  workers. The live settings were checked without starting a worker.
- The human approved synthetic carryover and queue performance on December 18.
  The fixture and replay (6de1500) are described on the mission page.
  All four acceptance checks passed on December 18.

## Queue controls
The human wants to note and unblock from Mission, with the Hub still authoritative.
The existing Hub CLI determines whether to resume the original worker or requeue.
The human approved deployment. Queue actions shipped on main in 96bc81a and
in app-only release cae87e8, build 2026.12.18-0611. Health returned 200. The
served client has both actions and the server registers queue.action.
The app owner verified all six blocked rows showed both controls in Chromium
at phone width through the guarded sweep relay with queue.action denied.
No live requests were changed. No migration or feed connection is approved.
The app owner handles deployment. Ask with `mission send mission/app`.

## Queue speed

A visible Queue can reuse a successful read for 15 seconds. Refresh,
post-write reads and recovery from failure still contact the Hub.
The app server imports `server/term-read.ts` for serialized list and
version-checked detail reads. Include it in app-only releases. The reader
expires after 75 idle seconds with a 90 second host backstop. A disconnect
falls back to the original single-use terminal for that read. Writes use
the original separate terminal and are never retried automatically.

## Lead env (MISSION_KEY, HUBQ_FROM)

- Duke's yes, 2026-12-20 03:47 UTC: "add MISSION_KEY and HUBQ_FROM to the lead env in the agent.open.before hook".
- Each lead's shell gets `MISSION_KEY` and `HUBQ_FROM` = `<project>/<slug>` when Paseo opens it (create, resume, refresh). `hubq send` reads `HUBQ_FROM`, so each Hub request records the mission that filed it as `created_by` and `from:<project>-<slug>`.
- Code: `server/plugin.ts` (withMission, all four lead paths). Isolated leads get it through `isolatedOpen(..., extra)` in `server/isolated.ts`, so it is in the `env -i` wrapper too.
- A lead running now gets it at its next open. Old requests still say `create`.

## Queue look (queue-look)

- The human, 2026-12-22: the queue is slow, unresponsive, and does not look like the app; use the mission list pattern. Then: open the runner of a running request; show a request's details (content rendered, who listens and waits).
- The queue is a PlacePanes place now (`app/src/paseo/queue-screen.tsx`): a menu by state (Blocked first, then Running, Waiting, Done folded) beside the page of `/queue?request=hq-…`. Old links still work.
- The page (`app/src/paseo/queue-detail.tsx`) shows who filed it, who joined by a note, what it waits on, the runner, the text and the thread as Markdown, and files. Only the picked request's page crosses the terminal (`page` in `queue.server.ts`, `selected` in `server/term-read.ts`).
- Runner: the Hub keeps no runner for a running request (every worker claims as "hub"). A blocked one keeps `blocked_by_agent`; the page links it to `/hosts/<server>/a/<agent>`. The ask leg ask-runner holds the Hub change (record the agent at claim).
- Screenshots: `VITE_SHOT=1` on the browser test "Queue page shows who is on a request" writes `app/.shots/queue-*.png`.

## Resume tells the filer (route-resume)

- Duke's yes, 2026-12-22: build it now.
- After the Hub takes a Resume (unblock), the app runs `mission send <created_by> "Work Hub: the human resumed Hub request <id> (...)"`. Only a `created_by` of the form `<project>/<slug>` gets it; a person or a tool gets nothing.
- It goes as the human's send, as an ask answer does: it joins the lead's running turn. Paseo has no queued send from no agent.
- The send never changes the answer (saved). A failed send only logs `queue: mission send ...` in the app's journal.
- Code: `app/src/paseo/queue.server.ts` (missionTell, tellFiler, the unblock branch of `change`). Test: `app/tests/queue-resume-tell.test.ts`.
- Live after the next app build and restart of the app service.

## Traps
- The fixture simulates authenticated sessions, private roots and a single
  synchronous handler per host. It exercises the tunnel codec and mediator
  pending messages. It does not provide production authentication or delivery.
- Serial probes only. Parallel terminal clients interfered with one another.
- The browser replay uses a measured delay. Repeat it before claiming a gain.
- A ready projection excludes initial sync. The fixture signals disconnection
  explicitly. A live feed would need freshness checks for silent stalls.
- Queue down with "Workspace ... is not active": the workspace that
  `queue.json` names was archived on the work host (12-21). Unarchive it
  (restoreWorkspace through Mission's daemon). Who archived it is not known.
- The rpc socket takes only the public origin. A page opened by address shows
  "Could not reach the Hub" while the Hub is fine. Test through the public
  origin, or a local relay that sets Origin to it.

## How
- From `app`, run `bun scripts/sweep.ts --queue-bench` with the guarded
  relay configured. Compare medians in the report's queue array. Use
  `readyMs` for controls, `expandMs` and `reopenMs` for a populated
  description, and `refreshMs` for a forced Hub read.
- From `app`, run `bun --bun vp test run --project server tests/queue*.test.ts`.
- `mission ledger mission/work-hub --verify`
- `bun test ./test/work-hub.test.ts ./test/tinker/mail.test.ts ./test/tunnel-client.test.ts`
- `bun run typecheck`
- `bun test ./test/work-hub-carryover.test.ts`
- From `app`, `bun --bun vp test run --project server tests/queue.test.ts tests/queue-actions.test.ts`
  and `node node_modules/.bin/vp test run --project browser tests/browser/chats-screen.test.tsx -t Queue`.
- From `app`, `bun tests/browser/hub-report.ts --run` writes the browser
  samples and medians to `.tinker/hub-replay.json` and `.tinker/hub-medians.json`.
- `mission who`, then `git fetch && git rebase origin/main`, check and ship
  with `git push origin HEAD:main`.
